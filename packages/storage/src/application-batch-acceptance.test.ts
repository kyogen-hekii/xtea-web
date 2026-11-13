import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newField, type BatchDialog, type ExecutionReply, type ExecutionState } from '@xtea/model';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

// Real XF110 main list -> NEXT -> row CHECK/UPDATE -> BatchGrouping -> child execution.
// Never call batchGroups/update directly or replace the persistence/successor callback.
async function fixture(groups: (string | null)[], successorFailure = false) {
  const f = batchGroupingFixture('Acceptance');
  f.table.references = f.table.references.filter((ref) => ref.target === f.header.id);
  f.header.references = [];
  f.batch.columns = f.batch.columns.filter((field) => !field.source.startsWith('category.'));
  f.batch.filters = [];
  f.batch.scripts = [];
  for (const table of [f.table, f.header]) {
    const group = table.fields.find((field) => field.id === 'GROUP')!;
    group.type = 'VARCHAR';
    group.nullable = true;
  }
  const decimal = (id: string) => ({
    ...newField(id, id),
    type: 'DECIMAL' as const,
    size: 25,
    scale: 5,
    nullable: true,
  });
  f.table.fields.push(decimal('AMOUNT'), decimal('CALCULATED'));
  f.header.fields.push(decimal('EXACT'), decimal('AGGREGATE'), decimal('TOTAL'));
  for (const id of ['AMOUNT', 'CALCULATED'])
    f.batch.columns.push({
      source: f.table.id + '.' + id,
      caption: id,
      options: '',
      visible: true,
    });
  for (const id of ['EXACT', 'AGGREGATE', 'TOTAL'])
    f.batch.batchFields!.push({
      source: f.header.id + '.' + id,
      caption: id,
      options: '',
      visible: true,
    });
  f.header.scripts = [
    {
      id: 'initialize',
      name: 'initialize',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text: `${f.header.id}_COMMENT.value='exact';var calc=instance.createTableOperator('SELECT AMOUNT+0.00001 AS N FROM ${f.table.id} WHERE ID=1');calc.next();${f.header.id}_EXACT.value=calc.getValueOf('N');var aggregate=instance.createTableOperator('SELECT SUM(AMOUNT*2) AS N FROM ${f.table.id}');aggregate.next();${f.header.id}_AGGREGATE.value=aggregate.getValueOf('N');`,
    },
    {
      id: 'sum',
      name: 'sum',
      event: 'AC',
      phase: '',
      attributes: {},
      // Source runs AC after every detail AU (SubList:1415-1424). Sum the actual
      // updated, generated-linked rows, not a fixture total or floating-point guest loop.
      text: `var sum=instance.createTableOperator('SELECT SUM(CALCULATED) AS N FROM ${f.table.id} WHERE BATCH_ID='+${f.header.id}_ID.value);sum.next();var write=instance.createTableOperator('Update','${f.header.id}');write.addKeyValue('ID',${f.header.id}_ID.value);write.setValueOf('TOTAL',sum.getValueOf('N'));write.execute();`,
    },
  ];
  f.table.scripts = [
    {
      id: 'calculate',
      name: 'calculate',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `var op=instance.createTableOperator('SELECT AMOUNT*2 AS N FROM ${f.table.id} WHERE ID='+${f.table.id}_ID.value);op.next();${f.table.id}_CALCULATED.value=op.getValueOf('N');`,
    },
    {
      id: 'order',
      name: 'order',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('ORDER',(instance.returnMap.get('ORDER')||'')+${f.table.id}_ID.value+',');`,
    },
  ];
  f.follow.scripts[0]!.text =
    `var read=instance.createTableOperator('Select','${f.header.id}');read.addKeyValue('ID',instance.parmMap.get('ID'));read.next();var write=instance.createTableOperator('Update','${f.header.id}');write.addKeyValue('ID',instance.parmMap.get('ID'));write.setValueOf('COMMENT',read.getValueOf('COMMENT')+'x');write.execute();` +
    (successorFailure
      ? "if(instance.parmMap.get('ID')==='101')throw Error('acceptance successor failed');"
      : '');
  // Preserve generic configured number-table initialization, replace only row seed.
  const numberSeed = f.seed.scripts[0]!.text.slice(f.seed.scripts[0]!.text.indexOf('var n='));
  f.seed.scripts[0]!.text =
    groups
      .map(
        (group, index) =>
          `var row=instance.createTableOperator('Insert','${f.table.id}');row.setValueOf('TENANT','2026');row.setValueOf('ID',${index + 1});row.setValueOf('GROUP',${JSON.stringify(group)});row.setValueOf('COUNT',1);row.setValueOf('AMOUNT',${index % 2 ? "'0.00001'" : "'999999999999999.12345'"});row.execute();`,
      )
      .join('\n') +
    'instance.commit();' +
    numberSeed;
  const root = mkdtempSync(join(tmpdir(), 'xtea-batch-acceptance-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Batch acceptance' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      'owner',
    );
  const seeded = await start(f.seed.id);
  expect(seeded.status, JSON.stringify(seeded.result)).toBe('completed');
  expect(seeded.result?.RETURN_CODE).not.toBe('99');
  let state = await start(f.batch.id);
  const dialog = () => {
    expect(state.status, JSON.stringify(state.result)).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('batch');
    return state.pending!.dialog as BatchDialog;
  };
  const reply = async (input: Partial<ExecutionReply>) => {
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
    return state;
  };
  const button = (action: string, input: Partial<ExecutionReply> = {}) =>
    reply({
      action: 'batchButton',
      source: dialog().buttons.find((button) => button.action === action)!.id,
      ...input,
    });
  const snapshot = () => {
    const db = openDatabase(join(root, id, 'data.sqlite3'));
    try {
      const rows = (table: string) =>
        db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, f.document.id, table)) + ' ORDER BY ID',
          )
          .all();
      return {
        batches: rows(f.header.id),
        details: rows(f.table.id),
        history: db
          .prepare(
            "SELECT * FROM xtea_app_history WHERE operation<>'number-reservation' ORDER BY id",
          )
          .all(),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions WHERE table_id<>? ORDER BY table_id,record_key')
          .all(f.numbers.id),
      };
    } finally {
      db.close();
    }
  };
  return {
    ...f,
    store,
    state: (): ExecutionState => state,
    reply,
    dialog,
    button,
    snapshot,
    close: async () => {
      await store.closeExecutions();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

for (const { groups, order, totals, aggregate } of [
  {
    groups: [null, '2', null, '10'],
    order: '3,1,4,2,',
    totals: ['3999999999999996.49380', '0.00002', '0.00002'],
    aggregate: '3999999999999996.49384',
  },
  {
    groups: [null, null],
    order: '2,1,',
    totals: ['1999999999999998.24692'],
    aggregate: '1999999999999998.24692',
  },
  {
    groups: [null, '', '2'],
    order: '2,1,3,',
    totals: ['1999999999999998.24692', '1999999999999998.24690'],
    aggregate: '3999999999999996.49382',
  },
])
  test(`G03.2 NULL/equal/lexical grouping and exact calculated/aggregated decimals: ${JSON.stringify(groups)}`, async () => {
    const f = await fixture(groups);
    try {
      await f.reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
      const listed = f.dialog().page!.records;
      expect(listed).toHaveLength(groups.length);
      expect(listed.filter((row) => row.values[f.table.id + '.GROUP'] === null)).toHaveLength(
        groups.filter((group) => group === null).length,
      );
      await f.button('NEXT', {
        selections: listed.map(({ key, revision }) => ({ key, revision })),
      });
      expect(f.dialog().batch!.values[f.header.id + '.EXACT']).toBe('999999999999999.12346');
      expect(f.dialog().batch!.values[f.header.id + '.AGGREGATE']).toBe(aggregate);
      const before = f.snapshot();
      await f.reply({ action: 'batchCheck' });
      expect(f.dialog().message).toContain('全行');
      expect(f.snapshot()).toEqual(before);
      const done = await f.button('UPDATE');
      expect(done.status, JSON.stringify(done.result)).toBe('completed');
      expect(done.result?.RETURN_CODE).not.toBe('99');
      const after = f.snapshot();
      // Native compareTo:5685-5694 and key break:1527-1545 use internal strings.
      // VARCHAR SQL NULL becomes "" at setValueOfResultSet:6589-6594, so NULL
      // and empty text share a group, ordered before "10" and "2"; equal rows
      // retain the main list's descending ID order (Arrays.sort is stable).
      expect(done.result?.ORDER).toBe(order);
      const keys = [...new Set(groups.map((group) => group || ''))].sort();
      expect(after.batches).toHaveLength(keys.length);
      expect(after.batches.map((row) => row.EXACT)).toEqual(
        keys.map(() => '999999999999999.12346'),
      );
      expect(after.batches.map((row) => row.AGGREGATE)).toEqual(keys.map(() => aggregate));
      expect(after.batches.map((row) => row.COMMENT)).toEqual(keys.map(() => 'exactx'));
      expect(after.batches.map((row) => row.TOTAL)).toEqual(totals);
      expect(after.details.map((row) => row.CALCULATED)).toEqual(
        groups.map((_, index) => (index % 2 ? '0.00002' : '1999999999999998.24690')),
      );
      for (const [index, group] of keys.entries()) {
        const members = after.details.filter((row) => (row.GROUP || '') === group);
        expect(members.map((row) => row.BATCH_ID)).toEqual(members.map(() => 100 + index));
        expect(after.batches[index]!.GROUP || '').toBe(group);
      }
    } finally {
      await f.close();
    }
  });

test('G03.2 zero rows never insert a batch or call the successor', async () => {
  const f = await fixture([]);
  try {
    const before = f.snapshot();
    await f.reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
    expect(f.dialog().page!.records).toEqual([]);
    await expect(f.button('NEXT', { selections: [] })).rejects.toThrow('対象を選んで');
    expect(f.dialog().stage).toBe('main');
    expect(f.snapshot()).toEqual(before);
    await f.reply({ cancel: true });
  } finally {
    await f.close();
  }
});

test('G03.2 a caught successor exception returns99 while batch completes20 with uncommitted effects rolled back', async () => {
  const f = await fixture([null, '2', null, '10'], true);
  try {
    await f.reply({ action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
    await f.button('NEXT', {
      selections: f.dialog().page!.records.map(({ key, revision }) => ({ key, revision })),
    });
    const before = f.snapshot();
    const done = await f.button('UPDATE');
    expect(done.status).toBe('completed');
    // XF000:579–627 catches/rolls back and returns99; XF110_SubList:1429–1459
    // ignores the successor Map and completes its UPDATE with20.
    expect(done.result?.RETURN_CODE).toBe('20');
    expect(done.logs.join('\n')).toContain('acceptance successor failed');
    expect(f.snapshot()).toEqual(before);
  } finally {
    await f.close();
  }
});
