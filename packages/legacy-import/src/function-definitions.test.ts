import { expect, test } from 'vitest';
import {
  importedFunctionDefinitionFixture,
  newFunctionDefinitionFixture,
} from '../../../tests/fixtures/function-definition-editor';
import {
  functionTypes,
  functionAttributeMatrix,
  functionAttributeValue,
  editFunctionAttribute,
  functionPhrases,
  optionTokens,
  modelDocumentSchema,
  validateApplication,
  listButtons,
  listButtonKeys,
  definitionScanEntries,
  type XmlNode,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy, exportRuntimeFunctionsXml } from './index';
function reimport(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Roundtrip',
    files: [{ name: 'edited.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}
test('RV-02: empty canonical execute scripts and XF310 details remain deleted after save/export/reimport', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  const sourceTree = doc.sourceTree;
  const launcher = doc.functions.find((fn) => fn.type === 'XF000')!;
  const aggregate = doc.functions.find((fn) => fn.type === 'XF310')!;
  expect(launcher.attributes.Script).toContain('original');
  expect(aggregate.attributes.DetailTable).toBe('D');
  aggregate.attributes.DetailFixedWhere = 'OWNER != 0';
  launcher.scripts = [];
  aggregate.details = [];
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
  expect(
    functionAttributeValue(
      saved.functions.find((fn) => fn.type === 'XF000')!,
      'Script',
    ),
  ).toBe('');
  expect(
    functionAttributeValue(
      saved.functions.find((fn) => fn.type === 'XF310')!,
      'DetailTable',
    ),
  ).toBe('');
  expect(
    definitionScanEntries(saved).filter(
      (row) =>
        (row.owner === 'function:F000' && row.attribute === 'Script') ||
        (row.owner === 'function:F310' && row.attribute === 'DetailFixedWhere'),
    ),
  ).toEqual([]);
  const again = reimport(exportRuntimeFunctionsXml(saved));
  expect(again.functions.find((fn) => fn.type === 'XF000')!.scripts).toEqual([]);
  expect(again.functions.find((fn) => fn.type === 'XF310')!.details).toEqual([]);
  expect(again.functions.find((fn) => fn.type === 'XF310')!.columns).toEqual([]);
  expect(saved.sourceTree).toBe(sourceTree);
  expect(launcher.attributes.Script).toContain('original');
  expect(aggregate.attributes.DetailTable).toBe('D');
});

test('RV-03: native Button DOM order wins over unrelated Order attributes for repeated Position and Number', () => {
  const doc = reimport(
    `<System Name="Buttons"><Table ID="T" Name="Rows"><Field ID="ID" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table><Function ID="L" Name="List" Type="XF100" PrimaryTable="T"><Column DataSource="T.ID"/><Button Position="0" Number="2" Order="2" Caption="First" Action="NULL"/><Button Position="0" Number="2" Order="10" Caption="Second" Action="EXIT"/><Button Position="1" Number="2" Order="1" Caption="Last key" Action="EXIT"/></Function></System>`,
  );
  const assertActions = (document: typeof doc) => {
    const fn = document.functions[0]!;
    expect(fn.buttons.map((button) => button.caption)).toEqual(['First', 'Second', 'Last key']);
    expect(listButtons(document, fn).map(({ caption, action }) => [caption, action])).toEqual([
      ['Second', 'EXIT'],
      ['Last key', 'EXIT'],
    ]);
    expect(listButtonKeys(document, fn)).toEqual({ '2': '2' });
  };
  assertActions(doc);
  const again = reimport(
    exportRuntimeFunctionsXml(modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)))),
  );
  assertActions(again);
  expect(again.functions[0]!.buttons.map((button) => button.attributes?.Order)).toEqual([
    '2',
    '10',
    '1',
  ]);
  // The compatibility metadata adapter for older saves must use that same DOM order.
  const older = structuredClone(doc);
  older.functions[0]!.buttons = older.functions[0]!.buttons.map(({ caption, action }) => ({
    caption,
    action,
  }));
  assertActions(older);
});

