import { expect, test } from 'vitest';
import {
  applicationSchema,
  newDocument,
  newField,
  newTable,
  newFunction,
  type ApplicationDefinition,
  type ModelDocument,
} from './application';
import { addModelRelation } from './model-relations';
import {
  applyDesignConversion,
  modelerImportCamel,
  modelerRuntimeTableId,
  modelerRuntimeType,
  planDesignConversion,
} from './design-runtime-conversion';

// Source-derived expectations: DIM:1289–1336,1485–1576. Internal IDs deliberately differ.
function fixture(): ApplicationDefinition {
  let design = newDocument('design', 'design', 'Design');
  design.domains!.entries = [
    {
      id: 'text',
      name: 'Text',
      type: 'String',
      size: 99,
      scale: 0,
      sqlExpression: 'varchar(12)',
      attributes: {},
    },
    {
      id: 'seq',
      name: 'Sequence',
      type: 'UnsignedNumber',
      size: 8,
      scale: 0,
      sqlExpression: 'INTEGER',
      attributes: {},
    },
    {
      id: 'amount',
      name: 'Amount',
      type: 'SignedNumber',
      size: 20,
      scale: 7,
      sqlExpression: 'decimal(10.2)',
      attributes: {},
    },
  ];
  const parent = newTable('internal-parent', 'Parent');
  parent.code = 'ParentTable';
  const child = newTable('internal-child', 'Child');
  child.code = 'ChildTable';
  const field = (id: string, alias: string, domainId: string) => {
    const domain = design.domains!.entries.find((domain) => domain.id === domainId)!;
    return {
      ...newField(id, 'Name-' + alias),
      type: domain.type,
      size: domain.size,
      scale: domain.scale,
      domainId,
      nullable: false,
      description: 'Remarks-' + alias,
      attributes: { Alias: alias },
    };
  };
  parent.fields = [field('p1', 'TENANT', 'text'), field('p2', 'NUMBER', 'seq')];
  parent.keys = [{ id: '1', type: 'PK', fields: ['p1', 'p2'] }];
  child.fields = [
    field('c1', 'OWNER', 'text'),
    field('c2', 'NUMBER', 'seq'),
    field('c3', 'VALUE', 'amount'),
  ];
  child.keys = [
    { id: '1', type: 'PK', fields: ['c3', 'c2', 'c1'] },
    { id: '2', type: 'SK', fields: ['c2', 'c1'] },
    {
      id: '3',
      type: 'XK',
      fields: ['c3', 'c1'],
      components: [
        { field: 'c3', sortKey: '0010', ascDesc: 'D' },
        { field: 'c1', sortKey: '0020', ascDesc: 'A' },
      ],
    },
  ];
  design.tables = [parent, child];
  design = addModelRelation(design, parent.id, '1', child.id, '1', 'R');
  return { formatVersion: 2, documents: [design], mappings: [] };
}
const request = {
  designDocument: 'design',
  runtimeDocument: 'runtime',
  tables: ['internal-parent', 'internal-child'],
};
const runtime = (definition: ApplicationDefinition) =>
  definition.documents.find((doc) => doc.kind === 'runtime')!;

test('DIM:324–360/1364–1391 table naming respects name/alias/code, camel option and final uppercasing', () => {
  const doc = newDocument('design', 'd', 'd');
  const table = newTable('never-internal-id', 'SalesOrder');
  table.code = 'HTTPServer';
  expect(modelerImportCamel('HTTPServer')).toBe('HTTP_SERVER');
  expect(modelerImportCamel('Already_UPPER')).toBe('ALREADY_UPPER');
  expect(modelerImportCamel('ab\u3000Cd')).toBe('AB_CD');
  expect(modelerRuntimeTableId(doc, table)).toBe('HTTP_SERVER');
  table.attributes.Alias = 'customAlias';
  expect(modelerRuntimeTableId(doc, table)).toBe('CUSTOM_ALIAS');
  doc.attributes.DDLConvertCamel = 'false';
  expect(modelerRuntimeTableId(doc, table)).toBe('CUSTOMALIAS');
  doc.attributes.UseTableNameToCreateTable = 'true';
  expect(modelerRuntimeTableId(doc, table)).toBe('SALESORDER');
});

test('DIM:1373–1391 explicit OverrideID is uppercased without camel rewrite and references use the chosen mapping', () => {
  const input = fixture();
  const chosen = {
    ...request,
    tableIds: { 'internal-parent': 'ChosenParent', 'internal-child': 'chosen_child' },
  };
  const plan = planDesignConversion(input, chosen);
  expect(plan.issues).toEqual([]);
  const next = applyDesignConversion(input, plan);
  expect(runtime(next).tables.map((table) => table.id)).toEqual(['CHOSENPARENT', 'CHOSEN_CHILD']);
  expect(runtime(next).tables[1]!.references[0]).toMatchObject({
    target: 'CHOSENPARENT',
    fields: ['CHOSEN_CHILD.OWNER', 'CHOSEN_CHILD.NUMBER'],
  });
  expect(planDesignConversion(next, chosen).differences).toEqual([]);
});

