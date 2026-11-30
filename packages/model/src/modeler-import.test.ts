import { expect, test } from 'vitest';
import { newDocument, newField, newTable } from './application';
import { previewModelerBulkList as bulk } from './modeler-bulk-list';
import { previewModelerSqlImport as sql, defaultAuditFields } from './modeler-sql-import';
import { previewModelerMerge as merge } from './modeler-merge';
import { saveSubsystem } from './modeler-subsystems';
import { parseCreateTable, sqlTokenSpans } from './sql-ddl';
import { generateModelerDdl, generateModelerSqliteDdl, modelerDdlSettings } from './modeler-ddl';

test('M36 imports bit data declarations and same-batch ALTER foreign keys, not arbitrary ALTER', () => {
  const base = design();
  const text = `CREATE TABLE Parent (a CHAR(4) FOR BIT DATA PRIMARY KEY);
    CREATE TABLE Child (a CHAR(4) FOR BIT DATA, b VARCHAR(40) FOR BIT DATA, c LONG VARCHAR FOR BIT DATA);
    ALTER TABLE Child ADD CONSTRAINT fk_child FOREIGN KEY (a) REFERENCES Parent ON DELETE CASCADE;`;
  const result = sql(base, { group: 'G', domains: true, hideFields: '', text });
  expect(result.log.filter((entry) => entry.level === 'error')).toEqual([]);
  expect(result.document!.domains?.entries.map((entry) => entry.sqlExpression)).toEqual([
    'CHAR(4) FOR BIT DATA',
    'VARCHAR(40) FOR BIT DATA',
    'LONG VARCHAR FOR BIT DATA',
  ]);
  const ddl = generateModelerDdl(result.document!).sql;
  expect(ddl).toContain('VARCHAR(40) FOR BIT DATA');
  expect(result.document!.relationships[0]?.attributes.WebForeignKeyName).toBe('fk_child');
  expect(ddl).toMatch(/FK__CHILD[\s\S]*FOREIGN KEY[\s\S]*ON DELETE CASCADE/);
  expect(() =>
    parseCreateTable('ALTER TABLE Child ADD FOREIGN KEY (a) REFERENCES Parent'),
  ).toThrow();
  for (const unsafe of [
    'ALTER TABLE Child ADD COLUMN Other CHAR(4)',
    'ALTER TABLE Missing ADD FOREIGN KEY (a) REFERENCES Parent',
  ]) {
    expect(
      sql(base, { group: 'G', domains: true, hideFields: '', text: text + unsafe }).document,
    ).toBeUndefined();
  }
  expect(base.tables).toEqual([]);
});

test('preserves explicit character units and several ALTER foreign keys in one statement', () => {
  const text = `CREATE TABLE Parent (id CHAR(4 BYTE) PRIMARY KEY);
    CREATE TABLE Child (a CHAR(4 BYTE), b CHAR(4 BYTE), label VARCHAR2(12 CHAR));
    ALTER TABLE Child ADD CONSTRAINT fk_a FOREIGN KEY (a) REFERENCES Parent,
      ADD CONSTRAINT fk_b FOREIGN KEY (b) REFERENCES Parent;`;
  const options = { group: 'G', domains: true, hideFields: '', text };
  const result = sql(design(), options);
  expect(result.log.filter(({ level }) => level === 'error')).toEqual([]);
  expect(result.document!.relationships.map((item) => item.attributes.WebForeignKeyName)).toEqual([
    'fk_a',
    'fk_b',
  ]);
  expect(generateModelerDdl(result.document!).sql).toContain('VARCHAR2(12 CHAR)');
  expect(generateModelerSqliteDdl(result.document!).sql).toBe('');
  expect(sql(design(), { ...options, domains: false }).document).toBeUndefined();
  expect(() => parseCreateTable('CREATE TABLE A (id CHAR(4 BYTE))')).toThrow();
});

const design = () =>
  saveSubsystem(newDocument('design', 'design', 'Design'), {
    id: 'G',
    sortKey: 'stock',
    name: 'Stock',
  });