for (const mode of ['new', 'imported'] as const) {
  test(`${mode}: all eight types survive canonical JSON and native XML edit/export/reimport`, () => {
    const definition =
      mode === 'new' ? newFunctionDefinitionFixture() : importedFunctionDefinitionFixture();
    const doc = modelDocumentSchema.parse(JSON.parse(JSON.stringify(definition.documents[0])));
    const sourceTree = doc.sourceTree;
    expect(validateApplication(definition).filter((issue) => issue.severity === 'error')).toEqual(
      [],
    );
    doc.functions = doc.functions.map((fn) =>
      editFunctionAttribute(fn, 'Name', 'Edited ' + fn.type),
    );
    const edited = reimport(exportRuntimeFunctionsXml(doc));
    expect(edited.functions.map((fn) => fn.type)).toEqual([...functionTypes]);
    doc.functions.forEach((fn, index) => {
      const actual = edited.functions[index]!;
      expect(actual.name).toBe('Edited ' + fn.type);
      for (const name of functionAttributeMatrix[fn.type]!)
        expect(functionAttributeValue(actual, name), `${fn.type}.${name}`).toBe(
          functionAttributeValue(fn, name),
        );
      const semantic = (field: (typeof fn.fields)[number]) => [
        field.source,
        field.caption,
        optionTokens(field.options).filter(
          (token) => token !== 'HIDDEN' && !token.startsWith('CAPTION('),
        ),
        field.visible,
      ];
      expect(actual.fields.map(semantic)).toEqual(fn.fields.map(semantic));
    });
    expect(doc.sourceTree).toBe(sourceTree);
  });
}
test('reorder/delete/rename preserve each child’s unknown metadata, while canonical edits win', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  const original = doc.sourceTree;
  const list = doc.functions.find((fn) => fn.type === 'XF100')!;
  list.name = 'Renamed list';
  list.columns.reverse();
  list.columns[0]!.caption = 'Edited ID';
  list.columns[0]!.attributes!.Width = '75';
  list.columns[0]!.source = 'H.VALUE';
  list.columns.pop();
  const report = doc.functions.find((fn) => fn.type === 'XF290')!;
  report.phrases!.reverse();
  report.phrases![0]!.attributes.Value = 'edited second';
  const repeated = reimport(exportRuntimeFunctionsXml(doc));
  const listAgain = repeated.functions.find((fn) => fn.type === 'XF100')!;
  expect(listAgain.columns).toHaveLength(1);
  expect(listAgain.columns[0]).toMatchObject({
    source: 'H.VALUE',
    caption: 'Edited ID',
    attributes: { Future: 'id', Width: '75' },
  });
  const tree: XmlNode = JSON.parse(repeated.sourceTree);
  const owner = tree.children.find((node) => node.attributes.ID === list.id)!;
  expect(owner.children.find((node) => node.name === 'Column')!.children[0]!.attributes.token).toBe(
    'id',
  );
  const phrases = repeated.functions.find((fn) => fn.type === 'XF290')!.phrases!;
  expect(phrases.map((phrase) => phrase.attributes.Future)).toEqual(['second', 'first']);
  expect(phrases[0]!.attributes.Value).toBe('edited second');
  expect(doc.sourceTree).toBe(original);
});
test('TabField moves and tab/detail reorder do not reattach unknown descendants by array position', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  const form = doc.functions.find((fn) => fn.type === 'XF200')!;
  const nativeTab = form.tabs![0]!;
  form.tabs!.push({ id: 'new', caption: 'New first', attributes: {} });
  form.tabs!.reverse();
  form.fields[0]!.tab = nativeTab.id;
  delete form.fields[1]!.tab;
  const report = doc.functions.find((fn) => fn.type === 'XF390')!;
  report.details[0]!.attributes.FontSize = '16';
  report.details[0]!.columns[0]!.attributes!.Width = '120';
  const actual = reimport(exportRuntimeFunctionsXml(doc));
  const formAgain = actual.functions.find((fn) => fn.type === 'XF200')!;
  expect(formAgain.tabs!.map((tab) => tab.caption)).toEqual(['New first', 'Extra']);
  expect(formAgain.fields.find((field) => field.source === 'H.ID')).toMatchObject({
    attributes: { Future: 'main' },
    tab: formAgain.tabs![1]!.id,
  });
  expect(formAgain.fields.find((field) => field.source === 'H.VALUE')).toMatchObject({
    attributes: { Future: 'tabfield' },
  });
  expect(formAgain.fields.find((field) => field.source === 'H.VALUE')!.tab).toBeUndefined();
  const tree: XmlNode = JSON.parse(actual.sourceTree);
  const node = tree.children.find((entry) => entry.attributes.ID === form.id)!;
  expect(node.children.find((entry) => entry.name === 'Field')!.children[0]!.attributes.token).toBe(
    'tabfield',
  );
  expect(
    node.children.find((entry) => entry.name === 'Tab' && entry.attributes.Caption === 'Extra')!
      .children[0]!.children[0]!.attributes.token,
  ).toBe('main');
  expect(actual.functions.find((fn) => fn.type === 'XF390')!.details[0]).toMatchObject({
    attributes: { FontSize: '16', Future: 'reportdetail' },
    columns: [{ attributes: { Width: '120', Future: 'reportcolumn' } }],
  });
});
test('old unprojected phrases remain editable and explicit deletion wins over immutable provenance', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  const fn = doc.functions.find((entry) => entry.type === 'XF290')!;
  delete fn.phrases;
  expect(functionPhrases(doc, fn)).toHaveLength(2);
  expect(
    reimport(exportRuntimeFunctionsXml(doc)).functions.find((entry) => entry.id === fn.id)!.phrases,
  ).toHaveLength(2);
  fn.phrases = [];
  expect(functionPhrases(doc, fn)).toEqual([]);
  expect(
    reimport(exportRuntimeFunctionsXml(doc)).functions.find((entry) => entry.id === fn.id)!.phrases,
  ).toEqual([]);
});
test('all projected Order attributes use the native stable string ordering, not numeric or physical order', () => {
  const doc =
    reimport(`<System><Table ID="T"><Field ID="A" Type="CHAR" Size="10"/><Field ID="B" Type="CHAR" Size="10"/></Table>
  <Function ID="L" Type="XF100" PrimaryTable="T"><Column DataSource="T.A" Order="2"/><Column DataSource="T.B" Order="10"/><Filter DataSource="T.A" Order="2"/><Filter DataSource="T.B" Order="10"/></Function>
  <Function ID="B" Type="XF110" PrimaryTable="T"><BatchField DataSource="T.A" Order="2"/><BatchField DataSource="T.B" Order="10"/></Function>
  <Function ID="P" Type="XF290" PrimaryTable="T"><Phrase Value="A" Order="2"/><Phrase Value="B" Order="10"/></Function>
  <Function ID="H" Type="XF390" HeaderTable="T"><Detail Caption="A" Table="T" Order="2"/><Detail Caption="B" Table="T" Order="10"/></Function></System>`);
  expect(doc.functions[0]!.columns.map((field) => field.source)).toEqual(['T.B', 'T.A']);
  expect(doc.functions[0]!.filters.map((field) => field.source)).toEqual(['T.B', 'T.A']);
  expect(doc.functions[1]!.batchFields!.map((field) => field.source)).toEqual(['T.B', 'T.A']);
  expect(doc.functions[2]!.phrases!.map((entry) => entry.attributes.Value)).toEqual(['B', 'A']);
  expect(doc.functions[3]!.details.map((entry) => entry.name)).toEqual(['B', 'A']);
});