test('DIM:1289–1336 domain SQL expression wins over BasicType, Length and Decimal, with length fallback', () => {
  const domain = fixture().documents[0]!.domains!.entries[2]!;
  expect(modelerRuntimeType(domain)).toEqual({ type: 'DECIMAL', size: 10, scale: 2 });
  expect(modelerRuntimeType({ ...domain, sqlExpression: 'INTEGER' })).toEqual({
    type: 'INTEGER',
    size: 20,
    scale: 0,
  });
  expect(modelerRuntimeType({ ...domain, sqlExpression: 'DATETIME', size: 0 })).toEqual({
    type: 'TIMESTAMP',
    size: 0,
    scale: 0,
  });
  for (const expression of [
    'BOOLEAN',
    'VARCHAR(0)',
    'DECIMAL(10,2)',
    'DECIMAL(2.3)',
    'TIMETZ',
    'VARCHAR(10) trailing',
    '',
  ])
    expect(() => modelerRuntimeType({ ...domain, sqlExpression: expression })).toThrow();
});

test('RV-01 SQL expression terminators, quotes and comments cannot become generated SQL', () => {
  for (const expression of [
    ...['\r', '\n', '\u2028', '\u2029'].map((separator) => 'VARCHAR(12)' + separator),
    'VARCHAR(12); DROP TABLE DATA',
    'VARCHAR(12)/*comment*/',
    "VARCHAR('12')",
    'VARCHAR(12) -- comment',
  ]) {
    const input = fixture();
    input.documents[0]!.domains!.entries[2]!.sqlExpression = expression;
    const before = structuredClone(input);
    const plan = planDesignConversion(input, request);
    expect(
      plan.issues.some(
        (issue) => issue.target.includes('/SQLExpression') && issue.severity === 'error',
      ),
    ).toBe(true);
    expect(() => applyDesignConversion(input, plan)).toThrow();
    expect(input).toEqual(before);
  }
});

test('DIM:1485–1576 creates table/fields/PK/SK/XK with explicit IDs, ordered compound keys and attributes', () => {
  const input = fixture();
  const design = input.documents[0]!;
  design.tables[1]!.fields[2]!.attributes.NoUpdate = 'true';
  const extra = {
    ...newField('d', 'Virtual'),
    domainId: 'text',
    type: 'String',
    size: 99,
    attributes: { Alias: 'derivedValue', AttributeType: 'DERIVABLE', Default: 'not imported' },
  };
  design.tables[1]!.fields.push(extra);
  const original = structuredClone(input);
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  const next = applyDesignConversion(input, plan);
  expect(input).toEqual(original);
  const tables = runtime(next).tables;
  expect(tables.map((table) => table.id)).toEqual(['PARENT_TABLE', 'CHILD_TABLE']);
  expect(tables[1]!.fields).toMatchObject([
    {
      id: 'OWNER',
      type: 'VARCHAR',
      size: 12,
      scale: 0,
      nullable: false,
      attributes: { Order: '0000', NoUpdate: 'F' },
    },
    { id: 'NUMBER', type: 'INTEGER', size: 8, scale: 0, attributes: { Order: '0010' } },
    { id: 'VALUE', type: 'DECIMAL', size: 10, scale: 2, attributes: { NoUpdate: 'T' } },
    { id: 'derivedValue', virtual: true, attributes: { TypeOptions: 'VIRTUAL' } },
  ]);
  expect(tables[1]!.keys).toEqual([
    { id: 'web-conversion-key-2', type: 'PK', fields: ['VALUE', 'NUMBER', 'OWNER'] },
    { id: 'web-conversion-key-3', type: 'SK', fields: ['NUMBER', 'OWNER'] },
    {
      id: 'web-conversion-key-4',
      type: 'XK',
      fields: ['VALUE', 'OWNER'],
      components: [
        { field: 'VALUE', sortKey: '0000', ascDesc: 'D' },
        { field: 'OWNER', sortKey: '0010', ascDesc: 'A' },
      ],
    },
  ]);
  expect(tables[1]!.fields.every((field) => !field.sourceNodeId && !field.domainId)).toBe(true);
  expect(plan.notes).toContainEqual(
    expect.objectContaining({ path: expect.stringContaining('/@Default') }),
  );
  expect(next.mappings).toHaveLength(2);
  expect(applicationSchema.parse(JSON.parse(JSON.stringify(next))).designConversions).toEqual(
    next.designConversions,
  );
});

