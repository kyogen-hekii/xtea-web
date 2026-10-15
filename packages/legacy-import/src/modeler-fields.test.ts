import { expect, test } from 'vitest';
import {
  addTableField,
  deleteTableField,
  fieldIdentity,
  saveTableField,
  moveTableField,
  newDocument,
  newTable,
  newField,
  tableFieldProperties,
  type ModelDocument,
  deleteDomain,
  previewDomainChange,
  copyTableIO,
  deleteTableIO,
  functionTableIO,
  fieldWriteProblems,
  hydrateDomainDictionary,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportNativeDefinitionTree,
  exportNativeDefinitionsXml,
} from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'fields',
    files: [{ name: 'fields.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const source =
  '<System Name="Native"><DataType ID="01" Name="Common" BasicType="String" Length="010" Decimal="0" SQLExpression="CHAR(10)" Extra="domain"/><Table ID="T" Name="Table"><TableField ID="A" Name="First" Alias="PHYSICAL" AttributeType="INHERITED" DataTypeID="01" NotNull="false" NoUpdate="false" ShowOnModel="false" Default="x" Descriptions="one#EOL#two" SortKey="0020" Order="untouched" Unknown="retain"><Future Value="child"/></TableField><TableField ID="B" Name="Second" DataTypeID="01" AttributeType="DERIVABLE" SortKey="0010"/><TableKey ID="1" Type="PK"><TableKeyField FieldID="A"/></TableKey></Table></System>';

test('import all native field properties with stable source identity, multiline description and source order; forced PK is non-destructive', () => {
  const doc = imported(source);
  const table = doc.tables[0]!;
  expect(table.fields.map((field) => field.id)).toEqual(['B', 'A']);
  expect(table.fields[1]).toMatchObject({
    sourceNodeId: expect.any(String),
    description: 'one\ntwo',
    nullable: true,
    domainId: '01',
    attributes: {
      Alias: 'PHYSICAL',
      AttributeType: 'INHERITED',
      NoUpdate: 'false',
      ShowOnModel: 'false',
      Default: 'x',
      Unknown: 'retain',
    },
  });
  expect(tableFieldProperties(table, table.fields[1]!)).toMatchObject({
    noUpdate: true,
    showOnModel: true,
  });
  expect(doc.sourceTree).toContain('one#EOL#two');
  const native = exportNativeDefinitionTree(doc)
    .children.find((node) => node.name === 'Table')!
    .children.find((node) => node.attributes.ID === 'A')!;
  expect(native.attributes).toMatchObject({
    NoUpdate: 'false',
    ShowOnModel: 'false',
    NotNull: 'false',
    Order: 'untouched',
  });
  expect(native.children[0]!.attributes.Value).toBe('child');
});
test('editing known properties and reorder preserve unknown native descendants and original provenance on export/reimport', () => {
  let doc = imported(source);
  const field = doc.tables[0]!.fields[1]!;
  doc = saveTableField(doc, 'T', fieldIdentity(field), {
    ...field,
    name: 'Edited',
    nullable: false,
    description: 'changed\nline',
    attributes: { ...field.attributes, Alias: 'NEW', Default: '42', AttributeType: 'DERIVABLE' },
  });
  doc = { ...doc, tables: [moveTableField(doc.tables[0]!, 'A', 'up', 'SortKey')] };
  const round = imported(exportNativeDefinitionsXml(doc));
  expect(round.tables[0]!.fields[0]).toMatchObject({
    id: 'A',
    name: 'Edited',
    nullable: false,
    description: 'changed\nline',
    domainId: '01',
    attributes: {
      Alias: 'NEW',
      Default: '42',
      AttributeType: 'DERIVABLE',
      Unknown: 'retain',
      Order: 'untouched',
    },
  });
  expect(round.sourceTree).toContain('Future');
  expect(doc.sourceTree).toBe(imported(source).sourceTree);
  expect(() => deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!))).toThrow(
    'キー',
  );
});
test('safe rename preserves native identity; reuse of a removed ID never inherits deleted unknown metadata', () => {
  let doc = imported(
    '<System Name="Identity"><Table ID="T" Name="T"><TableField ID="B" Name="Original" Trace="old"/><TableField ID="C" Name="Other" Trace="other"/></Table></System>',
  );
  const field = doc.tables[0]!.fields[0]!;
  doc = saveTableField(doc, 'T', fieldIdentity(field), { ...field, id: 'RENAMED' });
  const tree = exportNativeDefinitionTree(doc).children.find((node) => node.name === 'Table')!;
  expect(tree.children.find((node) => node.attributes.ID === 'RENAMED')).toMatchObject({
    id: field.sourceNodeId,
    attributes: { Trace: 'old' },
  });
  doc = deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!));
  doc = addTableField(doc, 'T');
  const added = doc.tables[0]!.fields.at(-1)!;
  doc = saveTableField(doc, 'T', fieldIdentity(added), { ...added, id: 'B' });
  const fresh = exportNativeDefinitionTree(doc)
    .children.find((node) => node.name === 'Table')!
    .children.find((node) => node.name === 'TableField' && node.attributes.ID === 'B')!;
  expect(fresh.attributes.Trace).toBeUndefined();
  expect(fresh.children).toEqual([]);
  expect(fresh.id).not.toBe(field.sourceNodeId);
});
test('duplicate source field business IDs remain separate and export without metadata cross-wiring', () => {
  const doc = imported(
    '<System Name="Duplicates"><Table ID="T" Name="T"><TableField ID="A" Name="First" Trace="first"/><TableField ID="A" Name="Second" Trace="second"/></Table></System>',
  );
  expect(doc.tables[0]!.fields[0]!.sourceNodeId).not.toBe(doc.tables[0]!.fields[1]!.sourceNodeId);
  const fields = exportNativeDefinitionTree(doc)
    .children.find((node) => node.name === 'Table')!
    .children.filter((node) => node.name === 'TableField');
  expect(fields.map((node) => node.attributes.Trace)).toEqual(['first', 'second']);
});
test('individual Web physical types get distinct export-only native domains and reimport with full field values', () => {
  const doc = newDocument('design', 'web', 'Web');
  const table = newTable('T', 'Web table');
  table.fields = [
    {
      ...newField('A', 'Alpha'),
      type: 'DECIMAL',
      size: 12,
      scale: 3,
      attributes: { AttributeType: 'NATIVE', Default: '1.5', ShowOnModel: 'true' },
    },
    { ...newField('B', 'Beta'), type: 'DECIMAL', size: 12, scale: 3 },
  ];
  doc.tables = [table];
  const before = structuredClone(doc);
  const exported = exportNativeDefinitionTree(doc);
  expect(
    exported.children.filter((node) => node.name === 'DataType').map((node) => node.attributes),
  ).toMatchObject([
    { BasicType: 'SignedNumber', Length: '12', Decimal: '3', SQLExpression: 'DECIMAL(12,3)' },
    { BasicType: 'SignedNumber', Length: '12', Decimal: '3', SQLExpression: 'DECIMAL(12,3)' },
  ]);
  const round = imported(exportNativeDefinitionsXml(doc));
  expect(round.tables[0]!.fields).toMatchObject([
    { type: 'SignedNumber', size: 12, scale: 3 },
    { type: 'SignedNumber', size: 12, scale: 3 },
  ]);
  expect(round.tables[0]!.fields[0]!.domainId).not.toBe(round.tables[0]!.fields[1]!.domainId);
  expect(round.tables[0]!.fields[1]!.attributes).toMatchObject({
    AttributeType: 'NATIVE',
    NoUpdate: 'false',
    ShowOnModel: 'true',
    Alias: '',
    Default: '',
  });
  expect(doc).toEqual(before);
});
test.each([
  '<IOTableField FieldID="A" Descriptions="" Future="keep"/>',
  '<IOTableField FieldID="A" Descriptions=""><Future Value="keep"/></IOTableField>',
])('RV-01 source/template metadata blocks deletion and remains exportable: %s', (ioField) => {
  const original = imported(
    `<System Name="Protected"><Table ID="T" Name="T"><TableField ID="A" Name="A"/></Table><Function ID="F" Name="F"><IOTable ID="1" TableID="T" SortKey="0010">${ioField}</IOTable></Function></System>`,
  );
  const io = functionTableIO(original, 0)[0]!;
  let copied = copyTableIO(original, 0, io.id);
  copied = deleteTableIO(copied, 0, io.id); // Only the copy/template survives in canonical content.
  expect(functionTableIO(copied, 0)[0]!.templateSourceId).toBe(io.sourceId);
  for (const doc of [original, copied]) {
    const before = structuredClone(doc);
    expect(() => deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!))).toThrow(
      'IOTableField',
    );
    const direct = { ...doc, tables: [{ ...doc.tables[0]!, fields: [] }] };
    expect(fieldWriteProblems(doc, direct)).toContainEqual(
      expect.stringContaining('説明・未知属性'),
    );
    const xml = exportNativeDefinitionsXml(doc);
    expect(xml).toContain(ioField.includes('Future=') ? 'Future="keep"' : '<Future Value="keep"');
    expect(doc).toEqual(before);
  }
});

