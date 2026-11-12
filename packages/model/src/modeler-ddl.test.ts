import { expect, test } from 'vitest';
import {
  newDocument,
  newField,
  newTable,
  type ModelDocument,
  type ModelField,
} from './application';
import {
  setRelationshipConditions,
  relationshipConstraintEligibility,
} from './modeler-relationship-conditions';
import {
  ddlCamelName,
  generateModelerDdl,
  generateModelerSqliteDdl,
  modelerDdlSettings,
  saveModelerDdlSettings,
} from './modeler-ddl';

function fixture(): ModelDocument {
  const doc = newDocument('design', 'design', 'DDL');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'a',
        name: 'Account',
        type: 'INTEGER',
        size: 8,
        scale: 0,
        sqlExpression: 'BIGINT',
        attributes: { Unknown: 'keep' },
      },
      {
        id: 'b',
        name: 'Period',
        type: 'String',
        size: 12,
        scale: 0,
        sqlExpression: 'VARCHAR(12)',
        attributes: {},
      },
      {
        id: 'c',
        name: 'Sequence',
        type: 'DECIMAL',
        size: 7,
        scale: 2,
        sqlExpression: 'DECIMAL(7,2)',
        attributes: {},
      },
    ],
  };
  const field = (id: string, domainId: string, name: string): ModelField => {
    const d = doc.domains!.entries.find((item) => item.id === domainId)!;
    return {
      ...newField(id, name),
      domainId,
      type: d.type,
      size: d.size,
      scale: d.scale,
      nullable: false,
      attributes: { Alias: name, Unknown: 'retain' },
    };
  };
  const parent = newTable('P', 'Parent');
  parent.attributes = { Alias: 'ParentAccounts' };
  parent.fields = [field('pa', 'a', 'AccountId'), field('pb', 'b', 'YearMonth')];
  parent.keys = [
    { id: 'p', type: 'PK', fields: ['pb', 'pa'] },
    { id: 's', type: 'SK', fields: ['pa', 'pb'] },
  ];
  const child = newTable('C', 'Child');
  child.attributes = { Alias: 'ChildAccounts' };
  child.fields = [
    field('cb', 'b', 'LocalPeriod'),
    field('ca', 'a', 'LocalAccount'),
    field('cc', 'c', 'Sequence'),
  ];
  child.fields[2]!.attributes.Default = '1.25';
  child.fields[2]!.nullable = true;
  child.keys = [
    { id: 'c', type: 'PK', fields: ['ca', 'cb', 'cc'] },
    {
      id: 'x',
      type: 'XK',
      fields: ['cc', 'ca'],
      components: [
        { field: 'cc', ascDesc: 'D', sortKey: '0010' },
        { field: 'ca', ascDesc: 'A', sortKey: '0020' },
      ],
    },
  ];
  doc.tables = [parent, child];
  doc.relationships = [
    {
      id: 'r',
      from: 'P',
      to: 'C',
      type: 'FAMILY',
      attributes: { TableKey1ID: 'p', TableKey2ID: 'c', Future: 'retain' },
    },
  ];
  return doc;
}

// The model renderer receives converted SQL from the storage runtime adapter; it cannot
// reinterpret numeric defaults in the browser. Real conversions are covered in storage.
const sqlitePreview = (doc: ModelDocument) =>
  generateModelerSqliteDdl(doc, undefined, undefined, () => "'1.25'");

