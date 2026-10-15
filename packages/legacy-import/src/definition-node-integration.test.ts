import { expect, test } from 'vitest';
import {
  changeDefinitionNodes,
  copyDefinitionNode,
  definitionNodes,
  editDefinitionNodes,
  modelDocumentSchema,
  newDocument,
  newFunction,
  newTable,
  type ModelDocument,
} from '@xtea/model';
import { applicationFromLegacy, exportRuntimeFunctionsXml, importLegacyFiles } from './index';

function imported(xml: string): ModelDocument {
  const { bundle, sources } = importLegacyFiles({
    name: 'Node integration',
    files: [{ name: 'nodes.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
const phrasePath = (index: number) => JSON.stringify(['functions', 0, 'phrases', index]);

for (const type of ['XF290', 'XF390'])
  test(`${type}: projected phrases have one owner across bulk/copy/move/delete, history snapshots and native roundtrip`, () => {
    const tag = type === 'XF290' ? 'Phrase' : 'HeaderPhrase';
    const doc = imported(
      `<System Name="Print"><Table ID="T"><Field ID="ID" Type="INTEGER"/><Key Type="PK" Fields="ID"/></Table><Function ID="P" Type="${type}" PrimaryTable="T" HeaderTable="T"><${tag} Order="0010" Value="A" Block="HEADER" Future="keep">prefix<!--keep--><Extension/>tail</${tag}><${tag} Order="0020" Value="B" Block="HEADER"/></Function></System>`,
    );
    const source = doc.sourceTree;
    expect(
      definitionNodes(doc)
        .filter((node) => node.kind === tag)
        .map((node) => node.key),
    ).toEqual([phrasePath(0), phrasePath(1)]);
    const phrase = doc.functions[0]!.phrases![0]!;
    expect(() =>
      editDefinitionNodes(
        doc,
        [phrasePath(0)],
        [{ ...phrase, attributes: { ...phrase.attributes, 'bad name': 'x' } }],
      ),
    ).toThrow('Invalid native XML name');
    let next = editDefinitionNodes(
      doc,
      [phrasePath(0)],
      [{ ...phrase, attributes: { ...phrase.attributes, Value: 'edited' } }],
    );
    expect(next.sourceTree).toBe(source);
    const copy = copyDefinitionNode(next, phrasePath(0), '');
    next = copy.document;
    const phrases = next.functions[0]!.phrases!;
    expect(phrases[1]!.id).not.toBe(phrases[0]!.id);
    expect(phrases[1]!.sourceNodeId).not.toBe(phrases[0]!.sourceNodeId);
    next = changeDefinitionNodes(next, [phrasePath(0)], 'down');
    next = modelDocumentSchema.parse(next);
    let roundtrip = imported(exportRuntimeFunctionsXml(next));
    expect(roundtrip.functions[0]!.phrases!.map((p) => p.attributes.Value)).toEqual([
      'edited',
      'edited',
      'B',
    ]);
    expect(
      exportRuntimeFunctionsXml(next).match(/prefix<!--keep--><Extension><\/Extension>tail/g),
    ).toHaveLength(2);
    next = changeDefinitionNodes(next, [phrasePath(0)], 'delete');
    roundtrip = imported(exportRuntimeFunctionsXml(next));
    expect(roundtrip.functions[0]!.phrases).toHaveLength(2);
    expect(roundtrip.functions[0]!.phrases![0]!.attributes.Future).toBe('keep');
    next = changeDefinitionNodes(next, [phrasePath(0), phrasePath(1)], 'delete');
    expect(definitionNodes(next).filter((node) => node.kind === tag)).toHaveLength(0);
    expect(imported(exportRuntimeFunctionsXml(next)).functions[0]!.phrases).toEqual([]);
    expect(doc.sourceTree).toBe(source);
    expect(doc.functions[0]!.phrases![0]!.attributes.Value).toBe('A');
  });

test('canonical phrase removal and FontID changes release only their live dependencies after save/reload', () => {
  const doc = imported(
    '<System><PrintFont ID="FONT" FontName="Sans"/><Table ID="T"><Field ID="ID" Type="INTEGER"/><Key Type="PK" Fields="ID"/></Table><Function ID="P" Type="XF290" PrimaryTable="T"><Phrase Block="HEADER" Value="A" FontID="FONT"/></Function></System>',
  );
  const font = JSON.stringify(['editorSystem', 'printFonts', 0]);
  expect(() => changeDefinitionNodes(doc, [font], 'delete')).toThrow('削除できません');
  const deleted = modelDocumentSchema.parse(changeDefinitionNodes(doc, [phrasePath(0)], 'delete'));
  const noFont = changeDefinitionNodes(deleted, [font], 'delete');
  expect(noFont.editorSystem!.printFonts).toEqual([]);
  expect(noFont.sourceTree).toBe(doc.sourceTree);
  const phrase = doc.functions[0]!.phrases![0]!;
  const changed = editDefinitionNodes(
    doc,
    [phrasePath(0)],
    [{ ...phrase, attributes: { ...phrase.attributes, FontID: '' } }],
  );
  expect(changeDefinitionNodes(changed, [font], 'delete').editorSystem!.printFonts).toEqual([]);
});

test('function copies refresh editor ownership and all phrase identities, including Web-only phrases', () => {
  const doc = newDocument('runtime', 'r', 'Copies');
  doc.tables = [newTable('T', 'Rows')];
  const fn = newFunction('P', doc.tables[0]!, 'XF290');
  fn.editorIdentity = 'original-owner';
  fn.phrases = [{ id: 'web-phrase', attributes: { Value: 'A' } }];
  doc.functions = [fn];
  const next = copyDefinitionNode(doc, JSON.stringify(['functions', 0]), 'COPY').document;
  expect(next.functions[1]!.editorIdentity).not.toBe(fn.editorIdentity);
  expect(next.functions[1]!.phrases![0]!.id).not.toBe('web-phrase');
  expect(next.functions[0]).toEqual(fn);
  expect(() =>
    editDefinitionNodes(
      next,
      [JSON.stringify(['functions', 0])],
      [{ ...fn, editorIdentity: 'forged' }],
    ),
  ).toThrow('識別子');
});

test('XF310 import twins expose one column owner; node deletion and copy do not resurrect or duplicate native Columns', () => {
  const doc = imported(
    '<System><Table ID="H"><Field ID="ID" Type="INTEGER"/><Key Type="PK" Fields="ID"/></Table><Table ID="D"><Field ID="ID" Type="INTEGER"/><Key Type="PK" Fields="ID"/></Table><Function ID="A" Type="XF310" HeaderTable="H" DetailTable="D"><Column DataSource="D.ID" FieldOptions="WIDTH(100)"/></Function></System>',
  );
  expect(definitionNodes(doc).filter((node) => node.kind === 'columns')).toHaveLength(1);
  const next = changeDefinitionNodes(
    doc,
    [JSON.stringify(['functions', 0, 'details', 0])],
    'delete',
  );
  expect(next.functions[0]!.columns).toEqual([]);
  expect(imported(exportRuntimeFunctionsXml(next)).functions[0]!.columns).toEqual([]);
  expect(doc.functions[0]!.details[0]!.columns).toHaveLength(1);
});