test('M15 updates by visible ID, falls back to name and preserves interior blanks and other lists', () => {
  const doc = design();
  doc.tables = [
    { ...newTable('12', 'First'), code: 'ONE', description: 'retain', group: 'G' },
    { ...newTable('13', 'Second'), code: 'TWO', group: 'G' },
    { ...newTable('14', 'Elsewhere'), code: 'ONE' },
  ];
  const before = structuredClone(doc);
  const result = bulk(doc, {
    kind: 'table',
    parent: 'G',
    mode: 'update',
    text: '\uFEFFONE\tRenamed\r\nTWO\t\tChanged\r\n\t\tNo target\r\nNEW\tBrand new\r\n\tName only',
  });
  expect(result.log.map(({ line, level }) => [line, level])).toEqual([
    [1, 'change'],
    [2, 'change'],
    [3, 'warning'],
    [4, 'change'],
    [5, 'change'],
  ]);
  expect(
    result.document?.tables.map((item) => [item.id, item.code, item.name, item.description]),
  ).toEqual([
    ['12', 'ONE', 'Renamed', 'retain'],
    ['13', 'TWO', 'Second', 'Changed'],
    ['14', 'ONE', 'Elsewhere', ''],
    ['1', 'NEW', 'Brand new', ''],
    ['2', '', 'Name only', ''],
  ]);
  const renamed = bulk(result.document!, {
    kind: 'table',
    parent: 'G',
    mode: 'update',
    text: 'ONE_NEW\tRenamed',
  });
  expect(renamed.document?.tables[0]).toMatchObject({ id: '12', code: 'ONE_NEW' });
  expect(renamed.log[0]).toMatchObject({ line: 1, level: 'warning' });
  expect(doc).toEqual(before);
});

test('M15 refuses cross-match collisions, ambiguous IDs and duplicate rows without a candidate', () => {
  const doc = design();
  doc.tables = [newTable('A', 'Alpha'), newTable('B', 'Beta')];
  const bulkInput = { kind: 'table', parent: '', mode: 'update' } as const;
  expect(bulk(doc, { ...bulkInput, text: 'C\tNew\nA\tBeta' })).toMatchObject({
    log: [
      { line: 1, level: 'change' },
      { line: 2, level: 'error' },
    ],
  });
  expect(bulk(doc, { ...bulkInput, text: 'C\tNew\nC\tNew' }).document).toBeUndefined();
  expect(bulk(doc, { ...bulkInput, mode: 'add', text: 'Z\tBeta' }).document).toBeUndefined();
  doc.tables.push({ ...newTable('foreign', 'Other'), code: 'A' });
  expect(bulk(doc, { ...bulkInput, text: 'A\tAlpha' }).document).toBeUndefined();
});

test('M15 distinguishes empty names in list add from ID-only TXT rows', () => {
  const doc = design();
  const options = {
    kind: 'table',
    parent: 'G',
    text: 'ID_ONLY\t\tDraft note\nNAMED\tNamed',
  } as const;
  const add = bulk(doc, { ...options, mode: 'add' });
  expect(add.log[0]).toMatchObject({ line: 1, level: 'warning' });
  expect(add.document?.tables.map((item) => item.code)).toEqual(['NAMED']);
  const update = bulk(doc, { ...options, mode: 'update' });
  expect(update.document?.tables[0]).toMatchObject({
    code: 'ID_ONLY',
    name: '新しいテーブル',
    description: 'Draft note',
    keys: [{ type: 'PK', fields: [] }],
  });
});

test('M15 field aliases leave the native field/key ID intact; role and task use canonical owners', () => {
  const doc = design();
  doc.tables = [
    {
      ...newTable('T', 'Table'),
      fields: [{ ...newField('10', 'First'), attributes: { Alias: 'A' } }],
      keys: [{ id: '1', type: 'PK', fields: ['10'] }],
    },
  ];
  const fields = bulk(doc, {
    kind: 'field',
    parent: 'T',
    mode: 'update',
    text: 'B\tFirst\tNote\nC\tNew',
  }).document!;
  expect(fields.tables[0]!.fields.map((item) => [item.id, item.attributes.Alias])).toEqual([
    ['10', 'B'],
    ['1', 'C'],
  ]);
  expect(fields.tables[0]!.keys).toEqual(doc.tables[0]!.keys);
  const withRole = bulk(fields, {
    kind: 'Role',
    parent: '',
    mode: 'add',
    text: 'R\tPlanner',
  }).document!;
  const role = withRole.nativeDefinitions!.entries.find((item) => item.kind === 'Role')!;
  const withTask = bulk(withRole, {
    kind: 'Task',
    parent: role.id,
    mode: 'add',
    text: 'T\tPlan',
  }).document!;
  expect(withTask.nativeDefinitions!.entries).toContainEqual(
    expect.objectContaining({
      kind: 'Task',
      attributes: expect.objectContaining({ RoleID: role.attributes.ID, SortKey: 'T' }),
    }),
  );
  const updated = bulk(withTask, {
    kind: 'Task',
    parent: role.id,
    mode: 'update',
    text: 'T\tPlan revised\tNew description',
  }).document!;
  const task = withTask.nativeDefinitions!.entries.find((item) => item.kind === 'Task')!;
  expect(updated.nativeDefinitions!.entries).toContainEqual({
    ...task,
    attributes: { ...task.attributes, Name: 'Plan revised', Descriptions: 'New description' },
  });
  expect(updated.nativeDefinitions!.entries.find((item) => item.id === role.id)).toEqual(role);
});