test('RV-02 generated field domains never inherit a deleted source domain, including after reimport', () => {
  const original =
    '<System Name="Domains"><DataType ID="1" Name="Deleted" BasicType="String" Length="10" Decimal="0" Future="old"><Future Value="deleted-child"/></DataType></System>';
  let doc = imported(original);
  const sourceTree = doc.sourceTree;
  doc = deleteDomain(doc, '1');
  const table = newTable('T', 'T');
  table.fields = [{ ...newField('A', 'New field'), type: 'VARCHAR', size: 15 }];
  doc.tables = [table];
  const exported = exportNativeDefinitionsXml(doc);
  expect(exported).not.toContain('Future');
  const round = imported(exported);
  expect(round.domains!.entries).toHaveLength(1);
  expect(round.domains!.entries[0]!.id).not.toBe('1');
  expect(round.domains!.entries[0]).toMatchObject({
    type: 'String',
    size: 15,
    sqlExpression: 'VARCHAR(15)',
  });
  expect(round.sourceTree).not.toContain('deleted-child');
  expect(doc.sourceTree).toBe(sourceTree);
  // Explicit Web reuse is also not a source identity lookup.
  const reuse = previewDomainChange(
    deleteDomain(imported(original), '1'),
    {
      id: '1',
      name: 'Replacement',
      type: 'VARCHAR',
      size: 20,
      scale: 0,
      sqlExpression: '',
      attributes: {},
    },
    'create',
  ).document;
  expect(exportNativeDefinitionsXml(reuse)).not.toContain('Future');
});

