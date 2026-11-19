import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  batchGroups,
  batchConfiguration,
  batchColumnEditable,
  newField,
  newTable,
  scriptIdentifiers,
  type AppRecord,
  type BatchDialog,
  type ExecutionState,
  type ModelScript,
  type RecordValues,
} from '@xtea/model';
import {
  addBatchChoices,
  batchGroupingFixture,
  withIndependentBatchList,
  withSharedBatchCategory,
  withSimultaneousBatchBindings,
} from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';
import { openDatabase, endTransaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { bindSession, newRuntimeSession, runtimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
import { BatchGrouping } from './application-batch-grouping';
import { ScriptExecution } from './application-execution';
import { runtimePreparation } from './application-preparation';
import { executeTableOperator } from './application-table-operator';
import { applicationBatchRows, applicationList } from './application-runtime';

const script = (event: string, phase: string, text: string): ModelScript => ({
  id: event + phase,
  name: '',
  event,
  phase,
  text,
  attributes: {},
});
const log = (event: string) =>
  `instance.returnMap.put('EVENTS',(instance.returnMap.get('EVENTS')||'')+'${event},');`;
async function setup(
  prefix = 'Groups',
  configure?: (f: ReturnType<typeof batchGroupingFixture>) => void,
) {
  const f = batchGroupingFixture(prefix);
  f.header.scripts = [
    script(
      'BC',
      'BR()',
      log('BC/BR') + `instance.setVariant('batchField',${f.header.id}_COMMENT);`,
    ),
    script('BC', 'BR(batchCategory)', log('BC/refBR')),
    script('BC', 'AR(batchCategory)', log('BC/refAR')),
    script(
      'BC',
      'AR()',
      log('BC/AR') +
        `if(${f.header.id}_COMMENT.value==='') ${f.header.id}_COMMENT.value='initialized';`,
    ),
    script(
      'AC',
      '',
      log('AC') +
        `if(typeof ${f.header.id}_ID.value!=='number') throw Error('not a typed batch key'); if(instance.getVariant('batchField')!==${f.header.id}_COMMENT) throw Error('batch field identity');`,
    ),
  ];
  f.table.scripts = [script('AU', '', log('AU'))];
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-grouping-')));
  const id = store.create({ name: 'Grouping' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const state = await store.startExecution(
    id,
    f.seed.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('completed');
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const rules = new RuleExecution(db, f.document, f.batch.id);
  await rules.enableAsync(async (request) => {
    throw new Error('Unexpected control ' + request.action);
  });
  const grouping = new BatchGrouping(db, f.document, f.batch);
  const rows = applicationList(db, f.batch.id, { offset: 0 }).records;
  const headers = () =>
    db
      .prepare(
        'SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)) + ' ORDER BY ID',
      )
      .all();
  const details = () =>
    db
      .prepare(
        'SELECT ID,BATCH_ID FROM ' +
          quote(physicalTable(db, f.document.id, f.table.id)) +
          ' ORDER BY ID',
      )
      .all();
  const update = async (row: AppRecord) => {
    const result = executeTableOperator(
      db,
      f.document,
      {
        operation: 'Update',
        table: f.table.id,
        order: '',
        fields: '',
        distinct: false,
        keys: Object.entries(row.key).map(([field, value], index) => ({
          field,
          value,
          prefix: index ? 'AND' : '',
          postfix: '',
        })),
        values: { BATCH_ID: row.values[f.table.id + '.BATCH_ID'] ?? null },
      },
      f.batch.id,
    );
    expect(result).toBe(1);
    const local = Object.fromEntries(
      f.table.fields.map((field) => [field.id, row.values[f.table.id + '.' + field.id] ?? null]),
    );
    await rules.evaluateAsync(
      f.table,
      { ...f.batch, scripts: [] },
      local,
      'AU',
      '',
      undefined,
      row.values,
    );
  };
  const close = () => {
    if (db.isTransaction) endTransaction(db, false);
    rules.close();
    db.close();
  };
  return { ...f, id, store, db, rules, grouping, rows, headers, details, update, close };
}

test('batch and detail sub-DB targets refuse CHECK and UPDATE before rule or data effects', async () => {
  for (const target of ['batch', 'detail'] as const) {
    const f = await setup('BatchGuard' + target);
    try {
      f.db.exec('BEGIN IMMEDIATE');
      await f.grouping.initialize(f.rows, f.rules);
      f.rules.mergeReturnMap({ RETURN_CODE: '00', EVENTS: '' });
      const before = {
        headers: f.headers(),
        details: f.details(),
        history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      };
      const table = target === 'batch' ? f.header : f.table;
      table.attributes.DB = 'RemoteGroup';
      const error = new RegExp('RemoteGroup.*' + table.id);
      await expect(f.grouping.check(f.rules, f.rows)).rejects.toThrow(error);
      let invoked = false;
      await expect(
        f.grouping.update(
          f.rules,
          f.rows,
          async () => {
            invoked = true;
          },
          async () => {
            invoked = true;
            return { returnMap: {} };
          },
        ),
      ).rejects.toThrow(error);
      expect(invoked).toBe(false);
      expect(f.rules.returnMap().EVENTS).toBe('');
      expect({
        headers: f.headers(),
        details: f.details(),
        history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
      }).toEqual(before);
      delete table.attributes.DB;
      await f.grouping.check(f.rules, f.rows);
    } finally {
      f.close();
    }
  }
});

test('batch initialization refuses either remote write target before BC reference rules', async () => {
  for (const target of ['batch', 'detail'] as const) {
    const f = await setup('InitializeGuard' + target);
    try {
      const before = {
        headers: f.headers(),
        details: f.details(),
        history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      };
      f.header.scripts.push(script('BC', 'BR()', "throw Error('BC MUST NOT RUN');"));
      const table = target === 'batch' ? f.header : f.table;
      table.attributes.DB = 'RemoteGroup';
      await expect(f.grouping.initialize(f.rows, f.rules)).rejects.toThrow(
        new RegExp('RemoteGroup.*' + table.id),
      );
      expect({
        headers: f.headers(),
        details: f.details(),
        history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      }).toEqual(before);
      delete table.attributes.DB;
    } finally {
      f.close();
    }
  }
});

test('batch initialization resolves remote batch-reference targets before BC rules', async () => {
  const f = await setup('UnboundBatchReference');
  try {
    const before = {
      headers: f.headers(),
      details: f.details(),
      history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    };
    f.header.scripts.push(
      script('BC', 'BR()', "batchCategory_NAME.getValue();throw Error('BC MUST NOT RUN');"),
    );
    f.groups.attributes.DB = 'MissingReference';
    await expect(f.grouping.initialize(f.rows, f.rules)).rejects.toThrow(/MissingReference/);
    expect({
      headers: f.headers(),
      details: f.details(),
      history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    }).toEqual(before);
    delete f.groups.attributes.DB;
  } finally {
    f.close();
  }
});

test('RV-R14-12 detail KeyFields do not constrain a separate batch non-key PROMPT_LIST or change detail keys', async () => {
  const f = await setup('IndependentKeys', withIndependentBatchList);
  const alt = f.header.id + '.ALT';
  const source = 'batchChoice.NAME';
  const snapshot = () => ({
    batches: f.db
      .prepare('SELECT * FROM ' + quote(physicalTable(f.db, f.document.id, f.header.id)))
      .all(),
    details: f.db
      .prepare('SELECT * FROM ' + quote(physicalTable(f.db, f.document.id, f.table.id)))
      .all(),
    history: f.db.prepare('SELECT * FROM xtea_app_history ORDER BY id').all(),
    versions: f.db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    numbers: f.db
      .prepare('SELECT * FROM ' + quote(physicalTable(f.db, f.document.id, f.numbers.id)))
      .all(),
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    const rows = f.rows.filter((row) => row.values[f.table.id + '.GROUP'] === '1');
    await f.grouping.initialize(rows, f.rules);
    expect(f.grouping.input(f.rules)!.editable[alt]).toBe(true);
    expect(f.grouping.values[alt]).toBe('A');
    const before = snapshot();
    const detailDrafts = structuredClone(rows);
    const choices = f.grouping.input(f.rules)!.lists![source]!;
    expect(choices.map((choice) => [choice.label, choice.key[alt]])).toEqual([
      ['', 'A'],
      ['Option A', 'A'],
      ['Option B', 'B'],
    ]);
    const draft = { ...f.grouping.values };
    await expect(
      f.grouping.applyList(source, {
        label: 'Option B',
        key: { [alt]: 'B', [f.header.id + '.BID']: '999' },
      }),
    ).rejects.toThrow('候補');
    expect(f.grouping.values).toEqual(draft);
    await f.grouping.applyList(
      source,
      choices.find((choice) => choice.label === 'Option B')!,
    );
    expect(f.grouping.values).toMatchObject({ [alt]: 'B', [source]: 'Option B' });
    expect(f.grouping.values[f.header.id + '.BID']).toBe(draft[f.header.id + '.BID']);
    expect(rows).toEqual(detailDrafts);
    expect(snapshot()).toEqual(before);
    expect(f.batch.attributes.KeyFields).toBe('ALT');
    await f.grouping.check(f.rules, rows);
    expect(snapshot()).toEqual(before); // Selection and CHECK allocate/write nothing.
    f.grouping.followUp = false;
    await f.grouping.update(f.rules, rows, f.update, async () => {
      throw new Error('Unselected follow-up');
    });
    const after = snapshot();
    expect(after.batches).toHaveLength(1);
    expect(after.batches[0]).toMatchObject({ BID: 100, ALT: 'B' });
    expect(after.details.map((row) => row.ALT)).toEqual(before.details.map((row) => row.ALT));
    expect(f.details().map((row) => row.BATCH_ID)).toEqual([100, 100, null]);
    expect(after.history).toHaveLength(before.history.length + 4); // Number allocation + batch + 2 details.
    expect(f.batch.attributes.KeyFields).toBe('ALT');
    endTransaction(f.db, true);
    expect(snapshot()).toEqual(after);
  } finally {
    f.close();
  }
});

test('RV-R14-12 batch PROMPT_LIST still constrains its own hidden physical primary key', async () => {
  const f = await setup('HiddenBatchKey', (f) => {
    withIndependentBatchList(f);
    f.batch.attributes.KeyFields = 'ID';
    f.header.keys[0]!.fields = ['ALT'];
    const item = f.batch.batchFields!.find((field) => field.source === f.header.id + '.ALT')!;
    item.visible = false;
    item.options = 'HIDDEN';
  });
  try {
    await f.grouping.initialize(f.rows.slice(0, 1), f.rules);
    const choices = f.grouping.input(f.rules)!.lists!['batchChoice.NAME']!;
    expect(choices.map((choice) => choice.label)).toEqual(['', 'Option A']);
    const before = { ...f.grouping.values };
    await expect(
      f.grouping.applyList('batchChoice.NAME', {
        label: 'Option B',
        key: { [f.header.id + '.ALT']: 'B' },
      }),
    ).rejects.toThrow('候補');
    expect(f.grouping.values).toEqual(before);
  } finally {
    f.close();
  }
});

for (const prefix of ['Groups', 'Unrelated'])
  test(
    prefix +
      ': multiple/equal/composite groups insert once, preserve typed generated links, AU-before-AC and one follow-up/key',
    async () => {
      const f = await setup(prefix);
      try {
        f.db.exec('BEGIN IMMEDIATE');
        await f.grouping.initialize(f.rows, f.rules);
        expect(f.grouping.values[f.header.id + '.TENANT']).toBe('2026');
        expect(f.grouping.values[f.header.id + '.GROUP']).toBeNull();
        expect(f.grouping.values[f.header.id + '.COMMENT']).toBe('initialized');
        const button = f.batch.columns.find((field) => field.source === f.table.id + '.BATCH_ID')!;
        expect(batchColumnEditable(f.document, f.table, f.batch, button)).toBe(false);
        await f.grouping.check(f.rules, f.rows);
        expect(f.headers()).toHaveLength(0);
        expect(
          f.db
            .prepare(
              'SELECT NRCURRENT FROM ' + quote(physicalTable(f.db, f.document.id, f.numbers.id)),
            )
            .get()!.NRCURRENT,
        ).toBe(100);
        f.rules.mergeReturnMap({ RETURN_CODE: '00', EVENTS: '' });
        const calls: unknown[] = [];
        await f.grouping.update(f.rules, f.rows, f.update, async (id, parameters) => {
          expect(id).toBe(f.follow.id);
          calls.push(parameters);
          expect(f.headers()).toHaveLength(2);
          expect(f.details().every((row) => row.BATCH_ID !== null)).toBe(true);
          return { returnMap: { RETURN_CODE: '21' } };
        });
        expect(calls).toEqual([{ ID: '100' }, { ID: '101' }]);
        expect(f.headers().map((row) => [row.ID, row.TENANT, row.GROUP, row.COMMENT])).toEqual([
          [100, '2026', '1   ', 'initialized'],
          [101, '2026', '2   ', 'initialized'],
        ]);
        expect(f.details().map((row) => row.BATCH_ID)).toEqual([100, 100, 101]);
        expect(f.rules.returnMap().EVENTS).toBe('AU,AU,AU,AC,AC,');
        expect(f.grouping.generated.map((record) => record.key)).toEqual([
          { ID: '100' },
          { ID: '101' },
        ]);
        endTransaction(f.db, true);
      } finally {
        f.close();
      }
    },
  );

test('RV-02: batch Order 100 precedes 20 and activates a hidden prior-alias composite dependency', async () => {
  const f = await setup('LexicalReferences', (f) => {
    const first = {
      ...f.header.references[0]!,
      id: 'hidden',
      alias: 'hidden',
      displayFields: [],
      attributes: { Order: '100', Optional: 'T' },
    };
    const second = {
      ...first,
      id: 'shown',
      alias: 'shown',
      fields: ['hidden.TENANT', 'hidden.CODE'],
      displayFields: ['NAME'],
      attributes: { Order: '20', Optional: 'T' },
    };
    f.header.references = [first, second];
    f.batch.batchFields!.push({
      source: 'shown.NAME',
      caption: 'Shown',
      options: '',
      visible: true,
    });
    f.header.scripts = [
      script('BC', 'BR()', `${f.header.id}_COMMENT.value='initialized';`),
      script('BC', 'BR(hidden)', log('hiddenBR')),
      script('BC', 'AR(hidden)', log('hiddenAR')),
      script('BC', 'BR(shown)', log('shownBR')),
      script(
        'BC',
        'AR(shown)',
        log('shownAR') +
          `instance.returnMap.put('NAMES',(instance.returnMap.get('NAMES')||'')+shown_NAME.value+',');`,
      ),
    ];
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    for (const [code, name] of [
      ['1', 'Alpha'],
      ['2', 'Beta'],
    ]) {
      const selected = f.rows.filter(
        (row) => row.values[f.table.id + '.GROUP']?.trimEnd() === code,
      );
      f.rules.mergeReturnMap({ RETURN_CODE: '00', EVENTS: '', NAMES: '' });
      await f.grouping.initialize(selected, f.rules);
      expect(f.rules.returnMap().EVENTS).toBe('hiddenBR,hiddenAR,shownBR,shownAR,');
      expect(f.rules.returnMap().NAMES).toBe(name + ',');
      f.rules.mergeReturnMap({ RETURN_CODE: '00', EVENTS: '', NAMES: '' });
      await f.grouping.check(f.rules, selected);
      expect(f.rules.returnMap().EVENTS).toBe('hiddenBR,hiddenAR,shownBR,shownAR,');
      expect(f.rules.returnMap().NAMES).toBe(name + ',');
    }
    expect(f.headers()).toHaveLength(0);
    expect(f.details().every((row) => row.BATCH_ID === null)).toBe(true);
  } finally {
    f.close();
  }
});

test('lexical source order, composite breaks and empty grouping (one group) are stable and do not mutate rows', () => {
  const rows = [
    { values: { a: '2', b: 'A', id: 'x' } },
    { values: { a: '10', b: 'B', id: 'y' } },
    { values: { a: '2', b: 'A', id: 'z' } },
    { values: { a: '2', b: 'B', id: 'w' } },
  ];
  expect(batchGroups(rows, ['a', 'b']).map((group) => group.map((row) => row.values.id))).toEqual([
    ['y'],
    ['x', 'z'],
    ['w'],
  ]);
  expect(rows.map((row) => row.values.id)).toEqual(['x', 'y', 'z', 'w']);
  expect(batchGroups(rows, [])).toEqual([rows]);
  expect(batchGroups([], [])).toEqual([]);
});

for (const failure of ['detail', 'AC', 'followThrow'])
  test(
    failure + ': failure rolls back uncommitted inserts, detail/version/audit changes together',
    async () => {
      const f = await setup('Rollback' + failure, (f) => {
        if (failure === 'AC') f.header.scripts.push(script('AC', '', 'throw Error("AC failed");'));
      });
      try {
        const beforeAudit = Number(
          f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n,
        );
        const beforeVersions = f.db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY table_id,record_key')
          .all();
        f.db.exec('BEGIN IMMEDIATE');
        await f.grouping.initialize(f.rows, f.rules);
        await f.grouping.check(f.rules, f.rows);
        let n = 0;
        await expect(
          f.grouping.update(
            f.rules,
            f.rows,
            async (row) => {
              await f.update(row);
              if (failure === 'detail' && ++n === 2) throw Error('conflict');
            },
            async () => {
              if (failure === 'followThrow') throw Error('child failed');
              return {
                returnMap: {
                  RETURN_CODE: '00',
                  RETURN_MESSAGE: 'child error',
                },
              };
            },
          ),
        ).rejects.toThrow(
          failure === 'detail' ? 'conflict' : failure === 'AC' ? 'AC failed' : 'child failed',
        );
        endTransaction(f.db, false);
        expect(f.headers()).toHaveLength(0);
        expect(f.details().every((row) => row.BATCH_ID === null)).toBe(true);
        // AUTO_NUMBER is an independently journalled reservation by the shared numbering
        // contract; its history may remain, but not batch/detail write audit or versions.
        expect(
          f.db
            .prepare('SELECT COUNT(*) n FROM xtea_app_history WHERE function_id=?')
            .get(f.batch.id)!.n,
        ).toBe(0);
        expect(
          f.db
            .prepare(
              'SELECT * FROM xtea_app_versions WHERE table_id<>? ORDER BY table_id,record_key',
            )
            .all(f.numbers.id),
        ).toEqual(beforeVersions.filter((row) => row.table_id !== f.numbers.id));
        expect(
          f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n,
        ).toBeGreaterThanOrEqual(beforeAudit);
      } finally {
        f.close();
      }
    },
  );

test('follow-up off does not call; waiting follow-up keeps generated groups and keys, normal cancel continues', async () => {
  const f = await setup('Waiting');
  try {
    f.db.exec('BEGIN IMMEDIATE');
    await f.grouping.initialize(f.rows, f.rules);
    await f.grouping.check(f.rules, f.rows);
    let answer!: () => void;
    const calls: unknown[] = [];
    const running = f.grouping.update(f.rules, f.rows, f.update, async (_id, parameters) => {
      calls.push(parameters);
      await new Promise<void>((resolve) => {
        answer = resolve;
      });
      return { returnMap: { RETURN_CODE: '21' } };
    });
    await expect.poll(() => calls.length).toBe(1);
    expect(f.grouping.generated).toHaveLength(2);
    expect(f.grouping.input(f.rules)!.followUp!.selected).toBe(true);
    answer();
    await expect.poll(() => calls.length).toBe(2);
    answer();
    await running;
    expect(calls).toEqual([{ ID: '100' }, { ID: '101' }]);
    endTransaction(f.db, false);
    f.db.exec('BEGIN IMMEDIATE');
    f.grouping.followUp = false;
    await f.grouping.update(f.rules, f.rows, f.update, async () => {
      throw Error('must not invoke');
    });
  } finally {
    f.close();
  }
});

test('field required/length, reference and duplicate key errors block batch persistence', async () => {
  const f = await setup('Invalid');
  try {
    f.db.exec('BEGIN IMMEDIATE');
    await f.grouping.initialize(f.rows, f.rules);
    const source = f.header.id + '.COMMENT';
    expect(() =>
      f.grouping.validateInput(
        {
          stepId: randomUUID(),
          cancel: false,
          action: 'batchEdit',
          values: {},
          batchValues: { [source]: 'x'.repeat(21) },
        },
        f.grouping.input(f.rules),
        'edit',
      ),
    ).toThrow();
    expect(() =>
      f.grouping.validateInput(
        {
          stepId: randomUUID(),
          cancel: false,
          action: 'batchEdit',
          values: {},
          batchValues: { [f.header.id + '.ID']: '900' },
        },
        f.grouping.input(f.rules),
        'edit',
      ),
    ).toThrow('変更できない');
    f.grouping.values[source] = '';
    f.header.scripts = [];
    await expect(f.grouping.check(f.rules, f.rows)).rejects.toThrow('入力してください');
    f.grouping.values[source] = 'valid';
    f.header.keys.push({ type: 'SK', fields: ['COMMENT'] });
    await f.grouping.check(f.rules, f.rows);
    await expect(
      f.grouping.update(f.rules, f.rows, f.update, async () => ({
        returnMap: { RETURN_CODE: '00' },
      })),
    ).rejects.toThrow('重複');
    endTransaction(f.db, false);
    expect(f.headers()).toHaveLength(0);
  } finally {
    f.close();
  }
});

function batch(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('batch');
  return state.pending!.dialog as BatchDialog;
}
test('retained XF110 checks both write targets before detail BU rules', async () => {
  const f = await setup('BatchBoundary');
  f.close();
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  const session = newRuntimeSession(db, f.document, 1);
  const execution = new ScriptExecution(
    db,
    f.document,
    session,
    f.batch.id,
    {},
    () => {},
    () => {},
    undefined,
    undefined,
    undefined,
    true,
    undefined,
    runtimePreparation(f.document),
  );
  let state = await execution.start();
  const reply = (input: Record<string, unknown>) =>
    execution.reply({ stepId: state.pending!.stepId, cancel: false, values: {}, ...input });
  try {
    state = await reply({
      action: 'batchQuery',
      query: { offset: 0, direction: 'asc', refresh: randomUUID() },
    });
    const selections = batch(state).page!.records.map(({ key, revision }) => ({ key, revision }));
    state = await reply({
      action: 'batchButton',
      source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
      selections,
    });
    const before = {
      history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    };
    f.table.scripts.push(script('BU', 'BR()', "throw Error('BU_MUST_NOT_RUN');"));
    f.header.attributes.DB = 'BatchRemote';
    state = await reply({ action: 'batchCheck' });
    expect(batch(state).message).toContain('BatchRemote');
    expect(batch(state).message).toContain(f.header.id);
    expect(batch(state).message).not.toContain('BU_MUST_NOT_RUN');
    expect({
      history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
      versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
    }).toEqual(before);
    delete f.header.attributes.DB;
    f.table.scripts.pop();
    state = await reply({ action: 'batchCheck' });
    expect(batch(state).message).toContain('全行');
    state = await reply({ cancel: true });
    expect(state.status).toBe('completed');
  } finally {
    if (state.status === 'waiting') await execution.cancel('test cleanup');
    db.close();
  }
});
test('API common reply boundary protects batch inputs/links and retains checkbox/values across PREV, reload, duplicate and stale replies', async () => {
  const f = await setup('Api');
  f.close();
  let state = await f.store.startExecution(
    f.id,
    f.batch.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const reply = (input: Record<string, unknown>) =>
    f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  state = await reply({
    action: 'batchQuery',
    query: { offset: 0, direction: 'asc', refresh: randomUUID() },
  });
  const selections = batch(state).page!.records.map(({ key, revision }) => ({ key, revision }));
  state = await reply({
    action: 'batchButton',
    source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
    selections,
  });
  expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe('initialized');
  const stepId = state.pending!.stepId;
  const input = {
    stepId,
    cancel: false,
    action: 'batchEdit' as const,
    values: {},
    batchValues: { [f.header.id + '.COMMENT']: 'draft' },
    batchFollowUp: false,
  };
  state = await f.store.replyExecution(f.id, state.id, input, 'owner');
  expect(await f.store.replyExecution(f.id, state.id, input, 'owner')).toEqual(state);
  expect(() =>
    f.store.replyExecution(f.id, state.id, { ...input, batchFollowUp: true }, 'owner'),
  ).toThrow('同じ入力ID');
  expect(() => reply({ action: 'batchEdit', stepId: randomUUID() })).toThrow('終了しています');
  expect(() =>
    reply({ action: 'batchEdit', batchValues: { [f.header.id + '.ID']: '999' } }),
  ).toThrow('変更できない');
  const row = batch(state).rows[0]!;
  expect(() =>
    reply({
      action: 'batchEdit',
      edits: [
        { key: row.key, revision: row.revision, values: { [f.table.id + '.BATCH_ID']: '999' } },
      ],
    }),
  ).toThrow('変更できない');
  state = await reply({
    action: 'batchButton',
    source: batch(state).buttons.find((button) => button.action === 'PREV')!.id,
  });
  expect(() => reply({ action: 'batchSelect', batchFollowUp: true })).toThrow('この画面');
  state = await reply({
    action: 'batchButton',
    source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
  });
  expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe('draft');
  expect(batch(state).batch!.followUp!.selected).toBe(false);
  expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  state = await reply({ cancel: true });
  expect(state.status).toBe('completed');
});

test('configuration validates grouping arity, unknown fields, duplicate fields and follow-up target without ID-based dispatch', () => {
  const f = batchGroupingFixture('Arbitrary');
  expect(batchConfiguration(f.document, f.batch)!.links).toEqual([
    { source: f.table.id + '.BATCH_ID', key: 'ID' },
  ]);
  for (const attributes of [
    { BatchKeyFields: 'TENANT' },
    { BatchWithKeyFields: 'missing;missing' },
    { BatchRecordFunction: 'missing' },
  ] as Record<string, string>[]) {
    expect(() =>
      batchConfiguration(f.document, {
        ...f.batch,
        attributes: { ...f.batch.attributes, ...attributes },
      }),
    ).toThrow();
  }
  expect(() =>
    batchConfiguration(f.document, {
      ...f.batch,
      batchFields: [f.batch.batchFields![0]!, f.batch.batchFields![0]!],
    }),
  ).toThrow('重複');
});

test('batch reference initialization/check order, selected prompt-list keys and missing references use common adapters', async () => {
  const f = await setup('Reference', (f) => {
    f.batch.batchFields!.push({
      source: 'batchCategory.NAME',
      caption: '分類名',
      options: 'PROMPT_LIST',
      visible: true,
    });
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    const rows = f.rows.filter((row) => row.values[f.table.id + '.GROUP'] === '1');
    await f.grouping.initialize(rows, f.rules);
    expect(f.grouping.values['batchCategory.NAME']).toBe('Alpha');
    expect(f.rules.returnMap().EVENTS).toBe('BC/BR,BC/refBR,BC/refAR,BC/AR,');
    const choices = f.grouping.input(f.rules)!.lists!['batchCategory.NAME']!;
    expect(choices.map((choice) => choice.label)).toContain('Alpha');
    expect(choices.map((choice) => choice.label)).not.toContain('Beta');
    await f.grouping.applyList(
      'batchCategory.NAME',
      choices.find((choice) => choice.label === 'Alpha')!,
    );
    await expect(
      f.grouping.applyList('batchCategory.NAME', {
        label: 'Beta',
        key: { [f.header.id + '.GROUP']: '2' },
      }),
    ).rejects.toThrow('候補');
    await f.grouping.check(f.rules, rows);
    const bad = rows.map((row) => ({
      ...row,
      values: { ...row.values, [f.table.id + '.GROUP']: '999' },
    }));
    await expect(f.grouping.check(f.rules, bad)).rejects.toThrow('参照');
    expect(f.headers()).toHaveLength(0);
  } finally {
    f.close();
  }
});

for (const cancel of [false, true])
  test(
    'common batch-field prompt child wait retains input/state and rejects stale or replayed answers (cancel=' +
      cancel +
      ')',
    async () => {
      const f = await setup('Prompt' + cancel, (f) => {
        const field = f.batch.batchFields!.find(
          (field) => field.source === f.header.id + '.COMMENT',
        )!;
        field.options = `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_PUT(${f.header.id}.COMMENT),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.header.id}.COMMENT)`;
        f.follow.scripts[0]!.text =
          "var d=session.getOptionDialog();d.addOption('Apply');var answer=d.request('Held batch prompt');instance.returnMap.put('OUTPUT',instance.parmMap.get('INPUT')+(answer<0?' cancelled':' selected'));";
      });
      f.close();
      let state = await f.store.startExecution(
        f.id,
        f.batch.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      const reply = (input: Record<string, unknown>) =>
        f.store.replyExecution(
          f.id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
          'owner',
        );
      state = await reply({
        action: 'batchQuery',
        query: { offset: 0, direction: 'asc', refresh: randomUUID() },
      });
      state = await reply({
        action: 'batchButton',
        source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
        selections: batch(state).page!.records.map(({ key, revision }) => ({ key, revision })),
      });
      state = await reply({
        action: 'batchFieldPrompt',
        source: f.header.id + '.COMMENT',
        batchFollowUp: false,
        batchValues: { [f.header.id + '.COMMENT']: 'held' },
      });
      expect(state.pending!.dialog.kind).toBe('option');
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      expect(() => reply({ batchFollowUp: true })).toThrow('一括操作');
      const childStep = state.pending!.stepId;
      const answer = { stepId: childStep, cancel, values: {}, ...(cancel ? {} : { choice: 0 }) };
      state = await f.store.replyExecution(f.id, state.id, answer, 'owner');
      expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe(
        cancel ? 'held cancelled' : 'held selected',
      );
      expect(batch(state).batch!.followUp!.selected).toBe(false);
      expect(await f.store.replyExecution(f.id, state.id, answer, 'owner')).toEqual(state);
      expect(() =>
        f.store.replyExecution(f.id, state.id, { ...answer, cancel: !cancel }, 'owner'),
      ).toThrow('同じ入力ID');
      state = await reply({ cancel: true });
      expect(state.status).toBe('completed');
    },
  );

async function apiBatch(f: Awaited<ReturnType<typeof setup>>, selectedCount = 1) {
  f.close();
  let state = await f.store.startExecution(
    f.id,
    f.batch.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const reply = async (input: Record<string, unknown>) => {
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
    return state;
  };
  await reply({
    action: 'batchQuery',
    query: { offset: 0, direction: 'asc', refresh: randomUUID() },
  });
  // Select Alpha rows, so a required composite reference has a concrete grouping key.
  const selections = batch(state)
    .page!.records.filter((row) => row.values[f.table.id + '.GROUP'] === '1')
    .slice(0, selectedCount)
    .map(({ key, revision }) => ({ key, revision }));
  await reply({
    action: 'batchButton',
    source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
    selections,
  });
  return { reply, state: () => state };
}

test('RV-10: normal NEXT batch BC sees primary, hidden and null-reference detail fields through globals and getters', async () => {
  const f = await setup('TogetherApi', withSimultaneousBatchBindings);
  const api = await apiBatch(f);
  expect(api.state().status, String(api.state().result?.RETURN_MESSAGE)).toBe('waiting');
  expect(batch(api.state()).batch!.values[f.header.id + '.DETAIL_ID']).toBe('2');
  expect(batch(api.state()).rows[0]!.key.ID).toBe('2');
  await api.reply({ cancel: true });
});

test('RV-10: batch BC/reference/AC retain the active detail row, aliases and field state without changing row snapshots', async () => {
  const f = await setup('TogetherModule', (f) => {
    withSimultaneousBatchBindings(f);
    f.header.references[0]!.attributes.Optional = 'T';
    f.batch.columns = f.batch.columns.filter((column) => column.source !== f.table.id + '.LOCKED');
    f.header.scripts.push(
      script(
        'BC',
        'AR()',
        `${f.table.id}_NOTE.value+='b';${f.table.id}_NOTE.setWarning('batch BC');`,
      ),
      script(
        'AC',
        '',
        `${f.table.id}_NOTE.value+='*';instance.returnMap.put('DETAIL_NOTES',(instance.returnMap.get('DETAIL_NOTES')||'')+${f.table.id}_NOTE.value+',');`,
      ),
    );
    // XF110 warnings set the native error flag. This binding-lifetime test
    // clears its synthetic warning before AU; warning rejection is tested by S04.
    f.table.scripts.push(
      script('AU', '', `${f.table.id}_NOTE.setError(false);${f.table.id}_NOTE.value='updated';`),
    );
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    f.rules.setBatchEditing(true);
    f.grouping.prepare(f.rules);
    expect(f.rules.returnMap().EVENTS).toBeUndefined();
    expect(f.headers()).toHaveLength(0);
    const rows = await applicationBatchRows(f.db, f.batch.id, f.rows, f.rules);
    const last = rows.at(-1)!;
    const note = f.table.id + '.NOTE';
    const before = last.values[note];
    await f.grouping.initialize(rows, f.rules);
    expect(f.grouping.values[f.header.id + '.DETAIL_ID']).toBe(last.key.ID);
    expect(f.rules.states(last.values)[note.replace('.', '_')]!.value).toBe(before + 'b');
    expect(f.rules.states(last.values)[note.replace('.', '_')]!.warning).toBe('batch BC');
    // Native batch runScript does not copy detail objects back into row snapshots.
    expect(last.values[note]).toBe(before);
    f.grouping.accept({
      stepId: '',
      cancel: false,
      values: {},
      batchValues: { [f.header.id + '.COMMENT']: 'held' },
    });
    f.rules.run(
      [
        script(
          'execute',
          '',
          `instance.executeScript("instance.returnMap.put('DYNAMIC_DETAIL',instance.getFieldObjectByID('${f.table.id}','GROUP')===instance.getVariant('BC_DETAIL') && ${f.table.id}_GROUP===instance.getVariant('BC_DETAIL'));");`,
        ),
      ],
      'batch input activation',
    );
    expect(f.rules.returnMap().DYNAMIC_DETAIL).toBe(true);
    await f.grouping.check(f.rules, rows);
    expect(f.rules.states(last.values)[note.replace('.', '_')]!.value).toBe(before + 'bb');
    await f.grouping.update(f.rules, rows, f.update, async () => ({
      returnMap: { RETURN_CODE: '00' },
    }));
    expect(f.rules.returnMap().DETAIL_NOTES).toBe('updated*,updated**,');
    f.rules.setBatchEditing(false);
    f.rules.run(
      [
        script(
          'execute',
          '',
          `if(typeof ${f.header.id}_COMMENT!=='undefined' || instance.getFieldObjectByID('${f.header.id}','COMMENT')!==null)throw Error('batch leaked to main');`,
        ),
      ],
      'PREV after AC',
    );
    const main = applicationList(f.db, f.batch.id, { offset: 0 }, f.rules).records;
    expect(main.map((row) => row.values[note]).sort()).toEqual(['Alpha', 'Alpha', 'Beta']);
  } finally {
    f.close();
  }
});

test('RV-10: same-table batch/detail scopes stay distinct, batch collisions win, and stage/row transfer retains the right objects', async () => {
  const f = await setup('ScopeCollision');
  const table = { ...f.table, scripts: [] };
  const owner = {
    ...f.batch,
    attributes: { ...f.batch.attributes, BatchTable: table.id },
    batchFields: table.fields.map((field) => ({
      source: table.id + '.' + field.id,
      caption: '',
      options: '',
      visible: true,
    })),
    scripts: [],
  };
  const document = {
    ...f.document,
    functions: f.document.functions.map((fn) => (fn.id === owner.id ? owner : fn)),
  };
  const rules = new RuleExecution(f.db, document, owner.id);
  const values = (label: string) =>
    Object.fromEntries(table.fields.map((field) => [field.id, field.id === 'NOTE' ? label : null]));
  const scope = (label: string): RecordValues =>
    Object.fromEntries(
      table.fields.map((field) => [table.id + '.' + field.id, field.id === 'NOTE' ? label : null]),
    );
  const main: RecordValues = { ...scope('main'), 'category.NAME': 'main reference' };
  const detail: RecordValues = { ...scope('detail'), 'category.NAME': 'detail reference' };
  const batchScope = scope('batch');
  const note = table.id + '_NOTE';
  const run = (text: string) => rules.run([script('execute', '', text)], 'binding matrix');
  try {
    rules.initialize(table, values('main'), main);
    run(`instance.setVariant('MAIN',${note});`);
    rules.setBatchFieldScope(batchScope);
    rules.initialize(table, values('batch'), batchScope);
    run(`instance.setVariant('BATCH',${note});`);
    rules.initialize(table, values('detail'), detail);
    run(
      `if(${note}!==instance.getVariant('BATCH') || instance.getFieldObjectByID('${table.id}','NOTE')!==${note})throw Error('batch collision');instance.setVariant('DETAIL_REF',category_NAME);`,
    );
    rules.evaluate(
      table,
      {
        ...owner,
        scripts: [
          script(
            'BC',
            'BR()',
            `${note}.value='batch changed';category_NAME.value='reference changed';`,
          ),
        ],
      },
      values('batch'),
      'BC',
      'BR()',
      undefined,
      batchScope,
    );
    expect(batchScope[table.id + '.NOTE']).toBe('batch changed');
    expect(detail[table.id + '.NOTE']).toBe('detail');
    expect(detail['category.NAME']).toBe('detail reference');
    expect(rules.states(detail).category_NAME!.value).toBe('reference changed');
    rules.setBatchEditing(false);
    run(
      `if(${note}!==instance.getVariant('MAIN') || ${note}.value!=='main' || category_NAME.value!=='main reference')throw Error('main scope restore');`,
    );
    rules.setBatchEditing(true);
    run(
      `if(${note}!==instance.getVariant('BATCH') || ${note}.value!=='batch changed' || category_NAME!==instance.getVariant('DETAIL_REF') || category_NAME.value!=='reference changed')throw Error('simultaneous restore');`,
    );
    const replacement = { ...detail };
    rules.transferScope(detail, replacement);
    rules.initialize(table, values('detail'), replacement);
    run(
      `if(${note}!==instance.getVariant('BATCH') || category_NAME!==instance.getVariant('DETAIL_REF') || category_NAME.value!=='detail reference')throw Error('detail row transfer');`,
    );
  } finally {
    rules.close();
    f.close();
  }
});

for (const cancel of [false, true])
  test(
    'RV-10: BC dialog wait retains both binding sets and replay does not reexecute BC (cancel=' +
      cancel +
      ')',
    async () => {
      const f = await setup('TogetherWait' + cancel, (f) => {
        withSimultaneousBatchBindings(f);
        f.header.scripts.push(
          script(
            'BC',
            'AR()',
            `instance.returnMap.put('BC_CALLS',(instance.returnMap.get('BC_CALLS')||0)+1);if(!instance.getVariant('BC_WAITED')){var d=session.getOptionDialog();d.addOption('続行');d.request('同時Bindings');instance.setVariant('BC_WAITED',true);}if(instance.getFieldObjectByID('${f.table.id}','GROUP')!==instance.getVariant('BC_DETAIL') || instance.getFieldObjectByID('${f.header.id}','COMMENT')!==instance.getVariant('ENTRY_BATCH'))throw Error('BC wait lost bindings');`,
          ),
        );
      });
      const api = await apiBatch(f);
      expect(api.state().pending!.dialog.kind).toBe('option');
      expect(f.store.executionState(f.id, api.state().id, 'owner')).toEqual(api.state());
      const input = {
        stepId: api.state().pending!.stepId,
        values: {},
        cancel,
        ...(cancel ? {} : { choice: 0 }),
      };
      await api.reply(input);
      expect(batch(api.state()).batch!.values[f.header.id + '.DETAIL_ID']).toBe('2');
      expect(await f.store.replyExecution(f.id, api.state().id, input, 'owner')).toEqual(
        api.state(),
      );
      expect((await api.reply({ cancel: true })).result!.BC_CALLS).toBe(1);
    },
  );

test('RV-09: PREV refresh uses main bindings for shared aliases; re-NEXT restores batch objects, inputs and checkbox', async () => {
  const f = await setup('StageBindings', withSharedBatchCategory);
  const api = await apiBatch(f);
  expect(batch(api.state()).batch!.values['category.NAME']).toBe('Alpha');
  await api.reply({
    action: 'batchEdit',
    batchValues: { [f.header.id + '.COMMENT']: 'held' },
    batchFollowUp: false,
  });
  for (const [group, name] of [
    ['2', 'Beta'],
    ['1', 'Alpha'],
  ]) {
    await api.reply({
      action: 'batchButton',
      source: batch(api.state()).buttons.find((button) => button.action === 'PREV')!.id,
    });
    expect(batch(api.state()).stage).toBe('main');
    expect(batch(api.state()).batch).toBeUndefined();
    await api.reply({
      action: 'batchQuery',
      query: { offset: 0, direction: 'asc', refresh: randomUUID() },
    });
    const page = batch(api.state()).page!;
    expect(page.records.map((row) => row.values[f.table.id + '.NOTE']).sort()).toEqual([
      'Alpha',
      'Alpha',
      'Beta',
    ]);
    const selections = page.records
      .filter((row) => row.values[f.table.id + '.GROUP'] === group)
      .map(({ key, revision }) => ({ key, revision }));
    await api.reply({
      action: 'batchButton',
      source: batch(api.state()).buttons.find((button) => button.action === 'NEXT')!.id,
      selections,
    });
    expect(batch(api.state()).batch!.values['category.NAME']).toBe(name);
    expect(batch(api.state()).batch!.values[f.header.id + '.COMMENT']).toBe('held');
    expect(batch(api.state()).batch!.followUp!.selected).toBe(false);
    expect(f.store.executionState(f.id, api.state().id, 'owner')).toEqual(api.state());
  }
  expect((await api.reply({ cancel: true })).status).toBe('completed');
});

test('RV-01: primary/reference VALUES and KUBUN PROMPT_LIST use scalar choices, validate codes, and never map reference keys', async () => {
  const f = await setup('ScalarChoice', addBatchChoices);
  const api = await apiBatch(f);
  const input = batch(api.state()).batch!;
  expect(input.lists).toEqual({});
  expect(input.choices[f.header.id + '.CHOICE']!.items.map((item) => item.value)).toEqual([
    'A',
    'B',
  ]);
  expect(input.choices[f.header.id + '.STATUS']!.items).toEqual([
    { value: 'A', label: '受付' },
    { value: 'B', label: '完了' },
  ]);
  expect(input.choices['batchCategory.NAME']!.items.map((item) => item.value)).toEqual([
    'Alpha',
    'Beta',
  ]);
  expect(input.choices['batchCategory.STATUS']!.items).toEqual([
    { value: 'A', label: '受付' },
    { value: 'B', label: '完了' },
  ]);
  for (const source of [
    f.header.id + '.CHOICE',
    f.header.id + '.STATUS',
    'batchCategory.NAME',
    'batchCategory.STATUS',
  ]) {
    const stepId = api.state().pending!.stepId;
    expect(() =>
      f.store.replyExecution(
        f.id,
        api.state().id,
        {
          stepId,
          cancel: false,
          action: 'batchEdit',
          values: {},
          batchValues: { [source]: 'forged' },
        },
        'owner',
      ),
    ).toThrow('候補');
  }
  await api.reply({
    action: 'batchEdit',
    batchValues: {
      [f.header.id + '.CHOICE']: 'B',
      [f.header.id + '.STATUS']: 'A',
      'batchCategory.NAME': 'Beta',
      'batchCategory.STATUS': 'B',
    },
  });
  expect(batch(api.state()).batch!.values).toMatchObject({
    [f.header.id + '.CHOICE']: 'B',
    [f.header.id + '.STATUS']: 'A',
    'batchCategory.NAME': 'Beta',
    'batchCategory.STATUS': 'B',
    [f.header.id + '.GROUP']: '1',
  });
  await api.reply({ cancel: true });
});

test('RV-02: candidate selection does not dispatch BC or change its DB/audit/session effects; CHECK still dispatches BC', async () => {
  const f = await setup('CandidateEvents', (f) => {
    f.batch.batchFields!.push({
      source: 'batchCategory.NAME',
      caption: '分類名',
      options: 'PROMPT_LIST',
      visible: true,
    });
    const item = f.batch.batchFields!.find((field) => field.source === f.header.id + '.COMMENT')!;
    item.options = `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.header.id}.COMMENT)`;
    f.header.scripts.push(
      script(
        'BC',
        'AR()',
        `var n=Number(session.getAttribute('BC_COUNT')||0)+1;session.setAttribute('BC_COUNT',n);var op=instance.createTableOperator('Update','${f.groups.id}');op.addKeyValue('TENANT','2026');op.addKeyValue('CODE','2');op.setValueOf('NAME','BC'+n);op.execute();`,
      ),
    );
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    const rows = f.rows.filter((row) => row.values[f.table.id + '.GROUP'] === '1');
    await f.grouping.initialize(rows, f.rules);
    const events = f.rules.returnMap().EVENTS;
    const audit = f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n;
    const choices = f.grouping.input(f.rules)!.lists!['batchCategory.NAME']!;
    await f.grouping.applyList(
      'batchCategory.NAME',
      choices.find((item) => item.label === 'Alpha')!,
    );
    await f.grouping.applyPrompt(f.header.id + '.COMMENT', {
      RETURN_CODE: '00',
      OUTPUT: 'selected',
    });
    expect(f.rules.returnMap().EVENTS).toBe(events);
    expect(runtimeSession(f.db).attributes.BC_COUNT).toBe('1');
    expect(f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(audit);
    expect(
      f.db
        .prepare(
          'SELECT NAME FROM ' +
            quote(physicalTable(f.db, f.document.id, f.groups.id)) +
            " WHERE CODE='2   '",
        )
        .get()!.NAME,
    ).toBe('BC1');
    await f.grouping.check(f.rules, rows);
    expect(runtimeSession(f.db).attributes.BC_COUNT).toBe('2');
    expect(f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(
      Number(audit) + 1,
    );
  } finally {
    f.close();
  }
});

test('RV-02: batch BC script failure rolls back business/audit/session changes and closes, rather than retaining a damaged VM', async () => {
  const f = await setup('ScriptFailure', (f) => {
    f.header.scripts.push(
      script(
        'BC',
        'AR()',
        `session.setAttribute('R11_PARTIAL','pending');var op=instance.createTableOperator('Update','${f.groups.id}');op.addKeyValue('TENANT','2026');op.addKeyValue('CODE','1');op.setValueOf('NAME','uncommitted');op.execute();throw Error('batch BC failure');`,
      ),
    );
  });
  const audit = f.db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n;
  const api = await apiBatch(f);
  expect(api.state().status).toBe('completed');
  expect(api.state().result!.RETURN_CODE).toBe('99');
  expect(api.state().result).not.toHaveProperty('RETURN_MESSAGE');
  expect(api.state().logs.join('\n')).toContain('batch BC failure');
  expect(f.store.activeApplication(f.id, 'owner').session.attributes.R11_PARTIAL).toBe('pending');
  const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  try {
    expect(db.prepare('SELECT COUNT(*) n FROM xtea_app_history').get()!.n).toBe(audit);
    expect(
      db
        .prepare(
          'SELECT NAME FROM ' +
            quote(physicalTable(db, f.document.id, f.groups.id)) +
            " WHERE CODE='1   '",
        )
        .get()!.NAME,
    ).toBe('Alpha');
  } finally {
    db.close();
  }
});

for (const syntax of ['direct', 'regex-template'] as const) {
  test(`RV-03: script-only BC/AC identifiers activate hidden references/chained keys, not decoys: ${syntax}`, async () => {
    const f = await setup('HiddenChain', (f) => {
      const target = newTable('ChainTarget', 'Chain');
      target.fields = [newField('ID', 'ID'), newField('NAME', 'NAME')];
      target.keys = [{ type: 'PK', fields: ['ID'] }];
      f.document.tables.push(target);
      f.header.references.push({
        id: 'chain',
        target: target.id,
        alias: 'chained',
        fields: ['batchCategory.NAME'],
        targetFields: ['ID'],
        displayFields: ['NAME'],
        enforce: false,
        attributes: { Order: '20' },
      });
      f.header.references[0]!.attributes.Order = '10';
      f.header.scripts.push(
        script(
          'BC',
          'AR()',
          syntax === 'direct'
            ? "if(chained_NAME.getValue()!=='hidden value') throw Error('hidden chain');"
            : "if(`${/[}]/.test('}') ? chained_NAME.getValue() : ''}`!=='hidden value') throw Error('hidden chain');",
        ),
      );
      f.header.scripts.push(
        script(
          'AC',
          '',
          syntax === 'direct'
            ? "if(batchCategory_NAME.value!=='Alpha') throw Error('hidden AC');"
            : "if(`${/[}]/.test('}') ? batchCategory_NAME.value : ''}`!=='Alpha') throw Error('hidden AC');",
        ),
      );
      f.seed.scripts[0]!.text +=
        "var op=instance.createTableOperator('Insert','ChainTarget');op.setValueOf('ID','Alpha');op.setValueOf('NAME','hidden value');op.execute();instance.commit();";
    });
    try {
      expect([
        ...scriptIdentifiers(
          "// ignored_NAME\nvar x=actual_NAME.value;var text='literal_NAME'; /* other_NAME */",
        ),
      ]).toEqual(['var', 'x', 'actual_NAME', 'value', 'text']);
      f.db.exec('BEGIN IMMEDIATE');
      f.grouping.prepare(f.rules);
      expect(f.rules.states(f.grouping.values).chained_NAME!.value).toBeNull();
      expect(f.rules.states(f.grouping.values).batchCategory_NAME!.value).toBeNull();
      expect(f.rules.returnMap().EVENTS).toBeUndefined();
      const rows = f.rows.filter((row) => row.values[f.table.id + '.GROUP'] === '1');
      await f.grouping.initialize(rows, f.rules);
      expect(f.grouping.values['chained.NAME']).toBe('hidden value');
      expect(f.grouping.values['batchCategory.NAME']).toBe('Alpha');
      await f.grouping.check(f.rules, rows);
      await f.grouping.update(f.rules, rows, f.update, async () => ({
        returnMap: { RETURN_CODE: '00' },
      }));
    } finally {
      f.close();
    }
  });
}

for (const code of ['00', '10', '21', '99'])
  for (const route of ['self', 'MENU'])
    test(
      'RV-04: BatchField prompt accepts only 00 and routes RETURN_TO before mapping (' +
        code +
        ',' +
        route +
        ')',
      async () => {
        const f = await setup('Reply' + code + route, (f) => {
          f.batch.batchFields!.find((field) => field.source === f.header.id + '.COMMENT')!.options =
            `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${f.header.id}.COMMENT)`;
          f.follow.scripts[0]!.text = `instance.returnMap.put('RETURN_CODE','${code}');instance.returnMap.put('OUTPUT','replacement');instance.returnMap.put('RETURN_TO','${route === 'MENU' ? 'MENU' : f.batch.id}');`;
        });
        const api = await apiBatch(f);
        await api.reply({
          action: 'batchFieldPrompt',
          source: f.header.id + '.COMMENT',
          batchValues: { [f.header.id + '.COMMENT']: 'held' },
        });
        if (route === 'MENU') {
          expect(api.state().status).toBe('completed');
          expect(api.state().result!.RETURN_TO).toBe('MENU');
        } else {
          expect(batch(api.state()).batch!.values[f.header.id + '.COMMENT']).toBe(
            code === '00' ? 'replacement' : 'held',
          );
          await api.reply({ cancel: true });
        }
      },
    );

test('RV-05: follow-up composite keys are exact internal strings, including BIGINT above 2^53', async () => {
  const f = await setup('ExactKeys', (f) => {
    f.header.fields[0]!.size = 19;
    f.header.fields[0]!.attributes = {};
    f.header.keys = [{ type: 'PK', fields: ['TENANT', 'ID', 'GROUP'] }];
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    await f.grouping.initialize(f.rows, f.rules);
    f.grouping.values[f.header.id + '.ID'] = '9007199254740993';
    await f.grouping.check(f.rules, f.rows);
    const calls: unknown[] = [];
    await f.grouping.update(f.rules, f.rows, f.update, async (_id, parameters) => {
      calls.push(parameters);
      return { returnMap: { RETURN_CODE: '00' } };
    });
    expect(calls).toEqual([
      { TENANT: '2026', ID: '9007199254740993', GROUP: '1' },
      { TENANT: '2026', ID: '9007199254740993', GROUP: '2' },
    ]);
    const stmt = f.db.prepare(
      'SELECT ID FROM ' + quote(physicalTable(f.db, f.document.id, f.header.id)),
    );
    stmt.setReadBigInts(true);
    expect(stmt.all().map((row) => row.ID)).toEqual([9007199254740993n, 9007199254740993n]);
  } finally {
    f.close();
  }
});

test('RV-06/RV-07/RV-09: shared batch state survives main/sublist switches and insert/AU/AC; only AC keys reset, old values equal current, setters are no-op', async () => {
  const f = await setup('SharedState', (f) => {
    withSharedBatchCategory(f);
    // The common batch panel has no single reference key when multiple groups are selected.
    f.header.references[0]!.attributes.Optional = 'T';
    const cell = f.header.id + '_COMMENT';
    f.header.scripts.push(
      script(
        'BC',
        'AR()',
        `${cell}.value='A';${cell}.setOldValue('ignored');if(${cell}.getOldValue()!=='A'||${cell}.isValueChanged())throw Error('batch old-value contract');${cell}.oldValue='ignored2';if(${cell}.oldValue!=='A')throw Error('old setter');`,
      ),
    );
    f.table.scripts.push(
      script(
        'AU',
        '',
        `if(instance.getVariant('batchField')!==${cell})throw Error('AU batch binding lost');if(instance.getFieldObjectByID('category','NAME')!==instance.getVariant('sharedCategory')||category_NAME!==instance.getVariant('sharedCategory'))throw Error('AU batch priority lost');${cell}.value+='u';if(${cell}.getOldValue()!==${cell}.value||${cell}.isValueChanged())throw Error('AU old');`,
      ),
    );
    f.header.scripts.push(
      script(
        'AC',
        '',
        `${cell}.value+='*';var seen=instance.returnMap.get('COMMENTS')||'';instance.returnMap.put('COMMENTS',seen+${cell}.value+',');if(${cell}.oldValue!==${cell}.value||${cell}.isValueChanged())throw Error('AC old');`,
      ),
    );
  });
  try {
    f.db.exec('BEGIN IMMEDIATE');
    await f.grouping.initialize(f.rows, f.rules);
    f.rules.setBatchEditing(false);
    f.rules.run(
      [
        script(
          'execute',
          '',
          `if(typeof ${f.header.id}_COMMENT!=='undefined')throw Error('batch-only binding leaked to main');`,
        ),
      ],
      'PREV bindings',
    );
    const main = applicationList(f.db, f.batch.id, { offset: 0 }, f.rules).records;
    f.rules.run(
      [
        script(
          'execute',
          '',
          `if(category_NAME===instance.getVariant('sharedCategory')||instance.getFieldObjectByID('category','NAME')!==category_NAME)throw Error('main category binding');`,
        ),
      ],
      'main bindings',
    );
    expect(main.map((row) => row.values[f.table.id + '.NOTE']).sort()).toEqual([
      'Alpha',
      'Alpha',
      'Beta',
    ]);
    expect(f.grouping.values[f.header.id + '.COMMENT']).toBe('A');
    f.rules.setBatchEditing(true);
    await f.grouping.initialize(main, f.rules);
    await f.grouping.check(f.rules, main);
    await f.grouping.update(f.rules, main, f.update, async () => ({
      returnMap: { RETURN_CODE: '00' },
    }));
    expect(f.headers().map((row) => row.COMMENT)).toEqual(['A', 'Auu']);
    expect(f.rules.returnMap().COMMENTS).toBe('Auuu*,Auuu**,');
    expect(f.grouping.values[f.header.id + '.COMMENT']).toBe('Auuu**');
    expect(f.rules.states(f.grouping.values)[f.header.id + '_COMMENT']!.oldValue).toBe('Auuu**');
  } finally {
    f.close();
  }
});

for (const owner of ['detail', 'batch'])
  for (const hold of ['T', 'F'])
    test(`S02 ${owner} unsupported before target is inert only while Hold=${hold}`, async () => {
      const f = await setup('HeldTarget', (f) => {
        const held = script(
          owner === 'detail' ? 'BU' : 'BC',
          'unknown-phase',
          "throw Error('must not execute');",
        );
        held.attributes.Hold = hold;
        (owner === 'detail' ? f.table : f.header).scripts.push(held);
      });
      const api = await apiBatch(f);
      if (hold === 'T') {
        expect(batch(api.state()).stage).toBe('edit');
        await api.reply({ cancel: true });
      } else {
        expect(api.state().status).toBe('completed');
        expect(api.state().result!.RETURN_CODE).toBe('99');
        expect(api.state().result).not.toHaveProperty('RETURN_MESSAGE');
        expect(api.state().logs.join('\n')).toContain('未対応です: unknown-phase');
      }
    });

for (const phase of ['BR()', 'BR(batchCategory)', 'AR(batchCategory)'])
  test(`S02 batch BC ${phase} errors survive later clearing, CHECK/UPDATE reject and retry succeeds`, async () => {
    const f = await setup('BatchPhase', (f) => {
      f.batch.batchFields!.push({
        source: 'batchCategory.NAME',
        caption: 'Category',
        options: '',
        visible: true,
      });
      f.header.scripts.unshift(
        script('BC', phase, `${f.header.id}_COMMENT.setError('phase veto');`),
      );
      f.header.scripts.push(script('BC', 'AR()', `${f.header.id}_COMMENT.setError(false);`));
      // Initialization remains an offer, not a CHECK boundary.
      f.header.scripts[0]!.text = `if(${f.header.id}_COMMENT.value==='reject') ${f.header.id}_COMMENT.setError('phase veto');`;
    });
    const api = await apiBatch(f);
    const snapshot = () => {
      const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
      try {
        return {
          headers: db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
            .all(),
          rows: db
            .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.table.id)))
            .all(),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    const original = snapshot();
    await api.reply({
      action: 'batchCheck',
      batchValues: { [f.header.id + '.COMMENT']: 'reject' },
      batchFollowUp: false,
    });
    expect(batch(api.state()).message).toContain('phase veto');
    expect(batch(api.state()).batch!.fieldStates![f.header.id + '.COMMENT']).toMatchObject({
      invalid: true,
      error: 'phase veto',
    });
    await api.reply({
      action: 'batchButton',
      source: batch(api.state()).buttons.find((b) => b.action === 'UPDATE')!.id,
    });
    expect(batch(api.state()).message).toContain('phase veto');
    expect(snapshot()).toEqual(original);
    await api.reply({
      action: 'batchCheck',
      batchValues: { [f.header.id + '.COMMENT']: 'corrected' },
    });
    expect(batch(api.state()).message).toContain('全行');
    const done = await api.reply({
      action: 'batchButton',
      source: batch(api.state()).buttons.find((b) => b.action === 'UPDATE')!.id,
    });
    expect(done.status, done.error).toBe('completed');
    expect(done.result!.RETURN_CODE).toBe('20');
  });

test('S02 XF110 full main/sublist/group lifecycle uses ordered targets once through CHECK and a BC wait/replay', async () => {
  const f = await setup('Lifecycle', (f) => {
    f.batch.batchFields!.push({
      source: 'batchCategory.NAME',
      caption: 'Category',
      options: '',
      visible: true,
    });
    f.batch.scripts = [];
    f.table.scripts = [];
    const phases = ['BR()', 'BR(category)', 'AR(category)', 'BR(batch)', 'AR(batch)', 'AR()'];
    for (const event of ['AR', 'BU'])
      for (const phase of phases)
        f.table.scripts.push(
          script(
            event,
            phase,
            log(event + '/' + phase) +
              `if(${f.table.id}_ID.value===0) throw Error('primary binding');`,
          ),
        );
    f.table.scripts.push(script('BR', '', log('BR')));
    f.table.scripts.push(script('AU', '', log('AU')));
    f.header.scripts.push(
      script(
        'BC',
        'AR()',
        `if(!instance.getVariant('waited')){instance.setVariant('waited',true);var d=session.getOptionDialog();d.addOption('Continue');d.request('BC wait');}`,
      ),
    );
  });
  const api = await apiBatch(f, 2);
  expect(api.state().pending!.dialog.kind).toBe('option');
  const answer = { stepId: api.state().pending!.stepId, cancel: false, choice: 0, values: {} };
  await api.reply(answer);
  expect(await f.store.replyExecution(f.id, api.state().id, answer, 'owner')).toEqual(api.state());
  await api.reply({ action: 'batchCheck', batchFollowUp: false });
  expect(batch(api.state()).message).toContain('全行');
  const done = await api.reply({
    action: 'batchButton',
    source: batch(api.state()).buttons.find((b) => b.action === 'UPDATE')!.id,
  });
  expect(done.status, done.error).toBe('completed');
  const ar = 'AR/BR(),AR/BR(category),AR/AR(category),AR/BR(batch),AR/AR(),'; // absent optional batch: no AR(batch)
  const bu = 'BU/BR(),BU/BR(category),BU/AR(category),BU/BR(batch),BU/AR(),';
  const bc = 'BC/BR,BC/refBR,BC/refAR,BC/AR,';
  expect(done.result!.EVENTS).toBe(
    ('BR,' + ar).repeat(3) +
      ('BU/BR(),' + ar + 'BU/AR(),').repeat(2) +
      bc +
      (bu.repeat(2) + bc).repeat(2) +
      'AU,AU,AC,',
  );
});

test('RV-08: normal follow-up 99 maps are ignored and all generated keys are called; thrown child exceptions still roll back', async () => {
  const f = await setup('Normal99');
  try {
    f.db.exec('BEGIN IMMEDIATE');
    await f.grouping.initialize(f.rows, f.rules);
    await f.grouping.check(f.rules, f.rows);
    const called: unknown[] = [];
    await f.grouping.update(f.rules, f.rows, f.update, async (_id, parameters) => {
      called.push(parameters);
      return { returnMap: { RETURN_CODE: '99', RETURN_MESSAGE: 'ordinary return' } };
    });
    expect(called).toEqual([{ ID: '100' }, { ID: '101' }]);
    expect(f.headers()).toHaveLength(2);
    expect(f.details().every((row) => row.BATCH_ID !== null)).toBe(true);
    endTransaction(f.db, true);
  } finally {
    f.close();
  }
});