test('requested Refer extension pairs by domain in referenced key order, not child PK order; no DB enforcement', () => {
  const input = fixture();
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  expect(runtime(plan.definition).tables[1]!.references).toEqual([
    {
      id: 'design:R',
      target: 'PARENT_TABLE',
      alias: '',
      fields: ['CHILD_TABLE.OWNER', 'CHILD_TABLE.NUMBER'],
      targetFields: ['TENANT', 'NUMBER'],
      displayFields: [],
      enforce: false,
      attributes: { Order: '0010', Optional: 'F' },
    },
  ]);
  expect(plan.entries).toContainEqual({
    kind: 'reference',
    designTable: 'internal-child',
    designId: 'R',
    runtimeTable: 'CHILD_TABLE',
    runtimeId: 'design:R',
  });
});

test('conditional existence remains opaque documentation and only forward endpoint optionality is projected', () => {
  const input = fixture();
  input.documents[0]!.relationships[0]!.attributes.ExistWhen1 = 'documented condition';
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  expect(runtime(plan.definition).tables[1]!.references[0]!.attributes.Optional).toBe('T');
  expect(plan.notes.some((note) => note.message.includes('条件式やDB制約として実行しません'))).toBe(
    true,
  );
});

test('cancel/preview have no effects; repeat is idempotent and stale/invalid plans are atomic refusals', () => {
  const input = fixture();
  const before = JSON.stringify(input);
  const plan = planDesignConversion(input, request);
  expect(JSON.stringify(input)).toBe(before); // cancellation = discard
  const next = applyDesignConversion(input, plan);
  const repeat = planDesignConversion(next, request);
  expect(repeat.issues).toEqual([]);
  expect(repeat.differences).toEqual([]);
  expect(applyDesignConversion(next, repeat)).toEqual(next);
  input.documents[0]!.name = 'changed while previewing';
  expect(() => applyDesignConversion(input, plan)).toThrow('確認し直して');
  expect(input.documents).toHaveLength(1);
});

test('DIM:1579–1680 repeat updates managed metadata, adds keys/fields and retains runtime-only rules/options/removals', () => {
  const input = applyDesignConversion(fixture(), planDesignConversion(fixture(), request));
  const into = runtime(input);
  const table = into.tables[1]!;
  table.fields[0]!.attributes.TypeOptions = 'VALUES(A;B)';
  table.scripts = [
    { id: 'rule', name: 'rule', event: 'BR', phase: '', text: '// keep', attributes: {} },
  ];
  into.functions = [newFunction('list', table, 'XF100')];
  const design = input.documents[0]!;
  design.tables[1]!.fields[2]!.name = 'Changed';
  const extra = {
    ...design.tables[1]!.fields[2]!,
    id: 'added',
    name: 'Added',
    attributes: { Alias: 'EXTRA' },
  };
  design.tables[1]!.fields.push(extra);
  design.tables[1]!.keys = design.tables[1]!.keys.filter((key) => key.type !== 'XK');
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  expect(plan.differences).toContainEqual(
    expect.objectContaining({
      action: 'removed-retained',
      path: expect.stringContaining('/keys[XK:'),
    }),
  );
  const next = runtime(applyDesignConversion(input, plan));
  expect(next.tables[1]!.fields[2]!.name).toBe('Changed');
  expect(next.tables[1]!.fields[0]!.attributes.TypeOptions).toBe('VALUES(A;B)');
  expect(next.tables[1]!.keys).toHaveLength(3);
  expect(next.tables[1]!.scripts).toEqual(table.scripts);
  expect(next.functions).toEqual(into.functions);
});

test('removed fields and references are previewed but retained on merge', () => {
  const first = fixture();
  first.documents[0]!.tables[1]!.fields.push({
    ...first.documents[0]!.tables[1]!.fields[2]!,
    id: 'extra',
    attributes: { Alias: 'EXTRA' },
  });
  const input = applyDesignConversion(first, planDesignConversion(first, request));
  input.documents[0]!.tables[1]!.fields.pop();
  input.documents[0]!.relationships = [];
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  expect(
    plan.differences
      .filter((change) => change.action === 'removed-retained')
      .map((change) => change.path),
  ).toEqual(['CHILD_TABLE/fields[EXTRA]', 'CHILD_TABLE/references[design:R]']);
  expect(runtime(applyDesignConversion(input, plan)).tables[1]!.references).toHaveLength(1);
});