test('M36 parses multiple statements with shared E18 quoting, type sizing, defaults and forward FK', () => {
  const result = sql(design(), {
    group: 'G',
    domains: true,
    hideFields: defaultAuditFields,
    text: `-- ; comment\r\nCREATE TABLE Child (\n parent_id INTEGER REFERENCES Parent(id),\n RecordCreateDTTM TIMESTAMP, note VARCHAR(30) DEFAULT 'a;b');\nCREATE TABLE Parent (id INTEGER PRIMARY KEY, fee NUMERIC(12,3), UNIQUE(fee));`,
  });
  expect(result.log.filter((item) => item.level === 'error')).toEqual([]);
  const doc = result.document!;
  const [child, parent] = doc.tables;
  expect(child?.fields[0]?.domainId).toBe(parent?.fields[0]?.domainId);
  expect(child?.fields[1]?.attributes.ShowOnModel).toBe('false');
  expect(child?.fields[2]?.attributes.Default).toBe("'a;b'");
  expect(parent?.fields[1]).toMatchObject({ type: 'NUMERIC', size: 12, scale: 3 });
  expect(doc.relationships[0]).toMatchObject({ from: 'Parent', to: 'Child', type: 'REFFER' });
  expect(doc.diagrams[0]?.nodes.map((node) => node.table)).toEqual(['Child', 'Parent']);
  expect(
    parseCreateTable('CREATE TABLE Child (parent_id INTEGER REFERENCES Parent(id))').notices,
  ).toHaveLength(1);
  expect(() =>
    parseCreateTable('CREATE TABLE A (id INTEGER); CREATE TABLE B (id INTEGER)'),
  ).toThrow('1文');
  expect(
    sqlTokenSpans("-- comment\r A /* ; */ 'b;b';").map(({ text, start }) => [text, start]),
  ).toEqual([
    ['A', 12],
    ["'b;b'", 22],
  ]);
});

test('M36 imports Modeler dialect types without extending E18; nonrepresentable forms refuse the batch', () => {
  const input = { group: 'G', domains: true, hideFields: 'audit' };
  const text = `CREATE TABLE Mixed (
    id INT(11) PRIMARY KEY, score NUMBER(12,3), tag VARCHAR2(56),
    initials NATIONAL CHARACTER(8), ok BOOL, bytes RAW(20), audit DATETIME,
    body LONGTEXT, payload BYTEA, rate FLOAT(24)
  );`;
  const result = sql(design(), { ...input, text });
  expect(result.log.filter((item) => item.level === 'error')).toEqual([]);
  expect(
    result.document?.tables[0]?.fields.map(({ type, size, scale }) => [type, size, scale]),
  ).toEqual([
    ['INTEGER', 10, 0],
    ['NUMBER', 12, 3],
    ['VARCHAR2', 56, 0],
    ['NCHAR', 8, 0],
    ['BOOLEAN', 0, 0],
    ['RAW', 20, 0],
    ['DATETIME', 0, 0],
    ['LONGTEXT', 0, 0],
    ['BYTEA', 0, 0],
    ['FLOAT', 24, 0],
  ]);
  expect(result.document?.domains?.entries.map((item) => item.sqlExpression)).toContain(
    'NUMBER(12,3)',
  );
  for (const invalid of [
    "n ENUM('x')",
    'n INT UNSIGNED',
    'n SERIAL',
    'n INT CHECK(n>0)',
    'n NCHAR(10 BYTE)',
  ]) {
    const preview = sql(design(), {
      ...input,
      text: `${text}\nCREATE TABLE Broken (\n${invalid}\n);`,
    });
    expect(preview.document).toBeUndefined();
    expect(preview.log.at(-1)).toMatchObject({ level: 'error', line: 7 });
  }
  expect(() => parseCreateTable('CREATE TABLE T (col VARCHAR2(8))')).toThrow('未対応の型');
});

test('M36 keeps explicit temporal precision and default-equivalent FK modifiers', () => {
  const result = sql(design(), {
    group: 'G',
    domains: true,
    hideFields: '',
    text: `CREATE TABLE Parent (id INTEGER PRIMARY KEY, body NATIONAL CHARACTER LARGE OBJECT, payload BINARY LARGE OBJECT, stamp TIMESTAMP(6) WITH TIME ZONE);
      CREATE TABLE Child (parent INTEGER REFERENCES Parent MATCH SIMPLE ON DELETE NO ACTION NOT DEFERRABLE INITIALLY IMMEDIATE);`,
  });
  expect(result.log.filter(({ level }) => level === 'error')).toEqual([]);
  expect(result.document?.domains?.entries.map(({ sqlExpression }) => sqlExpression)).toContain(
    'TIMESTAMP(6) WITH TIME ZONE',
  );
  expect(result.document?.tables[0]?.fields.map(({ type }) => type)).toEqual([
    'INTEGER',
    'NCLOB',
    'BLOB',
    'TIMESTAMPTZ',
  ]);
  expect(result.document?.relationships).toHaveLength(1);
  expect(() => parseCreateTable('CREATE TABLE T (stamp TIMESTAMP(6))')).toThrow();
});

