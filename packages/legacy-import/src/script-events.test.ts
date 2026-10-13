import { expect, test } from 'vite-plus/test';
import { moveScript, withScriptOrder, newTable } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';
import { exportNativeDefinitionTree, exportNativeDefinitionsXml } from './native-export';
const imported = (xml: string, name = 'events.xeaf') => {
  const { bundle, sources } = importLegacyFiles({
    name: 'Events',
    files: [{ name, base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
};
test('native Script Order is Java string order, stable on missing/tied values, across table/function/detail and unsupported reports', () => {
  const rules =
    '<Script Name="two" Order="2" EventP="AR" EventR="AR()" Text="var x=2;" Extra="keep"/><Script Name="ten" Order="10" EventP="AR,BU" EventR="AS()" Hold="T"/><Script Name="missing"/><Script Name="tie" Order="10"/>';
  const definition = imported(
    `<System><Table ID="T">${rules}<Field ID="ID"/></Table><Function ID="F" Type="XF300" HeaderTable="T">${rules}<Detail Table="T">${rules}</Detail></Function><Function ID="P" Type="XF390" HeaderTable="T"><Detail Table="T">${rules}</Detail></Function></System>`,
  );
  const doc = definition.documents[0]!;
  for (const scripts of [
    doc.tables[0]!.scripts,
    doc.functions[0]!.scripts,
    doc.functions[0]!.details[0]!.scripts,
    doc.functions[1]!.details[0]!.scripts,
  ]) {
    expect(scripts.map((script) => script.name)).toEqual(['missing', 'ten', 'tie', 'two']);
    expect(scripts[1]).toMatchObject({
      event: 'AR,BU',
      phase: 'AS()',
      attributes: { Order: '10', Hold: 'T', EventP: 'AR,BU', EventR: 'AS()' },
    });
  }
  expect(JSON.parse(JSON.stringify(definition))).toEqual(definition);
});
test('native design export keeps script unknown children, held EventP/EventR, changed order, and new scripts never inherit removed identities', () => {
  const doc = imported(
    '<System><Table ID="T"><TableField ID="ID"/><Script Order="2" Name="two" EventP="AR" EventR="AR()" Extra="two"><Future Keep="two"/></Script><FutureSibling Keep="sibling"/><Script Order="10" Name="ten" EventP="AR,BU" EventR="AS()" Hold="T" Extra="ten" Text="// 😀#EOL#var x=1;"/></Table></System>',
    'events.xead',
  ).documents[0]!;
  const source = doc.sourceTree;
  const t = doc.tables[0]!;
  const old = structuredClone(t.scripts);
  t.scripts = moveScript(t.scripts, t.scripts[1]!.id, -1);
  const tree = exportNativeDefinitionTree(doc);
  const table = tree.children.find((node) => node.name === 'Table')!;
  expect(
    table.children.filter((node) => node.name === 'Script').map((node) => node.attributes.Name),
  ).toEqual(['two', 'ten']);
  expect(table.children.filter((node) => node.name === 'Script')[1]!.attributes).toMatchObject({
    EventP: 'AR,BU',
    EventR: 'AS()',
    Hold: 'T',
    Order: '0002',
    Extra: 'ten',
    Text: '// 😀#EOL#var x=1;',
  });
  expect(
    table.children.find((node) => node.attributes.Name === 'two')!.children[0]!.attributes.Keep,
  ).toBe('two');
  expect(table.children.find((node) => node.name === 'FutureSibling')!.attributes.Keep).toBe(
    'sibling',
  );
  const reimport = imported(exportNativeDefinitionsXml(doc), 'reimport.xead').documents[0]!
    .tables[0]!.scripts;
  expect(reimport.map((script) => script.name)).toEqual(['two', 'ten']);
  expect(reimport[1]).toMatchObject({
    event: 'AR,BU',
    phase: 'AS()',
    text: '// 😀\nvar x=1;',
    attributes: { Hold: 'T', Extra: 'ten' },
  });
  expect(doc.sourceTree).toBe(source);
  t.scripts = withScriptOrder([
    {
      id: 'new-script',
      name: 'new',
      event: 'BR',
      phase: '',
      text: 'new text',
      attributes: { Mine: 'new' },
    },
    old[0]!,
  ]);
  const added = exportNativeDefinitionTree(doc)
    .children.find((node) => node.name === 'Table')!
    .children.filter((node) => node.name === 'Script');
  expect(added[0]).toMatchObject({
    id: 'new-script',
    children: [],
    attributes: { Name: 'new', EventP: 'BR', Text: 'new text', Mine: 'new' },
  });
  expect(added[0]!.attributes.Extra).toBeUndefined();
  expect(added[1]!.attributes.Extra).toBe('ten');
  // New definitions use exactly the same event model; no provenance branch.
  expect(newTable('Fresh', 'Fresh').scripts).toEqual([]);
});
