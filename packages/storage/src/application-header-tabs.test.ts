import { expect, test, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  executeQuerySchema,
  newField,
  type ExecuteQuery,
  type ExecutionReply,
  type ExecutionState,
  type RecordValues,
} from '@xtea/model';
import {
  deferDetailListing,
  headerRule,
  headerTabsFixture,
  headerTabsManyFixture,
  readCounter,
} from '../../../tests/fixtures/header-tabs';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { LIST_READ_SCAN_LIMIT, listSnapshotRetention } from './application-list-read-snapshot';
import { HeaderInvocation } from './application-runtime';

function setup(change?: (model: ReturnType<typeof headerTabsFixture>) => void, prefix = 'XTabs') {
  const model = headerTabsFixture(prefix);
  change?.(model);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-tabs-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  store.writeApplicationRecord(id, model.projectEditId, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'parent title' },
  });
  const seed = (editIndex: number, values: RecordValues) =>
    store.writeApplicationRecord(id, model.editIds[editIndex]!, 'create', {
      definitionRevision: 1,
      values,
    });
  const start = (parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      model.headerId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: 2026, CODE: 'A', ...parameters },
      },
      'owner',
    );
  const reply = (
    state: ExecutionState,
    input: Omit<Partial<ExecutionReply>, 'query'> & { query?: ExecuteQuery },
  ) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
        query: input.query ? executeQuerySchema.parse(input.query) : undefined,
      },
      'owner',
    );
  const snapshot = () => store.applicationList(id, prefix + '_LIST', {}, 'owner').records;
  return { ...model, store, id, start, reply, seed, snapshot };
}
function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  if (state.pending?.dialog.kind !== 'header') throw new Error('Expected header');
  return state.pending.dialog;
}
/** Deferred-tab definition: an editable MEMO filter without InitialListing. */
const withDeferredMemo = (m: ReturnType<typeof headerTabsFixture>) =>
  deferDetailListing(m.details[2]!, m.details[2]!.table + '.MEMO', 'メモ');
const counters = (m: ReturnType<typeof headerTabsFixture>) => {
  m.details.forEach((detail, index) =>
    detail.scripts.push(readCounter('t' + index, 'T' + index + '_READS')),
  );
};

