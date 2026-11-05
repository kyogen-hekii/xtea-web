import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  type ModelFunction,
  type RecordValues,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { capacityDefinition, capacityRow } from '../../../tools/capacity-workload';
import { ProjectStore } from './index';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { bindSession, newRuntimeSession } from './application-session';
import { RuleExecution } from './application-rule-execution';
import { applicationList, applicationListAsync, applicationBatchRows } from './application-runtime';

const types = [
  'CHAR',
  'VARCHAR',
  'LONG VARCHAR',
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'REAL',
  'DOUBLE',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'BOOLEAN',
];
function setup(
  type: ModelFunction['type'] = 'XF100',
  imported = false,
  allTypes = false,
  count = '0',
) {
  let definition: ApplicationDefinition = capacityDefinition(true);
  for (const fn of definition.documents[0]!.functions.filter((fn) =>
    ['XF100', 'XF110'].includes(fn.type),
  ))
    fn.attributes.InitialReadCount = count;
  if (allTypes) {
    const table = definition.documents[0]!.tables[0]!;
    table.fields.push(
      ...types.map((type, index) => ({
        ...newField('F' + index, type),
        type,
        size: 40,
        scale: 2,
      })),
    );
  }
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Plain import',
      files: [
        {
          name: 'plain.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(definition.documents[0]!)).toString(
            'base64',
          ),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const document = definition.documents[0]!,
    table = document.tables[0]!;
  const fn = document.functions.find((f) => f.type === type)!;
  if (type === 'XF100') fn.attributes.ParmType = 'COLUMNS';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-plain-list-')));
  const id = store.create({ name: 'Plain equivalence' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, document, 1), document);
  const physical = quoteIdentifier(physicalTable(db, document.id, table.id));
  transaction(db, () => {
    const fields = table.fields;
    const insert = db.prepare(
      `INSERT INTO ${physical} (${fields.map((f) => quoteIdentifier(f.id)).join(',')}) VALUES (${fields.map(() => '?').join(',')})`,
    );
    const token = db.prepare('INSERT INTO xtea_app_versions VALUES (?,?,?,?)');
    for (let i = 0; i < 61; i++) {
      const row: RecordValues = capacityRow(i);
      for (const [index, type] of types.entries()) {
        const numeric = /INT|DECIMAL|NUMERIC|REAL|FLOAT|DOUBLE/.test(type);
        const integer = /INT/.test(type);
        const strictNumber = integer || ['REAL', 'DOUBLE', 'BOOLEAN'].includes(type);
        row['F' + index] =
          i % 4 === 0
            ? null
            : i % 4 === 1
              ? strictNumber
                ? null
                : ''
              : type === 'BOOLEAN'
                ? '1'
                : numeric
                  ? type === 'BIGINT'
                    ? '9007199254740993'
                    : integer
                      ? '12'
                      : '12.25'
                  : '\u0001 \tUnicode\u3000 e\u0301\u{2000b} \r\n';
      }
      insert.run(
        ...fields.map((field) => (field.id === 'ID' ? BigInt(i + 1) : (row[field.id] ?? null))),
      );
      if (i % 2) token.run(document.id, table.id, JSON.stringify([String(i + 1)]), 'token-' + i);
    }
  });
  const rawRows = db.prepare(`SELECT * FROM ${physical} ORDER BY ID`);
  rawRows.setReadBigInts(true);
  const audit = () => ({
    rows: rawRows.all(),
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY record_key').all(),
  });
  return { definition, store, id, db, document, table, fn, physical, audit };
}

for (const type of ['XF100', 'XF110'] as const)
  for (const imported of [false, true])
    for (const count of ['0', '7'])
      test(`${type} ${imported ? 'imported' : 'authored'} readCount=${count}: same definition plain/interpreted complete pages, late states, order, blocks and audit are equivalent`, () => {
        const f = setup(type, imported, !imported, count);
        const fast = new RuleExecution(f.db, f.document, f.fn.id);
        const oracle = new RuleExecution(f.db, f.document, f.fn.id);
        const eligible = vi.spyOn(fast, 'plainListReadPlan');
        vi.spyOn(oracle, 'plainListReadPlan').mockReturnValue(undefined);
        try {
          const before = f.audit();
          for (const query of [
            {},
            { offset: 50 },
            { sort: 'ITEMS.TITLE', direction: 'desc' as const },
            { search: '00002' },
            { search: 'no-matching-plain-row' },
          ]) {
            const actual = applicationList(f.db, f.fn.id, query, fast, true);
            const expected = applicationList(f.db, f.fn.id, query, oracle, true);
            expect(actual).toEqual(expected);
            expect(eligible.mock.results.at(-1)!.value).toBeTypeOf('function');
            for (const [index, row] of actual.records.entries()) {
              const other = expected.records[index]!;
              expect(fast.states(row.values, true)).toEqual(oracle.states(other.values, true));
              expect(fast.columnReplyValues(row.values)).toEqual(row.replyValues);
              expect(fast.columnReadNulls(row.values)).toEqual(row.replyReadNulls);
              expect(fast.assignedSources(row.values)).toEqual([]);
            }
          }
          for (const offset of [0, 7, 56]) {
            const actual = applicationList(f.db, f.fn.id, { offset }, fast);
            const expected = applicationList(f.db, f.fn.id, { offset }, oracle);
            expect(actual).toEqual(expected);
          }
          expect(f.audit()).toEqual(before);
        } finally {
          fast.close();
          oracle.close();
          f.db.close();
        }
      });

test('plain retired snapshots are detached, alias/rebind aware and failure/close fenced; final active guest binding is unchanged', () => {
  const f = setup();
  const rules = new RuleExecution(f.db, f.document, f.fn.id);
  const oracle = new RuleExecution(f.db, f.document, f.fn.id);
  vi.spyOn(oracle, 'plainListReadPlan').mockReturnValue(undefined);
  try {
    const page = applicationList(f.db, f.fn.id, {}, rules, true);
    applicationList(f.db, f.fn.id, {}, oracle, true);
    const first = page.records[0]!,
      values = first.values;
    const expected = oracle.states({}); // Unknown host scopes do not acquire row state.
    expect(expected).toEqual({});
    const snapshot = rules.states(values, true);
    values['ITEMS.TITLE'] = 'mutated DTO';
    first.replyValues!['ITEMS.TITLE'] = 'mutated reply';
    snapshot.ITEMS_TITLE!.color = 'red';
    snapshot.ITEMS_TITLE!.valueList!.push('mutated');
    expect(rules.states(values).ITEMS_TITLE).toMatchObject({
      value: capacityRow(0).TITLE,
      color: 'black',
      valueList: [],
    });
    const alias = { ...values };
    rules.transferScope(values, alias);
    expect(rules.states(alias)).toEqual(rules.states(values));
    for (const vm of [rules, oracle])
      vm.run(
        [
          {
            id: 'check',
            name: '',
            event: '',
            phase: '',
            attributes: {},
            text:
              'if(ITEMS_ID.value!==61 || ITEMS_TITLE.value!==' +
              JSON.stringify(capacityRow(60).TITLE) +
              ")throw Error('final active row');",
          },
        ],
        'tail',
      );
    // Arbitrary guest execution permanently invalidates plain-read eligibility.
    expect(rules.plainListReadPlan(f.table, f.fn)).toBeUndefined();
    rules.initialize(f.table, { ID: '1', TITLE: 'revived', AMOUNT: '2' }, alias);
    for (const scope of [values, alias])
      expect(rules.states(scope).ITEMS_TITLE!.value).toBe('revived');
    const retired = page.records[1]!.values;
    Reflect.set(rules, 'vmFailure', 'failed owner');
    expect(() => rules.states(retired)).toThrow('failed owner');
    expect(() => rules.binaryDisplayValues(retired)).toThrow('failed owner');
    Reflect.set(rules, 'vmFailure', undefined);
    rules.close();
    expect(() => rules.states(retired)).toThrow('終了したルール実行');
  } finally {
    rules.close();
    oracle.close();
    f.db.close();
  }
});

test('plain async retained reads equal the interpreter; later selection, paging and stale offers keep captured revisions', async () => {
  const f = setup();
  const fast = new RuleExecution(f.db, f.document, f.fn.id);
  const oracle = new RuleExecution(f.db, f.document, f.fn.id);
  vi.spyOn(oracle, 'plainListReadPlan').mockReturnValue(undefined);
  try {
    await fast.enableAsync(async () => {
      throw Error('unexpected control');
    });
    await oracle.enableAsync(async () => {
      throw Error('unexpected control');
    });
    expect(await applicationListAsync(f.db, f.fn.id, {}, fast, true)).toEqual(
      await applicationListAsync(f.db, f.fn.id, {}, oracle, true),
    );
    const state = await f.store.startExecution(
      f.id,
      f.fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const first = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
    const tail = f.store.queryExecution(
      f.id,
      state.id,
      state.pending!.stepId,
      { offset: first.readCount, more: true },
      'owner',
    );
    expect(tail.records.map((row) => row.key.ID)).toEqual(
      Array.from({ length: 11 }, (_, i) => String(i + 51)),
    );
    const cached = f.store.queryExecution(f.id, state.id, state.pending!.stepId, {}, 'owner');
    expect(cached.records).toEqual(first.records);
    expect(cached).toMatchObject({
      readCount: 61,
      loadedCount: 61,
      hasMore: false,
      missingCount: 0,
    });
    const old = first.records[0]!;
    expect(() =>
      f.store.replyExecution(
        f.id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          selection: { key: old.key, revision: '0'.repeat(64) },
        },
        'owner',
      ),
    ).toThrow(/変更|再検索/);
    const done = await f.store.replyExecution(
      f.id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        selection: { key: old.key, revision: old.revision },
      },
      'owner',
    );
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      'ITEMS.ID': 1,
      'ITEMS.TITLE': capacityRow(0).TITLE,
      'ITEMS.AMOUNT': 0.25,
    });
    const interpreted = vi
      .spyOn(RuleExecution.prototype, 'plainListReadPlan')
      .mockReturnValue(undefined);
    try {
      const next = await f.store.startExecution(
        f.id,
        f.fn.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      );
      const page = f.store.queryExecution(f.id, next.id, next.pending!.stepId, {}, 'owner');
      expect(page).toEqual(first);
      const other = await f.store.replyExecution(
        f.id,
        next.id,
        {
          stepId: next.pending!.stepId,
          cancel: false,
          values: {},
          selection: { key: page.records[0]!.key, revision: page.records[0]!.revision },
        },
        'owner',
      );
      expect(other.status, other.error).toBe('completed');
      expect(other.result).toEqual(done.result);
      expect(interpreted).toHaveBeenCalled();
    } finally {
      interpreted.mockRestore();
    }
    expect(f.audit().history).toEqual([]);
  } finally {
    fast.close();
    oracle.close();
    f.db.close();
  }
});

