import { expect, test } from 'vitest';
import { applicationFromLegacy, exportNativeDefinitionTree, importLegacyFiles } from './index';
import {
  editableMenuEntries,
  withMenuEntries,
  menuCallHierarchy,
  menuEntries,
  newDocument,
  newFunction,
  newTable,
  modelDocumentSchema,
  hydrateMenuDocument,
} from '@xtea/model';

const xml = `<System Name="Menus"><DataType ID="D" Name="D" BasicType="String"/><Menu ID="M" Name="Old" HelpURL="http://old" Future="keep"><Option FunctionID="F" Index="10" OptionName="A" Future="one"/><Unknown X="preserve"/><Option FunctionID="F" Index="2" Future="two"/><Option Index="18"/></Menu><Function ID="F" Name="Start" Type="XF100"/></System>`;
function imported(source = xml) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Menus',
    files: [{ name: 'menu.xead', base64: Buffer.from(source).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
test('imported duplicate/empty options keep independent source addresses; native overlay retains unknowns and modified slots', () => {
  const doc = imported();
  const menu = doc.menus[0]!;
  expect(menuEntries(menu).map((entry) => entry.index)).toEqual(['2', '10', '18']);
  expect(new Set(menu.options!.map((entry) => entry.sourceNodeId)).size).toBe(3);
  const entries = editableMenuEntries(menu);
  entries[0] = { ...entries[0]!, functionId: '', index: '7', optionName: 'alias' };
  doc.menus[0] = withMenuEntries(
    {
      ...menu,
      id: 'NEW',
      name: 'Edited',
      helpUrl: 'https://example.org',
      attributes: { ...menu.attributes, FunctionsToBeLoaded: 'F;G' },
    },
    entries,
  );
  expect(modelDocumentSchema.safeParse(doc).success).toBe(true);
  const node = exportNativeDefinitionTree(doc).children.find((child) => child.name === 'Menu')!;
  expect(node.attributes).toMatchObject({
    ID: 'NEW',
    Name: 'Edited',
    HelpURL: 'https://example.org',
    Future: 'keep',
    FunctionsToBeLoaded: 'F;G',
  });
  expect(node.children.filter((child) => child.name === 'Option')).toHaveLength(3);
  expect(node.children.find((child) => child.name === 'Unknown')?.attributes.X).toBe('preserve');
  expect(
    node.children.find((child) => child.attributes.Future === 'two')?.attributes,
  ).toMatchObject({ FunctionID: '', Index: '7', OptionName: 'alias' });
  doc.menus = [];
  expect(exportNativeDefinitionTree(doc).children.some((child) => child.name === 'Menu')).toBe(
    false,
  );
});

test('blank and colliding imported menu IDs remain available for correction rather than being dropped', () => {
  const doc = imported(
    xml.replace('</System>', '<Menu ID="" Name="Empty"/><Menu ID="M" Name="Duplicate"/></System>'),
  );
  expect(doc.menus.map((menu) => menu.id)).toEqual(['M', '', 'M']);
  expect(new Set(doc.menus.map((menu) => menu.sourceNodeId)).size).toBe(3);
  expect(modelDocumentSchema.safeParse(doc).success).toBe(true);
  expect(() => exportNativeDefinitionTree(doc)).toThrow('Duplicate or empty native Menu ID');
});

test('pre-E05 duplicate native menu provenance is left intact and export rejects uncertain ownership', () => {
  const doc = imported(
    xml.replace(
      '</System>',
      '<Menu ID="M" Name="Old" HelpURL="http://old" Future="keep"><Unknown Variant="second"/></Menu></System>',
    ),
  );
  doc.menus = doc.menus.map((menu) => ({
    ...menu,
    sourceNodeId: undefined,
    options: menu.options?.map(({ sourceNodeId: _sourceNodeId, ...entry }) => entry),
  }));
  const before = structuredClone(doc);
  expect(() => exportNativeDefinitionTree(doc)).toThrow('Missing or ambiguous native Menu owner');
  expect(doc).toEqual(before);
});

test('pre-E05 duplicate IDs can still migrate by unique retained native attributes and option captions', () => {
  const doc = imported(
    xml.replace(
      '</System>',
      '<Menu ID="M" Name="Old" Future="other"><NativeSibling/></Menu></System>',
    ),
  );
  doc.menus = doc.menus.map((menu) => ({
    ...menu,
    sourceNodeId: undefined,
    options: menu.options?.map(({ sourceNodeId: _sourceNodeId, ...entry }) => entry),
  }));
  const sourceIds = doc.menus.map((menu) => menu.attributes!.Future);
  const hydrated = hydrateMenuDocument(doc);
  expect(hydrated.menus.map((menu) => menu.attributes!.Future)).toEqual(sourceIds);
  expect(new Set(hydrated.menus.map((menu) => menu.sourceNodeId)).size).toBe(2);
  // Native export still rejects duplicate active business IDs until corrected, but
  // provenance remains available for individually editing either menu.
  hydrated.menus[1] = { ...hydrated.menus[1]!, id: 'OTHER' };
  expect(
    exportNativeDefinitionTree(hydrated).children.find(
      (node) => node.name === 'Menu' && node.attributes.ID === 'OTHER',
    )?.children[0]?.name,
  ).toBe('NativeSibling');

  const aliased = imported(
    xml.replace(
      '<Option FunctionID="F" Index="2" Future="two"/>',
      '<Option FunctionID="F" Index="10" OptionName="Other" Future="one"><Retained/></Option>',
    ),
  );
  aliased.menus[0] = {
    ...aliased.menus[0]!,
    sourceNodeId: undefined,
    options: aliased.menus[0]!.options!.map(({ sourceNodeId: _sourceNodeId, ...entry }) => entry),
  };
  const owners = hydrateMenuDocument(aliased).menus[0]!.options!;
  expect(new Set(owners.map((option) => option.sourceNodeId)).size).toBe(3);
  expect(
    exportNativeDefinitionTree(aliased)
      .children.find((node) => node.name === 'Menu')!
      .children.filter((node) => node.name === 'Option')
      .some((node) => node.children.some((child) => child.name === 'Retained')),
  ).toBe(true);
});

test('legacy functions-only caption, function link and addition always export numbered native slots', () => {
  const doc = newDocument('design', 'D', 'D');
  const legacy = { id: 'M', name: 'Legacy', functions: ['A', 'B'] };
  const promoted = editableMenuEntries(legacy);
  expect(promoted.map((option) => option.index)).toEqual(['0', '1']);
  promoted[1] = { ...promoted[1]!, optionName: 'Custom caption' };
  promoted[0] = { ...promoted[0]!, functionId: 'CHANGED' };
  doc.menus = [
    withMenuEntries(legacy, [
      ...promoted,
      { functionId: 'NEW', identity: crypto.randomUUID(), index: '2' },
    ]),
  ];
  const exported = exportNativeDefinitionTree(doc).children.find((node) => node.name === 'Menu')!;
  expect(
    exported.children.filter((node) => node.name === 'Option').map((node) => node.attributes),
  ).toEqual([
    { FunctionID: 'CHANGED', Index: '0' },
    { FunctionID: 'B', Index: '1', OptionName: 'Custom caption' },
    { FunctionID: 'NEW', Index: '2' },
  ]);
  expect(legacy).toEqual({ id: 'M', name: 'Legacy', functions: ['A', 'B'] });
});

test('pre-E05 native options without identities map from retained source attributes or fail closed on duplicates', () => {
  const doc = imported(
    xml.replace(
      '<Option FunctionID="F" Index="2" Future="two"/>',
      '<Option FunctionID="F" Index="2" Future="two"><NativeOptionChild X="retained"/></Option>',
    ),
  );
  const original = doc.menus[0]!;
  doc.menus[0] = {
    ...original,
    sourceNodeId: undefined,
    options: original.options!.map(({ sourceNodeId: _sourceNodeId, ...option }) => option),
    id: 'RENAMED',
    name: 'Changed',
  };
  const menu = exportNativeDefinitionTree(doc).children.find((node) => node.name === 'Menu')!;
  expect(menu.attributes).toMatchObject({ ID: 'RENAMED', Name: 'Changed', Future: 'keep' });
  expect(menu.children.find((node) => node.name === 'Unknown')?.attributes.X).toBe('preserve');
  expect(
    menu.children.find((node) => node.attributes.Future === 'two')?.children[0]?.attributes.X,
  ).toBe('retained');
  const duplicate = imported(
    xml.replace(
      '<Option FunctionID="F" Index="2" Future="two"/>',
      '<Option FunctionID="F" Index="10" OptionName="A" Future="one"><Unprojected/></Option>',
    ),
  );
  duplicate.menus[0] = {
    ...duplicate.menus[0]!,
    sourceNodeId: undefined,
    options: duplicate.menus[0]!.options!.map(
      ({ sourceNodeId: _sourceNodeId, ...option }) => option,
    ),
  };
  expect(() => exportNativeDefinitionTree(duplicate)).toThrow('Ambiguous native Option owner');
  expect(duplicate.menus[0]!.options!.every((option) => !option.sourceNodeId)).toBe(true);
});

test('XF000 hierarchy scans only current executable script once, ignoring comments and strings', () => {
  const doc = newDocument('runtime', 'D', 'D');
  const fn = newFunction('A', newTable('T', 'T', 0), 'XF000');
  fn.attributes.Script = "instance.callFunction('B'); // instance.callFunction('FALSE')";
  fn.scripts = [
    {
      id: 'source-script',
      name: '',
      event: 'execute',
      phase: '',
      text: "instance.callFunction('B'); /* instance.callFunction('GONE') */\n // instance.callFunction('BAD')\nconst s = \"instance.callFunction('STRING')\";",
      attributes: {},
    },
  ];
  doc.functions = [fn, newFunction('B', newTable('T', 'T', 0), 'XF000')];
  expect(menuCallHierarchy(doc, 'A').children.map((call) => call.functionId)).toEqual(['B']);
  fn.scripts[0]!.text = "instance.callFunction('C');";
  expect(menuCallHierarchy(doc, 'A').children.map((call) => call.functionId)).toEqual(['C']);
  fn.scripts = [];
  expect(menuCallHierarchy(doc, 'A').children.map((call) => call.functionId)).toEqual(['B']);
});

test('XF000 native Script import is projected once; editing its execute text supersedes retained source Script', () => {
  const source = `<System Name="Calls"><Menu ID="M" Name="M"><Option FunctionID="A" Index="0"/></Menu><Function ID="A" Name="A" Type="XF000" Script="instance.callFunction('B'); /* instance.callFunction('GONE') */"/><Function ID="B" Name="B" Type="XF000"/></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'Calls',
    files: [{ name: 'calls.xeaf', base64: Buffer.from(source).toString('base64') }],
  });
  const doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((item) => [item.document.id, item.tree])),
  ).documents[0]!;
  expect(doc.functions[0]!.scripts.filter((script) => script.event === 'execute')).toHaveLength(1);
  expect(menuCallHierarchy(doc, 'A').children.map((call) => call.functionId)).toEqual(['B']);
  doc.functions[0]!.scripts[0]!.text = "instance.callFunction('C')";
  expect(menuCallHierarchy(doc, 'A').children.map((call) => call.functionId)).toEqual(['C']);
  expect(doc.functions[0]!.attributes.Script).toContain('B');
});

test('call hierarchy follows documented function type edges and stops cycles/missing targets', () => {
  const doc = newDocument('runtime', 'D', 'D');
  const table = newTable('T', 'T', 0);
  const a = newFunction('A', table, 'XF100');
  const b = newFunction('B', table, 'XF200');
  a.attributes.DetailFunction = 'B';
  a.buttons = [{ caption: 'Missing', action: 'CALL(GONE)' }];
  b.attributes.FunctionAfterInsert = 'A';
  doc.functions = [a, b];
  const tree = menuCallHierarchy(doc, 'A');
  expect(tree.children[0]?.children[0]).toMatchObject({
    functionId: 'A',
    cycle: true,
    children: [],
  });
  expect(tree.children[1]).toMatchObject({ functionId: 'GONE', missing: true, children: [] });
});
