import { expect, test } from 'vitest';
import {
  applyDefinitionScan,
  definitionScanEntries,
  editDefinitionScanEntry,
  previewDefinitionScan,
  modelDocumentSchema,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from './index';

test('native xeaf projected nested attributes synchronize after selective replacement and JSON reload', () => {
  const xml = `<?xml version="1.0"?><System Name="Native" Future="kept">
    <Table ID="P" Name="Parent"><Field ID="ID" Name="ID" Type="CHAR" Size="8"/><Field ID="V" Name="Virtual" Type="CHAR" Size="8" TypeOptions="VIRTUAL" Future="field"/><Key Type="PK" Fields="ID"/></Table>
    <Function ID="CHILD" Name="Child" Type="XF000"/>
    <Function ID="F" Name="Form" Type="XF300" HeaderTable="P" Future="root">
      <Detail ID="D" Caption="Detail" Table="P" FixedWhere="X = 1" Future="detail">
        <Column DataSource="P.ID" FieldOptions="CAPTION(東京),HIDDEN"/>
        <Filter DataSource="P.ID" FieldOptions="CAPTION(東京),HIDDEN"/>
        <Button Caption="東京" Action="CALL(CHILD)" Future="button"/>
      </Detail>
    </Function>
    <Function ID="S" Name="Sheet" Type="XF310" HeaderTable="P" DetailTable="P" DetailFixedWhere="ID = '東京'" DetailOrderBy="東京"><Column DataSource="P.ID" FieldOptions="CAPTION(東京),HIDDEN"/></Function>
    <Menu ID="M" Name="東京 menu" HelpURL="https://example.org/東京" Future="menu"/>
  </System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'native',
    files: [{ name: 'native.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  const fn = doc.functions.find((item) => item.id === 'F')!;
  expect(fn.details[0]!.columns[0]).toMatchObject({ caption: '東京', visible: false });
  const source = doc.sourceTree;
  const path = definitionScanEntries(doc).find(
    (entry) =>
      entry.owner ===
        `function:F/detail:${fn.details[0]!.id}/columns:source:${fn.details[0]!.columns[0]!.sourceNodeId}` &&
      entry.attribute === 'FieldOptions_CAPTION',
  )!.path;
  const preview = previewDefinitionScan(doc, '東京', '$&');
  preview.selectedPaths = [JSON.stringify(path)];
  preview.changes = preview.changes.filter(
    (row) => JSON.stringify(row.path) === JSON.stringify(path),
  );
  const changed = applyDefinitionScan(doc, preview)!;
  expect(changed.functions.find((item) => item.id === 'F')!.details[0]!.columns[0]).toMatchObject({
    caption: '$&',
    options: 'CAPTION($&),HIDDEN',
    visible: false,
  });
  const button = definitionScanEntries(changed).find(
    (entry) =>
      entry.owner.startsWith(`function:F/detail:${fn.details[0]!.id}/button:`) &&
      entry.attribute === 'caption',
  )!;
  const updated = editDefinitionScanEntry(changed, button, '大阪')!;
  const loaded = JSON.parse(JSON.stringify(updated)) as typeof doc;
  expect(loaded.functions.find((item) => item.id === 'F')!.details[0]!.buttons[0]).toMatchObject({
    caption: '大阪',
    attributes: { Caption: '大阪', Action: 'CALL(CHILD)', Future: 'button' },
  });
  const option = definitionScanEntries(loaded).find(
    (entry) => entry.owner === 'table:P/field:V' && entry.attribute === 'TypeOptions',
  )!;
  const fieldChanged = editDefinitionScanEntry(loaded, option, 'VALUES(A;B)')!;
  expect(fieldChanged.tables[0]!.fields.find((item) => item.id === 'V')).toMatchObject({
    virtual: false,
    attributes: { TypeOptions: 'VALUES(A;B)', Future: 'field' },
  });
  const sheet = fieldChanged.functions.find((item) => item.id === 'S')!;
  expect(sheet.details[0]!.attributes.FixedWhere).toBe("ID = '東京'");
  expect(sheet.attributes.DetailFixedWhere).toBe("ID = '東京'");
  const detail = definitionScanEntries(fieldChanged).find(
    (entry) => entry.owner === 'function:S/detail:detail' && entry.attribute === 'FixedWhere',
  )!;
  const predicate = editDefinitionScanEntry(fieldChanged, detail, "ID = '大阪'")!;
  expect(predicate.functions.find((item) => item.id === 'S')!.attributes.DetailFixedWhere).toBe(
    "ID = '大阪'",
  );
  expect(
    predicate.functions.find((item) => item.id === 'S')!.details[0]!.attributes.FixedWhere,
  ).toBe("ID = '大阪'");
  const reloaded = JSON.parse(JSON.stringify(predicate)) as typeof doc;
  const root = definitionScanEntries(reloaded).find(
    (entry) => entry.owner === 'function:S' && entry.attribute === 'DetailFixedWhere',
  )!;
  const ordered = editDefinitionScanEntry(reloaded, root, "ID = '京都'")!;
  expect(ordered.functions.find((item) => item.id === 'S')!.details[0]!.attributes.FixedWhere).toBe(
    "ID = '京都'",
  );
  expect(ordered.functions.find((item) => item.id === 'S')!.attributes.DetailFixedWhere).toBe(
    "ID = '京都'",
  );
  expect(predicate.sourceTree).toBe(source);
  expect(predicate.functions.find((item) => item.id === 'F')!.attributes.Future).toBe('root');
});

test('native XF310 Column twin projections survive selected/direct edits and save/reload without replacing unrelated columns', () => {
  const xml = `<System Name="Sheet"><Table ID="P" Name="Parent"><Field ID="ID" Name="ID" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/></Table><Function ID="S" Name="Sheet" Type="XF310" HeaderTable="P" DetailTable="P"><Column DataSource="P.ID" FieldOptions="CAPTION(東京),HIDDEN"/></Function></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'sheet',
    files: [{ name: 'sheet.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const initial = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  const columns = (doc: typeof initial) => {
    const fn = doc.functions.find((item) => item.id === 'S')!;
    return [fn.columns[0]!, fn.details[0]!.columns[0]!] as const;
  };
  expect(columns(initial)[0]).toEqual(columns(initial)[1]);
  const entry = (
    doc: typeof initial,
    side: 'root' | 'detail',
    attribute: 'FieldOptions_CAPTION' | 'FieldOptions',
  ) =>
    definitionScanEntries(doc).find(
      (row) =>
        row.owner ===
          (side === 'root'
            ? `function:S/columns:source:${columns(doc)[0].sourceNodeId}`
            : `function:S/detail:detail/columns:source:${columns(doc)[1].sourceNodeId}`) &&
        row.attribute === attribute,
    )!;
  for (const side of ['root', 'detail'] as const) {
    for (const attribute of ['FieldOptions_CAPTION', 'FieldOptions'] as const) {
      const path = entry(initial, side, attribute).path;
      const preview = previewDefinitionScan(initial, '東京', '大阪');
      preview.selectedPaths = [JSON.stringify(path)];
      preview.changes = preview.changes.filter(
        (row) => JSON.stringify(row.path) === JSON.stringify(path),
      );
      const replaced = applyDefinitionScan(initial, preview)!;
      expect(columns(replaced)).toEqual(
        columns(initial).map((column) => ({
          ...column,
          caption: '大阪',
          options: 'CAPTION(大阪),HIDDEN',
          visible: false,
        })),
      );
      expect(columns(replaced)[0].sourceNodeId).toBe(columns(initial)[0].sourceNodeId);
      expect(columns(replaced)[0].attributes).toEqual(columns(initial)[0].attributes);
      const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(replaced)));
      expect(columns(saved)).toEqual(columns(replaced));
      expect(saved.sourceTree).toBe(initial.sourceTree);
      const edited = editDefinitionScanEntry(
        initial,
        entry(initial, side, attribute),
        attribute === 'FieldOptions' ? 'CAPTION(京都)' : '京都',
      )!;
      expect(columns(edited)[0]).toEqual(columns(edited)[1]);
      expect(columns(edited)[0]).toMatchObject({
        caption: '京都',
        options: attribute === 'FieldOptions' ? 'CAPTION(京都)' : 'CAPTION(京都),HIDDEN',
        visible: attribute === 'FieldOptions',
      });
      expect(columns(modelDocumentSchema.parse(JSON.parse(JSON.stringify(edited))))).toEqual(
        columns(edited),
      );
    }
  }
  const independent = structuredClone(initial);
  independent.functions.find((fn) => fn.id === 'S')!.details[0]!.columns[0]!.options =
    'CAPTION(custom)';
  independent.functions.find((fn) => fn.id === 'S')!.details[0]!.columns[0]!.caption = 'custom';
  const unchanged = editDefinitionScanEntry(
    independent,
    entry(independent, 'root', 'FieldOptions_CAPTION'),
    '京都',
  )!;
  expect(columns(unchanged)[0]!.caption).toBe('京都');
  expect(columns(unchanged)[1]!).toEqual(columns(independent)[1]);
  expect(columns(initial)[0]!.caption).toBe('東京');
});