for (const operation of ['search', 'tab'] as const)
  for (const overwrite of [undefined, '00', '99'] as const)
    test(`RV-RTF-1111A-04 retained XF300 ${operation} cancel/overwrite=${overwrite ?? 'none'} closes once without re-wait`, async () => {
      const retained = listSnapshotRetention();
      const f = setup((m) => {
        const update = (title: string) =>
          `var op=instance.createTableOperator('Update','${m.headerTableId}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.addValue('TITLE','${title}');op.execute();`;
        m.header.scripts.push(headerRule(update('pending prefix'), 'AR', 'AR()'));
        if (overwrite)
          m.document.functions.find((fn) => fn.id === m.childId)!.scripts[0]!.text =
            `instance.returnMap.put('RETURN_CODE','${overwrite}');`;
        const target = m.details[operation === 'search' ? 0 : 1]!;
        if (operation === 'tab') target.attributes.InitialListing = 'T';
        target.scripts.push(
          headerRule(
            `
          var reads=(instance.getVariant('cancelReads')||0)+1;instance.setVariant('cancelReads',reads);
          if(reads===${operation === 'search' ? 2 : 1}) {
            ${update('cancel read')}
            instance.cancelWithMessage('');
            var immediate=instance.returnMap.get('RETURN_CODE');
            ${
              overwrite
                ? `var cancelledMap=instance.returnMap;instance.callFunction('${m.childId}');
              if(cancelledMap===instance.returnMap)throw Error('child did not replace return Map');
              instance.returnMap.put('MAP_REPLACED',true);`
                : ''
            }
            instance.returnMap.put('IMMEDIATE_CANCEL_CODE',immediate);
            instance.returnMap.put('READ_CONTINUED',true);
          }`,
            'BR',
          ),
        );
        m.root.scripts[0]!.text += "instance.returnMap.put('CALLER_RESUMED',1);";
      }, 'RetainedCancel');
      f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
      f.seed(1, { DAY: '2026-11-12', REF: 'A', TEXT: 'log row' });
      const observe = () => {
        const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
        try {
          return {
            row: db
              .prepare(
                'SELECT TITLE,UPDCOUNTER FROM ' +
                  quoteIdentifier(physicalTable(db, f.document.id, f.headerTableId)),
              )
              .get(),
            history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db
              .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
              .all(),
          };
        } finally {
          db.close();
        }
      };
      const before = observe();
      const closed = vi.spyOn(HeaderInvocation.prototype, 'close');
      const cancelled = vi.spyOn(HeaderInvocation.prototype, 'requestClose');
      try {
        const state = await f.store.startExecution(
          f.id,
          f.rootId,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        expect(dialog(state).tab).toBe('task');
        expect(state.commits).toBe(0);
        expect(closed).toHaveBeenCalledTimes(0);
        expect(observe()).toEqual(before); // startup write is still pending
        const input =
          operation === 'search'
            ? { action: 'headerQuery' as const, query: { search: 'task', refresh: randomUUID() } }
            : { action: 'headerTab' as const, source: 'log' };
        const done = await f.reply(state, input);
        // XF300.java:1184–1190 marks01/closing without interrupting the read;
        // :1170–1182 close commits only the final non99 Map, even after override.
        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(done.status, JSON.stringify(done)).toBe('completed');
        expect(done.pending).toBeUndefined();
        expect(done.result).toMatchObject({
          RETURN_CODE: overwrite ?? '01',
          IMMEDIATE_CANCEL_CODE: '01',
          READ_CONTINUED: true,
          CALLER_RESUMED: 1,
        });
        expect(done.result?.MAP_REPLACED).toBe(overwrite ? true : undefined);
        expect(done.commits).toBe(overwrite === '99' ? 0 : 1);
        expect(closed).toHaveBeenCalledTimes(1);
        const after = observe();
        if (overwrite === '99') expect(after).toEqual(before);
        else {
          expect(after.row).toEqual({ TITLE: 'cancel read', UPDCOUNTER: before.row!.UPDCOUNTER });
          expect(after.history).toHaveLength(before.history.length + 2);
          expect(after.history.slice(0, before.history.length)).toEqual(before.history);
          expect(after.versions).toEqual(
            before.versions.map((version) =>
              version.table_id === f.headerTableId
                ? { ...version, token: expect.any(String) }
                : version,
            ),
          );
          expect(
            after.versions.find((version) => version.table_id === f.headerTableId)!.token,
          ).not.toBe(
            before.versions.find((version) => version.table_id === f.headerTableId)!.token,
          );
        }
        expect(await f.reply(state, input)).toEqual(done); // exact retry cannot close/commit twice
        expect(f.store.executionState(f.id, done.id, 'owner')).toEqual(done);
        expect(closed).toHaveBeenCalledTimes(1);
        await f.store.closeExecutions();
        expect(closed).toHaveBeenCalledTimes(1);
        expect(listSnapshotRetention()).toEqual(retained);
        rmSync(join(f.store.root, f.id), { recursive: true }); // SQLite, snapshots and VM already retired
      } finally {
        await f.store.closeExecutions();
        closed.mockRestore();
        cancelled.mockRestore();
      }
    });

test('XF300 retains header field variant and dynamic global across tabs, searches and child return', async () => {
  const f = setup((m) => {
    m.header.attributes.HeaderFunction = m.childId;
    m.header.scripts.push(
      headerRule(`
      if(instance.getVariant('headerField')==='') {
        instance.setVariant('headerField',${m.headerTableId}_TITLE);
        instance.executeScript("var retainedHeaderGlobal=31");
      }
      if(instance.getVariant('headerField')!==instance.getFieldObjectByID('${m.headerTableId}','TITLE') || retainedHeaderGlobal!==31)
        throw Error('header VM lost');
    `),
    );
    m.details[0]!.scripts.push(
      headerRule(
        `
      if(instance.getVariant('headerField').value!=='parent title' || retainedHeaderGlobal!==31)
        throw Error('detail lost header field/global');
      var n=(instance.getVariant('detailReads')||0)+1;
      instance.setVariant('detailReads',n);
      instance.executeScript(n===1 ? "var tabTag='task'" : "tabTag='changed'");
      if(tabTag!=='task') throw Error('detail compiled script not reused');
      instance.returnMap.put('DETAIL_READS',n);
    `,
        'BR',
      ),
    );
    m.details[1]!.scripts.push(
      headerRule(
        `
      instance.executeScript("tabTag='log'");
      if(tabTag!=='log') throw Error('detail tab cache shared');
    `,
        'BR',
      ),
    );
  });
  f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
  let state = await f.start({ CHILD_CODE: '00' });
  expect(dialog(state).page?.records).toHaveLength(1);
  state = await f.reply(state, { action: 'headerQuery', query: { search: 'task' } });
  state = await f.reply(state, { action: 'headerTab', source: 'log' });
  state = await f.reply(state, { action: 'headerQuery', query: {} });
  state = await f.reply(state, { action: 'headerTab', source: 'task' });
  state = await f.reply(state, { action: 'headerButton', source: '0' });
  expect(dialog(state).message).toBe('child result');
  state = await f.reply(state, { action: 'headerQuery', query: {} });
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  expect(Number(done.result?.DETAIL_READS)).toBeGreaterThanOrEqual(3);
});

test('the initial listing reads only the first readable tab and defers editable-filter tabs', async () => {
  const f = setup((m) => {
    counters(m);
    m.details[1]!.attributes.InitialListing = 'T';
    withDeferredMemo(m);
  });
  let state = await f.start();
  expect(dialog(state).tab).toBe('task');
  expect(dialog(state).page).toBeDefined();
  // The auto-list tab lists on its first entry; the deferred tab stays empty.
  state = await f.reply(state, { action: 'headerTab', source: 'log' });
  expect(dialog(state).page).toBeDefined();
  state = await f.reply(state, { action: 'headerTab', source: 'memo' });
  expect(dialog(state).page).toBeUndefined();
  // The first tab never re-lists through a tab change, even with zero rows.
  state = await f.reply(state, { action: 'headerTab', source: 'task' });
  expect(dialog(state).page).toBeDefined();
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.T0_READS).toBe(1);
  expect(state.result?.T1_READS).toBe(1);
  expect(state.result?.T2_READS).toBeUndefined();
  expect(state.result?.T3_READS).toBeUndefined();
});