test('plain XF110 offers transition to the same live editing owners as interpreted offers', async () => {
  const f = setup('XF110');
  const fast = new RuleExecution(f.db, f.document, f.fn.id);
  const oracle = new RuleExecution(f.db, f.document, f.fn.id);
  vi.spyOn(oracle, 'plainListReadPlan').mockReturnValue(undefined);
  try {
    const before = f.audit();
    await fast.enableAsync(async () => {
      throw Error('unexpected control');
    });
    await oracle.enableAsync(async () => {
      throw Error('unexpected control');
    });
    const actual = await applicationListAsync(f.db, f.fn.id, {}, fast, true);
    const expected = await applicationListAsync(f.db, f.fn.id, {}, oracle, true);
    fast.setBatchEditing(true);
    oracle.setBatchEditing(true);
    const edited = await applicationBatchRows(
      f.db,
      f.fn.id,
      [actual.records[0]!, actual.records[60]!],
      fast,
    );
    const other = await applicationBatchRows(
      f.db,
      f.fn.id,
      [expected.records[0]!, expected.records[60]!],
      oracle,
    );
    expect(edited).toEqual(other);
    for (const [index, row] of edited.entries())
      expect(fast.states(row.values, true)).toEqual(oracle.states(other[index]!.values, true));
    expect(f.audit()).toEqual(before);
  } finally {
    fast.close();
    oracle.close();
    f.db.close();
  }
});

