import { expect, test } from 'vitest';
import { newDocument, newField, newTable, type ModelDocument, type XmlNode } from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'Binary metadata',
    files: [{ name: 'metadata.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}

const xml = `<System Name="Binary"><Table ID="DOCS" Name="Documents" Future="table">
  <Field ID="ID" Type="CHAR" Size="8"/>
  <Field ID="CONTENT" Type="BYTEA" ByteaTypeField="KIND" Future="keep"><Extension Value="keep"/></Field>
  <Field ID="KIND" Type="CHAR" Size="8"/>
  <Field ID="OTHER" Type="VARCHAR" Size="20" Extra="untouched"/>
  <Key Type="PK" Fields="ID"/>
</Table><Function ID="LIST" Type="XF100" PrimaryTable="DOCS"><Column DataSource="DOCS.ID"/></Function></System>`;

test('imported BYTEA companion edits and clears round-trip without modifying original tree or unrelated metadata', () => {
  const document = imported(xml);
  const original = document.sourceTree;
  const field = document.tables[0]!.fields.find((item) => item.id === 'CONTENT')!;
  expect(field.attributes.ByteaTypeField).toBe('KIND');
  field.attributes.ByteaTypeField = 'OTHER';
  const output = exportRuntimeFunctionsXml(document);
  const roundtrip = imported(output);
  expect(
    roundtrip.tables[0]!.fields.find((item) => item.id === 'CONTENT')!.attributes,
  ).toMatchObject({
    ByteaTypeField: 'OTHER',
    Future: 'keep',
  });
  expect(output).toContain('<Extension Value="keep"');
  expect(roundtrip.tables[0]!.fields.find((item) => item.id === 'OTHER')!.attributes.Extra).toBe(
    'untouched',
  );
  expect(document.sourceTree).toBe(original);
  field.attributes.ByteaTypeField = '';
  expect(
    imported(exportRuntimeFunctionsXml(document)).tables[0]!.fields.find(
      (item) => item.id === 'CONTENT',
    )!.attributes.ByteaTypeField,
  ).toBe('');
});

test('Web BYTEA companion metadata exports and imports using the same attribute', () => {
  const document = newDocument('runtime', 'WebBinary', 'Web binary');
  const table = newTable('ENTRIES', 'Entries');
  table.fields = [
    newField('ID', 'Id'),
    { ...newField('DATA', 'Data'), type: 'BYTEA', attributes: { ByteaTypeField: 'EXTENSION' } },
    newField('EXTENSION', 'Extension'),
  ];
  document.tables = [table];
  const reloaded = imported(exportRuntimeFunctionsXml(document));
  expect(reloaded.tables[0]!.fields.find((field) => field.id === 'DATA')).toMatchObject({
    type: 'BYTEA',
    attributes: { ByteaTypeField: 'EXTENSION' },
  });
});

test('imported native companion export refuses ambiguous owners and changed physical type', () => {
  const document = imported(xml);
  const content = document.tables[0]!.fields.find((field) => field.id === 'CONTENT')!;
  content.attributes.ByteaTypeField = 'OTHER';
  content.type = 'BLOB';
  expect(() => exportRuntimeFunctionsXml(document)).toThrow('Changed physical field type');
  content.type = 'BYTEA';
  const root = JSON.parse(document.sourceTree!) as XmlNode;
  const table = root.children.find((node) => node.name === 'Table')!;
  const duplicate = structuredClone(
    table.children.find((node) => node.attributes.ID === 'CONTENT')!,
  );
  duplicate.id += ':duplicate';
  duplicate.children = [];
  duplicate.content = [];
  // The duplicate has a distinct tree identity but the same field ID.
  table.children.push(duplicate);
  document.sourceTree = JSON.stringify(root);
  expect(() => exportRuntimeFunctionsXml(document)).toThrow('ambiguous BYTEA type-field owner');
});