for (const disabledFirst of [false, true])
  test(`RV01 ${disabledFirst ? 'disabled first tab startup' : 'non-first tab entry'} retains empty partial reads across tab changes, continuation and read-all`, async () => {
    const before = listSnapshotRetention();
    const m = headerTabsManyFixture('SparseTabs', 3),
      target = m.details[1]!;
    for (const detail of m.details.filter((d) => d !== target))
      deferDetailListing(detail, detail.table + '.LABEL', 'Deferred');
    const table = m.document.tables.find((t) => t.id === target.table)!;
    table.fields.push({
      ...newField('SCORE', 'Score'),
      type: 'INTEGER',
      size: 4,
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    });
    target.attributes.InitialReadCount = '0';
    target.filters = [
      { source: table.id + '.SCORE', caption: 'Score', visible: true, options: 'GE,VALUE(1)' },
    ];
    target.scripts.push(
      headerRule(
        "instance.returnMap.put('QUERIES',Number(instance.returnMap.get('QUERIES')||0)+1);",
        'BR',
      ),
      {
        ...headerRule(
          "instance.returnMap.put('ROW_BR',Number(instance.returnMap.get('ROW_BR')||0)+1);",
          'BR',
        ),
        id: 'row-br',
        attributes: { ReadScope: 'ROW' },
      },
      {
        ...headerRule(
          `if(Number(instance.returnMap.get('ROW_BR'))!==Number(${table.id}_KEYB.value))throw Error('BR/AR order changed');instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+${table.id}_KEYB.value+',');${table.id}_SCORE.value=${table.id}_KEYB.value>1000&&${table.id}_KEYB.value%100===0?${table.id}_KEYB.value:0;`,
          'AR',
          'BR()',
        ),
        id: 'row-ar',
      },
    );
    m.header.scripts.push(
      headerRule(
        `var n=Number(instance.returnMap.get('SUMMARIES')||0)+1;instance.returnMap.put('SUMMARIES',n);instance.returnMap.put('TRACE',String(instance.returnMap.get('TRACE')||'')+'AS,');${m.headerTableId}_TITLE.value='summary '+n;`,
        'AR',
        'AS()',
      ),
    );
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-sparse-tabs-')));
    const id = store.create({ name: 'Sparse tab retention' }).id;
    store.saveApplication(id, 0, m.definition);
    store.applyApplication(id, 1, m.document.id);
    store.writeApplicationRecord(id, m.projectEditId, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
    });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      transaction(db, () => {
        const insert = db.prepare(
          'INSERT INTO ' +
            quoteIdentifier(physicalTable(db, m.document.id, table.id)) +
            ' (KEYA,KEYB,LABEL) VALUES (?,?,?)',
        );
        for (let n = 1; n <= 1203; n++) insert.run('A'.padEnd(8), n, 'row ' + n);
      });
    } finally {
      db.close();
    }
    const reply = (
      s: ExecutionState,
      input: Omit<Partial<ExecutionReply>, 'query'> & { query?: ExecuteQuery },
    ) =>
      store.replyExecution(
        id,
        s.id,
        {
          stepId: s.pending!.stepId,
          cancel: false,
          values: {},
          ...input,
          query: input.query ? executeQuerySchema.parse(input.query) : undefined,
        },
        'owner',
      );
    try {
      let s = await store.startExecution(
        id,
        m.headerId,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {
            TENANT: 2026,
            CODE: 'A',
            ...(disabledFirst ? { DISABLED_TAB_LIST: '0' } : {}),
          },
        },
        'owner',
      );
      if (!disabledFirst) s = await reply(s, { action: 'headerTab', source: target.id });
      const roundTrip = async () => {
        const prior = structuredClone(dialog(s)),
          held = listSnapshotRetention();
        s = await reply(s, { action: 'headerTab', source: m.details[2]!.id });
        s = await reply(s, { action: 'headerTab', source: target.id });
        expect(dialog(s).page).toEqual(prior.page);
        expect(dialog(s).query).toEqual(prior.query);
        expect(dialog(s).header.values).toEqual(prior.header.values);
        expect(listSnapshotRetention()).toEqual(held);
      };
      const firstRead = dialog(s).page!.readCount!;
      expect(firstRead).toBeGreaterThan(0);
      expect(firstRead).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
      expect(dialog(s).page).toMatchObject({ loadedCount: 0, records: [], hasMore: true });
      await roundTrip();
      s = await reply(s, {
        action: 'headerQuery',
        query: { ...dialog(s).query, more: true, offset: firstRead },
      });
      const nextRead = dialog(s).page!.readCount!;
      expect(nextRead - firstRead).toBeGreaterThan(0);
      expect(nextRead - firstRead).toBeLessThanOrEqual(LIST_READ_SCAN_LIMIT);
      expect(dialog(s).page).toMatchObject({ loadedCount: 0, records: [], hasMore: true });
      await roundTrip();
      s = await reply(s, { action: 'headerQuery', query: { ...dialog(s).query, readAll: true } });
      expect(dialog(s).page).toMatchObject({ readCount: 1203, loadedCount: 2, hasMore: false });
      expect(dialog(s).page!.records.map((r) => r.key.KEYB)).toEqual(['1100', '1200']);
      expect(dialog(s).header.values[m.headerTableId + '.TITLE']).toBe('summary 1');
      await roundTrip();
      const done = await reply(s, { cancel: true });
      expect(done.result).toMatchObject({ QUERIES: 1, ROW_BR: 1203, SUMMARIES: 1 });
      expect(String(done.result?.TRACE).split(',').filter(Boolean)).toEqual([
        ...Array.from({ length: 1203 }, (_, i) => String(i + 1)),
        'AS',
      ]);
      expect(listSnapshotRetention()).toEqual(before);
    } finally {
      await store.closeExecutions();
      rmSync(store.root, { recursive: true, force: true });
    }
  });

