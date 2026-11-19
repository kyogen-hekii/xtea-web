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
import reference from '../../../docs/inventory/driver-selection-null-1118-reference.json';
import menu from '../../../docs/inventory/driver-selection-null-menu-1118-reference.json';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as q } from './application-store';
type Case = (typeof reference.binary.selectionNull | typeof menu.binary.selectionNullMenu)[number];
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
    name: 'NULL return',
    files: [{ name: 'null.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
function model(imported: boolean, item: Case) {
  let document = Object.assign(
    newDocument('runtime', 'NullReturn', 'NULL return'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const root = newFunction('NR_CALLER', document.tables[0]!, 'XF000');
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
      text: item.callerScript,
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
test('W14 original NULL actual columns/maps/caller and shared commit qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  expect(reference.binary.selectionNull).toEqual(reference.pinned.selectionNull);
  expect(reference.binary.selectionNull).toHaveLength(12);
  for (const side of ['binary', 'pinned'] as const)
    for (const item of reference[side].selectionNull) {
      expect(item.beforeRows).toEqual(item.afterRows);
      expect(item.childReturn.RETURN_CODE).toBe(item.initialCode);
      expect(item.callerReturn.CALLER_AFTER).toBe('yes');
      expect(item.inside).toEqual([{ ID: 7 }]);
      expect(item.durablePending).toEqual(
        item.initialCode === '99' && !item.checkpoint ? [] : [{ ID: 7 }],
      );
    }
});
async function observe(imported: boolean, item: Case) {
  const f = model(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-null-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Actual NULL return' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      const row = item.beforeRows[0]!,
        fields = Object.keys(row);
      db.prepare(
        `INSERT INTO ${q(physicalTable(db, f.document.id, 'NR_ROWS'))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
      ).run(...Object.values(row));
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, 'NR_ROWS'))} ORDER BY ID`)
            .all(),
          pending: db
            .prepare(
              `SELECT * FROM ${q(physicalTable(db, f.document.id, 'NR_PENDING'))} ORDER BY ID`,
            )
            .all(),
        };
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      'NR_CALLER',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, JSON.stringify(state)).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('selection');
    // The native probe lists before NULL. Web listing is a separate public
    // request; execute the same BR/read path before asserting its live code.
    const page = store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
    expect(page.records).toHaveLength(1);
    const waiting = structuredClone(state);
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, action: 'returnNull' },
      'owner',
    );
    const after = snapshot();
    expect(state.status, state.error).toBe('completed');
    const { RETURN_CODE, ...values } = state.result!;
    const { RETURN_CODE: nativeCode, ...nativeValues } = item.callerReturn;
    expect(values).toEqual(nativeValues);
    expect(after.rows).toEqual(before.rows);
    expect(after.pending.every((row) => row.ID === 7)).toBe(true);
    if (item.initialCode === '00') expect(state.result).toEqual(item.callerReturn);
    if (item.initialCode !== '99' || item.checkpoint)
      expect(after.pending).toEqual(item.durablePending);
    expect(nativeCode).toBe(item.initialCode);
    expect(typeof RETURN_CODE).toBe('string');
    expect(
      await store.replyExecution(
        id,
        waiting.id,
        { stepId: waiting.pending!.stepId, cancel: false, values: {}, action: 'returnNull' },
        'owner',
      ),
    ).toEqual(state);
    expect(snapshot()).toEqual(after);
    return { map: state.result, pending: after.pending };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: Case) {
  const key = imported + item.case + item.callerScript;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
test('W14 actual NULL MENU routing qualifies in both originals', () => {
  expect(provenanceErrors('.', menu)).toEqual([]);
  expect(menu.originalFilesUnchanged).toBe(true);
  const expected = ['KEYS', 'COLUMNS'].flatMap((kind) =>
    ['00', '10', '99'].flatMap((code) =>
      ['pending', 'prefix'].map((prefix) => `${kind}-${code}-${prefix}`),
    ),
  );
  for (const side of ['binary', 'pinned'] as const) {
    const cohort = menu[side].selectionNullMenu;
    expect(cohort.map((item) => item.case)).toEqual(expected);
    const withoutRouteClose = cohort.map((item) => {
      expect(item.closed).toHaveLength(3);
      expect(item.closed[1]).toEqual({
        ...item.closed[2],
        operations: item.closed[2]!.operations.replace(
          /> Local-rollback succeeded\. +\(<clock>\)\n/g,
          '',
        ),
      });
      return { ...item, closed: [item.closed[0], item.closed[2]] };
    });
    expect(withoutRouteClose).toEqual(
      reference[side].selectionNull.map((item) => ({
        ...item,
        callerScript: item.callerScript.replace(
          "instance.callFunction('NR_LIST');",
          "instance.getParmMap().put('RETURN_TO','MENU');instance.callFunction('NR_LIST');",
        ),
        childReturn: { ...item.childReturn, RETURN_TO: 'MENU' },
        callerReturn: { ...item.callerReturn, RETURN_TO: 'MENU' },
        calls: item.calls.map((call) => ({
          ...call,
          parameters: { ...call.parameters, RETURN_TO: 'MENU' },
        })),
      })),
    );
  }
});
for (const item of menu.binary.selectionNullMenu) {
  test.each([false, true])(
    `W14 actual NULL MENU map and transaction controls ${item.case} imported=%s`,
    async (imported) => {
      const value = await observed(imported, item);
      expect(value.map?.RETURN_TO).toBe('MENU');
      expect(value.map?.RETURN_CODE).toBe(item.initialCode);
      expect(value.pending).toEqual(item.durablePending);
    },
  );
  if (item.initialCode !== '00')
    test.each([false, true])(
      `O09-1113B-41 original NULL MENU retains live non00 code and commit policy ${item.case} imported=%s`,
      async (imported) => {
        expect(await observed(imported, item)).toEqual({
          map: item.callerReturn,
          pending: item.durablePending,
        });
      },
    );
}
for (const item of reference.binary.selectionNull) {
  test.each([false, true])(
    `W14 actual NULL full map and transaction controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.initialCode !== '00')
    test.each([false, true])(
      `O09-1113B-41 original NULL retains live non00 code and commit policy ${item.case} imported=%s`,
      async (imported) => {
        expect(await observed(imported, item)).toEqual({
          map: item.callerReturn,
          pending: item.durablePending,
        });
      },
    );
}
