import { expect, test } from 'vitest';
import {
  applyDesignConversion,
  planDesignConversion,
  newDocument,
  newField,
  newTable,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportLegacyDocumentXml,
  importLegacyFiles,
  parseXml,
} from './index';

function imported() {
  const xml = `<System Name="Imported" DDLConvertCamel="true" Unknown="source-only">
    <DataType ID="D" Name="String" BasicType="String" Length="999" Decimal="0" SQLExpression="VARCHAR(12)" Unknown="preserve"/>
    <Subsystem ID="g" SortKey="GROUP" Name="Group" Descriptions="Group description"/>
    <Table ID="internal" SortKey="IgnoredCode" Alias="ImportedTable" Name="Business name" SubsystemID="g" Descriptions="Description" Other="keep">
      <TableField ID="f1" Name="First" Alias="ONE" DataTypeID="D" NotNull="true" NoUpdate="true" SortKey="0020"/>
      <TableField ID="f2" Name="Second" Alias="TWO" DataTypeID="D" NotNull="false" SortKey="0010"/>
      <TableKey ID="pk" Type="PK"><TableKeyField FieldID="f1" SortKey="0020"/><TableKeyField FieldID="f2" SortKey="0010"/></TableKey>
      <TableKey ID="xk" Type="XK"><TableKeyField FieldID="f1" SortKey="0010" AscDesc="D"/><TableKeyField FieldID="f2" SortKey="0020" AscDesc="A"/></TableKey>
    </Table>
  </System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'test',
    files: [{ name: 'test.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}

test('native imported and equivalent Web design use the same source-derived mappings; immutable source/provenance survives', () => {
  const native = imported();
  const before = structuredClone(native);
  const design = native.documents[0]!;
  const plan = planDesignConversion(native, {
    designDocument: design.id,
    runtimeDocument: 'runtime',
    tables: ['internal'],
  });
  expect(plan.issues).toEqual([]);
  const converted = applyDesignConversion(native, plan);
  expect(native).toEqual(before);
  expect(converted.documents[0]).toEqual(design);
  const runtime = converted.documents[1]!;
  expect(runtime.sourceHash).toBe('');
  expect(runtime.sourceTree).toBe('');
  expect(runtime.tables[0]).toMatchObject({
    id: 'IMPORTED_TABLE',
    group: 'GROUP',
    fields: [
      { id: 'TWO', size: 12, nullable: true },
      { id: 'ONE', size: 12, nullable: false, attributes: { NoUpdate: 'T' } },
    ],
    keys: [
      { type: 'PK', fields: ['TWO', 'ONE'] },
      { type: 'XK', fields: ['ONE', 'TWO'] },
    ],
  });
  expect(runtime.groups).toEqual([
    { id: 'GROUP', name: 'Group', description: 'Group description' },
  ]);
  expect(converted.designConversions![0]!.sourceHash).toBe(design.sourceHash);
  expect(
    plan.entries.filter((entry) => entry.kind !== 'key').every((entry) => entry.sourceNodeId),
  ).toBe(true);
  const web = newDocument('design', 'web', design.name);
  web.domains = {
    format: 1,
    entries: design.domains!.entries.map(({ sourceId: _source, ...domain }) => ({
      ...domain,
      attributes: {},
    })),
  };
  web.groups = [{ id: 'g', name: 'Group', description: 'Group description', sortKey: 'GROUP' }];
  const table = newTable('internal', 'Business name');
  table.code = 'IgnoredCode';
  table.description = 'Description';
  table.group = 'g';
  table.attributes.Alias = 'ImportedTable';
  table.fields = design.tables[0]!.fields.map((field) => ({
    ...newField(field.id, field.name),
    type: field.type,
    size: field.size,
    scale: field.scale,
    nullable: field.nullable,
    domainId: 'D',
    attributes: { Alias: field.attributes.Alias!, NoUpdate: field.attributes.NoUpdate ?? 'false' },
  }));
  table.keys = design.tables[0]!.keys;
  web.tables = [table];
  const webPlan = planDesignConversion(
    { formatVersion: 2, documents: [web], mappings: [] },
    { designDocument: web.id, runtimeDocument: 'runtime', tables: ['internal'] },
  );
  expect(webPlan.issues).toEqual([]);
  expect(webPlan.definition.documents[1]!.tables).toEqual(runtime.tables);
  expect(plan.notes.some((note) => note.path.endsWith('/@Other'))).toBe(true);
});

test.each([
  ['ONE', 'A', 1],
  ['ONE(A)', 'A', 1],
  ['ONE(D)', 'D', 1],
  ['ONE', 'D', 2],
  ['ONE(A)', 'D', 2],
  ['ONE(D)', 'A', 2],
] as const)(
  'RV-04 existing XK %s versus design %s keeps native form and has %i keys',
  (raw, direction, count) => {
    const input = imported();
    const design = input.documents[0]!;
    design.tables[0]!.keys[1] = {
      id: 'design-index',
      type: 'XK',
      fields: ['f1'],
      components: [{ field: 'f1', ascDesc: direction }],
    };
    const xml = `<System Name="Target"><Table ID="IMPORTED_TABLE" Name="Target"><Field ID="TWO" Name="Second" Type="VARCHAR" Size="12" Nullable="T"/><Field ID="ONE" Name="First" Type="VARCHAR" Size="12" Nullable="F"/><Key Type="PK" Fields="TWO;ONE"/><Key Type="XK" Fields="${raw}" Future="retain"><Extension Value="keep"/></Key></Table></System>`;
    const { bundle, sources } = importLegacyFiles({
      name: 'Target',
      files: [{ name: 'target.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    const target = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ).documents[0]!;
    input.documents.push(target);
    const existing = structuredClone(target.tables[0]!.keys[1]!);
    const before = structuredClone(input);
    const request = { designDocument: design.id, runtimeDocument: target.id, tables: ['internal'] };
    const plan = planDesignConversion(input, request);
    expect(plan.issues).toEqual([]);
    const converted = applyDesignConversion(input, plan);
    const runtime = converted.documents[1]!;
    expect(runtime.tables[0]!.keys.filter((key) => key.type === 'XK')).toHaveLength(count);
    expect(
      plan.differences.filter((difference) => difference.path.includes('/keys[')),
    ).toHaveLength(count === 1 ? 0 : 2);
    expect(runtime.tables[0]!.keys.find((key) => key.id === existing.id)).toEqual(existing);
    expect(input).toEqual(before);
    const root = parseXml(exportLegacyDocumentXml(runtime));
    const xks = root.children
      .find((node) => node.name === 'Table')!
      .children.filter((node) => node.name === 'Key' && node.attributes.Type === 'XK');
    expect(xks[0]!.attributes.Fields).toBe(raw);
    expect(xks[0]!.children[0]!.attributes.Value).toBe('keep');
    expect(
      planDesignConversion(converted, request).definition.documents[1]!.tables[0]!.keys,
    ).toEqual(runtime.tables[0]!.keys);
  },
);

test('converted XK native export writes exact ordered direction suffixes without embedding syntax in canonical field IDs', () => {
  const input = imported();
  const plan = planDesignConversion(input, {
    designDocument: input.documents[0]!.id,
    runtimeDocument: 'r',
    tables: ['internal'],
  });
  expect(plan.issues).toEqual([]);
  const runtime = applyDesignConversion(input, plan).documents[1]!;
  const xml = exportLegacyDocumentXml(runtime);
  expect(xml).toContain('Fields="TWO;ONE"');
  expect(xml).toContain('Fields="ONE(D);TWO(A)"');
  expect(xml).not.toContain('source-only');
  expect(runtime.tables[0]!.keys[1]!.fields).toEqual(['ONE', 'TWO']);
  const { bundle, sources } = importLegacyFiles({
    name: 'roundtrip',
    files: [{ name: 'converted.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const round = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  expect(round.documents[0]!.tables[0]!.keys[1]).toMatchObject({
    type: 'XK',
    fields: ['ONE', 'TWO'],
    components: [
      { field: 'ONE', ascDesc: 'D' },
      { field: 'TWO', ascDesc: 'A' },
    ],
  });
  expect(
    planDesignConversion(
      { ...round, documents: [...input.documents, ...round.documents] },
      {
        designDocument: input.documents[0]!.id,
        runtimeDocument: round.documents[0]!.id,
        tables: ['internal'],
      },
    ).issues,
  ).toEqual([]);
});