test('a zero-row InitialListing tab lists again on every entry while listed rows keep a tab stable', async () => {
  const empty = setup((m) => {
    counters(m);
    m.details[1]!.attributes.InitialListing = 'T';
  });
  let state = await empty.start();
  state = await empty.reply(state, { action: 'headerTab', source: 'log' });
  state = await empty.reply(state, { action: 'headerTab', source: 'task' });
  state = await empty.reply(state, { action: 'headerTab', source: 'log' });
  const done = await empty.reply(state, { cancel: true });
  expect(done.result?.T1_READS).toBe(2);

  const listed = setup((m) => {
    counters(m);
    m.details[1]!.attributes.InitialListing = 'T';
  });
  listed.seed(1, { DAY: '2026-09-20', REF: 'A', TEXT: 'log row' });
  state = await listed.start();
  state = await listed.reply(state, { action: 'headerTab', source: 'log' });
  state = await listed.reply(state, { action: 'headerTab', source: 'task' });
  state = await listed.reply(state, { action: 'headerTab', source: 'log' });
  expect(dialog(state).page?.records).toHaveLength(1);
  const done2 = await listed.reply(state, { cancel: true });
  expect(done2.result?.T1_READS).toBe(1);
  expect(done2.result?.T0_READS).toBe(1);
});

