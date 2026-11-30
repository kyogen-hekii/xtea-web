import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { computedQueryFixture } from '../../../tests/fixtures/computed-query';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(prefix = 'QUERY', count = 80) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-computed-query-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: prefix }).id;
  const definition = computedQueryFixture(prefix);
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, prefix);
  for (const code of ['A', 'B'])
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
    });
  // Bulk fixture data in a temporary project, avoiding thousands of unrelated durable API writes.
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const insert = db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, prefix, prefix + '_TASK')) +
      ' (YEAR,OWNER,SEQ,LABEL,COST) VALUES (?,?,?,?,?)',
  );
  transaction(db, () => {
    for (const owner of ['A', 'B'])
      for (let seq = 1; seq <= count; seq++)
        insert.run(
          2026,
          owner.padEnd(8),
          seq,
          owner + 'の作業' + seq,
          seq === 1
            ? '-999999999999999999.12'
            : seq === 2
              ? '-0.00'
              : seq === 3
                ? '0.00'
                : seq === 4
                  ? '999999999999999999.13'
                  : '999999999999999999.12',
        );
  });
  db.close();
  return { root, store, id, definition };
}

test('documented numeric filter layout margins do not become predicates or block listing', () => {
  const { store, id } = setup('Margin', 2);
  const application = store.application(id);
  const document = application.definition.documents[0]!;
  const fn = document.functions.find((fn) => fn.id === 'Margin_COMPUTED')!;
  fn.filters = [
    {
      source: 'Margin_TASK.LABEL',
      caption: '',
      visible: true,
      options: 'HORIZONTAL(40),WIDTH(200),SCAN',
    },
    { source: 'Margin_TASK.LABEL', caption: '', visible: true, options: 'VERTICAL(8),SCAN' },
  ];
  store.saveApplication(id, 1, application.definition);
  store.applyApplication(id, 2, 'Margin');
  const page = store.applicationList(id, fn.id, { filters: '{"0":"Aの","1":""}' });
  expect(page.total).toBe(2);
  expect(page.records.every((row) => row.key.OWNER === 'A')).toBe(true);
});

test('computed predicates, reference scripts and ordering precede totals and stable pagination within the parent', () => {
  const { store, id } = setup('Renamed');
  const key = { TENANT: '2026', CODE: 'A' };
  const first = store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, {});
  expect(first.total).toBe(51);
  expect(first.records).toHaveLength(50);
  expect(first.records[0]!.key.SEQ).toBe('30');
  expect(first.records.at(-1)!.key.SEQ).toBe('79');
  expect(first.records.every((row) => row.key.OWNER === 'A')).toBe(true);
  const last = store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { offset: 50 });
  expect(last.total).toBe(51);
  expect(last.records.map((row) => row.key.SEQ)).toEqual(['80']);
  expect(store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { offset: 100 }).total).toBe(
    51,
  );
  expect(
    store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { filters: '{"3":"b計画"}' })
      .total,
  ).toBe(0);
  expect(
    store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { filters: '{"3":"a計画"}' })
      .total,
  ).toBe(51);
  const reversed = store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, {
    sort: 'Renamed_TASK.RANK',
    direction: 'asc',
  });
  expect(reversed.records[0]!.key.SEQ).toBe('80');
}, 30000); // Several full 80-row QuickJS evaluations, including separate pagination requests.

test('OR groups and mixed physical/computed search retain all branches without escaping parent constraints', () => {
  const { store, id } = setup();
  const key = { TENANT: '2026', CODE: 'A' };
  expect(
    store.applicationDetail(id, 'QUERY_INQUIRY', 'tasks', key, {
      filters: '{"1":"対象外","2":"20"}',
    }).total,
  ).toBe(61);
  expect(
    store.applicationDetail(id, 'QUERY_INQUIRY', 'tasks', key, { search: 'a計画' }).total,
  ).toBe(51);
  const physicalBranch = store.applicationDetail(id, 'QUERY_INQUIRY', 'tasks', key, {
    search: '作業45',
  });
  expect(physicalBranch.records.map((row) => row.key.SEQ)).toEqual(['45']);
  expect(
    store.applicationDetail(id, 'QUERY_INQUIRY', 'tasks', key, { search: "' OR 1=1 --" }).total,
  ).toBe(0);
  expect(
    store.applicationDetail(id, 'QUERY_INQUIRY', 'tasks', key, { filters: '{"0":"\'\'"}' }).total,
  ).toBe(0);
  expect(store.applicationList(id, 'QUERY_COMPUTED', { readAll: true }).total).toBe(102);
}, 30000);

test('XF100 read blocks advance by source rows even when evaluated conditions discard every displayed row', () => {
  const { store, id } = setup('EVALBLOCK', 4);
  const application = store.application(id);
  const document = application.definition.documents[0]!;
  document.functions.find((fn) => fn.id === 'EVALBLOCK_COMPUTED')!.attributes.InitialReadCount =
    '1';
  store.saveApplication(id, application.revision, application.definition);
  store.applyApplication(id, application.revision + 1, document.id);
  const first = store.applicationList(id, 'EVALBLOCK_COMPUTED', {});
  const second = store.applicationList(id, 'EVALBLOCK_COMPUTED', { offset: 1, more: true });
  expect(first.readCount).toBe(1);
  expect(first.records).toHaveLength(0);
  expect(first.hasMore).toBe(true);
  expect(second.readCount).toBe(1);
  expect(second.records).toHaveLength(0);
});

