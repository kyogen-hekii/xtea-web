import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import type { ApplicationDefinition } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import { promptListFixture } from '../../../tests/fixtures/prompt-list';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { filterPromptLists } from './application-prompt-list';

function setup(prefix = 'Prompt', imported = false) {
  const fixture = promptListFixture(prefix);
  let definition: ApplicationDefinition = fixture.definition;
  if (imported) {
    const tables = fixture.document.tables
      .map(
        (table) =>
          `<Table ID="${table.id}" Name="${table.name}">${table.fields.map((field) => `<Field ID="${field.id}" Name="${field.name}" Type="${field.type}" Size="${field.size}" Decimal="${field.scale}" Nullable="${field.nullable ? 'T' : 'F'}" TypeOptions="${field.attributes.TypeOptions ?? ''}"/>`).join('')}<Key Type="PK" Fields="${table.keys[0]!.fields.join(';')}"/>${table.references.map((ref) => `<Refer ToTable="${ref.target}" TableAlias="${ref.alias}" WithKeyFields="${ref.fields.map((field) => table.id + '.' + field).join(';')}" ToKeyFields="${ref.targetFields.join(';')}" Fields="${ref.displayFields.join(';')}"/>`).join('')}</Table>`,
      )
      .join('');
    const fn = fixture.list;
    const xml = `<System Name="Imported prompt lists" UserVariantsTable="${fixture.codes.id}">${tables}<Function ID="${fn.id}" Type="XF100" Name="${fn.name}" PrimaryTable="${fn.table}">${fn.columns.map((field) => `<Column DataSource="${field.source}"/>`).join('')}${fn.filters.map((field) => `<Filter DataSource="${field.source}" Caption="${field.caption}" FieldOptions="${field.options}"/>`).join('')}</Function></System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'Imported prompts',
      files: [{ name: 'prompts.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
  }
  const document = definition.documents[0]!;
  const dir = mkdtempSync(join(tmpdir(), 'xtea-prompt-list-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'prompt lists' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const db = openDatabase(join(dir, id, 'data.sqlite3'));
  const physical = (name: string) => quote(physicalTable(db, document.id, name));
  const codes = physical(fixture.codes.id);
  const addCode = db.prepare(
    'INSERT INTO ' + codes + ' (IDUSERKUBUN,KBUSERKUBUN,TXUSERKUBUN,SQLIST) VALUES (?,?,?,?)',
  );
  addCode.run('STATE'.padEnd(16), 'Z'.padEnd(8), ' 最後 ', 20);
  addCode.run('STATE'.padEnd(16), 'A'.padEnd(8), ' 受付 ', 10);
  addCode.run('OTHER'.padEnd(16), 'A'.padEnd(8), '他区分', 1);
  db.prepare('INSERT INTO ' + physical(fixture.header.id) + ' (ID) VALUES (?)').run('H'.padEnd(8));
  const lookup = physical(fixture.lookup.id);
  const addLookup = db.prepare('INSERT INTO ' + lookup + ' (ID,TITLE) VALUES (?,?)');
  addLookup.run(1, 'Same');
  addLookup.run(2, 'Same');
  addLookup.run(3, 'Zulu');
  addLookup.run(4, null);
  const rows = physical(fixture.rows.id);
  const addRow = db.prepare(
    'INSERT INTO ' + rows + ' (ID,OWNER,TERM,STATE,CHANNEL,REF) VALUES (?,?,?,?,?,?)',
  );
  addRow.run('1'.padEnd(8), 'H'.padEnd(8), 'Alpha', 'A'.padEnd(8), 'beta', 1);
  addRow.run('2'.padEnd(8), 'H'.padEnd(8), 'Alpine', 'Z'.padEnd(8), 'alpha', 2);
  addRow.run('3'.padEnd(8), 'H'.padEnd(8), 'Alpha', 'Z'.padEnd(8), 'beta', 3);
  addRow.run('4'.padEnd(8), 'H'.padEnd(8), null, 'A'.padEnd(8), 'beta', 4);
  return { ...fixture, document, definition, store, db, id, rowsSql: rows, codesSql: codes };
}

test('record-based decimal candidates use numeric rather than TEXT order', () => {
  const f = setup('DecimalChoices');
  try {
    // Exact decimal storage uses TEXT; exercise the typed ordering on that carrier.
    const physical = quote(physicalTable(f.db, f.document.id, f.rows.id));
    f.db.exec(`UPDATE ${physical} SET TERM=(CASE WHEN ID='1       ' THEN '10.00' ELSE '2.00' END)`);
    const table = structuredClone(f.rows);
    Object.assign(
      table.fields.find(({ id }) => id === 'TERM')!,
      { type: 'DECIMAL', scale: 2, size: 9 },
    );
    const fn = { ...f.list, filters: [f.list.filters[0]!] };
    expect(
      filterPromptLists(f.db, f.document, table, fn)['0']?.items.map(({ value }) => value),
    ).toEqual(['2.00', '10.00']);
  } finally {
    f.db.close();
  }
});

test.each([
  ['Renamed', false],
  ['DifferentShape', true],
] as const)(
  'all prompt modes use trusted active sources for %s web/imported definitions and persist options',
  (prefix, imported) => {
    const f = setup(prefix, imported);
    try {
      const metadata = f.store.applicationFieldOptions(f.id, f.list.id).filterMetadata!;
      expect(metadata.filterPromptLists).toEqual({
        0: {
          mode: 'assist',
          source: 'records',
          items: ['', 'Alpha', 'Alpine'].map((value) => ({ value, label: value })),
        },
        1: {
          mode: 'optional',
          source: 'kubun',
          items: [
            { value: 'A', label: '受付' },
            { value: 'Z', label: '最後' },
          ],
        },
        2: {
          mode: 'required',
          source: 'values',
          items: ['beta', 'alpha', 'beta'].map((value) => ({ value, label: value })),
        },
        3: {
          mode: 'optional',
          source: 'records',
          items: ['', 'Same', 'Same', 'Zulu'].map((value) => ({ value, label: value })),
        },
      });
      expect(metadata.filterDefaults).toMatchObject({ 0: '', 1: '', 2: 'beta', 3: '' });
      expect(f.store.applicationList(f.id, f.list.id, {}).total).toBe(3);
      expect(
        f.store
          .applicationList(f.id, f.list.id, { filters: '{"0":"Al","1":"Z","2":"beta","3":""}' })
          .records.map((row) => row.key),
      ).toEqual([{ ID: '3' }]);
      expect(
        f.store.applicationList(f.id, f.list.id, { filters: '{"0":"free text","2":"beta"}' }).total,
      ).toBe(0);
      for (const filters of [
        '{"1":"foreign"}',
        '{"2":""}',
        '{"2":null}',
        '{"2":"foreign"}',
        '{"3":"Foreign"}',
        '{"99":"A"}',
      ])
        expect(() => f.store.applicationList(f.id, f.list.id, { filters })).toThrow();
      for (const parameters of [
        JSON.stringify({ [f.rows.id + '.CHANNEL']: '' }),
        '{"FOREIGN.FIELD":"A"}',
      ])
        expect(() => f.store.applicationList(f.id, f.list.id, { parameters })).toThrow();
      const saved = f.store
        .application(f.id)
        .definition.documents[0]!.functions.find((fn) => fn.id === f.list.id)!;
      expect(saved.filters.map((filter) => filter.options)).toEqual(
        f.list.filters.map((filter) => filter.options),
      );
      f.db
        .prepare(
          'DELETE FROM ' + quote(physicalTable(f.db, f.document.id, f.lookup.id)) + ' WHERE ID=3',
        )
        .run();
      expect(() => f.store.applicationList(f.id, f.list.id, { filters: '{"3":"Zulu"}' })).toThrow(
        '候補',
      );
    } finally {
      f.db.close();
    }
  },
);

test('empty optional and required candidates, aliases, precedence, types, NULLs and unsupported sources are explicit', () => {
  const f = setup();
  try {
    const rows = f.document.tables.find((table) => table.id === f.rows.id)!;
    const list = f.document.functions.find((fn) => fn.id === f.list.id)!;
    const state = rows.fields.find((field) => field.id === 'STATE')!;
    const originalFilters = structuredClone(f.list.filters);
    state.attributes.TypeOptions = 'VALUES(other),KUBUN(EMPTY)';
    list.filters = [
      { ...f.list.filters[1]!, options: 'PROMPT_LIST1' },
      { ...f.list.filters[1]!, options: 'PROMPT_LIST2' },
    ];
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.document.id);
    expect(
      f.store.applicationFieldOptions(f.id, f.list.id).filterMetadata?.filterPromptLists,
    ).toMatchObject({
      0: { mode: 'optional', source: 'kubun', items: [] },
      1: { mode: 'required', source: 'kubun', items: [] },
    });
    expect(f.store.applicationList(f.id, f.list.id, {}).total).toBe(0);
    expect(() => f.store.applicationList(f.id, f.list.id, { filters: '{"1":""}' })).toThrow('候補');
    state.attributes.TypeOptions = 'VALUES(other),KUBUN(EMPTY),BOOLEAN(Y;N)';
    expect(filterPromptLists(f.db, f.document, rows, list)['0']).toMatchObject({
      source: 'boolean',
      items: [{ value: 'Y' }, { value: 'N' }],
    });
    state.attributes.TypeOptions = '';
    list.filters = [{ ...originalFilters[3]!, source: f.lookup.id + '.TITLE' }];
    expect(() => filterPromptLists(f.db, f.document, rows, list)).toThrow('ありません');
    list.filters = [{ ...originalFilters[0]!, source: 'names.ID' }];
    expect(
      filterPromptLists(f.db, f.document, rows, list)['0']?.items.map((item) => item.value),
    ).toEqual(['1', '2', '3', '4']);
    list.filters[0]!.options = 'PROMPT_LIST2';
    rows.references[0]!.alias = 'renamed';
    expect(() => filterPromptLists(f.db, f.document, rows, list)).toThrow('ありません');
    rows.references[0]!.alias = 'names';
    const lookup = f.document.tables.find((table) => table.id === f.lookup.id)!;
    lookup.attributes.DB = 'external';
    expect(() => filterPromptLists(f.db, f.document, rows, list)).toThrow('サブDB');
    f.document.editorSystem = {
      format: 1,
      printFonts: [],
      subDBs: [
        {
          id: 'external',
          attributes: { ID: 'external', Name: 'jdbc:postgresql://remote.invalid/legacy' },
        },
      ],
    };
    expect(() => filterPromptLists(f.db, f.document, rows, list)).toThrow(
      /PostgreSQLのサーバー割当がありません: external/,
    );
    f.document.editorSystem.subDBs[0]!.attributes.Name = 'jdbc:oracle:other';
    expect(() => filterPromptLists(f.db, f.document, rows, list)).toThrow(
      /external: 対応していないDB方言/,
    );
    lookup.fields.find(({ id }) => id === 'ID')!.virtual = true;
    expect(() => filterPromptLists(f.db, f.document, rows, list)).toThrow(/仮想SQL、D8.*names.ID/);
    lookup.fields.find(({ id }) => id === 'ID')!.attributes.TypeOptions = 'VALUES(2;10)';
    expect(filterPromptLists(f.db, f.document, rows, list)['0']).toMatchObject({
      mode: 'required',
      source: 'values',
      items: [{ value: '2' }, { value: '10' }],
    });
    expect(filterPromptLists(f.db, f.document, rows, { ...list, filters: [] })).toEqual({});
  } finally {
    f.db.close();
  }
});

test('retained XF100 selection and XF300 detail tabs validate candidates and reject stale or foreign ownership', async () => {
  const f = setup();
  try {
    const state = await f.store.startExecution(
      f.id,
      f.start.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
    expect(state.pending.dialog.metadata?.filterPromptLists?.['2']?.mode).toBe('required');
    const query = { filters: '{"1":"Z","2":"alpha"}' };
    expect(
      f.store
        .queryExecution(f.id, state.id, state.pending.stepId, query, 'owner')
        .records.map((row) => row.key),
    ).toEqual([{ ID: '2' }]);
    expect(() =>
      f.store.queryExecution(f.id, state.id, state.pending!.stepId, query, 'foreign'),
    ).toThrow();
    expect(() => f.store.queryExecution(f.id, state.id, 'stale-step', query, 'owner')).toThrow();
    expect(() =>
      f.store.queryExecution(
        f.id,
        state.id,
        state.pending!.stepId,
        { filters: '{"2":"unknown"}' },
        'owner',
      ),
    ).toThrow('候補');
    const done = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(done.status).toBe('completed');
    expect(() =>
      f.store.queryExecution(f.id, state.id, state.pending!.stepId, query, 'owner'),
    ).toThrow();
    for (const tab of ['items', 'other']) {
      const page = f.store.applicationDetail(f.id, f.inquiry.id, tab, { ID: 'H' }, query);
      expect(page.filterPromptLists?.['2']?.mode).toBe('required');
      expect(page.records.map((row) => row.key)).toEqual([{ ID: '2' }]);
      expect(() =>
        f.store.applicationDetail(
          f.id,
          f.inquiry.id,
          tab,
          { ID: 'H' },
          { filters: '{"3":"foreign"}' },
        ),
      ).toThrow('候補');
    }
    f.store.saveApplication(f.id, 1, f.definition);
    f.store.applyApplication(f.id, 2, f.document.id);
    expect(() =>
      f.store.startExecution(
        f.id,
        f.list.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'owner',
      ),
    ).toThrow();
  } finally {
    f.db.close();
  }
});