test.each([
  { label: 'HEADER-20', source: '0', code: '20' },
  { label: 'CALL-10', source: '2', code: '10' },
] as const)(
  '$label relists every readable tab and clears deferred tabs',
  async ({ source, code }) => {
    const f = setup((m) => {
      counters(m);
      m.header.attributes.HeaderFunction = m.childId;
      withDeferredMemo(m);
    });
    f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
    f.seed(2, { TENANT: '2026', CODE: 'A', LINE: '1', MEMO: 'memo row' });
    let state = await f.start({ CHILD_CODE: code });
    // The deferred tab is listed explicitly so it has rows to lose.
    state = await f.reply(state, { action: 'headerTab', source: 'memo' });
    state = await f.reply(state, { action: 'headerQuery', query: { search: 'memo' } });
    expect(dialog(state).page?.records).toHaveLength(1);
    state = await f.reply(state, { action: 'headerTab', source: 'task' });
    state = await f.reply(state, { action: 'headerButton', source });
    expect(dialog(state).message).toBe('child result');
    state = await f.reply(state, { action: 'headerTab', source: 'memo' });
    expect(dialog(state).page).toBeUndefined();
    expect(dialog(state).query.search).toBe('memo');
    state = await f.reply(state, { action: 'headerTab', source: 'task' });
    expect(dialog(state).page?.records[0]?.values[f.details[0]!.table + '.LABEL']).toBe('task row');
    const done = await f.reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe(code);
    // Every readable tab (task again, log and plan for the first time) re-listed in the loop;
    // the deferred memo kept its explicit listing count and lost its rows instead.
    expect(done.result?.T0_READS).toBe(2);
    expect(done.result?.T1_READS).toBe(1);
    expect(done.result?.T2_READS).toBe(1);
    expect(done.result?.T3_READS).toBe(1);
  },
);

test('codes other than the original re-read set leave rows, counters and pages untouched', async () => {
  for (const action of ['0', '1', '2'] as const) {
    const f = setup((m) => {
      counters(m);
      m.header.attributes.HeaderFunction = m.childId;
      withDeferredMemo(m);
    });
    f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
    let state = await f.start({ CHILD_CODE: '00' });
    state = await f.reply(state, { action: 'headerButton', source: action });
    const current = dialog(state);
    expect(current.tab).toBe('task');
    expect(current.page?.records).toHaveLength(1);
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.T0_READS).toBe(1);
    expect(state.result?.T1_READS).toBeUndefined();
    expect(state.result?.T3_READS).toBeUndefined();
  }
});

test('ADD-10 refreshes only the selected tab and clears it when deferred', async () => {
  const f = setup((m) => {
    counters(m);
    withDeferredMemo(m);
  });
  f.seed(2, { TENANT: '2026', CODE: 'A', LINE: '1', MEMO: 'memo row' });
  let state = await f.start({ CHILD_CODE: '10' });
  state = await f.reply(state, { action: 'headerTab', source: 'memo' });
  state = await f.reply(state, { action: 'headerQuery', query: {} });
  expect(dialog(state).page?.records).toHaveLength(1);
  // ADD from the deferred tab clears it instead of re-listing, like the original.
  state = await f.reply(state, { action: 'headerButton', source: '1' });
  state = await f.reply(state, { action: 'headerTab', source: 'task' });
  state = await f.reply(state, { action: 'headerTab', source: 'memo' });
  expect(dialog(state).page).toBeUndefined();
  const done = await f.reply(state, { cancel: true });
  expect(done.result?.RETURN_CODE).toBe('10');
  expect(done.result?.T2_READS).toBe(1);
  expect(done.result?.T0_READS).toBe(1);

  const readable = setup((m) => {
    counters(m);
    withDeferredMemo(m);
  });
  readable.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
  state = await readable.start({ CHILD_CODE: '10' });
  state = await readable.reply(state, { action: 'headerButton', source: '1' });
  expect(dialog(state).page?.records).toHaveLength(1);
  const done2 = await readable.reply(state, { cancel: true });
  expect(done2.result?.T0_READS).toBe(2);
  expect(done2.result?.T2_READS).toBeUndefined();
});

test('a disabled first tab gives an empty InitialListing tab both native startup change notifications', async () => {
  const f = setup((m) => {
    counters(m);
    m.details[1]!.attributes.InitialListing = 'T';
  });
  const state = await f.start({ DISABLED_TAB_LIST: '0' });
  expect(dialog(state).tab).toBe('log');
  expect(dialog(state).page?.records).toEqual([]);
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.T0_READS).toBeUndefined();
  expect(done.result?.T1_READS).toBe(2);
});