test('SQLite shares domain validation and runtime affinity; ordered keys/indexes and inline FAMILY FK are executable syntax', () => {
  const doc = fixture();
  const result = sqlitePreview(doc);
  expect(result.diagnostics).toEqual([]);
  expect(result.sql).toContain('"ACCOUNT_ID" INTEGER NOT NULL');
  expect(result.sql).toContain('"SEQUENCE" TEXT DEFAULT \'1.25\' NOT NULL');
  expect(result.sql).toContain(') STRICT;');
  expect(result.sql).not.toMatch(/ALTER TABLE|COMMENT ON| BIGINT|DECIMAL\(/);
  expect(result.sql).toContain('FOREIGN KEY ("LOCAL_PERIOD", "LOCAL_ACCOUNT")');
  expect(result.structure[0]!.columns.map((field) => field.pk)).toEqual([2, 1]);
  expect(result.structure[0]!.uniques).toEqual([['ACCOUNT_ID', 'YEAR_MONTH']]);
  expect(result.structure[1]!.indexes[0]).toMatchObject({
    columns: ['SEQUENCE', 'LOCAL_ACCOUNT'],
    descending: [true, false],
  });
  expect(result.structure[1]!.foreignKeys[0]).toEqual({
    columns: ['LOCAL_PERIOD', 'LOCAL_ACCOUNT'],
    target: 'PARENT_ACCOUNTS',
    targetColumns: ['YEAR_MONTH', 'ACCOUNT_ID'],
  });
  expect(sqlitePreview(doc)).toEqual(result);
});

test.each([
  ['SMALLINT', 'INTEGER'],
  ['INTEGER', 'INTEGER'],
  ['BIGINT', 'INTEGER'],
  ['REAL', 'REAL'],
  ['DOUBLE', 'REAL'],
  ['FLOAT', 'TEXT'],
  ['BINARY', 'BLOB'],
  ['VARBINARY', 'BLOB'],
  ['BYTEA', 'BLOB'],
  ['BLOB', 'BLOB'],
  ['CHAR FOR BIT DATA', 'BLOB'],
  ['VARCHAR FOR BIT DATA', 'BLOB'],
  ['LONG VARCHAR FOR BIT DATA', 'BLOB'],
  ['VARCHAR', 'TEXT'],
  ['CHAR', 'TEXT'],
  ['LONG VARCHAR', 'TEXT'],
  ['TEXT', 'TEXT'],
  ['CLOB', 'TEXT'],
  ['DECIMAL', 'TEXT'],
  ['NUMERIC', 'TEXT'],
  ['BOOLEAN', 'TEXT'],
  ['DATE', 'TEXT'],
  ['TIME', 'TEXT'],
  ['TIMESTAMP', 'TEXT'],
  ['DATETIME', 'TEXT'],
  ['SignedNumber', 'TEXT'],
  ['UnsignedNumber', 'TEXT'],
  ['String', 'TEXT'],
  ['Date', 'TEXT'],
  ['Boolean', 'TEXT'],
  ['Object', 'TEXT'],
])('SQLite runtime affinity: %s → %s (not SQLExpression interpolation)', (type, expected) => {
  const doc = fixture();
  doc.domains!.entries[0]!.type = type;
  for (const table of doc.tables)
    for (const field of table.fields) if (field.domainId === 'a') field.type = type;
  expect(sqlitePreview(doc).structure[0]!.columns[0]!.type).toBe(expected);
  expect(sqlitePreview(doc).sql).not.toBe('');
});

test('SQLite relationship matrix preserves endpoint conditions and bidirectional reordered subtype constraints', () => {
  for (const type of ['FAMILY', 'REFFER', 'SUBTYPE'])
    for (const endpoint of ['', 'ExistWhen1', 'ExistWhen2']) {
      const doc = fixture();
      const relation = doc.relationships[0]!;
      relation.type = type;
      if (type !== 'FAMILY')
        doc.tables[1]!.keys = [
          { id: 'c', type: type === 'REFFER' ? 'FK' : 'SK', fields: ['ca', 'cb'] },
        ];
      if (endpoint) relation.attributes[endpoint] = ' ';
      const result = sqlitePreview(doc);
      expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([]);
      const count = result.structure.reduce((sum, table) => sum + table.foreignKeys.length, 0);
      expect(count).toBe(
        (endpoint === 'ExistWhen1' ? 0 : 1) +
          (type === 'SUBTYPE' && endpoint !== 'ExistWhen2' ? 1 : 0),
      );
      if (endpoint === 'ExistWhen1' || (type === 'SUBTYPE' && endpoint === 'ExistWhen2'))
        expect(result.sql).toContain(`${endpoint} により参照制約を除外`);
    }
});

test('SQLite rejects unsupported/ambiguous input atomically, leaves definition editable, and requires selected parents', () => {
  const doc = fixture();
  expect(generateModelerSqliteDdl(doc, undefined, [1]).sql).toBe('');
  doc.tables[0]!.fields[0]!.type = 'UNKNOWN';
  expect(generateModelerSqliteDdl(doc).sql).toBe('');
  const defaults = fixture();
  defaults.tables[1]!.fields[2]!.attributes.Default = "DATE '2026-01-01'";
  expect(generateModelerSqliteDdl(defaults).sql).toBe('');
  expect(defaults.tables[1]!.fields[2]!.attributes.Default).toBe("DATE '2026-01-01'");
});

test('physical shared SQL expressions, null/default, composite reordered differently named domain keys and PK/SK/XK', () => {
  const doc = fixture();
  const before = structuredClone(doc);
  const result = generateModelerDdl(doc);
  expect(result.diagnostics).toEqual([]);
  expect(result.sql).toContain('"ACCOUNT_ID" BIGINT NOT NULL');
  expect(result.sql).toContain('"SEQUENCE" DECIMAL(7,2) DEFAULT 1.25');
  expect(result.sql).not.toContain('"SEQUENCE" DECIMAL(7,2) DEFAULT 1.25 NOT NULL');
  expect(result.sql).toContain(
    'CONSTRAINT "PARENT_ACCOUNTS_PK" PRIMARY KEY ("YEAR_MONTH", "ACCOUNT_ID")',
  );
  expect(result.sql).toContain(
    'CONSTRAINT "PARENT_ACCOUNTS_SK1" UNIQUE ("ACCOUNT_ID", "YEAR_MONTH")',
  );
  expect(result.sql).toContain(
    'CREATE INDEX "CHILD_ACCOUNTS_XK1" ON "CHILD_ACCOUNTS" ("SEQUENCE" DESC, "LOCAL_ACCOUNT" ASC)',
  );
  expect(result.sql).toContain(
    'FOREIGN KEY ("LOCAL_PERIOD", "LOCAL_ACCOUNT")\n  REFERENCES "PARENT_ACCOUNTS" ("YEAR_MONTH", "ACCOUNT_ID")',
  );
  expect(result.sql.indexOf('ALTER TABLE')).toBeGreaterThan(result.sql.lastIndexOf('CREATE TABLE'));
  expect(generateModelerDdl(doc).sql).toBe(result.sql);
  expect(doc).toEqual(before);
});

test('REFFER orientation and bidirectional SUBTYPE follow referenced key order in each direction', () => {
  const doc = fixture();
  doc.tables[1]!.keys = [{ id: 'c', type: 'FK', fields: ['ca', 'cb'] }];
  doc.relationships[0]!.type = 'REFFER';
  let result = generateModelerDdl(doc);
  expect(result.diagnostics).toEqual([]);
  expect(result.sql).toContain('ALTER TABLE "CHILD_ACCOUNTS"');
  expect(result.sql).not.toContain('ALTER TABLE "PARENT_ACCOUNTS"');
  doc.relationships[0]!.type = 'SUBTYPE';
  doc.tables[1]!.keys[0]!.type = 'SK';
  result = generateModelerDdl(doc);
  expect(result.diagnostics).toEqual([]);
  expect(result.sql).toContain(
    'FOREIGN KEY ("LOCAL_PERIOD", "LOCAL_ACCOUNT")\n  REFERENCES "PARENT_ACCOUNTS" ("YEAR_MONTH", "ACCOUNT_ID")',
  );
  expect(result.sql).toContain(
    'FOREIGN KEY ("ACCOUNT_ID", "YEAR_MONTH")\n  REFERENCES "CHILD_ACCOUNTS" ("LOCAL_ACCOUNT", "LOCAL_PERIOD")',
  );
});

test('ExistWhen1 blocks forward for all native types; ExistWhen2 blocks only reverse subtype, including whitespace', () => {
  for (const type of ['FAMILY', 'REFFER', 'SUBTYPE']) {
    for (const endpoint of ['ExistWhen1', 'ExistWhen2']) {
      const doc = fixture();
      doc.relationships[0]!.type = type;
      if (type !== 'FAMILY')
        doc.tables[1]!.keys = [
          { id: 'c', type: type === 'REFFER' ? 'FK' : 'PK', fields: ['ca', 'cb'] },
        ];
      doc.relationships[0]!.attributes[endpoint] = ' ';
      const output = generateModelerDdl(doc);
      expect(output.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
      expect(output.sql.includes('ALTER TABLE "CHILD_ACCOUNTS"')).toBe(endpoint !== 'ExistWhen1');
      expect(output.sql.includes('ALTER TABLE "PARENT_ACCOUNTS"')).toBe(
        type === 'SUBTYPE' && endpoint !== 'ExistWhen2',
      );
    }
  }
});

test('M11 condition edits drive the real M35 renderer independently of nullable composite keys', () => {
  for (const type of ['FAMILY', 'REFFER', 'SUBTYPE']) {
    for (const first of ['', ' ', 'parent condition']) {
      for (const second of ['', ' ', 'child condition']) {
        let doc = fixture();
        doc.relationships[0]!.type = type;
        if (type !== 'FAMILY')
          doc.tables[1]!.keys = [
            { id: 'c', type: type === 'REFFER' ? 'FK' : 'SK', fields: ['ca', 'cb'] },
          ];
        for (const table of doc.tables) for (const field of table.fields) field.nullable = true;
        doc = setRelationshipConditions(doc, 'r', first, second);
        const expected = relationshipConstraintEligibility(doc.relationships[0]!);
        const result = generateModelerDdl(doc);
        expect(result.diagnostics.filter((issue) => issue.severity === 'error')).toEqual([]);
        expect(result.sql.includes('ALTER TABLE "CHILD_ACCOUNTS"')).toBe(expected.forward);
        expect(result.sql.includes('ALTER TABLE "PARENT_ACCOUNTS"')).toBe(expected.reverse);
      }
    }
  }
});

test('settings source defaults, legacy flags, names/aliases/case, comments escaping, delimiters and additions', () => {
  const doc = fixture();
  expect(modelerDdlSettings(doc)).toMatchObject({
    useTableName: false,
    fieldComments: '1',
    convertCamel: true,
    commentMark: '--',
    sectionMark: ';',
  });
  doc.tables[0]!.fields[0]!.name = "Account's label";
  const settings = {
    ...modelerDdlSettings(doc),
    useTableName: true,
    convertCamel: false,
    ignoreForeignKeys: true,
    fieldComments: '2',
    sectionMark: 'GO',
    additionalParameters: 'CHECK (1 = 1)',
  };
  const output = generateModelerDdl(doc, settings);
  expect(output.sql).toContain('CREATE TABLE "Parent"');
  expect(output.sql).toContain(
    'COMMENT ON COLUMN "Parent"."AccountId" IS \'Account\'\'s label\'\nGO',
  );
  expect(output.sql).toContain('CHECK (1 = 1)');
  expect(output.sql).not.toContain('ALTER TABLE');
  const inline = generateModelerDdl(doc, { ...settings, fieldComments: '1' });
  expect(inline.sql).toContain("COMMENT 'Account''s label'");
  const saved = saveModelerDdlSettings(doc, settings);
  expect(modelerDdlSettings(saved)).toEqual(settings);
  expect(saved.relationships).toBe(doc.relationships);
  expect(saved.domains).toBe(doc.domains);
  expect(saved.tables).toBe(doc.tables);
  expect(modelerDdlSettings({ ...doc, attributes: { DDLCommentWithAlias: 'true' } })).toMatchObject(
    { fieldComments: '1', commentMark: '', sectionMark: '' },
  );
  expect(
    modelerDdlSettings({ ...doc, attributes: { DDLCommentWithAlias: 'false' } }).fieldComments,
  ).toBe('0');
  expect(ddlCamelName('myHTTPServer', true)).toBe('MYHTTP_SERVER');
  expect(ddlCamelName('ABC', true)).toBe('ABC');
});

test('selection is independent of click order and warns about external CREATE dependencies', () => {
  const doc = fixture();
  expect(generateModelerDdl(doc, undefined, [1, 0]).sql).toBe(generateModelerDdl(doc).sql);
  const result = generateModelerDdl(doc, undefined, [1]);
  expect(result.sql).not.toContain('CREATE TABLE "PARENT_ACCOUNTS"');
  expect(result.sql).toContain('REFERENCES "PARENT_ACCOUNTS"');
  expect(result.diagnostics.some((d) => d.message.includes('CREATE対象外'))).toBe(true);
  for (const selection of [[], [1, 1], [-1], [2], [0.5]])
    expect(generateModelerDdl(doc, undefined, selection).sql).toBe('');
});

test('individual Web types use size/scale, source domains retain SQLExpression independent of BasicType length', () => {
  const doc = newDocument('design', 'd', 'Web');
  const table = newTable('T', 'Web');
  table.fields = [
    { ...newField('S', 'StringField'), type: 'String', size: 16 },
    { ...newField('D', 'Amount'), type: 'DECIMAL', size: 9, scale: 3 },
    { ...newField('I', 'Count'), type: 'INTEGER' },
    { ...newField('T', 'At'), type: 'DATETIME' },
  ];
  table.keys = [];
  doc.tables = [table];
  const result = generateModelerDdl(doc);
  expect(result.diagnostics).toEqual([]);
  expect(result.sql).toContain('"STRING_FIELD" VARCHAR(16)');
  expect(result.sql).toContain('"AMOUNT" DECIMAL(9,3)');
  expect(result.sql).toContain('"COUNT" INTEGER');
  expect(result.sql).toContain('"AT" TIMESTAMP');
  table.fields[1]!.scale = 10;
  expect(generateModelerDdl(doc).sql).toBe('');
});

test('quoted identifiers prevent SQL syntax injection and case-conversion collisions are rejected', () => {
  const doc = fixture();
  doc.tables[0]!.attributes.Alias = 'odd"; DROP TABLE data;--';
  const output = generateModelerDdl(doc, { ...modelerDdlSettings(doc), convertCamel: false });
  expect(output.sql).toContain('CREATE TABLE "odd""; DROP TABLE data;--"');
  doc.tables[0]!.attributes.Alias = 'x\nDROP';
  expect(generateModelerDdl(doc).sql).toBe('');
  doc.tables[0]!.attributes.Alias = 'ChildAccounts';
  expect(generateModelerDdl(doc).sql).toBe('');
});

test('native alias/SortKey/name fallback, empty non-emitting keys, all attribute classes and supported defaults', () => {
  const doc = fixture();
  doc.relationships = [];
  const table = doc.tables[0]!;
  doc.tables = [table];
  table.attributes.Alias = '';
  table.attributes.SortKey = 'NativeName';
  table.code = 'stale code';
  table.keys = [
    { type: 'PK', fields: [] },
    { type: 'SK', fields: [] },
    { type: 'FK', fields: [] },
  ];
  table.fields[0]!.virtual = true;
  table.fields[0]!.attributes.AttributeType = 'DERIVED';
  let result = generateModelerDdl(doc);
  expect(result.sql).toContain('CREATE TABLE "NATIVE_NAME"');
  expect(result.sql).toContain('"ACCOUNT_ID" BIGINT');
  expect(result.sql).not.toContain('CONSTRAINT');
  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([]);
  table.attributes.SortKey = '';
  expect(generateModelerDdl(doc).sql).toContain('CREATE TABLE "PARENT"');
  for (const value of [
    "'a''b;--'",
    "N'# literal'",
    '-12.5',
    'NULL',
    'TRUE',
    'CURRENT_DATE',
    'CURRENT_TIMESTAMP(6)',
    "DATE '2026-01-01'",
    '(0)',
  ]) {
    table.fields[0]!.attributes.Default = value;
    result = generateModelerDdl(doc);
    expect(
      result.diagnostics.some((d) => d.severity === 'error'),
      value,
    ).toBe(false);
    expect(result.sql).toContain('DEFAULT ' + value);
  }
});

test('RV-M35-01: SQL comment literals reject mode-dependent backslash escapes', () => {
  const doc = newDocument('design', 'd', 'Review');
  const table = newTable('T', 'Review');
  table.fields = [
    {
      ...newField('F', String.raw`x\'); DROP TABLE victim; -- `),
      attributes: { Alias: 'SafeField' },
    },
  ];
  doc.tables = [table];
  for (const fieldComments of ['1', '2']) {
    const output = generateModelerDdl(doc, { ...modelerDdlSettings(doc), fieldComments });
    expect(output.sql).toBe('');
    expect(output.diagnostics).toContainEqual(
      expect.objectContaining({
        severity: 'error',
        target: 'T.F',
        message: expect.stringContaining('バックスラッシュ'),
      }),
    );
  }
  table.fields[0]!.name = 'Safe logical name';
  table.name = String.raw`table\'); DROP TABLE victim; -- `;
  const tableComment = generateModelerDdl(doc, { ...modelerDdlSettings(doc), fieldComments: '2' });
  expect(tableComment.sql).toBe('');
  expect(tableComment.diagnostics).toContainEqual(
    expect.objectContaining({
      severity: 'error',
      target: 'T',
      message: expect.stringContaining('バックスラッシュ'),
    }),
  );
});

test('RV-M35-02: MySQL hash comments cannot hide SQL fragment delimiters or commands', () => {
  const doc = fixture();
  const payload = "CHECK (1=1) # '\n);\nDROP TABLE victim;-- \n'";
  const output = generateModelerDdl(doc, {
    ...modelerDdlSettings(doc),
    additionalParameters: payload,
  });
  expect(output.sql).toBe('');
  expect(output.diagnostics).toContainEqual(
    expect.objectContaining({
      severity: 'error',
      message: expect.stringContaining('追加パラメータ'),
    }),
  );
  // Reject quote-boundary ambiguity in every raw SQL input, not just the reported hash payload.
  for (const fragment of [
    String.raw`CHECK (value = 'x\''); DROP TABLE victim;-- ')`,
    'CHECK (1=1) # comment',
    'CHECK (1=1) // comment',
    'CHECK (1=1) /* comment */',
    'CHECK (1=1) -- comment',
    // Only ordinary single/double SQL quotes are scanned; reject dialect quoting
    // that could make an apparent quote literal/comment delimiter mean something else.
    "CHECK ($$'$$ = $$'$$)",
    "CHECK (`'` = `'`)",
    "CHECK (['] = ['])",
    "CHECK (q'[x]' = q'[x]')",
  ]) {
    expect(
      generateModelerDdl(doc, { ...modelerDdlSettings(doc), additionalParameters: fragment }).sql,
    ).toBe('');
  }
  doc.tables[0]!.fields[0]!.attributes.Default = String.raw`'x\''); DROP TABLE victim;-- '`;
  expect(generateModelerDdl(doc).sql).toBe('');
  delete doc.tables[0]!.fields[0]!.attributes.Default;
  const quotedText = "CHECK ('#; DROP TABLE literal;' = '#; DROP TABLE literal;')";
  expect(
    generateModelerDdl(doc, { ...modelerDdlSettings(doc), additionalParameters: quotedText }).sql,
  ).toContain(quotedText);
});

test('RV-M35-03: unsaved fractional, negative, non-finite or out-of-schema physical dimensions fail closed', () => {
  const doc = newDocument('design', 'd', 'Unsaved dimensions');
  const table = newTable('T', 'Draft');
  doc.tables = [table];
  const dimensions = [
    { size: 10.5, scale: 0 },
    { size: -1, scale: 0 },
    { size: 10, scale: 1.5 },
    { size: 10, scale: -1 },
    { size: NaN, scale: 0 },
    { size: Infinity, scale: 0 },
    { size: 10, scale: Infinity },
    { size: 10, scale: NaN },
    { size: 1_000_001, scale: 0 },
    { size: 200, scale: 101 },
  ];
  for (const type of ['VARCHAR', 'DECIMAL', 'INTEGER']) {
    for (const values of dimensions) {
      table.fields = [{ ...newField('F', 'DraftField'), type, ...values }];
      const output = generateModelerDdl(doc);
      expect(output.sql, `${type} ${String(values.size)},${String(values.scale)}`).toBe('');
      expect(output.diagnostics.some((d) => d.severity === 'error')).toBe(true);
    }
  }
  // Shared-domain SQLExpression must not bypass schema checks on live projected dimensions.
  const shared = fixture();
  shared.tables[0]!.fields[0]!.size = 10.5;
  shared.domains!.entries[0]!.size = 10.5;
  expect(generateModelerDdl(shared).sql).toBe('');
});

test('invalid, unsupported, ambiguous and stale definitions fail closed, never fabricate keys or names', () => {
  const mutations: ((doc: ModelDocument) => void)[] = [
    (d) => {
      d.tables.push(structuredClone(d.tables[0]!));
    },
    (d) => {
      d.domains!.entries.push(structuredClone(d.domains!.entries[0]!));
    },
    (d) => {
      d.tables[0]!.fields[0]!.domainId = 'missing';
    },
    (d) => {
      d.tables[0]!.fields[0]!.size++;
    },
    (d) => {
      d.tables[0]!.keys[0]!.fields = ['missing'];
    },
    (d) => {
      d.tables[1]!.fields[0]!.domainId = 'a';
      Object.assign(d.tables[1]!.fields[0]!, { type: 'INTEGER', size: 8, scale: 0 });
    },
    (d) => {
      d.relationships[0]!.attributes.TableKey1ID = 'missing';
    },
    (d) => {
      d.relationships[0]!.type = 'UNKNOWN';
    },
    (d) => {
      d.tables[1]!.keys[1]!.components![0]!.ascDesc = 'bad';
    },
    (d) => {
      d.tables[0]!.keys[0]!.components = [{ field: 'pa' }];
    },
    (d) => {
      d.tables[0]!.keys[0]!.components = [{ field: 'pb', ascDesc: 'D' }, { field: 'pa' }];
    },
    (d) => {
      d.domains!.entries[0]!.sqlExpression = 'INT); DROP TABLE data;--';
    },
    (d) => {
      d.domains!.entries[0]!.sqlExpression = '';
    },
    (d) => {
      d.domains!.entries[0]!.sqlExpression = 'DECIMAL(2,9)';
    },
    (d) => {
      d.tables[0]!.fields[0]!.attributes.Default = '0, invented INT';
    },
    (d) => {
      d.relationships[0]!.mapping = {
        format: 1,
        pairs: [
          { from: 'pb', to: 'cb', domainId: 'b' },
          { from: 'pa', to: 'ca', domainId: 'a' },
          { from: 'pa', to: 'ca', domainId: 'a' },
        ],
      };
    },
    (d) => {
      d.tables[0]!.fields[0]!.attributes.Default = '0); DROP TABLE data;--';
    },
    (d) => {
      d.attributes.DDLSectionMark = '; DROP TABLE data';
    },
    (d) => {
      d.attributes.DDLAdditionalParms = 'CHECK (1=1)); DROP TABLE data;--';
    },
    (d) => {
      d.tables[0]!.fields[0]!.attributes.Alias = '';
      d.tables[0]!.fields[0]!.name = '';
    },
    (d) => {
      d.tables[0]!.keys.push({ ...d.tables[0]!.keys[0]! });
    },
    (d) => {
      d.kind = 'runtime';
    },
    (d) => {
      d.relationships[0]!.mapping = { format: 1, pairs: [] };
    },
  ];
  for (const mutate of mutations) {
    const doc = fixture();
    mutate(doc);
    const result = generateModelerDdl(doc);
    expect(result.sql, String(mutate)).toBe('');
    expect(result.diagnostics.some((d) => d.severity === 'error')).toBe(true);
  }
});