test('RV-03 dictionary Web types use the same adapter as individual fields; unsupported edits fail without source mutation', () => {
  const doc = newDocument('design', 'types', 'Types');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'N',
        name: 'Number',
        type: 'DECIMAL',
        size: 12,
        scale: 3,
        sqlExpression: '',
        attributes: {},
      },
      {
        id: 'S',
        name: 'Text',
        type: 'VARCHAR',
        size: 25,
        scale: 0,
        sqlExpression: 'CUSTOM_TEXT(25)',
        attributes: {},
      },
      {
        id: 'B',
        name: 'Flag',
        type: 'BOOLEAN',
        size: 100,
        scale: 0,
        sqlExpression: '',
        attributes: {},
      },
    ],
  };
  expect(
    exportNativeDefinitionTree(doc)
      .children.filter((node) => node.name === 'DataType')
      .map((node) => node.attributes),
  ).toMatchObject([
    { BasicType: 'SignedNumber', Length: '12', Decimal: '3', SQLExpression: 'DECIMAL(12,3)' },
    { BasicType: 'String', Length: '25', Decimal: '0', SQLExpression: 'CUSTOM_TEXT(25)' },
    { BasicType: 'Boolean', Length: '1', Decimal: '0', SQLExpression: 'BOOLEAN' },
  ]);
  const legacyPhysical = imported(
    '<System Name="Types"><DataType ID="D" Name="Earlier Web export" BasicType="DECIMAL" Length="12" Decimal="3" Extra="keep"/></System>',
  );
  expect(exportNativeDefinitionTree(legacyPhysical).children[0]!.attributes).toMatchObject({
    BasicType: 'SignedNumber',
    Length: '12',
    Decimal: '3',
    SQLExpression: 'DECIMAL(12,3)',
    Extra: 'keep',
  });
  const original = imported(
    '<System Name="Types"><DataType ID="D" Name="Original" BasicType="String" Length="10" Decimal="0" Extra="keep"/></System>',
  );
  const bad = {
    ...original,
    domains: {
      format: 1 as const,
      entries: [{ ...original.domains!.entries[0]!, type: 'FLOAT' }],
    },
  };
  const before = structuredClone(bad);
  expect(() => exportNativeDefinitionsXml(bad)).toThrow(/DataType D:.*unsupported physical type/);
  expect(bad).toEqual(before);
  const table = newTable('T', 'T');
  table.fields = [{ ...newField('A', 'A'), type: 'BLOB' }];
  doc.tables = [table];
  expect(() => exportNativeDefinitionsXml(doc)).toThrow(/Field T.A:.*unsupported physical type/);
});