test.each(['10', '20', '30'] as const)(
  'a row call re-lists only the selected tab, even a deferred one (%s)',
  async (code) => {
    const f = setup((m) => {
      counters(m);
      m.header.scripts.push(readCounter('hreads', 'H_READS'));
      withDeferredMemo(m);
    });
    f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
    f.seed(2, { TENANT: '2026', CODE: 'A', LINE: '1', MEMO: 'memo row' });
    let state = await f.start({ CHILD_CODE: code });
    state = await f.reply(state, { action: 'headerTab', source: 'memo' });
    state = await f.reply(state, { action: 'headerQuery', query: {} });
    const row = dialog(state).page!.records[0]!;
    expect(row.values[f.details[2]!.table + '.MEMO']).toBe('memo row');
    state = await f.reply(state, {
      action: 'headerRow',
      selection: { key: row.key, revision: row.revision },
    });
    const current = dialog(state);
    expect(current.tab).toBe('memo');
    expect(current.page?.records[0]?.values[f.details[2]!.table + '.MEMO']).toBe('memo row');
    state = await f.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    // The header was re-read and only the selected tab re-listed, deferred or not.
    expect(state.result?.H_READS).toBe(2);
    expect(state.result?.T2_READS).toBe(2);
    expect(state.result?.T0_READS).toBe(1);
  },
);

test.each(['10', '20', '30'] as const)(
  'a row-child %s internally re-lists its newly disabled tab while external access stays rejected',
  async (code) => {
    const f = setup((m) => {
      counters(m);
      const child = m.document.functions.find((fn) => fn.id === m.childId)!;
      child.scripts = [
        headerRule(
          `
        instance.returnMap.put('RETURN_TO','${m.headerId}');
        instance.returnMap.put('RETURN_MESSAGE','row child result');
        instance.returnMap.put('RETURN_CODE',instance.parmMap.get('CHILD_CODE'));
      `,
          'execute',
        ),
      ];
      m.header.scripts.push(
        headerRule(`
        var n=(instance.getVariant('headerReads')||0)+1;instance.setVariant('headerReads',n);
        instance.returnMap.put('H_READS',n);
        if(n>=2){
          var op=instance.createTableOperator('UPDATE','${m.headerTableId}');
          op.addValue('TITLE','row-reread');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
          instance.parmMap.put('DISABLED_TAB_LIST','0');
        }
      `),
      );
    });
    f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
    f.seed(3, { KEYA: 'A', KEYB: '1', LABEL: 'plan row' });
    let state = await f.start({ CHILD_CODE: code });
    state = await f.reply(state, { action: 'headerTab', source: 'plan' });
    state = await f.reply(state, { action: 'headerQuery', query: {} });
    expect(dialog(state).page?.records).toHaveLength(1);
    state = await f.reply(state, { action: 'headerTab', source: 'task' });
    const row = dialog(state).page!.records[0]!;
    state = await f.reply(state, {
      action: 'headerRow',
      selection: { key: row.key, revision: row.revision },
    });
    const current = dialog(state);
    expect(current.message).toBe('row child result');
    expect(current.tabs.find((tab) => tab.id === 'task')?.enabled).toBe(false);
    expect(current.page?.records[0]?.values[f.details[0]!.table + '.LABEL']).toBe('task row');
    // Internal native-required listing bypasses tab permission, but browser/API operations do not.
    expect(() => f.reply(state, { action: 'headerQuery', query: {} })).toThrow('選択できません');
    state = await f.reply(state, { action: 'headerTab', source: 'plan' });
    expect(dialog(state).page?.records[0]?.values[f.details[3]!.table + '.LABEL']).toBe('plan row');
    const done = await f.reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(done.commits).toBe(1);
    expect(done.result).toMatchObject({
      RETURN_CODE: code,
      RETURN_MESSAGE: 'row child result',
      H_READS: 2,
      T0_READS: 2,
      T3_READS: 1,
    });
    expect(done.result).not.toHaveProperty('RETURN_TO');
    expect(f.snapshot()[0]!.values[f.headerTableId + '.TITLE']).toBe('row-reread');
  },
);

test('a real row-relist rule failure still fails the parent and rolls back reread writes', async () => {
  const f = setup((m) => {
    m.header.scripts.push(
      headerRule(`
      var n=(instance.getVariant('headerReads')||0)+1;instance.setVariant('headerReads',n);
      if(n>=2){
        var op=instance.createTableOperator('UPDATE','${m.headerTableId}');
        op.addValue('TITLE','must-roll-back');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      }
    `),
    );
    m.details[0]!.scripts.push(
      headerRule(
        "var n=(instance.getVariant('taskReads')||0)+1;instance.setVariant('taskReads',n);if(n>=2)throw new Error('row relist failed');",
        'BR',
      ),
    );
  });
  f.seed(0, { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'task row' });
  const before = f.snapshot();
  let state = await f.start({ CHILD_CODE: '10' });
  const row = dialog(state).page!.records[0]!;
  state = await f.reply(state, {
    action: 'headerRow',
    selection: { key: row.key, revision: row.revision },
  });
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('row relist failed');
  expect(f.snapshot()).toEqual(before);
});

