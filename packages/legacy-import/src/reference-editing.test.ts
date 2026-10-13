import { expect, test } from 'vitest';
import { importedReferenceEditorFixture } from '../../../tests/fixtures/reference-editor';
import { applicationFromLegacy, exportRuntimeReferenceXml, importLegacyFiles } from './index';
import { moveReference, type XmlNode } from '@xtea/model';

const reimport = (xml: string) => {
  const result = importLegacyFiles({
    name: 'roundtrip',
    files: [{ name: 'roundtrip.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    result.bundle,
    Object.fromEntries(result.sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
};

test('canonical edits, removals, insertion and order roundtrip without slot-based metadata reassignment', () => {
  const doc = importedReferenceEditorFixture().documents[0]!;
  const table = doc.tables[0]!;
  const source = doc.sourceTree;
  const originalId = table.references[0]!.id;
  table.references[0]!.alias = 'renamed';
  table.references[0]!.targetFields = ['TOKEN', 'SPACE'];
  table.references[0]!.fields = [table.id + '.CODE', table.id + '.TENANT'];
  table.references[0]!.displayFields = ['NUMBER', 'REGION'];
  table.references.push({
    ...structuredClone(table.references[0]!),
    id: 'new-reference',
    alias: 'fresh',
    attributes: { Optional: 'T', Order: '0020' },
  });
  doc.tables[0] = moveReference(table, 1, -1);
  doc.tables[1]!.keys[0]!.fields.reverse();
  const output = exportRuntimeReferenceXml(JSON.parse(JSON.stringify(doc)));
  expect(doc.sourceTree).toBe(source);
  expect(output).toContain('reference child');
  expect(output).toContain('key child');
  expect(output).toContain('Future="system"');
  expect(output.match(/Future="reference"/g)).toHaveLength(1);
  const loaded = reimport(output);
  expect(loaded.tables[0]!.references.map((ref) => ref.alias)).toEqual(['fresh', 'renamed']);
  expect(loaded.tables[0]!.references[1]).toMatchObject({
    fields: [table.id + '.CODE', table.id + '.TENANT'],
    targetFields: ['TOKEN', 'SPACE'],
    displayFields: ['NUMBER', 'REGION'],
  });
  expect(loaded.tables[1]!.keys[0]!.fields).toEqual(['TOKEN', 'SPACE']);
  doc.tables[0]!.references = doc.tables[0]!.references.filter((ref) => ref.id !== originalId);
  const removed = exportRuntimeReferenceXml(doc);
  expect(removed).not.toContain('reference child');
  expect(removed).not.toContain('Future="reference"');
  const before = JSON.parse(source!) as XmlNode;
  const after = importLegacyFiles({
    name: 'after',
    files: [{ name: 'after.xeaf', base64: Buffer.from(removed).toString('base64') }],
  }).sources[0]!.tree;
  expect(
    after.children.filter((node) => node.name === 'Function').map((node) => node.attributes),
  ).toEqual(
    before.children.filter((node) => node.name === 'Function').map((node) => node.attributes),
  );
});

const legacyKeys = (keys: string) => {
  const doc = reimport(`<System Name="Old keys"><Table ID="T">
    <Field ID="A" Type="VARCHAR" Size="8"/><Field ID="B" Type="VARCHAR" Size="8"/>
    <Field ID="C" Type="VARCHAR" Size="8"/>${keys}</Table></System>`);
  for (const key of doc.tables[0]!.keys) delete key.id;
  return doc;
};
const keyNodes = (doc: ReturnType<typeof reimport>) =>
  (JSON.parse(doc.sourceTree) as XmlNode).children[0]!.children.filter(
    (node) => node.name === 'Key',
  );

test('RV-05: legacy key export recovers unique complete projections, never positional metadata', () => {
  const doc =
    legacyKeys(`<Key Type="XK" Fields=" A , B " Future="one" Extra="retained"><Extension>first child</Extension></Key>
    <Key Type="XK" Fields="A;B" Future="two" Extra="retained">before<!--key comment--><Extension>second <Nested Flag="yes"/> child</Extension>after</Key>
    <Key Type="SK" Fields="B;C"><Extension>third child</Extension></Key>`);
  // Two keys have identical Type/Fields, but distinct complete unknown-attribute projections.
  doc.tables[0]!.keys.reverse();
  for (const key of doc.tables[0]!.keys)
    if (key.attributes)
      key.attributes = Object.fromEntries(Object.entries(key.attributes).reverse());
  const before = structuredClone(doc);
  const output = exportRuntimeReferenceXml(doc);
  expect(doc).toEqual(before); // read-through recovery never rewrites caller/sourceTree
  const nodes = keyNodes(reimport(output));
  expect(nodes.map((node) => node.attributes.Future)).toEqual([undefined, 'two', 'one']);
  expect(nodes.map((node) => node.children[0]!.text)).toEqual([
    'third child',
    'second  child',
    'first child',
  ]);
  expect(output).toContain(
    'before<!--key comment--><Extension>second <Nested Flag="yes"></Nested> child</Extension>after',
  );
});

test.each([
  [
    'duplicate source projections',
    `<Key Type="XK" Fields="A;B"><Extension>one</Extension></Key><Key Type="XK" Fields="A;B"><Extension>two</Extension></Key>`,
    false,
  ],
  [
    'duplicate canonical projections',
    `<Key Type="XK" Fields="A;B"><Extension>one</Extension></Key>`,
    true,
  ],
] as const)(
  'RV-05: refuses %s instead of guessing or dropping unknown children',
  (_name, xml, duplicate) => {
    const doc = legacyKeys(xml);
    if (duplicate) doc.tables[0]!.keys.push(structuredClone(doc.tables[0]!.keys[0]!));
    const before = structuredClone(doc);
    expect(() => exportRuntimeReferenceXml(doc)).toThrow(
      'Missing or ambiguous runtime Key provenance',
    );
    expect(doc).toEqual(before);
  },
);

test.each(['fields', 'attributes'] as const)(
  'RV-05: edited legacy %s without provenance are rejected, not matched to the old slot',
  (property) => {
    const doc = legacyKeys(
      '<Key Type="XK" Fields="A;B" Future="original" Extra="retained"><Extension>unresolved child</Extension></Key>',
    );
    if (property === 'fields') doc.tables[0]!.keys[0]!.fields = ['B', 'C'];
    else doc.tables[0]!.keys[0]!.attributes = { Future: 'original' }; // a partial match is not provenance
    const before = structuredClone(doc);
    expect(() => exportRuntimeReferenceXml(doc)).toThrow(
      'Missing or ambiguous runtime Key provenance',
    );
    expect(doc).toEqual(before);
  },
);

test('RV-05: repeated explicit key identities are rejected; new identities do not inherit removed metadata', () => {
  const doc = reimport(
    '<System><Table ID="T"><Field ID="A" Type="VARCHAR" Size="8"/><Key Type="PK" Fields="A"><Extension>old child</Extension></Key></Table></System>',
  );
  const original = doc.tables[0]!.keys[0]!;
  doc.tables[0]!.keys.push(structuredClone(original));
  expect(() => exportRuntimeReferenceXml(doc)).toThrow('Duplicate runtime Key identity');
  doc.tables[0]!.keys = [{ id: 'new-key', type: 'PK', fields: ['A'] }];
  const output = exportRuntimeReferenceXml(doc);
  expect(output).not.toContain('old child');
  expect(keyNodes(reimport(output))).toHaveLength(1);
});

test('physical XML order is not reference execution order', () => {
  const doc = importedReferenceEditorFixture().documents[0]!;
  const ref = doc.tables[0]!.references[0]!;
  const xml = exportRuntimeReferenceXml({
    ...doc,
    tables: [
      {
        ...doc.tables[0]!,
        references: [
          { ...ref, alias: 'last', id: 'last', attributes: { Order: '0020' } },
          { ...ref, alias: 'first', id: 'first', attributes: { Order: '0010' } },
        ],
      },
      ...doc.tables.slice(1),
    ],
  });
  expect(reimport(xml).tables[0]!.references.map((ref) => ref.alias)).toEqual(['first', 'last']);
});