test('M36 retains named FK actions and deferral in design SQL, but refuses SQLite verification', () => {
  const clause = 'MATCH FULL ON DELETE SET NULL ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED';
  const result = sql(design(), {
    group: 'G',
    domains: true,
    hideFields: '',
    text: `CREATE TABLE Parent (id INTEGER PRIMARY KEY); CREATE TABLE Child (pid INTEGER CONSTRAINT FK_PARENT REFERENCES Parent ${clause});`,
  });
  expect(result.log.filter(({ level }) => level === 'error')).toEqual([]);
  const doc = result.document!;
  expect(doc.relationships[0]?.attributes).toMatchObject({
    WebForeignKeyClause: clause,
    WebForeignKeyName: 'FK_PARENT',
  });
  const settings = { ...modelerDdlSettings(doc), ignoreForeignKeys: false };
  expect(generateModelerDdl(doc, settings).sql).toContain(clause);
  expect(generateModelerSqliteDdl(doc, settings).diagnostics).toContainEqual(
    expect.objectContaining({ message: expect.stringContaining('非既定') }),
  );
  expect(
    sql(design(), {
      group: 'G',
      domains: true,
      hideFields: '',
      text: 'CREATE TABLE P (id INTEGER PRIMARY KEY); CREATE TABLE C (id INTEGER REFERENCES P MATCH PARTIAL);',
    }).document,
  ).toBeUndefined();
});

test('M36 diagnoses physical lines and refuses all additions on unknown SQL, modifiers or malformed lexemes', () => {
  const doc = design();
  const input = { group: 'G', domains: true, hideFields: '' };
  const result = sql(doc, {
    ...input,
    text: 'CREATE TABLE Good (id INTEGER);\nCREATE TABLE Bad (\n value MYSTERY\n);\nCREATE VIEW NotADesign AS SELECT 1;',
  });
  expect(result.document).toBeUndefined();
  expect(result.log.filter((item) => item.level === 'error').map((item) => item.line)).toEqual([
    3, 5,
  ]);
  expect(
    sql(doc, { ...input, text: 'CREATE TABLE Good (id INTEGER);\n/* unterminated' }).log[0]?.line,
  ).toBe(2);
  expect(
    sql(doc, {
      ...input,
      text: 'CREATE TABLE Child (id INTEGER REFERENCES Parent(id) ON DELETE CASCADE);',
    }).log.at(-1),
  ).toMatchObject({ line: 1, level: 'error' });
  expect(doc.tables).toEqual([]);
});

test('M37 merges by visible table and field IDs, remaps keys and preserves destination-only content', () => {
  const from = design(),
    to = design();
  from.tables = [
    {
      ...newTable('9', 'Supplier source'),
      code: 'SUP',
      group: 'G',
      fields: [
        { ...newField('5', 'Shared incoming'), attributes: { Alias: 'shared' } },
        { ...newField('6', 'Added'), attributes: { Alias: 'extra' } },
      ],
      keys: [{ id: '8', type: 'SK', fields: ['6'], components: [{ field: '6', ascDesc: 'D' }] }],
    },
    newTable('33', 'Unselected'),
  ];
  to.tables = [
    newTable('9', 'Same internal ID only'),
    {
      ...newTable('42', 'Supplier dest'),
      code: 'SUP',
      group: 'G',
      fields: [
        { ...newField('6', 'Shared old'), attributes: { Alias: 'shared' } },
        { ...newField('5', 'Local field'), attributes: { Alias: 'local' } },
      ],
    },
  ];
  const before = structuredClone(to);
  const result = merge(to, from, [{ kind: 'table', index: 0 }]);
  expect(result.document?.tables.map((table) => table.name)).toEqual([
    'Same internal ID only',
    'Supplier source',
  ]);
  const sup = result.document?.tables[1];
  expect(sup?.id).toBe('42');
  expect(sup?.fields.map((field) => [field.id, field.name])).toEqual([
    ['6', 'Shared incoming'],
    ['5', 'Local field'],
    ['1', 'Added'],
  ]);
  expect(sup?.keys[0]).toMatchObject({
    id: '1',
    fields: ['1'],
    components: [{ field: '1', ascDesc: 'D' }],
  });
  expect(to).toEqual(before);
  expect(
    merge({ ...to, groups: [] }, from, [{ kind: 'table', index: 0 }]).document,
  ).toBeUndefined();
  expect(merge(to, from, [{ kind: 'table', index: 1 }]).document?.tables.at(-1)).toMatchObject({
    id: '1',
    code: '33',
  });
});