test('removing known report attributes wins over source while unknown metadata stays intact', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  const fn = doc.functions.find((entry) => entry.type === 'XF390')!;
  delete fn.phrases![0]!.attributes.Value;
  delete fn.details[0]!.attributes.FontID;
  delete fn.details[0]!.columns[0]!.attributes!.Width;
  const again = reimport(exportRuntimeFunctionsXml(doc)).functions.find(
    (entry) => entry.type === 'XF390',
  )!;
  expect(again.phrases![0]!.attributes.Value).toBeUndefined();
  expect(again.phrases![0]!.attributes.Future).toBe('phrase');
  expect(again.details[0]!.attributes.FontID).toBeUndefined();
  expect(again.details[0]!.columns[0]!.attributes!.Width).toBeUndefined();
  expect(again.details[0]!.columns[0]!.attributes!.Future).toBe('reportcolumn');
});
test('unprovenanced old saves and cross-owner/type identities fail closed instead of reattaching metadata', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  delete doc.functionDefinitionIdentityVersion;
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('Reimport this older source');
  doc.functionDefinitionIdentityVersion = 1;
  const list = doc.functions.find((entry) => entry.type === 'XF100')!;
  const batch = doc.functions.find((entry) => entry.type === 'XF110')!;
  const ownId = list.columns[0]!.sourceNodeId;
  list.columns[0]!.sourceNodeId = batch.columns[0]!.sourceNodeId;
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('belongs to another Function');
  list.columns[0]!.sourceNodeId = list.buttons[0]!.sourceNodeId;
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('wrong element type');
  list.columns[0]!.sourceNodeId = ownId;
  const copy = structuredClone(list);
  delete copy.sourceNodeId;
  copy.id = 'COPY';
  doc.functions = [copy];
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('belongs to another Function');
});