test('a non-selected tab read suspends for input during a child-return relist, keeps one transaction and resumes exactly once', async () => {
  const f = setup((m) => {
    counters(m);
    m.header.attributes.HeaderFunction = m.childId;
    m.details[1]!.scripts.push(
      headerRule(
        `
      var n=(instance.getVariant('logreads')||0)+1;instance.setVariant('logreads',n);instance.returnMap.put('T1_READS',n);
      var input=session.getInputDialog();var field=input.addField('確認','KANJI');input.request('LOG READ ' + n);
      var op=instance.createTableOperator('SELECT','${m.headerTableId}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
      if(!op.next()) throw new Error('header row lost');
      instance.returnMap.put('LOG_SEES',op.getValueOf('TITLE'));
    `,
        'BR',
      ),
    );
    // The header re-read writes through the shared connection before the loop lists tabs.
    m.header.scripts.push(
      headerRule(`
      var op=instance.createTableOperator('UPDATE','${m.headerTableId}');
      op.addValue('TITLE','same-transaction');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
    `),
    );
    withDeferredMemo(m);
  });
  f.seed(1, { DAY: '2026-09-20', REF: 'A', TEXT: 'log row' });
  let state = await f.start({ CHILD_CODE: '20' });
  state = await f.reply(state, { action: 'headerButton', source: '0' });
  expect(state.pending?.dialog.title).toBe('LOG READ 1');
  state = await f.reply(state, { values: {} });
  expect(state.pending?.dialog.kind).toBe('header');
  expect(dialog(state).tab).toBe('task');
  // The relisted tab keeps its rows; switching back does not run its read again.
  state = await f.reply(state, { action: 'headerTab', source: 'log' });
  expect(dialog(state).page?.records[0]?.values[f.details[1]!.table + '.TEXT']).toBe('log row');
  state = await f.reply(state, { action: 'headerTab', source: 'task' });
  const done = await f.reply(state, { cancel: true });
  expect(done.status, done.error).toBe('completed');
  expect(done.result?.T1_READS).toBe(1);
  expect(done.result?.LOG_SEES).toBe('same-transaction');
  expect(done.result?.T0_READS).toBe(2);
  expect(done.result?.T2_READS).toBeUndefined();
});

test('a child call from a non-selected tab read resumes the relist loop exactly once', async () => {
  const f = setup((m) => {
    counters(m);
    m.header.attributes.HeaderFunction = m.childId;
    m.details[1]!.scripts.push(
      headerRule(
        `
      instance.callFunction('${m.childId}');
      var n=(instance.getVariant('logreads')||0)+1;instance.setVariant('logreads',n);instance.returnMap.put('T1_READS',n);
    `,
        'BR',
      ),
    );
    withDeferredMemo(m);
  });
  f.seed(1, { DAY: '2026-09-20', REF: 'A', TEXT: 'log row' });
  let state = await f.start({ CHILD_CODE: '20' });
  state = await f.reply(state, { action: 'headerButton', source: '0' });
  expect(state.pending?.dialog.kind).toBe('header');
  state = await f.reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.T1_READS).toBe(1);
  // The original callFunction replaces the script return map. The latest VM map is authoritative:
  // counters written before the inner call stay gone while the relist loop continues afterward.
  expect(state.result?.T0_READS).toBeUndefined();
  expect(state.result?.T3_READS).toBe(1);
  expect(state.result?.RETURN_CODE).toBe('20');
  expect(state.result?.RETURN_MESSAGE).toBe('child result');
  expect(state.result).not.toHaveProperty('RETURN_TO');
});

