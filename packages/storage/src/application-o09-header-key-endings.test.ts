import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../../docs/inventory/driver-header-key-endings-1118-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { o09PublicHost } from '../../../tests/fixtures/o09-public-host';
import { BorrowedXf000Execution } from './application-execution';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { bindSession, newRuntimeSession } from './application-session';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (typeof reference.binary.headerKeyEndings)[number];
const clean = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(clean)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(
              ([k]) => !['sourceTree', 'sourceId', 'sourceFileId', 'sourceNodeId'].includes(k),
            )
            .map(([k, x]) => [k, clean(x)]),
        )
      : v;
function parse(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Header keys',
    files: [{ name: 'keys.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
function model(imported: boolean, item: Case) {
  let document = Object.assign(
    newDocument('runtime', 'HeaderKeys', 'Header keys'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const root = newFunction('KH_ROOT', document.tables[0]!, 'XF000');
  root.table = '';
  root.fields = [];
  root.columns = [];
  root.filters = [];
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: item.rootScript,
    },
  ];
  document.functions.push(root);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    document,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
test('W12 actual header key dialog and automatic ending captures qualify including NULL catch', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  // Source line numbers in retained error detail differ; maps/events/data must not.
  const withoutErrorText = (cases: Case[]) =>
    cases.map(({ exceptionTrace, ...value }) => {
      expect(typeof exceptionTrace).toBe('string');
      return value;
    });
  expect(withoutErrorText(reference.binary.headerKeyEndings)).toEqual(
    withoutErrorText(reference.pinned.headerKeyEndings),
  );
  expect(reference.binary.headerKeyEndings).toHaveLength(12);
  for (const c of reference.binary.headerKeyEndings) {
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    expect(c.durablePending).toEqual(
      c.kind === 'explicit-null' && !c.checkpoint ? [] : [{ ID: 7 }],
    );
    expect(c.offers).toHaveLength(c.kind.startsWith('integer-zero') ? 1 : 0);
    if (c.kind === 'explicit-null') {
      expect(c.exceptionTrace).toContain('NullPointerException');
      expect(c.childReturn.RETURN_CODE).toBe('99');
    }
  }
});
async function observe(imported: boolean, item: Case, lane: 'legacy' | 'public') {
  let host: ReturnType<typeof o09PublicHost> | undefined;
  const f = model(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-header-key-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Header key endings' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      const row = item.headerRows[0]!,
        fields = Object.keys(row);
      db.prepare(
        `INSERT INTO ${q(physicalTable(db, f.document.id, 'KH_HEAD'))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
      ).run(...Object.values(row));
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return {
          header: db
            .prepare(
              `SELECT * FROM ${q(physicalTable(db, f.document.id, 'KH_HEAD'))} ORDER BY TENANT,CODE`,
            )
            .all(),
          pending: db
            .prepare(
              `SELECT * FROM ${q(physicalTable(db, f.document.id, 'KH_PENDING'))} ORDER BY ID`,
            )
            .all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    if (lane === 'public') {
      host = o09PublicHost(store, id);
      const waiting = await host.start('KH_ROOT', item.parameters);
      expect(waiting.status, JSON.stringify(waiting)).toBe('waiting');
      const dialog = waiting.pending?.dialog;
      if (dialog?.kind !== 'unloaded-after-catch') throw new Error('Expected native NULL catch');
      expect(dialog).not.toHaveProperty('header');
      // The DTO still carries configured tab metadata, but no loaded header or detail page.
      const view = f.document.functions.find(({ id }) => id === 'KH_VIEW')!;
      expect(dialog.tabs.map(({ id }) => id)).toEqual(view.details.map(({ id }) => id));
      expect(dialog).not.toHaveProperty('page');
      expect(dialog).not.toHaveProperty('parameters');
      expect(dialog.diagnostic).toContain('見出しキーにNULL');
      expect(snapshot()).toEqual({ header: before.header, pending: item.durablePending });
      const exit = dialog.buttons.find(({ action, enabled }) => action === 'EXIT' && enabled);
      if (!exit) throw new Error('Expected offered EXIT on unloaded header');
      const state = await host.reply(waiting, {
        cancel: false,
        action: 'headerButton',
        source: exit.id,
        values: {},
      });
      const after = snapshot();
      expect(after).toEqual({ header: before.header, pending: item.durablePending });
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.pending).toBeUndefined();
      expect(state.error).toBeUndefined();
      expect(state.commits).toBe(item.checkpoint ? 1 : 0);
      expect(state.errorDiagnostics).toEqual([expect.stringContaining('見出しキーにNULL')]);
      // The native capture finishes at fetch return; actual window EXIT adds RETURN_TO.
      expect(state.result).toEqual({ ...item.callerReturn, RETURN_TO: '' });
      return { state, offers: [dialog], after };
    }
    let state = await store.startExecution(
      id,
      'KH_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    const offers = [];
    if (state.status === 'waiting' && state.pending!.dialog.kind === 'input') {
      offers.push(structuredClone(state.pending!.dialog));
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: item.kind.endsWith('cancel'),
          values: { TENANT: '2026', CODE: 'A' },
        },
        'owner',
      );
    }
    if (state.status === 'waiting')
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    const after = snapshot();
    expect(after.header).toEqual(before.header);
    expect(after.pending).toEqual(item.durablePending);
    if (item.kind === 'explicit-null') {
      expect(state.status).toBe('failed');
      expect(state.error).toContain('見出しキーにNULL');
      expect(offers).toHaveLength(0);
    } else {
      expect(state.status, JSON.stringify(state)).toBe('completed');
      const expected =
        item.kind === 'double-zero'
          ? reference.binary.headerKeyEndings.find(
              (c) => c.kind === 'integer-zero' && c.checkpoint === item.checkpoint,
            )!.callerReturn
          : item.callerReturn;
      expect(state.result).toEqual(expected);
      expect(offers).toHaveLength(
        item.kind.startsWith('integer-zero') || item.kind === 'double-zero' ? 1 : 0,
      );
    }
    return { state, offers, after };
  } finally {
    try {
      await store.closeExecutions();
    } finally {
      host?.closeRecovery();
      rmSync(path, { recursive: true, force: true });
    }
  }
}
async function privateNull(imported: boolean, item: Case) {
  const f = model(imported, item);
  const dir = mkdtempSync(join(tmpdir(), 'w12-borrowed-'));
  const store = new ProjectStore(dir);
  const projectId = store.create({ name: 'W12 private' }).id;
  try {
    store.saveApplication(projectId, 0, f.definition);
    store.applyApplication(projectId, 1, f.document.id);
    const file = join(dir, projectId, 'data.sqlite3');
    using db = openDatabase(file);
    using observer = new DatabaseSync(file, { readOnly: true });
    const table = (id: string) => q(physicalTable(db, f.document.id, id));
    const header = item.headerRows[0]!;
    db.prepare(`INSERT INTO ${table('KH_HEAD')} (TENANT,CODE,LABEL) VALUES(?,?,?)`).run(
      header.TENANT,
      header.CODE,
      header.LABEL,
    );
    const session = newRuntimeSession(db, f.document, 1);
    bindSession(db, session, f.document);
    const identity = {
      projectId,
      sessionId: session.id,
      definitionId: f.document.id,
      definitionRevision: 1,
    };
    const workspace = testApplicationWorkspacePort(db, identity);
    const coordinator = new ApplicationTransactionCoordinator(workspace.port, identity);
    const durable = () => observer.prepare(`SELECT ID FROM ${table('KH_PENDING')}`).all();
    const before = observer.prepare(`SELECT * FROM ${table('KH_HEAD')}`).all();
    let offers = 0;
    const run = new BorrowedXf000Execution(
      {
        document: f.document,
        coordinator,
        classifyOperator: classifyTableOperatorConstruction,
        authorize: () => {},
        header: async ({ stepId, dialog }) => {
          offers++;
          expect(dialog).toMatchObject({
            kind: 'unloaded-after-catch',
            parameters: item.parameters,
          });
          expect(dialog).not.toHaveProperty('header');
          expect(durable()).toEqual(item.durablePending);
          return { stepId, cancel: true, values: {} };
        },
      },
      'KH_ROOT',
      item.parameters,
    );
    const outcome = await run.start();
    if (outcome.kind !== 'returned')
      throw outcome.kind === 'failed' ? outcome.error : Error('Unexpected W12 outcome');
    expect(offers).toBe(1);
    // The capture ends at fetch return, before modal window close writes RETURN_TO.
    expect(outcome.result.returnMap).toEqual({ ...item.callerReturn, RETURN_TO: '' });
    expect(outcome.diagnostics).toEqual([expect.stringContaining('見出しキーにNULL')]);
    expect(durable()).toEqual(item.durablePending);
    expect(observer.prepare(`SELECT * FROM ${table('KH_HEAD')}`).all()).toEqual(before);
    expect(outcome.receipts).toHaveLength(item.checkpoint ? 1 : 0);
    expect(await run.start()).toEqual(outcome);
    expect(offers).toBe(1);
  } finally {
    await store.closeExecutions();
    rmSync(dir, { recursive: true, force: true });
  }
}

const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item, 'legacy'));
  return observations.get(key)!;
}
for (const item of reference.binary.headerKeyEndings) {
  test.each([false, true])(
    `W12 complete header key ending controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.kind === 'double-zero') {
    test(`O09-1113B-47 native Double zero skips the key prompt ${item.case}`, () => {
      for (const capture of [reference.binary, reference.pinned]) {
        const native = capture.headerKeyEndings.find((c) => c.case === item.case)!;
        expect(native.offers).toEqual([]);
        expect(native.callerReturn.RETURN_CODE).toBe('01');
      }
    });
    test.each([false, true])(
      `O09-1113B-47 Web numeric zero opens the key prompt ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.result).toMatchObject({ RETURN_CODE: '00', TENANT: '2026', CODE: 'A' });
        expect(result.offers).toHaveLength(1);
      },
    );
  }
  if (item.kind === 'explicit-null')
    test.each([false, true])(
      `8b private W12 actual modal return ${item.case} imported=%s`,
      (imported) => privateNull(imported, item),
    );
  if (item.kind === 'explicit-null')
    test.each([false, true])(
      `O09-1113B-27 actual header NULL catch returns99 to continuing caller ${item.case} imported=%s`,
      async (imported) => {
        await observe(imported, item, 'public');
      },
    );
}
