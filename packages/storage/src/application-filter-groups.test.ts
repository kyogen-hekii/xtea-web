import { describe, expect, test } from 'vitest';
import type { BatchDialog, ExecutionState, ExecutionReply } from '@xtea/model';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  batchFilterGroupsFixture,
  filterGroupsFixture,
} from '../../../tests/fixtures/filter-groups';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(
  prefix = 'FILTER',
  configure?: (f: ReturnType<typeof filterGroupsFixture>) => void,
  count = 4,
) {
  const f = filterGroupsFixture(prefix);
  configure?.(f);
  const root = mkdtempSync(join(tmpdir(), 'xtea-filter-groups-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, prefix);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const rows = quote(physicalTable(db, prefix, f.table.id));
  const parents = quote(physicalTable(db, prefix, f.header.id));
  transaction(db, () => {
    db.prepare('INSERT INTO ' + parents + ' (TENANT,CODE,TITLE) VALUES (?,?,?)').run(
      2026,
      'A'.padEnd(8),
      'Alpha Plan',
    );
    db.prepare('INSERT INTO ' + parents + ' (TENANT,CODE,TITLE) VALUES (?,?,?)').run(
      2026,
      'B'.padEnd(8),
      'Other Plan',
    );
    const insert = db.prepare(
      'INSERT INTO ' + rows + ' (YEAR,OWNER,SEQ,LABEL,COST,DAY,STAMP) VALUES (?,?,?,?,?,?,?)',
    );
    for (const owner of ['A', 'B'])
      for (let seq = 0; seq <= count; seq++)
        insert.run(
          2026,
          owner.padEnd(8),
          seq,
          seq === 1 ? 'Alpha' : seq === 2 ? 'Beta' : seq === 3 ? null : '',
          seq === 1 ? '-1.00' : seq === 2 ? '0.00' : '1.00',
          seq % 2 ? '2028-02-29' : '2028-03-01',
          '2028-02-29 12:30:00',
        );
  });
  const query = (values: Record<string, string | null> = {}, extra = {}) => {
    const q = { filters: JSON.stringify(values), ...extra };
    store.applicationList(id, f.list.id, { ...q, offset: 0, readAll: true });
    return store.applicationList(id, f.list.id, q);
  };
  const seqs = (values: Record<string, string | null>) =>
    query(values).records.map((row) => row.key.SEQ);
  return { ...f, store, id, db, rows, query, seqs };
}

test('active consecutive OR skips blank filters, AND preserves fixed predicates, refer filters and pagination (renamed IDs)', () => {
  const f = setup('DifferentIDs', undefined, 65);
  try {
    expect(f.seqs({ 0: 'Alpha', 2: 'Beta' })).toEqual(['1', '2', '1', '2']);
    expect(f.seqs({ 0: 'Alpha', 2: 'Beta', 3: '0', 6: 'alpha' })).toEqual(['2']);
    const empty = { 0: "''", 6: 'alpha' };
    const first = f.query(empty);
    const next = f.query(empty, { offset: 50 });
    expect(first.total).toBe(63);
    expect(first.records).toHaveLength(50);
    expect(next.records).toHaveLength(13);
    expect(new Set([...first.records, ...next.records].map((row) => row.key.SEQ)).size).toBe(63);
    expect(first.records.every((row) => row.key.OWNER === 'A' && row.key.SEQ !== '0')).toBe(true);
    expect(f.seqs({ 0: "' OR 1=1 --" })).toEqual([]);
  } finally {
    f.db.close();
  }
}, 30000);

test('SQL and evaluated OR sequences stay independent when specified filters interleave, across ordinary and retained owners', async () => {
  const f = setup(
    'InterleavedIDs',
    (f) => {
      f.list.filters = [
        f.filter('LABEL', 'physical A', 'EQ,VALUE(Alpha)'),
        f.filter('project.TITLE', 'refer A', 'EQ,VALUE(Alpha Plan)'),
        f.filter('LABEL', 'physical B', 'EQ,VALUE(Beta)'),
        f.filter('project.TITLE', 'refer B', 'EQ,VALUE(Other Plan)'),
      ];
      f.detail.filters = structuredClone(f.list.filters);
      f.document.functions.find((fn) => fn.type === 'XF310')!.details[0]!.filters = structuredClone(
        f.list.filters,
      );
      const root = structuredClone(f.root);
      root.id += '_HEADER';
      root.scripts[0]!.text = `instance.parmMap.put('TENANT',2026); instance.parmMap.put('CODE','A'); instance.callFunction('${f.inquiry.id}');`;
      f.document.functions.push(root);
    },
    65,
  );
  try {
    // Include rows that would escape if either OR branch lost the fixed predicate.
    f.db.exec(
      'UPDATE ' + f.rows + " SET LABEL = CASE WHEN SEQ % 2 = 1 THEN 'Alpha' ELSE 'Beta' END",
    );
    const values = { 0: 'Alpha', 1: 'Alpha Plan', 2: 'Beta', 3: 'Other Plan' };
    const first = f.query(values);
    const next = f.query(values, { offset: 50 });
    const last = f.query(values, { offset: 100 });
    expect([first.total, next.total, last.total]).toEqual([130, 130, 130]);
    expect([first.records.length, next.records.length, last.records.length]).toEqual([50, 50, 30]);
    const all = [...first.records, ...next.records, ...last.records];
    expect(new Set(all.map((row) => JSON.stringify(row.key))).size).toBe(130);
    expect(all.every((row) => row.key.SEQ !== '0')).toBe(true);
    // Literal reviewed reproduction: LABEL Alpha / TITLE Alpha Plan / LABEL Beta.
    expect(f.query({ ...values, 3: '' }).total).toBe(65);
    // An omitted filter on this path still does not split its active sequence.
    expect(f.query({ ...values, 1: '' }).total).toBe(65);
    const parent = { TENANT: '2026', CODE: 'A' };
    const detailFirst = f.store.applicationDetail(f.id, f.inquiry.id, f.detail.id, parent, {
      filters: JSON.stringify(values),
    });
    const detailLast = f.store.applicationDetail(f.id, f.inquiry.id, f.detail.id, parent, {
      filters: JSON.stringify(values),
      offset: 50,
    });
    expect([detailFirst.total, detailLast.total]).toEqual([65, 65]);
    expect([detailFirst.records.length, detailLast.records.length]).toEqual([50, 15]);
    expect(
      [...detailFirst.records, ...detailLast.records].every(
        (row) => row.key.OWNER === 'A' && row.key.SEQ !== '0',
      ),
    ).toBe(true);
    expect(f.store.applicationAggregate(f.id, 'InterleavedIDs_BATCH', parent).rows).toHaveLength(
      65,
    );

    const state = await f.store.startExecution(
      f.id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    const held = f.store.queryExecution(
      f.id,
      state.id,
      state.pending!.stepId,
      { filters: JSON.stringify(values), readAll: true },
      'owner',
    );
    expect(held.total).toBe(130);
    expect(held.records).toHaveLength(50);
    const heldLast = f.store.queryExecution(
      f.id,
      state.id,
      state.pending!.stepId,
      { filters: JSON.stringify(values), offset: 100 },
      'owner',
    );
    expect(heldLast.records).toHaveLength(30);
    await f.store.cancelExecution(f.id, state.id, 'owner');

    let headerState = await f.store.startExecution(
      f.id,
      f.root.id + '_HEADER',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(headerState.status, headerState.error).toBe('waiting');
    const headerRefresh = randomUUID();
    headerState = await f.store.replyExecution(
      f.id,
      headerState.id,
      {
        stepId: headerState.pending!.stepId,
        cancel: false,
        values: {},
        action: 'headerQuery',
        query: {
          filters: JSON.stringify(values),
          offset: 0,
          search: '',
          direction: 'asc',
          refresh: headerRefresh,
          readAll: true,
        },
      },
      'owner',
    );
    const queried = await f.store.replyExecution(
      f.id,
      headerState.id,
      {
        stepId: headerState.pending!.stepId,
        cancel: false,
        values: {},
        action: 'headerQuery',
        query: {
          filters: JSON.stringify(values),
          offset: 50,
          search: '',
          direction: 'asc',
          refresh: headerRefresh,
        },
      },
      'owner',
    );
    if (queried.pending?.dialog.kind !== 'header') throw new Error('header expected');
    expect(queried.pending.dialog.page!.total).toBe(65);
    expect(queried.pending.dialog.page!.records).toHaveLength(15);
    await f.store.cancelExecution(f.id, headerState.id, 'owner');
  } finally {
    f.db.close();
  }
}, 30000);

describe.each(['XF100', 'XF110'] as const)('%s typed filter contract', (type) => {
  const configureType = (f: ReturnType<typeof filterGroupsFixture>) => {
    f.list.type = type;
  };

  test('IGNORE_IF_ZERO follows pinned source: zero is specified, blank/null are omitted, negative/nonzero are compared', () => {
    const f = setup('ZERO', (f) => {
      configureType(f);
      f.list.filters[3]!.options = 'EQ,IGNORE_IF_ZERO';
    });
    try {
      expect(f.seqs({ 3: '0' })).toEqual(['2', '2']);
      expect(f.seqs({ 3: '-0.00' })).toEqual(['2', '2']);
      expect(f.seqs({ 3: '' })).toHaveLength(8);
      expect(f.seqs({ 3: null })).toHaveLength(8);
      expect(f.seqs({ 3: '-1' })).toEqual(['1', '1']);
      expect(f.seqs({ 3: '1' })).toEqual(['3', '4', '3', '4']);
    } finally {
      f.db.close();
    }
  });

  test.each(['EQ', 'NE', 'GE', 'GT', 'LE', 'LT'] as const)(
    'typed numeric comparison %s is shared by physical and evaluated columns',
    (operand) => {
      const f = setup('NUM' + operand, (f) => {
        configureType(f);
        f.table.fields.push({
          ...f.table.fields.find((field) => field.id === 'COST')!,
          id: 'CALC',
          virtual: true,
        });
        f.table.scripts.push({
          id: 'calc',
          name: '',
          event: 'AR',
          phase: 'BR()',
          attributes: {},
          text: `${f.table.id}_CALC.value = ${f.table.id}_COST.value;`,
        });
        f.list.filters = [
          f.filter('COST', 'physical', operand),
          f.filter('CALC', 'virtual', operand),
        ];
      });
      try {
        const expected = {
          EQ: ['2', '2'],
          NE: ['1', '3', '4', '1', '3', '4'],
          GE: ['2', '3', '4', '2', '3', '4'],
          GT: ['3', '4', '3', '4'],
          LE: ['1', '2', '1', '2'],
          LT: ['1', '1'],
        }[operand];
        expect(f.seqs({ 0: '0' })).toEqual(expected);
        expect(f.seqs({ 1: '0' })).toEqual(expected);
        expect(() => f.query({ 0: 'not a number' })).toThrow();
      } finally {
        f.db.close();
      }
    },
  );

  test('temporal normalized operands and prefix, string prefix/contains and null/quoted-empty distinction', () => {
    const f = setup('TYPES', (f) => {
      configureType(f);
      f.list.filters = [
        f.filter('DAY', 'date', 'GE'),
        f.filter('STAMP', 'datetime', 'GENERIC'),
        f.filter('LABEL', 'prefix', 'GENERIC'),
        f.filter('LABEL', 'contains', 'SCAN'),
        f.filter('LABEL', 'not empty', 'NE'),
      ];
    });
    try {
      expect(f.seqs({ 0: '2028/03/01' })).toEqual(['2', '4', '2', '4']);
      expect(f.seqs({ 1: '2028/02/29 12' })).toHaveLength(8);
      expect(f.seqs({ 1: '2028-03' })).toEqual([]);
      expect(f.seqs({ 2: 'al' })).toEqual(['1', '1']);
      expect(f.seqs({ 3: 'ET' })).toEqual(['2', '2']);
      // Native physical SQL uses LIKE patterns; evaluated columns use literal String.contains.
      expect(f.seqs({ 3: '%' })).toHaveLength(6);
      expect(f.seqs({ 2: "''" })).toHaveLength(6);
      expect(f.seqs({ 4: "''" })).toEqual(['1', '2', '1', '2']);
      expect(f.seqs({ 4: null })).toHaveLength(8);
      expect(() => f.query({ 0: 'not a date' })).toThrow('日時');
      expect(() => f.query({ 0: '2028-02-30' })).toThrow('日時');
      expect(() => f.query({ 1: '2028-99' })).toThrow('日時');
    } finally {
      f.db.close();
    }
  });

  test('REFLECT ordering is after primary BR(), after reference AR, before terminal AR(), then reapplied; no persistence', () => {
    const f = setup('REFLECTION', configureType);
    try {
      const count = f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n;
      const page = f.query({ 4: 'filter input', 5: 'refer input' });
      expect(page.total).toBe(8);
      expect(page.records[0]!.values).toMatchObject({
        'REFLECTION_TASK.INPUT': 'filter input',
        'project.ECHO': 'refer input',
        'REFLECTION_TASK.TRACE':
          'primary:blank|refer:filter input|terminal:filter input:refer input',
      });
      expect(f.query({}).records[0]!.values['REFLECTION_TASK.INPUT']).toBe('terminal rule');
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(count);
      expect(f.db.prepare('SELECT LABEL FROM ' + f.rows + ' WHERE SEQ=1').get()!.LABEL).toBe(
        'Alpha',
      );
    } finally {
      f.db.close();
    }
  });
});

test('ordinary XF300 tabs, retained XF100 and retained XF300 tabs share evaluation and reflection', async () => {
  const f = setup('OWNERS', (f) => {
    const root = structuredClone(f.root);
    root.id += '_HEADER';
    root.scripts[0]!.text = `instance.parmMap.put('TENANT', 2026); instance.parmMap.put('CODE','A'); instance.callFunction('${f.inquiry.id}');`;
    f.document.functions.push(root);
    f.inquiry.details.push({ ...structuredClone(f.detail), id: 'second', name: 'Second tab' });
  });
  try {
    const values = { 0: 'Alpha', 2: 'Beta', 3: '0', 4: 'held', 5: 'ref' };
    const ordinary = f.store.applicationDetail(
      f.id,
      f.inquiry.id,
      f.detail.id,
      { TENANT: '2026', CODE: 'A' },
      { filters: JSON.stringify(values) },
    );
    expect(ordinary.records.map((row) => row.key.SEQ)).toEqual(['2']);
    expect(ordinary.records[0]!.values['OWNERS_TASK.INPUT']).toBe('held');
    const state = await f.store.startExecution(
      f.id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const page = f.store.queryExecution(
      f.id,
      state.id,
      state.pending!.stepId,
      { filters: JSON.stringify(values) },
      'owner',
    );
    expect(page.records.map((row) => row.key.SEQ)).toEqual(['2', '2']);
    expect(page.records[0]!.values['OWNERS_TASK.INPUT']).toBe('held');
    await f.store.cancelExecution(f.id, state.id, 'owner');
    const headerState = await f.store.startExecution(
      f.id,
      f.root.id + '_HEADER',
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(headerState.status, headerState.error).toBe('waiting');
    expect(headerState.pending?.dialog.kind).toBe('header');
    const switched = await f.store.replyExecution(
      f.id,
      headerState.id,
      {
        stepId: headerState.pending!.stepId,
        cancel: false,
        values: {},
        action: 'headerTab',
        source: 'second',
      },
      'owner',
    );
    const queried = await f.store.replyExecution(
      f.id,
      headerState.id,
      {
        stepId: switched.pending!.stepId,
        cancel: false,
        values: {},
        action: 'headerQuery',
        query: { filters: JSON.stringify(values), search: '', offset: 0, direction: 'asc' },
      },
      'owner',
    );
    if (queried.pending?.dialog.kind !== 'header') throw new Error('header expected');
    expect(queried.pending.dialog.tab).toBe('second');
    expect(queried.pending.dialog.page!.records[0]!.values['OWNERS_TASK.INPUT']).toBe('held');
  } finally {
    f.db.close();
  }
});

test.each(['XF100', 'XF110'] as const)(
  '%s REFLECT can target a physical column without changing data; existing XF310 aggregate filters use the same read pipeline',
  (type) => {
    const f = setup('OTHEROWNERS', (f) => {
      f.list.type = type;
      f.list.filters = [f.filter('LABEL', 'reflect physical', 'REFLECT')];
      const aggregate = f.document.functions.find((fn) => fn.type === 'XF310')!;
      aggregate.details[0]!.filters = [
        f.filter('COST', 'zero', 'EQ,IGNORE_IF_ZERO,VALUE(0)'),
        f.filter('INPUT', 'reflect', 'REFLECT,VALUE(aggregate input)'),
      ];
    });
    try {
      const page = f.query({ 0: 'display only' });
      expect(page.total).toBe(8);
      expect(
        page.records.every((row) => row.values['OTHEROWNERS_TASK.LABEL'] === 'display only'),
      ).toBe(true);
      expect(f.db.prepare('SELECT LABEL FROM ' + f.rows + ' WHERE SEQ=1').get()!.LABEL).toBe(
        'Alpha',
      );
      const aggregate = f.store.applicationAggregate(f.id, 'OTHEROWNERS_BATCH', {
        TENANT: '2026',
        CODE: 'A',
      });
      expect(aggregate.rows.map((row) => row.key.SEQ)).toEqual(['2']);
      expect(aggregate.rows[0]!.values['OTHEROWNERS_TASK.INPUT']).toBe('aggregate input');
    } finally {
      f.db.close();
    }
  },
);

test('XF100 evaluated plain text uses native trim and UTF-16 prefix while physical LIKE keeps wildcards', () => {
  const f = setup('TrimmedText', (f) => {
    f.list.filters = [
      f.filter('project.TITLE', 'title', 'GENERIC'),
      f.filter('project.TITLE', 'literal', 'SCAN'),
      f.filter('LABEL', 'sql wildcard', 'SCAN'),
    ];
  });
  try {
    const parents = quote(physicalTable(f.db, f.document.id, f.header.id));
    f.db.prepare(`UPDATE ${parents} SET TITLE=? WHERE CODE=?`).run('\tßx\r', 'A'.padEnd(8));
    expect(f.seqs({ 0: 'ss' })).toEqual([]);
    expect(f.seqs({ 0: 'ssx' })).toEqual([]);
    expect(f.seqs({ 0: 'ß' })).toEqual(['1', '2', '3', '4']);
    expect(f.seqs({ 1: 'SSX', 2: '_lph%' })).toEqual(['1']);
    expect(f.seqs({ 1: '%' })).toEqual([]);
  } finally {
    f.db.close();
  }
});

test('XF100 prompt text vectors retain exact evaluated case and SQL OR grouping', () => {
  const f = setup('PromptVectors', (f) => {
    f.list.filters = [
      f.filter('LABEL', 'label', 'EQ,PROMPT_CALL(Child)'),
      f.filter('project.TITLE', 'title', 'EQ,PROMPT_CALL(Child)'),
      f.filter('SEQ', 'sequence', 'EQ,PROMPT_CALL(Child)'),
    ];
  });
  try {
    expect(f.seqs({ 0: 'Alpha;Beta', 1: ';Alpha Plan;other plan;' })).toEqual(['1', '2']);
    expect(f.seqs({ 0: 'Alpha;Beta', 1: 'alpha plan;Other Plan' })).toEqual(['1', '2']);
    expect(f.seqs({ 0: "''" })).toEqual([]);
    expect(() => f.seqs({ 2: '1;2' })).toThrow('複数値');
  } finally {
    f.db.close();
  }
});

test.each(['SCAN', 'GENERIC'] as const)(
  'XF100 prompt %s distinguishes native SQL patterns from evaluated literal tokens',
  (operand) => {
    const f = setup('PromptPatterns', (f) => {
      f.list.filters = [
        f.filter('LABEL', 'label', `${operand},PROMPT_CALL(Child)`),
        f.filter('project.TITLE', 'title', `${operand},PROMPT_CALL(Child)`),
      ];
    });
    try {
      expect(f.seqs({ 0: 'lph' })).toEqual(['1', '1']); // single physical LIKE surrounds the token
      expect(f.seqs({ 0: 'Al;Be' })).toEqual([]); // vector tokens are verbatim SQL patterns
      expect(f.seqs({ 0: 'Al%;Be_a' })).toEqual(['1', '2', '1', '2']);
      expect(f.seqs({ 1: 'alpha; Other' })).toEqual([]); // case and spaces in tokens are significant
      expect(f.seqs({ 1: '%;Plan' })).toHaveLength(operand === 'SCAN' ? 8 : 0);
      expect(f.seqs({ 1: 'Alpha;Other' })).toHaveLength(8);
      expect(() => f.seqs({ 0: ';;' })).toThrow('候補呼出の検索値');
    } finally {
      f.db.close();
    }
  },
);

describe.each(['XF100', 'XF110'] as const)('%s additional filter contract', (type) => {
  test('evaluated text equality folds case and treats initialized NULL as quoted empty', () => {
    const f = setup('TEXTS', (f) => {
      f.list.type = type;
      f.table.fields.push({
        ...f.table.fields.find((field) => field.id === 'INPUT')!,
        id: 'EMPTY',
      });
      f.list.filters = [
        f.filter('EMPTY', 'empty', 'EQ'),
        f.filter('project.TITLE', 'title', 'EQ'),
        f.filter('project.TITLE', 'contains', 'SCAN'),
      ];
    });
    try {
      expect(f.seqs({ 0: "''", 1: 'alpha plan' })).toEqual(['1', '2', '3', '4']);
      expect(f.seqs({ 0: 'not empty' })).toEqual([]);
      expect(f.seqs({ 2: '%' })).toEqual([]);
      expect(f.seqs({ 0: null })).toHaveLength(8);
    } finally {
      f.db.close();
    }
  });

  test('native source-row blocks keep progress with predicates and display-only reflection', () => {
    const f = setup('BLOCKS', (f) => {
      f.list.type = type;
      f.list.attributes.InitialReadCount = '1';
    });
    try {
      const first = f.query({ 0: 'Beta', 4: 'input' });
      // Physical filters narrow the source SQL; reflection never does.
      expect(first.readCount).toBe(1);
      expect(first.hasMore).toBe(true);
      expect(first.records[0]!.values['BLOCKS_TASK.INPUT']).toBe('input');
      const next = f.query({ 0: 'Beta', 4: 'input' }, { offset: 1, more: true });
      expect(next.readCount).toBe(1);
      expect(next.hasMore).toBe(false);
      expect(next.records[0]!.key.OWNER).toBe('B');
    } finally {
      f.db.close();
    }
  });

  test('timestamp comparison segment boundaries and full second equality normalize stored fractional zero', () => {
    const f = setup('STAMPS', (f) => {
      f.list.type = type;
      f.list.filters = ['EQ', 'NE', 'GE', 'GT', 'LE', 'LT'].map((operand) =>
        f.filter('STAMP', operand, operand),
      );
    });
    try {
      expect(f.seqs({ 0: '2028-02-29 12:30:00.0' })).toHaveLength(8);
      expect(f.seqs({ 1: '2028-02-29 12:30:00' })).toHaveLength(0);
      expect(f.seqs({ 2: '2028-02' })).toHaveLength(8);
      expect(f.seqs({ 3: '2028-02' })).toHaveLength(0);
      expect(f.seqs({ 4: '2028-02' })).toHaveLength(8);
      expect(f.seqs({ 5: '2028-02' })).toHaveLength(0);
    } finally {
      f.db.close();
    }
  });

  test('server rejects malformed filter indices, forged locked conditions and operand/type incompatibilities', () => {
    const f = setup('INVALID', (f) => {
      f.list.type = type;
      f.list.filters[3]!.options = 'GE,VALUE(0),NON_EDITABLE,IGNORE_IF_ZERO';
    });
    try {
      expect(() => f.query({ 99: 'x' })).toThrow('定義にない');
      expect(() => f.query({ 3: '-1' })).toThrow('変更不可');
      const definition = f.store.application(f.id).definition;
      definition.documents[0]!.functions.find((fn) => fn.id === f.list.id)!.filters[3]!.options =
        'SCAN';
      const saved = f.store.saveApplication(f.id, 1, definition);
      expect(saved.issues.some((issue) => issue.message.includes('検索演算子'))).toBe(true);
      const before = f.query({});
      expect(() => f.store.applyApplication(f.id, 2, 'INVALID')).toThrow('検索演算子');
      expect(f.store.application(f.id).activeRevision).toBe(1);
      expect(f.query({})).toEqual(before);
    } finally {
      f.db.close();
    }
  });
});

test.each(['BatchGroups', 'RenamedBatchGroups'])(
  'XF110 %s ordinary/retained groups, pagination, REFLECT lifetime and edit reread',
  async (prefix) => {
    const f = setup(
      prefix,
      (f) => {
        const batch = batchFilterGroupsFixture(prefix);
        f.list.type = batch.list.type;
        f.list.buttons = batch.list.buttons;
        f.list.columns = batch.list.columns;
        f.table.fields = batch.table.fields;
        f.table.scripts = batch.table.scripts;
        f.list.filters[1] = f.filter('project.TITLE', 'interleaved refer', 'SCAN');
        f.list.filters[0]!.options = 'SCAN';
        f.list.filters[2]!.options = 'SCAN';
      },
      65,
    );
    const start = () =>
      f.store.startExecution(
        f.id,
        f.root.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
    const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          ...input,
        },
        'owner',
      );
    const dialog = (state: ExecutionState) => {
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('batch');
      return state.pending!.dialog as BatchDialog;
    };
    try {
      const history = f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n;
      const values = { 0: "''", 2: 'Beta', 1: 'alpha', 4: 'selection input', 5: 'selection refer' };
      // Same SQL OR despite the specified refer filter; fixed SEQ and refer AND survive.
      const ordinary = f.query(values);
      const tail = f.query(values, { offset: 50 });
      expect([ordinary.total, tail.total, ordinary.records.length, tail.records.length]).toEqual([
        64, 64, 50, 14,
      ]);
      expect(
        [...ordinary.records, ...tail.records].every(
          (row) => row.key.OWNER === 'A' && row.key.SEQ !== '0',
        ),
      ).toBe(true);
      let state = await start();
      const refresh = randomUUID();
      state = await reply(state, {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          filters: JSON.stringify(values),
          offset: 0,
          refresh,
          readAll: true,
        },
      });
      expect(dialog(state).page!.records.map((row) => row.key)).toEqual(
        ordinary.records.map((row) => row.key),
      );
      expect(dialog(state).page!.total).toBe(64);
      const selected = dialog(state).page!.records[0]!;
      expect(selected.values[prefix + '_TASK.TRACE']).toBe(
        'primary:blank|refer:selection input|terminal:selection input:selection refer',
      );
      state = await reply(state, {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          filters: JSON.stringify(values),
          offset: 50,
          refresh,
        },
      });
      expect(dialog(state).page!.records.map((row) => row.key)).toEqual(
        tail.records.map((row) => row.key),
      );
      state = await reply(state, {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          filters: JSON.stringify({
            0: 'Alpha',
            2: 'Beta',
            3: '0',
            4: 'new input',
            5: 'new refer',
          }),
          offset: 0,
          refresh: randomUUID(),
        },
      });
      expect(dialog(state).page!.records.map((row) => row.key.SEQ)).toEqual(['2', '2']);
      expect(dialog(state).page!.records[0]!.values[prefix + '_TASK.INPUT']).toBe('new input');
      state = await reply(state, {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          filters: JSON.stringify({ 0: 'Alpha', 4: '', 5: null }),
          offset: 0,
          refresh: randomUUID(),
        },
      });
      expect(dialog(state).page!.records[0]!.values[prefix + '_TASK.INPUT']).toBe('terminal rule');
      // Reflection is selection-only. Checked rows are fetched from DB, not copied from offers.
      state = await reply(state, {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          filters: JSON.stringify({ 4: 'held input', 5: 'held refer' }),
          offset: 0,
          refresh: randomUUID(),
        },
      });
      const offer = dialog(state).page!.records[0]!;
      const next = dialog(state).buttons.find((button) => button.action === 'NEXT')!;
      state = await reply(state, {
        action: 'batchButton',
        source: next.id,
        selections: [{ key: offer.key, revision: offer.revision }],
      });
      expect(dialog(state).stage).toBe('edit');
      const edit = dialog(state).rows[0]!;
      expect(edit.values[prefix + '_TASK.ENTRY']).toBe('edit:blank:Alpha');
      expect(edit.values[prefix + '_TASK.TRACE']).toBe('primary:blank|refer:|terminal::rule');
      expect(edit.values[prefix + '_TASK.INPUT']).toBe('terminal rule');
      expect(edit.values['project.ECHO']).toBe('rule');
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      const prev = dialog(state).buttons.find((button) => button.action === 'PREV')!;
      state = await reply(state, { action: 'batchButton', source: prev.id });
      expect(dialog(state).page!.records[0]!.values[prefix + '_TASK.INPUT']).toBe('held input');
      await f.store.cancelExecution(f.id, state.id, 'owner');
      expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(history);
      expect(f.db.prepare('SELECT LABEL FROM ' + f.rows + ' WHERE SEQ=1').get()!.LABEL).toBe(
        'Alpha',
      );
    } finally {
      f.db.close();
    }
  },
  30000,
);