test.each([
  {
    mutation: 'remove',
    script:
      "instance.returnMap.remove('DELETE_ME');instance.returnMap.put('AFTER_MUTATION','remove');",
  },
  {
    mutation: 'clear',
    script: "instance.returnMap.clear();instance.returnMap.put('AFTER_MUTATION','clear');",
  },
] as const)(
  'HEADER-20 keeps returnMap $mutation deletions authoritative',
  async ({ mutation, script }) => {
    const f = setup((m) => {
      counters(m);
      m.header.attributes.HeaderFunction = m.childId;
      m.header.scripts.push(
        headerRule(`
      var n=(instance.getVariant('headerReads')||0)+1;instance.setVariant('headerReads',n);
      if(n===1){instance.returnMap.put('DELETE_ME','old');instance.returnMap.put('KEEP_ME','kept');}
      else {${script}}
    `),
      );
    });
    let state = await f.start({ CHILD_CODE: '20', RETURN_TO: f.headerId });
    state = await f.reply(state, { action: 'headerButton', source: '0' });
    expect(dialog(state).message).toBe('child result');
    const done = await f.reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.DELETE_ME).toBeUndefined();
    expect(done.result?.KEEP_ME).toBe(mutation === 'remove' ? 'kept' : undefined);
    expect(done.result?.AFTER_MUTATION).toBe(mutation);
    expect(done.result?.RETURN_CODE).toBe('20');
    expect(done.result?.RETURN_MESSAGE).toBeUndefined();
    expect(done.result).not.toHaveProperty('RETURN_TO');
  },
);

test('a failing non-selected tab read fails the frame and rolls back the re-read writes', async () => {
  const before = setup((m) => {
    m.header.attributes.HeaderFunction = m.childId;
    m.details[1]!.scripts.push(headerRule("throw new Error('log read failed');", 'BR'));
    withDeferredMemo(m);
    m.header.scripts.push(
      headerRule(`
      var op=instance.createTableOperator('UPDATE','${m.headerTableId}');
      op.addValue('TITLE','pending');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.execute();
    `),
    );
  });
  const beforeRows = before.snapshot();
  let state = await before.start({ CHILD_CODE: '20' });
  state = await before.reply(state, { action: 'headerButton', source: '0' });
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('log read failed');
  expect(before.snapshot()).toEqual(beforeRows);
});

test('the 20-tab limit is explicit, tokens stay strict and the frame reaches the last tab', async () => {
  const many = headerTabsManyFixture('XManyT', 20);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-tabs-many-')));
  const id = store.create({ name: 'XManyT' }).id;
  store.saveApplication(id, 0, many.definition);
  store.applyApplication(id, 1, many.document.id);
  store.writeApplicationRecord(id, many.projectEditId, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'many tabs' },
  });
  for (const index of [0, 19]) {
    store.writeApplicationRecord(id, many.editIds[index]!, 'create', {
      definitionRevision: 1,
      values: { KEYA: 'A', KEYB: String(index + 1), LABEL: 'row ' + index },
    });
  }
  const start = (parameters: Record<string, unknown>) =>
    store.startExecution(
      id,
      many.headerId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: 2026, CODE: 'A', ...parameters },
      },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  let state = await start({ DISABLED_TAB_LIST: '19', CHILD_CODE: '20' });
  expect(dialog(state).tab).toBe('d0');
  expect(dialog(state).page?.records[0]?.values[many.details[0]!.table + '.LABEL']).toBe('row 0');
  expect(() => reply(state, { action: 'headerTab', source: 'd19' })).toThrow('選択できません');
  // HEADER-20 re-reads the header, re-enables every tab (the token was consumed) and
  // re-lists all readable tabs including the previously disabled 20th.
  state = await reply(state, { action: 'headerButton', source: many.buttonSource.header });
  state = await reply(state, { action: 'headerTab', source: 'd19' });
  expect(dialog(state).page?.records[0]?.values[many.details[19]!.table + '.LABEL']).toBe('row 19');
  state = await reply(state, { cancel: true });
  expect(state.status, state.error).toBe('completed');

  const malformed = await start({ DISABLED_TAB_LIST: ' 19' });
  expect(malformed.status).toBe('completed');
  expect(malformed.result?.RETURN_CODE).toBe('99');
  expect(malformed.logs.join('\n')).toContain('DISABLED_TAB_LIST');
  // A 21st detail is rejected at definition time; the original driver failed at runtime with
  // IndexOutOfBoundsException instead of truncating (see driver-header-tabs-reference.md).
  const oversized = headerTabsManyFixture('XMany21', 21);
  const store21 = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-header-tabs-over-')));
  const id21 = store21.create({ name: 'XMany21' }).id;
  expect(() => store21.saveApplication(id21, 0, oversized.definition)).toThrow();
});

test('InitialReadCount accepts an empty native block without a continuation dialog', async () => {
  const f = setup((m) => {
    m.details[0]!.attributes.InitialReadCount = '10';
  });
  const state = await f.start();
  expect(state.pending?.dialog.kind).toBe('header');
});
