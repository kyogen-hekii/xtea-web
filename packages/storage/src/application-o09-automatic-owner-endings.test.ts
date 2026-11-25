import { expect, test } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import reference from '../../../docs/inventory/driver-automatic-owner-endings-1118-reference.json';
import {
  automaticOwnerModel,
  automaticDataKeys,
  type AutomaticOwnerCase,
} from '../../../tests/fixtures/o09-automatic-owner-endings';
import { provenanceErrors } from '../../../tools/o09-comparison';
import { newFunction, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ProjectStore } from './index';
import { BorrowedXf000Execution } from './application-execution';
import { bindSession, newRuntimeSession } from './application-session';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
test('W03 actual five owner read entry and automatic ending bodies qualify', () => {
  expect(provenanceErrors('.', reference)).toEqual([]);
  expect(reference.originalFilesUnchanged).toBe(true);
  const semantic = (cases: typeof reference.binary.automaticOwnerEndings) =>
    cases.map(({ exceptionTrace, rootException, notificationStacks, ...v }) => {
      expect(typeof exceptionTrace).toBe('string');
      expect(rootException).toBe('');
      expect(Array.isArray(notificationStacks)).toBe(true);
      return v;
    });
  expect(semantic(reference.binary.automaticOwnerEndings)).toEqual(
    semantic(reference.pinned.automaticOwnerEndings),
  );
  expect(reference.binary.automaticOwnerEndings).toHaveLength(40);
  for (const c of reference.binary.automaticOwnerEndings) {
    expect(c.callerReturn.CALLER_AFTER).toBe('yes');
    expect(c.childReturn.BODY_BEFORE).toBe('yes');
    expect(c.durable.rows).toEqual(c.before.rows);
    expect(c.durable.header).toEqual(c.before.header);
    if (c.action === 'script-error') {
      expect(c.notifications).toBeGreaterThan(0);
      expect(c.childReturn.RETURN_CODE).toBe('99');
      expect(c.exceptionTrace).toContain('ScriptException');
    }
  }
});
async function observe(imported: boolean, item: AutomaticOwnerCase) {
  const f = automaticOwnerModel(imported, item),
    path = mkdtempSync(join(tmpdir(), 'o09-auto-owner-')),
    store = new ProjectStore(path),
    id = store.create({ name: 'Automatic owner endings' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
    try {
      for (const table of f.document.tables) {
        const key = automaticDataKeys[table.id as keyof typeof automaticDataKeys];
        if (!key) throw Error('Unmapped captured input');
        for (const row of item.before[key]) {
          const fields = Object.keys(row),
            source = row as Record<string, string | number | null>;
          db.prepare(
            `INSERT INTO ${q(physicalTable(db, f.document.id, table.id))}(${fields.map(q).join(',')}) VALUES(${fields.map(() => '?').join(',')})`,
          ).run(...fields.map((field) => source[field]!));
        }
      }
    } finally {
      db.close();
    }
    const snapshot = () => {
      const db = new DatabaseSync(join(path, id, 'data.sqlite3'));
      try {
        return Object.fromEntries(
          f.document.tables.map((table) => [
            automaticDataKeys[table.id as keyof typeof automaticDataKeys],
            db
              .prepare(`SELECT * FROM ${q(physicalTable(db, f.document.id, table.id))} ORDER BY 1`)
              .all(),
          ]),
        );
      } finally {
        db.close();
      }
    };
    const before = snapshot();
    let state = await store.startExecution(
      id,
      'AE_ROOT',
      { requestId: randomUUID(), definitionRevision: 1, parameters: item.parameters },
      'owner',
    );
    if (state.status === 'waiting' && state.pending!.dialog.kind === 'selection') {
      try {
        store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
      } catch {}
      state = await store.awaitExecutionState(id, state.id, 'owner');
    }
    if (state.status === 'waiting')
      state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: true, values: {} },
        'owner',
      );
    const after = snapshot();
    for (const key of Object.keys(before).filter((k) => !['pending', 'audit'].includes(k)))
      expect(after[key]).toEqual(before[key]);
    expect(after.pending).toEqual(item.durable.pending);
    expect(after.audit).toEqual(item.durable.audit);
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result).toEqual(item.callerReturn);
    if (item.action === 'script-error')
      expect(state.logs.join('\n')).toContain('automatic owner BR failure');
    return { state, after };
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
}
function lostPending(item: AutomaticOwnerCase) {
  return (
    item.action === 'return99' ||
    (['XF200', 'XF310'].includes(item.owner) && ['normal', 'cancel'].includes(item.action))
  );
}
const observations = new Map<string, ReturnType<typeof observe>>();
function observed(imported: boolean, item: AutomaticOwnerCase) {
  const key = imported + item.case;
  if (!observations.has(key)) observations.set(key, observe(imported, item));
  return observations.get(key)!;
}
for (const item of reference.binary.automaticOwnerEndings) {
  test.each([false, true])(
    `W03 automatic owner common controls ${item.case} imported=%s`,
    async (imported) => {
      await observed(imported, item);
    },
  );
  if (item.action === 'script-error' && item.owner !== 'XF100')
    test.each([false, true])(
      `O09-1113B-27 automatic read catch returns99 and caller continues ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(result.state.status).toBe('completed');
        expect(result.state.result).toEqual(item.callerReturn);
      },
    );
  if (item.action === 'script-error' && item.owner === 'XF100')
    test.each([false, true])(
      `O09-1113B-49 original fatal list preserves live return members ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result).toEqual(item.callerReturn);
      },
    );
  if (lostPending(item))
    test.each([false, true])(
      `O09-1113B-48 original noncommitting close retains pending read effects ${item.case} imported=%s`,
      async (imported) => {
        const result = await observed(imported, item);
        expect(JSON.parse(String(result.state.result!.CALLER_INSIDE)).audit).toEqual(
          JSON.parse(item.callerReturn.CALLER_INSIDE).audit,
        );
      },
    );
  if (item.owner === 'XF310' && item.action === 'cancel')
    test.each([false, true])(
      `O09-1113B-50 original closing header skips detail AS ${item.case} imported=%s`,
      async (imported) => {
        expect((await observed(imported, item)).state.result!.TRACE).toBe(item.callerReturn.TRACE);
      },
    );
}