test('XF110 typed REFLECT validates values before rules and never contributes a predicate', () => {
  const f = setup('ReflectTypes', (f) => {
    f.list.type = 'XF110';
    f.list.filters = [
      f.filter('COST', 'amount reflection', 'REFLECT,IGNORE_IF_ZERO'),
      f.filter('DAY', 'date reflection', 'REFLECT'),
      f.filter('STAMP', 'timestamp reflection', 'REFLECT'),
    ];
  });
  try {
    const history = f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n;
    const page = f.query({ 0: '0', 1: '2028-03-01', 2: '2028-03-01 09:00:00' });
    expect(page.total).toBe(8);
    expect(
      page.records.every(
        (row) =>
          row.values['ReflectTypes_TASK.COST'] === '0.00' &&
          row.values['ReflectTypes_TASK.DAY'] === '2028-03-01',
      ),
    ).toBe(true);
    expect(() => f.query({ 0: 'NaN' })).toThrow();
    expect(() => f.query({ 1: '2028-02-30' })).toThrow();
    expect(() => f.query({ 2: '2028-03-01 99:00:00' })).toThrow();
    expect(f.query({ 0: null, 1: '', 2: null }).records[0]!.values['ReflectTypes_TASK.COST']).toBe(
      '-1.00',
    );
    expect(f.db.prepare('SELECT COST FROM ' + f.rows + ' WHERE SEQ=1').get()!.COST).toBe('-1.00');
    expect(f.db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(history);
  } finally {
    f.db.close();
  }
});