test('native menu Name and HelpURL aliases and unknown attributes survive selective replacement, direct edit and reload', () => {
  const xml = `<System Name="System"><Menu ID="M" Name="東京 menu" HelpURL="https://example.org/東京" Future="keep"/></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'menu',
    files: [{ name: 'menu.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const initial = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  const name = definitionScanEntries(initial).find(
    (row) => row.owner === 'menu:M' && row.attribute === 'Name',
  )!;
  const preview = previewDefinitionScan(initial, '東京', '大阪');
  preview.selectedPaths = [JSON.stringify(name.path)];
  preview.changes = preview.changes.filter(
    (row) => JSON.stringify(row.path) === JSON.stringify(name.path),
  );
  const renamed = applyDefinitionScan(initial, preview)!;
  expect(renamed.menus[0]).toMatchObject({
    name: '大阪 menu',
    helpUrl: 'https://example.org/東京',
    attributes: { Name: '大阪 menu', HelpURL: 'https://example.org/東京', Future: 'keep' },
  });
  const url = definitionScanEntries(renamed).find(
    (row) => row.owner === 'menu:M' && row.attribute === 'HelpURL',
  )!;
  const changed = editDefinitionScanEntry(renamed, url, 'https://example.org/京都')!;
  const saved = modelDocumentSchema.parse(JSON.parse(JSON.stringify(changed)));
  expect(saved.menus[0]).toMatchObject({
    name: '大阪 menu',
    helpUrl: 'https://example.org/京都',
    attributes: { Name: '大阪 menu', HelpURL: 'https://example.org/京都', Future: 'keep' },
  });
  expect(saved.sourceTree).toBe(initial.sourceTree);
  expect(initial.menus[0]!.attributes?.Name).toBe('東京 menu');
});