const headerRule = (name: string, event: string, phase: string, text: string): ModelScript => ({
  id: name,
  name,
  event,
  phase,
  text,
  attributes: {},
});

for (const imported of [false, true]) {
  test.each([
    ['direct', 'constructor'],
    ['direct', 'throw'],
    ['instance', 'throw'],
    ['session', 'constructor'],
    ['direct', 'recover'],
    ['instance', 'healthy'],
    ['direct', 'tab-throw'],
    ['direct', 'ordinary99'],
  ] as const)('8a private XF300 %s/%s imported=' + imported, async (route, mode) => {
    const prefix = 'HCLOSE';
    const main = prefix + '_PROJECT',
      detail = prefix + '_TASK',
      note = prefix + '_NOTE';
    let definition = headerDetailFixture(prefix);
    let document = definition.documents[0]!;
    const fn = document.functions.find((fn) => fn.type === 'XF300')!;
    const tab = fn.details[0]!,
      other = fn.details[1]!;
    other.attributes.InitialListing = 'T';
    const add = (day: string, text: string) =>
      `instance.createTableOperator("INSERT INTO ${note} (DAY,REF,TEXT) VALUES ('2026-11-${day}','A','${text}')").execute();`;
    const count = (key: string, day: string) => `
      var check=instance.createTableOperator("SELECT * FROM ${note} WHERE DAY='2026-11-${day}'");
      instance.returnMap.put('${key}',check.execute());`;
    const mark = (text: string) => `instance.returnMap.put('${text}',${main}_TITLE.value);`;
    const child = newFunction('HClose_CHILD', document.tables[0]!, 'XF000');
    child.table = '';
    child.scripts = [headerRule('child', 'execute', '', "instance.returnMap.put('CHILD','yes');")];
    tab.buttons = [{ caption: 'Child', action: 'CALL(HClose_CHILD)' }];
    other.buttons = [...tab.buttons];
    const root = newFunction('HClose_ROOT', document.tables[0]!, 'XF000');
    root.table = '';
    root.scripts = [
      headerRule(
        'root',
        'execute',
        '',
        `
      ${route === 'session' ? `var ret=session.executeFunction('${fn.id}',instance.parmMap);` : `instance.callFunction('${fn.id}'); var ret=instance.returnMap;`}
      instance.returnMap.put('CHILD_CODE',ret.get('RETURN_CODE'));
      instance.returnMap.put('CHILD_PHASE',ret.get('SUMMARY'));
      instance.returnMap.put('CALLER_AFTER','yes');
      ${count('B_VISIBLE', '02')}
      ${route === 'session' ? 'instance.commit();' : ''}
    `,
      ),
    ];
    document.functions.push(child, root);
    const hasEntryClose = ['throw', 'constructor', 'recover'].includes(mode);
    fn.scripts = [
      headerRule(
        'fetched',
        'AR',
        'BR()',
        `
        ${mark('FETCHED')} ${hasEntryClose ? add('01', 'A') : ''}
        ${mode === 'throw' ? "throw Error('header fetched exception');" : ''}
        ${
          mode === 'constructor' || mode === 'recover'
            ? `
          var bad=instance.createTableOperator('SELECT','HClose_ABSENT');
          instance.returnMap.put('FACTORY_NULL',bad===null);
          ${count('A_AFTER', '01')}`
            : ''
        }
      `,
      ),
      headerRule(
        'after-header',
        'AR',
        'AR()',
        mark('HEADER_TAIL') +
          (mode === 'ordinary99' ? "instance.returnMap.put('RETURN_CODE','99');" : ''),
      ),
      headerRule('summary', 'AR', 'AS()', mark('SUMMARY')),
    ];
    tab.scripts = [
      {
        ...headerRule(
          'query',
          'BR',
          '',
          `${mark('QUERY_0')} ${count('A_IN_TAB', '01')} ${add('02', 'B')}`,
        ),
        attributes: { ReadScope: 'QUERY' },
      },
      headerRule(
        'detail-row',
        'AR',
        'AR()',
        `
        instance.returnMap.put('ROW_0',${detail}_LABEL.value);
        ${mode === 'recover' ? "instance.callFunction('HClose_CHILD');" : ''}
      `,
      ),
    ];
    other.scripts = [
      {
        ...headerRule(
          'query-other',
          'BR',
          '',
          `${mark('QUERY_1')}
        ${mode === 'tab-throw' ? "throw Error('selected tab exception');" : ''}`,
        ),
        attributes: { ReadScope: 'QUERY' },
      },
    ];
    if (imported) {
      const { bundle, sources } = importLegacyFiles({
        name: prefix,
        files: [
          {
            name: '8a.xeaf',
            base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
          },
        ],
      });
      definition = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map(({ document, tree }) => [document.id, tree])),
      );
      document = definition.documents[0]!;
    }
    const dir = mkdtempSync(join(tmpdir(), 'xtea-header-close-'));
    const store = new ProjectStore(dir);
    try {
      const projectId = store.create({ name: prefix }).id;
      store.saveApplication(projectId, 0, definition);
      store.applyApplication(projectId, 1, document.id);
      const key = { TENANT: '2026', CODE: 'A' };
      store.writeApplicationRecord(projectId, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'initialized' },
      });
      store.writeApplicationRecord(projectId, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'detail' },
      });
      const path = join(dir, projectId, 'data.sqlite3');
      using db = openDatabase(path);
      using observer = new DatabaseSync(path, { readOnly: true });
      const session = newRuntimeSession(db, document, 1);
      bindSession(db, session, document);
      const identity = {
        projectId,
        sessionId: session.id,
        definitionId: document.id,
        definitionRevision: 1,
      };
      const workspace = testApplicationWorkspacePort(db, identity);
      const tx = new ApplicationTransactionCoordinator(workspace.port, identity);
      const physical = q(physicalTable(db, document.id, note));
      const image = (view: DatabaseSync) => ({
        rows: view.prepare(`SELECT DAY,REF,TEXT FROM ${physical} ORDER BY DAY`).all(),
        audit: view
          .prepare(
            'SELECT function_id,operation,before_json,after_json FROM xtea_app_history WHERE function_id=? ORDER BY rowid',
          )
          .all(fn.id),
        versions: view
          .prepare(
            'SELECT record_key,token FROM xtea_app_versions WHERE table_id=? ORDER BY record_key',
          )
          .all(note),
      });
      const empty = { rows: [], audit: [], versions: [] };
      const B = { DAY: '2026-11-02', REF: 'A', TEXT: 'B' };
      const offers: string[] = [];
      let reachedButton = false;
      const run = new BorrowedXf000Execution(
        {
          document,
          coordinator: tx,
          classifyOperator: classifyTableOperatorConstruction,
          authorize: () => {},
          header: async ({ stepId, dialog }) => {
            if (dialog.kind !== 'header') throw Error('Unexpected offer: ' + dialog.kind);
            expect(dialog.header.values[main + '.TITLE']).toBe('initialized');
            expect(image(observer)).toEqual(empty);
            const { tab: active } = dialog;
            offers.push(active);
            const selected = dialog.tabs[1]!.id;
            if (active !== selected)
              return { stepId, cancel: false, action: 'headerTab', source: selected, values: {} };
            if (!reachedButton) {
              reachedButton = true;
              return {
                stepId,
                cancel: false,
                action: 'headerButton',
                source: dialog.buttons.find((button) => button.action === 'CALL(HClose_CHILD)')!.id,
                values: {},
              };
            }
            return { stepId, cancel: true, values: {} };
          },
        },
        route === 'direct' ? fn.id : root.id,
        key,
      );
      const result = await run.start();
      expect(result.kind, result.kind === 'failed' ? result.error.stack : '').toBe('returned');
      if (result.kind !== 'returned') throw Error('Unexpected execution outcome');
      const maps = result.result;
      const expected99 = ['throw', 'constructor', 'tab-throw', 'ordinary99'].includes(mode);
      const expectB = mode !== 'tab-throw' && !(route === 'instance' && expected99);
      const durableB = expectB && (route === 'session' || !expected99);
      expect(
        maps.normalErrorReturn,
        JSON.stringify({ maps: maps.returnMap, diagnostics: result.diagnostics }),
      ).toBe(route !== 'session' && expected99);
      expect(maps.returnMap.RETURN_CODE).toBe(route !== 'session' && expected99 ? '99' : '00');
      if (route !== 'direct') {
        expect(maps.returnMap).toMatchObject({
          CHILD_CODE: expected99 ? '99' : '00',
          CHILD_PHASE: 'initialized',
          CALLER_AFTER: 'yes',
          B_VISIBLE: 1,
        });
      }
      if (route === 'direct') {
        expect(maps.returnMap, result.diagnostics.join('\n')).toMatchObject({
          SUMMARY: 'initialized',
        });
        if (mode !== 'recover')
          expect(maps.returnMap).toMatchObject({
            FETCHED: 'initialized',
            QUERY_0: 'initialized',
            ROW_0: 'detail',
            A_IN_TAB: 0,
          });
        else expect(maps.returnMap).not.toHaveProperty('FETCHED'); // exact child Map adopted
        if (mode === 'constructor')
          expect(maps.returnMap).toMatchObject({
            FACTORY_NULL: true,
            A_AFTER: 0,
            HEADER_TAIL: 'initialized',
          });
        if (mode === 'throw') expect(maps.returnMap).not.toHaveProperty('HEADER_TAIL');
        if (mode === 'recover')
          expect(maps.returnMap).toMatchObject({
            CHILD: 'yes',
            QUERY_1: 'initialized',
            RETURN_TO: '',
          });
      }
      const rewinds = workspace.calls.filter((call) => call === 'rewind');
      expect(rewinds).toHaveLength(
        (mode === 'throw' || mode === 'tab-throw' ? 2 : hasEntryClose ? 1 : 0) +
          (route === 'instance' && expected99 ? 1 : 0),
      );
      if (mode === 'throw' || mode === 'tab-throw')
        expect(result.diagnostics.join(' ')).toContain('exception');
      const proceedsToExit = ['healthy', 'recover', 'ordinary99'].includes(mode);
      expect(offers).toHaveLength(proceedsToExit ? 3 : mode === 'tab-throw' ? 1 : 0);
      expect(new Set(offers).size).toBe(proceedsToExit ? 2 : offers.length);
      const probe = tx.borrow('8a retained work probe');
      if (probe.kind !== 'owned') throw Error('Header did not return its borrow');
      const pending = tx.manual(probe.owner, image);
      expect(pending.rows).toEqual(expectB ? [{ ...B, REF: 'A       ' }] : []);
      if (!expectB) expect(pending).toEqual(empty);
      else {
        expect(pending.audit).toEqual([
          {
            function_id: fn.id,
            operation: 'operator-insert',
            before_json: JSON.stringify({ table: note, rows: [] }),
            after_json: JSON.stringify({
              table: note,
              rows: [{ ...B, REF: 'A       ', UPDCOUNTER: '0' }],
            }),
          },
        ]);
        expect(pending.versions).toEqual([
          { record_key: JSON.stringify([B.DAY]), token: expect.any(String) },
        ]);
      }
      expect(image(observer)).toEqual(durableB ? pending : empty);
      expect(result.receipts).toHaveLength(durableB ? 1 : 0);
      expect(tx.retire(probe.owner).kind).toBe('returned');
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