test.each([
  [
    'empty alias for keyed field',
    (doc: ModelDocument) => {
      delete doc.tables[0]!.fields[0]!.attributes.Alias;
    },
    '原典のキーID',
  ],
  [
    'camel key/field mismatch',
    (doc: ModelDocument) => {
      doc.tables[1]!.fields[0]!.attributes.Alias = 'mixedCase';
    },
    '原典のキーID',
  ],
  [
    'duplicate output field',
    (doc: ModelDocument) => {
      doc.tables[0]!.fields[1]!.attributes.Alias = 'TENANT';
    },
    '重複',
  ],
  [
    'missing domain',
    (doc: ModelDocument) => {
      delete doc.tables[0]!.fields[0]!.domainId;
    },
    '共有データタイプ',
  ],
  [
    'unknown key',
    (doc: ModelDocument) => {
      doc.tables[0]!.keys.push({ type: 'FUTURE', fields: [] });
    },
    '未対応',
  ],
  [
    'unknown relationship',
    (doc: ModelDocument) => {
      doc.relationships[0]!.type = 'FUTURE';
    },
    '未対応',
  ],
  [
    'unknown direction',
    (doc: ModelDocument) => {
      doc.tables[1]!.keys[2]!.components![0]!.ascDesc = 'Z';
    },
    '昇降',
  ],
] as const)(
  '%s is refused with positioned reasons and leaves editable input unchanged',
  (_label, modify, message) => {
    const input = fixture();
    modify(input.documents[0]!);
    const snapshot = structuredClone(input);
    const plan = planDesignConversion(input, request);
    expect(plan.issues.some((issue) => issue.target && issue.message.includes(message))).toBe(true);
    expect(() => applyDesignConversion(input, plan)).toThrow('変換できない');
    expect(input).toEqual(snapshot);
  },
);

test('selection must contain relationship endpoints; unselected unrelated tables remain design-only', () => {
  const input = fixture();
  input.documents[0]!.tables.push(newTable('unrelated', 'unrelated'));
  const incomplete = planDesignConversion(input, { ...request, tables: ['internal-parent'] });
  expect(incomplete.issues).toContainEqual(
    expect.objectContaining({
      target: 'relationships[R]',
      message: expect.stringContaining('両端'),
    }),
  );
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  expect(runtime(plan.definition).tables).toHaveLength(2);
});

test('XK direction changes are additions plus retained old keys, matching native additive merge', () => {
  const first = fixture();
  const input = applyDesignConversion(first, planDesignConversion(first, request));
  input.documents[0]!.tables[1]!.keys[2]!.components![0]!.ascDesc = 'A';
  const plan = planDesignConversion(input, request);
  expect(plan.issues).toEqual([]);
  const keys = runtime(applyDesignConversion(input, plan)).tables[1]!.keys;
  expect(keys.filter((key) => key.type === 'XK').map((key) => key.components![0]!.ascDesc)).toEqual(
    ['D', 'A'],
  );
  expect(
    plan.differences.some(
      (difference) => difference.action === 'removed-retained' && difference.path.includes('XK'),
    ),
  ).toBe(true);
  expect(plan.entries.some((entry) => entry.kind === 'key' && entry.retained)).toBe(true);
});

test('unsupported attribute classes and mutated candidate validation are refused; metadata notices redact secrets', () => {
  const input = fixture();
  input.documents[0]!.tables[0]!.attributes.Password = 'never-in-notice';
  const plan = planDesignConversion(input, request);
  expect(plan.notes.find((note) => note.path.endsWith('/@Password'))?.message).toContain('秘匿');
  expect(plan.notes.some((note) => note.message.includes('never-in-notice'))).toBe(false);
  runtime(plan.definition).tables[0]!.keys = [];
  expect(() => applyDesignConversion(input, plan)).toThrow('実行定義の検査');
  input.documents[0]!.tables[0]!.fields[0]!.attributes.AttributeType = 'FUTURE';
  const refused = planDesignConversion(input, request);
  expect(refused.issues).toContainEqual(
    expect.objectContaining({
      target: expect.stringContaining('/AttributeType'),
      message: expect.stringContaining('未対応'),
    }),
  );
  expect(() => applyDesignConversion(input, refused)).toThrow();
});

test('existing PK change, output-table rename and physical/virtual changes refuse without destroying runtime', () => {
  for (const modify of [
    (doc: ModelDocument) => {
      doc.tables[0]!.keys[0]!.fields.reverse();
    },
    (doc: ModelDocument) => {
      doc.tables[0]!.code = 'Renamed';
    },
    (doc: ModelDocument) => {
      doc.tables[0]!.fields[0]!.attributes.AttributeType = 'DERIVABLE';
    },
  ]) {
    const first = fixture();
    const input = applyDesignConversion(first, planDesignConversion(first, request));
    modify(input.documents[0]!);
    const before = structuredClone(runtime(input));
    const plan = planDesignConversion(input, request);
    expect(plan.issues.some((issue) => issue.severity === 'error')).toBe(true);
    expect(() => applyDesignConversion(input, plan)).toThrow();
    expect(runtime(input)).toEqual(before);
  }
});