test('eligibility rejects every observable definition category and editing/read owner', () => {
  const f = setup();
  const rules = new RuleExecution(f.db, f.document, f.fn.id);
  const script = { id: 's', name: '', event: 'AR', phase: 'AR()', attributes: {}, text: '' };
  try {
    expect(rules.plainListReadPlan(f.table, f.fn)).toBeTypeOf('function');
    for (const field of [
      { ...newField('V', 'V'), virtual: true },
      ...['BYTEA', 'BINARY', 'VARBINARY', 'BLOB'].map((type) => ({ ...newField('V', 'V'), type })),
    ])
      expect(
        rules.plainListReadPlan({ ...f.table, fields: [...f.table.fields, field] }, f.fn),
      ).toBeUndefined();
    expect(rules.plainListReadPlan({ ...f.table, scripts: [script] }, f.fn)).toBeUndefined();
    expect(rules.plainListReadPlan(f.table, { ...f.fn, scripts: [script] })).toBeUndefined();
    expect(
      rules.plainListReadPlan(f.table, { ...f.fn, filters: [f.fn.columns[0]!] }),
    ).toBeUndefined();
    expect(
      rules.plainListReadPlan(
        { ...f.table, references: [f.document.tables[1]!.references[0]!] },
        f.fn,
      ),
    ).toBeUndefined();
    for (const type of ['XF200', 'XF300', 'XF310', 'XF390'] as const)
      expect(rules.plainListReadPlan(f.table, { ...f.fn, type })).toBeUndefined();
    f.document.scripts.push({ ...script, event: 'ScriptFunctions' });
    expect(rules.plainListReadPlan(f.table, f.fn)).toBeUndefined();
    f.document.scripts = [];
    rules.setBatchEditing(true);
    expect(rules.plainListReadPlan(f.table, f.fn)).toBeUndefined();
  } finally {
    rules.close();
    f.db.close();
  }
});