test('RV-04 pre-dictionary export/reimport preserves shared domain identity, SQL and unknown metadata', () => {
  const doc = imported(
    '<System Name="Old"><DataType ID="D" Name="Shared" BasicType="String" Length="010" Decimal="0" SQLExpression="VARCHAR(10)" Future="keep"><Future Value="domain-child"/></DataType><Table ID="T" Name="T"><TableField ID="A" Name="A" DataTypeID="D" Future="field"/><TableField ID="B" Name="B" DataTypeID="D"/></Table></System>',
  );
  delete doc.domains;
  delete doc.fieldIdentityVersion;
  for (const field of doc.tables[0]!.fields) {
    delete field.domainId;
    delete field.sourceNodeId;
  }
  const before = structuredClone(doc);
  const tree = exportNativeDefinitionTree(doc);
  expect(tree.children.filter((node) => node.name === 'DataType')).toMatchObject([
    {
      attributes: { ID: 'D', SQLExpression: 'VARCHAR(10)', Length: '010', Future: 'keep' },
      children: [{ name: 'Future', attributes: { Value: 'domain-child' } }],
    },
  ]);
  const round = imported(exportNativeDefinitionsXml(doc));
  expect(round.domains!.entries).toHaveLength(1);
  expect(round.domains!.entries[0]).toMatchObject({
    id: 'D',
    sqlExpression: 'VARCHAR(10)',
    attributes: { Future: 'keep' },
  });
  expect(round.tables[0]!.fields.map((field) => field.domainId)).toEqual(['D', 'D']);
  expect(round.tables[0]!.fields[0]!.attributes.Future).toBe('field');
  expect(doc).toEqual(before);
});

test('RV-04 an unresolved native reference is retained instead of materializing an individual domain', () => {
  const doc = imported(
    '<System Name="Old"><Table ID="T" Name="T"><TableField ID="A" Name="A" DataTypeID="missing"/></Table></System>',
  );
  delete doc.domains;
  delete doc.tables[0]!.fields[0]!.domainId;
  const before = structuredClone(doc);
  const round = imported(exportNativeDefinitionsXml(doc));
  expect(round.domains).toBeUndefined();
  expect(round.tables[0]!.fields[0]!.domainId).toBe('missing');
  expect(doc).toEqual(before);
});

test('RV-04 recovered dictionary is versioned and an explicit individual field never reacquires its source domain', () => {
  const doc = imported(source);
  delete doc.domains;
  for (const field of doc.tables[0]!.fields) delete field.domainId;
  const recovered = hydrateDomainDictionary(doc, true);
  expect(recovered.domains).toEqual(imported(source).domains);
  expect(recovered.tables[0]!.fields.map((field) => field.domainId)).toEqual(['01', '01']);
  expect(hydrateDomainDictionary(recovered, true)).toBe(recovered);
  const individual = structuredClone(recovered);
  delete individual.tables[0]!.fields[0]!.domainId;
  const before = structuredClone(individual);
  const round = imported(exportNativeDefinitionsXml(individual));
  expect(round.tables[0]!.fields[0]!.domainId).not.toBe('01');
  expect(round.tables[0]!.fields[1]!.domainId).toBe('01');
  expect(round.domains!.entries.find((domain) => domain.id === '01')!.attributes.Extra).toBe(
    'domain',
  );
  expect(individual).toEqual(before);
});

test.each(['physical edit', 'changed reference', 'ambiguous identity', 'invalid tree'])(
  'RV-04 uncertain pre-dictionary provenance diagnoses %s without changing source or guessing a domain',
  (scenario) => {
    const doc = imported(source);
    delete doc.domains;
    for (const field of doc.tables[0]!.fields) delete field.domainId;
    const field = doc.tables[0]!.fields[0]!;
    if (scenario === 'physical edit') field.size++;
    if (scenario === 'changed reference') field.attributes.DataTypeID = 'other';
    if (scenario === 'ambiguous identity') field.sourceNodeId = 'missing';
    if (scenario === 'invalid tree') doc.sourceTree = '{broken';
    const before = structuredClone(doc);
    expect(hydrateDomainDictionary(doc)).toBe(doc); // Reading old content remains possible.
    expect(() => exportNativeDefinitionsXml(doc)).toThrow(
      'Cannot recover pre-dictionary DataType provenance',
    );
    expect(() => previewDomainChange(doc, imported(source).domains!.entries[0]!, 'create')).toThrow(
      'Cannot recover pre-dictionary DataType provenance',
    );
    expect(doc).toEqual(before);
  },
);

test('unknown IOTableField descendants block field deletion even if operation instructions are blank', () => {
  const doc: ModelDocument = imported(
    '<System Name="Protected"><Table ID="T" Name="T"><TableField ID="A" Name="A"/></Table><Function ID="F" Name="F"><IOTable ID="1" TableID="T"><IOTableField FieldID="A" Descriptions=""><Future Value="keep"/></IOTableField></IOTable></Function></System>',
  );
  expect(() => deleteTableField(doc, 'T', fieldIdentity(doc.tables[0]!.fields[0]!))).toThrow(
    'IOTableField',
  );
});
