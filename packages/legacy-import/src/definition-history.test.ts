import { expect, test } from 'vitest';
import {
  copyDefinitionNode,
  definitionHistory,
  editDefinitionNodes,
  newDocument,
  recordDefinition,
  travelDefinition,
  type XmlNode,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeReferenceXml, importLegacyFiles } from './index';

test('native imported tabs and nested script identities follow a copied function without sharing owners', () => {
  const { bundle, sources } = importLegacyFiles({
    name: 'history',
    files: [
      {
        name: 'history.xeaf',
        base64: Buffer.from(
          `<System Name="History"><Table ID="T" Name="Rows"><Field ID="ID" Name="Id" Type="INTEGER"/><Field ID="VALUE" Name="Value" Type="VARCHAR"/><Key Type="PK" Fields="ID"/></Table><Function ID="EDIT" Name="Edit" Type="XF200" PrimaryTable="T" Future="keep"><Tab Caption="More" Order="0010"><TabField DataSource="T.VALUE" FieldOptions="" Future="field"><Extension id="verbatim"/></TabField></Tab><Script Name="Rule" EventP="BR" EventR="BR()" Text=""/><Extension id="verbatim">mixed<!--keep--><Child/></Extension></Function><Menu ID="M" Name="Menu"><Option FunctionID="EDIT" Index="0" Future="menu"/></Menu></System>`,
        ).toString('base64'),
      },
    ],
  });
  const document = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  const source = JSON.stringify(document);
  const original = document.functions[0]!;
  const copy = copyDefinitionNode(document, JSON.stringify(['functions', 0]), 'COPY').document;
  const cloned = copy.functions[1]!;
  expect(cloned.table).toBe(original.table);
  expect(cloned.sourceNodeId).not.toBe(original.sourceNodeId);
  expect(cloned.tabs![0]!.id).not.toBe(original.tabs![0]!.id);
  expect(cloned.fields[0]!.tab).toBe(cloned.tabs![0]!.id);
  expect(cloned.scripts[0]!.id).not.toBe(original.scripts[0]!.id);
  const root = JSON.parse(copy.sourceTree) as XmlNode;
  const native = root.children.find((node) => node.id === cloned.sourceNodeId)!;
  expect(native.attributes.Future).toBe('keep');
  expect(native.children.find((node) => node.name === 'Extension')!.attributes.id).toBe('verbatim');
  expect(native.children.find((node) => node.name === 'Tab')!.id).toBe(cloned.tabs![0]!.id);
  const menuCopy = copyDefinitionNode(copy, JSON.stringify(['menus', 0]), 'N').document;
  expect(menuCopy.menus[1]!.options![0]!.functionId).toBe('EDIT');
  expect(menuCopy.menus[1]!.options![0]!.sourceNodeId).not.toBe(
    copy.menus[0]!.options![0]!.sourceNodeId,
  );
  let history = recordDefinition(definitionHistory(document), menuCopy);
  history = travelDefinition(history, 'undo');
  expect(JSON.stringify(history.present)).toBe(source);
  expect(JSON.stringify(document)).toBe(source);
});

test('RV-07 serializer rejects missing/duplicate native child links before unknown extensions can disappear', () => {
  const document = newDocument('runtime', 'd', 'Print');
  const child = (id: string): XmlNode => ({
    id,
    name: 'Extra',
    path: '',
    text: id,
    attributes: {},
    children: [],
  });
  const phrase: XmlNode = {
    id: 'phrase',
    name: 'Phrase',
    path: '',
    text: '',
    attributes: {},
    children: [child('a'), child('b')],
    content: [{ nodeId: 'a' }, { nodeId: 'b' }],
  };
  const root: XmlNode = {
    id: 'root',
    name: 'System',
    path: '',
    text: '',
    attributes: {},
    children: [
      {
        id: 'print',
        name: 'Function',
        path: '',
        text: '',
        attributes: { Type: 'XF290' },
        children: [phrase],
      },
    ],
  };
  for (const content of [[{ nodeId: 'a' }, { nodeId: 'a' }], [{ nodeId: 'a' }], []]) {
    phrase.content = content;
    document.sourceTree = JSON.stringify(root);
    expect(() => exportRuntimeReferenceXml(document)).toThrow('mixed-content reference');
  }
  phrase.content = [
    { nodeId: 'a' },
    'between',
    { comment: 'keep' },
    { instruction: { target: 'keep', body: 'body' } },
    { nodeId: 'b' },
  ];
  document.sourceTree = JSON.stringify(root);
  const valid = exportRuntimeReferenceXml(document);
  expect(valid).toContain('<Extra>a</Extra>between<!--keep--><?keep body?><Extra>b</Extra>');
  phrase.content = undefined;
  document.sourceTree = JSON.stringify(root);
  expect(exportRuntimeReferenceXml(document)).toContain('<Extra>a</Extra><Extra>b</Extra>');
});

test('RV-04 draft bulk edit and native serializer share XML name validation', () => {
  const document = newDocument('runtime', 'd', 'Print');
  const phrase: XmlNode = {
    id: 'phrase',
    name: 'Phrase',
    path: '',
    text: '',
    attributes: { Value: 'original' },
    children: [],
  };
  const root: XmlNode = {
    id: 'root',
    name: 'System',
    path: '',
    text: '',
    attributes: {},
    children: [
      {
        id: 'fn',
        name: 'Function',
        path: '',
        text: '',
        attributes: { Type: 'XF290' },
        children: [phrase],
      },
    ],
  };
  document.sourceTree = JSON.stringify(root);
  const invalid = { ...phrase, attributes: { ...phrase.attributes, 'bad name': 'x' } };
  expect(() => editDefinitionNodes(document, ['native:phrase'], [invalid])).toThrow(
    'Invalid native XML name',
  );
  const invalidExport = structuredClone(document);
  root.children[0]!.children[0] = invalid;
  invalidExport.sourceTree = JSON.stringify(root);
  expect(() => exportRuntimeReferenceXml(invalidExport)).toThrow('Invalid native XML name');
  const valid = editDefinitionNodes(
    document,
    ['native:phrase'],
    [{ ...phrase, attributes: { ...phrase.attributes, 拡張: 'retained' } }],
  );
  expect(exportRuntimeReferenceXml(valid)).toContain('拡張="retained"');
  expect(exportRuntimeReferenceXml(valid)).toContain('Value="original"');
});
