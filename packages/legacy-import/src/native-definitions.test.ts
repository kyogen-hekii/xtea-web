import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  newDocument,
  newFunction,
  newTable,
  newNativeDefinition,
  modelDocumentSchema,
  nativeDefinitionDescriptors,
  nativeDataTypeDescriptor,
  nativeDefinitionsSchema,
  nativeScanAttributes,
  scanEntries,
  scanHits,
  scanBookmarkOwners,
  editScanText,
  previewScanReplacement,
  applyScanReplacement,
  nativeDefinitionScanEntries,
  definitionScanHits,
  editDefinitionScanText,
  type XmlNode,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportNativeDefinitionTree,
  exportNativeDefinitionsXml,
} from './index';
import { parseXml, decodeXml } from './xml';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'native',
    files: [{ name: 'native.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
function semantic(node: XmlNode): unknown {
  return {
    name: node.name,
    attributes: node.attributes,
    attributeOrder: Object.keys(node.attributes),
    text: node.text,
    children: node.children.map(semantic),
    content: node.content?.map((part) =>
      typeof part === 'object' && 'nodeId' in part
        ? { child: node.children.findIndex((child) => child.id === part.nodeId) }
        : part,
    ),
  };
}
const fixture = `<System Name="native" Future="root">
<Department ID="same" Name="needle" Custom="untouched">before<Unknown X="y"/>after</Department>
<Department ID="same" Name="second"/><Department Name="missing"/>
<TaskType ID="1" Name="needle"/><TableType ID="1"/><FunctionType ID="1"/>
<DataType ID="D" Name="domain" SortKey="010" Descriptions="needle#EOL#next" BasicType="String" Length="010" Decimal="0"/>
<SubjectArea ID="A" Name="needle"><DataflowNode ID="N" Type="Process" Name="needle" NameExt="needle" Descriptions="needle"/><DataflowNode ID="N" Type="Store" Name="needle"/><DataflowLine NodeID1="N" Name="needle"/></SubjectArea>
<Role Name="needle"/><Task Name="needle" Event="needle"><TaskAction Label="needle"><TaskFunctionIO Operations="needle"/></TaskAction></Task>
<Function ID="F" Name="fn"><FunctionUsedByThis FunctionID="G" LaunchEvent="needle"/>
<IOPanel ID="1" Name="needle" ImageText="a&#10;b"><IOPanelStyle Future="yes"/><IOPanelField Name="needle" Label="needle"/></IOPanel>
<IOWebPage ID="1" FileName="needle"><IOWebPageField Label="needle" Value="preserve"/></IOWebPage>
<IOSpool ID="1" ImageText="report"><IOSpoolField Name="needle"/><IOSpoolStyle Value="0,1,UL"/></IOSpool>
<IOTable ID="1" TableID="T" NameExtension="needle"><IOTableField FieldID="F" Descriptions="needle"/></IOTable>
</Function><!--comment--><?keep instruction?><Unknown>text<![CDATA[<unchanged>]]></Unknown>
</System>`;

test('descriptor inventory matches native scan attributes and explicit parent/child paths', () => {
  expect(Object.keys(nativeDefinitionDescriptors)).toHaveLength(22);
  for (const [kind, spec] of Object.entries(nativeDefinitionDescriptors)) {
    expect(spec.scan).toEqual(nativeScanAttributes[kind] ?? []);
    for (const child of spec.children) {
      expect(
        nativeDefinitionDescriptors[child as keyof typeof nativeDefinitionDescriptors].path,
      ).toBe(`${spec.path}/${child}`);
    }
  }
  expect(nativeDataTypeDescriptor.scan).toEqual(nativeScanAttributes.DataType);
  const document = imported(fixture);
  expect(new Set(document.nativeDefinitions!.entries.map((entry) => entry.kind)).size).toBe(22);
  expect(nativeDefinitionsSchema.safeParse(document.nativeDefinitions).success).toBe(true);
  expect(nativeDefinitionScanEntries(document)).toEqual(scanEntries(document));
  expect(definitionScanHits(document, 'needle')).toEqual(scanHits(document, 'needle'));
  const first = definitionScanHits(document, 'needle')[0]!;
  expect(editDefinitionScanText(document, first.address, 'changed')).toEqual(
    editScanText(document, first.address, 'changed'),
  );
});

test.skipIf(!process.env.XTEA_NATIVE_SAMPLE)(
  'external bundled sample preserves complete native semantics',
  () => {
    const bytes = readFileSync(process.env.XTEA_NATIVE_SAMPLE!);
    const xml = decodeXml(bytes).text;
    const document = imported(xml);
    expect(semantic(parseXml(exportNativeDefinitionsXml(document)))).toEqual(
      semantic(parseXml(xml)),
    );
  },
);

test.each(['synthetic', 'bundled'])(
  'unchanged %s design preserves elements, attributes, order, unknown children and mixed text',
  (kind) => {
    const xml =
      kind === 'synthetic'
        ? fixture
        : readFileSync(
            new URL('../../../tests/fixtures/legacy/mini.xead', import.meta.url),
            'utf8',
          );
    const document = imported(xml);
    expect(semantic(parseXml(exportNativeDefinitionsXml(document)))).toEqual(
      semantic(parseXml(xml)),
    );
    expect(
      semantic(
        parseXml(exportNativeDefinitionsXml(imported(exportNativeDefinitionsXml(document)))),
      ),
    ).toEqual(semantic(parseXml(xml)));
  },
);

test('edits round trip without changing provenance, unknown attributes or excluded Process labels', () => {
  const document = imported(fixture);
  const hits = scanHits(document, 'needle');
  const process = document.nativeDefinitions!.entries.find(
    (entry) => entry.kind === 'DataflowNode' && entry.attributes.Type === 'Process',
  )!;
  expect(
    hits.filter((hit) => hit.address.ids[0] === process.id).map((hit) => hit.address.attribute),
  ).toEqual(['@Descriptions']);
  const preview = previewScanReplacement(document, 'needle', '$&<new>\n', hits, false)!;
  expect(preview).not.toBeNull();
  const edited = applyScanReplacement(document, preview, 'needle', '$&<new>\n')!;
  expect(edited).not.toBeNull();
  expect(edited.sourceTree).toBe(document.sourceTree);
  const reopened = imported(
    exportNativeDefinitionsXml(modelDocumentSchema.parse(JSON.parse(JSON.stringify(edited)))),
  );
  expect(scanHits(reopened, 'needle')).toHaveLength(0);
  const root = exportNativeDefinitionTree(edited);
  expect(root.children[0]!.attributes).toMatchObject({
    ID: 'same',
    Name: '$&<new>\n',
    Custom: 'untouched',
  });
  expect(
    root.children.find((node) => node.name === 'SubjectArea')!.children[0]!.attributes.Name,
  ).toBe('needle');
  expect(root.children.find((node) => node.name === 'DataType')!.attributes).toMatchObject({
    Length: '010',
    SortKey: '010',
    Descriptions: '$&<new>\n#EOL#next',
  });
  expect(applyScanReplacement(edited, preview, 'needle', '$&<new>\n')).toBeNull();
});

test('stable internal identities survive rename/reorder despite missing/duplicate native IDs', () => {
  const document = imported(fixture);
  const address = scanEntries(document).find(
    (entry) => entry.address.native === 'Department' && entry.text === 'second',
  )!.address;
  const ids = document
    .nativeDefinitions!.entries.filter((entry) => entry.kind === 'Department')
    .map((entry) => entry.id);
  expect(new Set(ids).size).toBe(3);
  document.nativeDefinitions!.entries.reverse();
  const edited = editScanText(document, address, 'renamed')!;
  expect(
    edited.nativeDefinitions!.entries.find((entry) => entry.id === address.ids[0])!.attributes,
  ).toMatchObject({ Name: 'renamed', ID: 'same' });
  const departments = exportNativeDefinitionTree(edited).children.filter(
    (node) => node.name === 'Department',
  );
  expect(departments.map((node) => node.attributes.Name)).toEqual(['missing', 'renamed', 'needle']);
  expect(scanBookmarkOwners(edited).some((owner) => owner.ids[0] === address.ids[0])).toBe(true);
  expect(departments[0]!.attributes).not.toHaveProperty('ID');
});

test('web-created entries, nested functions, optional attribute removal, and deletion export through the same descriptors', () => {
  const document = newDocument('design', 'web', 'web');
  document.functions = [newFunction('F', newTable('T', 'table'), 'XF100')];
  const panel = newNativeDefinition('IOPanel', 'function:F', { ID: 'P', Name: 'panel' });
  const field = newNativeDefinition('IOPanelField', panel.id, { Name: 'field' });
  const department = newNativeDefinition('Department', '$system', { Name: 'department' });
  document.nativeDefinitions!.entries.push(field, department, panel);
  const reopened = imported(exportNativeDefinitionsXml(document));
  expect(reopened.nativeDefinitions!.entries.map((entry) => entry.kind)).toEqual([
    'IOPanel',
    'IOPanelField',
    'Department',
  ]);
  const dep = reopened.nativeDefinitions!.entries.find((entry) => entry.kind === 'Department')!;
  delete dep.attributes.Name;
  expect(
    exportNativeDefinitionTree(reopened).children.find((node) => node.name === 'Department')!
      .attributes,
  ).not.toHaveProperty('Name');
  reopened.nativeDefinitions!.entries = reopened.nativeDefinitions!.entries.filter(
    (entry) => entry.kind === 'Department',
  );
  expect(
    exportNativeDefinitionTree(reopened).children.find((node) => node.name === 'Function')!
      .children,
  ).toEqual([]);
});

test('pre-projection saves migrate on first scan edit, and invalid identities/parentage fail closed', () => {
  const document = imported(fixture);
  delete document.nativeDefinitions;
  // M17 also lists blank editable attributes (including the earlier SortKey).
  const address = scanEntries(document).find(
    ({ address, text }) =>
      address.native === 'Department' && address.attribute === '@Name' && text === 'needle',
  )!.address;
  const edited = editScanText(document, address, 'migrated')!;
  expect(edited.nativeDefinitions).toBeDefined();
  expect(exportNativeDefinitionTree(edited).children[0]!.attributes.Name).toBe('migrated');
  edited.nativeDefinitions!.entries.push(edited.nativeDefinitions!.entries[0]!);
  expect(modelDocumentSchema.safeParse(edited).success).toBe(false);
  expect(() => exportNativeDefinitionsXml(edited)).toThrow();
  expect(
    scanEntries(edited).filter((entry) => entry.address.collection === 'nativeDefinitions'),
  ).toEqual([]);
  const invalid = imported(fixture);
  invalid.nativeDefinitions!.entries.find((entry) => entry.kind === 'IOPanelField')!.parentId =
    '$system';
  expect(modelDocumentSchema.safeParse(invalid).success).toBe(false);
  const forged = imported(fixture);
  forged.nativeDefinitions!.entries[0]!.sourceId = 'missing';
  expect(() => exportNativeDefinitionsXml(forged)).toThrow(/source identity/);
});

test('scan edits persist alongside older canvas and flow projection backfills', () => {
  const document = imported(`<System><SubjectArea ID="A" Name="Flow" BoundarySetting="T"/>
    <Function ID="F"><IOPanel ID="P" Name="Panel" FormID="FORM" ImageText="form">
    <IOPanelStyle Value="0,1,UL"/></IOPanel></Function></System>`);
  document.nativeDefinitions!.entries = document.nativeDefinitions!.entries.filter((entry) => {
    if (entry.kind === 'SubjectArea') delete entry.attributes.BoundarySetting;
    if (entry.kind === 'IOPanel') {
      delete entry.ioCanvasVersion;
      delete entry.attributes.FormID;
    }
    return entry.kind !== 'IOPanelStyle';
  });
  const before = structuredClone(document);
  const address = scanEntries(document).find(
    ({ address, text }) => address.attribute === '@Name' && text === 'Flow',
  )!.address;
  const edited = editScanText(document, address, 'New flow')!;
  expect(edited.nativeDefinitions!.entries).toEqual([
    expect.objectContaining({ attributes: { ID: 'A', Name: 'New flow', BoundarySetting: 'T' } }),
    expect.objectContaining({ kind: 'IOPanel', ioCanvasVersion: 1 }),
    expect.objectContaining({ kind: 'IOPanelStyle' }),
  ]);
  const root = exportNativeDefinitionTree(edited);
  expect(root.children[0]!.attributes).toMatchObject({ Name: 'New flow', BoundarySetting: 'T' });
  expect(root.children[1]!.children[0]!.attributes.FormID).toBe('FORM');
  expect(edited.sourceTree).toBe(before.sourceTree);
  expect(document).toEqual(before);
});

test('DataType optional metadata remains editable and missing native ID is not synthesized on export', () => {
  const document = imported(
    '<System><DataType Name="type" SortKey="001" Descriptions="text"/></System>',
  );
  const address = scanEntries(document).find(
    (entry) => entry.address.native === 'DataType' && entry.address.attribute === '@SortKey',
  )!.address;
  const edited = editScanText(document, address, '002')!;
  expect(exportNativeDefinitionTree(edited).children[0]!.attributes).toEqual({
    Name: 'type',
    SortKey: '002',
    Descriptions: 'text',
  });
});

test('duplicate DataType native IDs have separate stable scan and export targets', () => {
  const document = imported(
    '<System><DataType ID="same" Name="first"/><DataType ID="same" Name="second"/></System>',
  );
  const second = scanEntries(document).find(
    (entry) => entry.address.native === 'DataType' && entry.text === 'second',
  )!;
  document.domains!.entries.reverse();
  const changed = editScanText(document, second.address, 'changed')!;
  expect(exportNativeDefinitionTree(changed).children.map((node) => node.attributes)).toEqual([
    { ID: 'same', Name: 'changed' },
    { ID: 'same', Name: 'first' },
  ]);
});

test('old source trees with lost mixed-content positions require reimport rather than corrupting text order', () => {
  const document = imported('<System><Department>before<Unknown/>after</Department></System>');
  const tree = JSON.parse(document.sourceTree) as XmlNode;
  delete tree.children[0]!.content;
  document.sourceTree = JSON.stringify(tree);
  expect(() => exportNativeDefinitionsXml(document)).toThrow(/Reimport/);
});

test('unknown Unicode XML names and known names at unsupported paths remain untouched', () => {
  const xml =
    '<System><Department Name="editable" 拡張="保持"/><未知 属性="値"><Department Name="retained"/>text</未知></System>';
  const document = imported(xml);
  expect(document.nativeDefinitions!.entries).toHaveLength(1);
  expect(scanHits(document, 'retained')).toEqual([]);
  expect(semantic(parseXml(exportNativeDefinitionsXml(document)))).toEqual(semantic(parseXml(xml)));
});

test('removing provenance from an imported identity rejects export without losing retained data', () => {
  const xml = '<System><Department Name="A" Custom="keep"><Unknown/></Department></System>';
  const document = imported(xml);
  const entry = document.nativeDefinitions!.entries[0]!;
  const sourceId = entry.sourceId;
  delete entry.sourceId;
  const before = JSON.stringify(document);
  expect(() => exportNativeDefinitionsXml(document)).toThrow(/Missing native source identity/);
  expect(JSON.stringify(document)).toBe(before);
  entry.sourceId = sourceId;
  expect(semantic(parseXml(exportNativeDefinitionsXml(document)))).toEqual(semantic(parseXml(xml)));
});

test.each(['$system', 'function:F', 'source-function:n2'])(
  'reserved identity %s cannot redirect nested native children',
  (id) => {
    const document = newDocument('design', 'web', 'web');
    document.functions = [newFunction('F', newTable('T', 'table'), 'XF100')];
    document.nativeDefinitions!.entries = [
      { id, kind: 'IOPanel', parentId: 'function:F', attributes: { Name: 'panel' } },
      { id: 'child', kind: 'IOPanelField', parentId: id, attributes: { Name: 'field' } },
    ];
    expect(modelDocumentSchema.safeParse(document).success).toBe(false);
    expect(() => exportNativeDefinitionsXml(document)).toThrow(/Reserved native parent identity/);
  },
);

test.each(['\u0000', '\u0001', '\u000b', '\ufffe', '\uffff', '\ud800', '\udfff'])(
  'XML-invalid character %j is rejected by canonical editing, replacement and export',
  (invalid) => {
    const document = imported(
      '<System><Department Name="before"/><DataType ID="D" Name="before"/></System>',
    );
    const before = JSON.stringify(document);
    const hits = scanHits(document, 'before');
    expect(hits).toHaveLength(2);
    for (const hit of hits) expect(editScanText(document, hit.address, invalid)).toBeNull();
    expect(previewScanReplacement(document, 'before', invalid, hits)).toBeNull();
    const validPreview = previewScanReplacement(document, 'before', 'valid', hits)!;
    const forged = {
      ...validPreview,
      replacement: invalid,
      changes: validPreview.changes.map((change) => ({ ...change, after: invalid })),
    };
    expect(applyScanReplacement(document, forged, 'before', invalid)).toBeNull();
    expect(JSON.stringify(document)).toBe(before);
    const entry = document.nativeDefinitions!.entries[0]!;
    if (entry.kind !== 'Department') throw new Error('Expected Department');
    entry.attributes.Name = invalid;
    expect(modelDocumentSchema.safeParse(document).success).toBe(false);
    expect(() => exportNativeDefinitionsXml(document)).toThrow(/Invalid XML character/);
    entry.attributes.Name = 'before';
    document.domains!.entries[0]!.name = invalid;
    expect(() => exportNativeDefinitionTree(document)).toThrow(/Invalid XML character/);
  },
);

test('XML-valid whitespace and supplementary characters still round trip after scan replacement', () => {
  const document = imported('<System><Department Name="before"/></System>');
  const replacement = '\t\n\r漢字😀';
  const preview = previewScanReplacement(
    document,
    'before',
    replacement,
    scanHits(document, 'before'),
  )!;
  const edited = applyScanReplacement(document, preview, 'before', replacement)!;
  expect(parseXml(exportNativeDefinitionsXml(edited)).children[0]!.attributes.Name).toBe(
    replacement,
  );
});