test.each(['new', 'imported'] as const)(
  '%s: native format limitations reject Web-only combinations without flattening the safe canonical JSON',
  (mode) => {
    const definition =
      mode === 'new' ? newFunctionDefinitionFixture() : importedFunctionDefinitionFixture();
    const doc = definition.documents[0]!;
    const launcher = doc.functions.find((fn) => fn.type === 'XF000')!;
    const held = {
      id: 'held-execute',
      name: 'Held startup rule',
      event: 'execute',
      phase: '',
      text: "instance.returnMap.put('HELD', 'must not run');",
      attributes: { Hold: 'T', Future: 'retain' },
    };
    launcher.scripts = [held];
    const before = structuredClone(doc);
    const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
    const savedLauncher = saved.functions.find((fn) => fn.type === 'XF000')!;
    expect(savedLauncher.scripts).toEqual([held]);
    // The editor projection must keep the held body visible; only native export is unsafe.
    expect(functionAttributeValue(savedLauncher, 'Script')).toBe(held.text);
    expect(() => exportRuntimeFunctionsXml(saved)).toThrow(
      'cannot represent held execute scripts; use canonical JSON',
    );
    expect(saved).toEqual(before);
    expect(doc).toEqual(before);
    // Explicitly releasing the rule restores the representable single-script case.
    savedLauncher.scripts[0]!.attributes.Hold = 'F';
    const released = reimport(exportRuntimeFunctionsXml(saved)).functions.find(
      (fn) => fn.type === 'XF000',
    )!;
    expect(released.scripts).toHaveLength(1);
    expect(released.scripts[0]).toMatchObject({ event: 'execute', text: held.text });
    expect(released.scripts[0]!.attributes.Hold).not.toBe('T');

    launcher.scripts = ['one', 'two'].map((id) => ({
      id,
      name: id,
      event: 'execute',
      phase: '',
      text: '// ' + id,
      attributes: {},
    }));
    expect(() => exportRuntimeFunctionsXml(doc)).toThrow('one Script slot');
    expect(
      modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc))).functions[0]!.scripts,
    ).toHaveLength(2);
    launcher.scripts[0]!.attributes.Hold = 'T';
    expect(() => exportRuntimeFunctionsXml(doc)).toThrow('one Script slot');
    launcher.scripts = [];
    const aggregate = doc.functions.find((fn) => fn.type === 'XF310')!;
    aggregate.details[0]!.headerFields = ['VALUE'];
    expect(() => exportRuntimeFunctionsXml(doc)).toThrow(
      'cannot represent independent detail-header keys',
    );
  },
);

test('RV-05 adjacent: native child Script slots preserve Hold and explicit release for function/detail rules', () => {
  const doc = reimport(
    `<System><Table ID="T"><Field ID="ID" Type="VARCHAR" Size="20"/><Key Type="PK" Fields="ID"/></Table><Function ID="F" Type="XF300" HeaderTable="T"><Script Name="Header rule" EventP="AR" EventR="AR()" Hold="T" Text="throw Error('held header');"/><Detail Table="T"><Script Name="Detail rule" EventP="AR" EventR="AR()" Hold="T" Text="throw Error('held detail');"/></Detail></Function></System>`,
  );
  const before = structuredClone(doc);
  const scripts = (document: typeof doc) => [
    document.functions[0]!.scripts[0]!,
    document.functions[0]!.details[0]!.scripts[0]!,
  ];
  for (const hold of ['T', 'F']) {
    scripts(doc).forEach((script) => (script.attributes.Hold = hold));
    const again = reimport(exportRuntimeFunctionsXml(doc));
    expect(
      scripts(again).map((script) => [script.name, script.text, script.attributes.Hold]),
    ).toEqual(scripts(doc).map((script) => [script.name, script.text, hold]));
    expect(doc.sourceTree).toBe(before.sourceTree);
  }
});

test('copied or ambiguous provenance is rejected, never silently assigned to another owner', () => {
  const doc = importedFunctionDefinitionFixture().documents[0]!;
  const fn = doc.functions[1]!;
  fn.columns.push({ ...fn.columns[0]! });
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('Duplicate native child identity');
  fn.columns.pop();
  doc.functions.push({ ...structuredClone(fn), id: 'COPY' });
  expect(() => exportRuntimeFunctionsXml(doc)).toThrow('Duplicate native child identity');
});