test('XF100 scans a physical definition order before applying a joined or virtual filter', () => {
  const { store, id } = setup('PhysicalFirst', 31);
  const application = store.application(id);
  const document = application.definition.documents[0]!;
  const fn = document.functions.find((item) => item.id.endsWith('_COMPUTED'))!;
  fn.attributes.InitialReadCount = '1';
  fn.attributes.OrderBy = 'SEQ(D);OWNER(A)';
  store.saveApplication(id, 1, application.definition);
  store.applyApplication(id, 2, document.id);
  expect(store.applicationList(id, fn.id, {}).records.map(({ key }) => key)).toMatchObject([
    { SEQ: '31', OWNER: 'A' },
  ]);
  const next = store.applicationList(id, fn.id, { offset: 1, more: true });
  expect(next.records.map(({ key }) => key)).toMatchObject([{ SEQ: '31', OWNER: 'B' }]);
  expect(next.readCount).toBe(1);
  expect(store.applicationList(id, fn.id, { reverseOrder: true }).records).toEqual([]);
});

test('XF100 clicked-column sort breaks ties with the definition order', () => {
  const { store, id } = setup('ClickedSort', 32);
  const application = store.application(id);
  const document = application.definition.documents[0]!;
  const fn = document.functions.find((item) => item.id.endsWith('_COMPUTED'))!;
  fn.attributes.OrderBy = 'SEQ(D);OWNER(A)';
  store.saveApplication(id, 1, application.definition);
  store.applyApplication(id, 2, document.id);
  const page = store.applicationList(id, fn.id, {
    readAll: true,
    sort: 'ClickedSort_TASK.OWNER',
    direction: 'asc',
  });
  expect(page.records.map(({ key }) => [key.OWNER, key.SEQ])).toEqual([
    ['A', '32'],
    ['A', '31'],
    ['A', '30'],
    ['B', '32'],
    ['B', '31'],
    ['B', '30'],
  ]);
  expect(page.total).toBe(6);
});

test('XF310 batch update still rejects more than 1000 rows independently of XF100 reads', () => {
  const { store, id } = setup('BATCHLIMIT', 1001);
  expect(() =>
    store.applicationAggregate(id, 'BATCHLIMIT_BATCH', {
      TENANT: '2026',
      CODE: 'A',
    }),
  ).toThrow('一括編集は1000行');
});

test('computed decimal filters and sorting retain twenty-digit precision and signed zero equality', () => {
  const { store, id } = setup('MONEY', 6);
  const query = { filters: '{"0":""}', sort: 'MONEY_TASK.EXACT' };
  const all = store.applicationDetail(
    id,
    'MONEY_INQUIRY',
    'tasks',
    { TENANT: '2026', CODE: 'A' },
    query,
  );
  expect(all.records.map((row) => row.key.SEQ)).toEqual(['1', '2', '3', '5', '6', '4']);
  expect(
    store
      .applicationList(id, 'MONEY_COMPUTED', { filters: '{"0":"","4":"999999999999999999.13"}' })
      .records.map((row) => row.key.SEQ),
  ).toEqual(['4', '4']);
  expect(store.applicationList(id, 'MONEY_COMPUTED', { filters: '{"0":"","4":"0"}' }).total).toBe(
    10,
  );
});

test('XF100 click ordering uses typed values and returns to the definition order with the same filter', async () => {
  const { store, id } = setup('SortCycle', 4);
  try {
    const input = { filters: '{"0":"","3":"a計画"}' };
    const run = (sort?: string, direction: 'asc' | 'desc' = 'asc') =>
      store
        .applicationList(id, 'SortCycle_COMPUTED', { ...input, sort, direction })
        .records.map(({ key }) => key.SEQ);
    expect(run()).toEqual(['1', '2', '3', '4']); // RANK(D) is computed.
    expect(run('SortCycle_TASK.EXACT', 'desc')).toEqual(['4', '2', '3', '1']);
    expect(run('SortCycle_TASK.EXACT')).toEqual(['1', '2', '3', '4']);
    expect(run('SortCycle_TASK.LABEL', 'desc')).toEqual(['4', '3', '2', '1']);
    expect(run()).toEqual(['1', '2', '3', '4']);
  } finally {
    await store.closeExecutions();
  }
});

test('XF100 reads all computed candidates beyond 1000 while detail predicates retain their bounds', () => {
  const { store, id } = setup('BOUND', 501);
  const all = store.applicationList(id, 'BOUND_COMPUTED', { readAll: true });
  expect(all.readCount).toBe(1002);
  expect(all.total).toBe(944);
  expect(store.applicationList(id, 'BOUND_COMPUTED', { filters: '{"2":"500"}' }).total).toBe(4);
  expect(
    store.applicationDetail(
      id,
      'BOUND_INQUIRY',
      'tasks',
      { TENANT: '2026', CODE: 'A' },
      { filters: '{"2":"500"}' },
    ).total,
  ).toBe(2);
}, 60000);
