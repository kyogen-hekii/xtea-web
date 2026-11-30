import { expect, test } from 'vitest';
import {
  importLegacyFiles,
  applicationFromLegacy,
  LegacyImportError,
  exportNativeDefinitionsXml,
} from './index';
import {
  moveKeyComponent,
  addKeyComponent,
  toggleKeyComponentDirection,
  setPrimaryKeyFields,
  editScanText,
  scanBookmarkOwners,
  scanHits,
  resolveModelerScanHit,
} from '@xtea/model';

const file = (text: string, name = 'test.xeaf') => ({
  name,
  base64: Buffer.from(text).toString('base64'),
});
const importOf = (...files: ReturnType<typeof file>[]) => {
  const { bundle, sources } = importLegacyFiles({ name: 'キー投影', files });
  return {
    bundle,
    definition: applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ),
  };
};

test('native roundtrip preserves reordered composite keys, A/D and absent/unknown attributes', () => {
  const { definition } = importOf(
    file(
      `<System Name="Keys">
    <DataType ID="d" Name="Text" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="T" Name="T">
      <TableField ID="a" Name="A" DataTypeID="d" SortKey="0010"/>
      <TableField ID="b" Name="B" DataTypeID="d" SortKey="0020"/>
      <TableField ID="c" Name="C" DataTypeID="d" SortKey="0030"/>
      <TableKey Type="PK" ID="1" SortKey=""><TableKeyField FieldID="a" SortKey="0010"/></TableKey>
      <TableKey Type="XK" ID="2" SortKey="900" Unknown="key">
        <TableKeyField FieldID="a" SortKey="0030" AscDesc="Z" Unknown="a"/>
        <TableKeyField FieldID="b" SortKey="0010" Unknown="b"/>
      </TableKey>
    </Table></System>`,
      'roundtrip.xead',
    ),
  );
  const doc = definition.documents[0]!;
  let table = doc.tables[0]!;
  table = setPrimaryKeyFields([], table, ['a', 'b']);
  expect(table.keys[0]!.components).toEqual([
    { field: 'a', sortKey: '0010' },
    { field: 'b', sortKey: '0020' },
  ]);
  table = moveKeyComponent(table, table.keys[1]!, 0, 1);
  table = addKeyComponent([], table, table.keys[1]!, 'c');
  table = toggleKeyComponentDirection(table, table.keys[1]!, 'c');
  expect(toggleKeyComponentDirection(table, table.keys[1]!, 'a')).toBe(table);
  expect(toggleKeyComponentDirection(table, table.keys[1]!, 'b')).toBe(table);
  doc.tables[0] = table;
  const xml = exportNativeDefinitionsXml(doc);
  const again = importOf(file(xml, 'again.xead')).definition.documents[0]!.tables[0]!;
  expect(again.keys).toEqual(table.keys);
  expect(again.keys[1]!.components).toEqual([
    { field: 'a', sortKey: '0010', ascDesc: 'Z', attributes: { Unknown: 'a' } },
    { field: 'b', sortKey: '0020', attributes: { Unknown: 'b' } },
    { field: 'c', sortKey: '0030', ascDesc: 'D' },
  ]);
});

test('projects design keys with native identity, list order and component metadata', () => {
  const { definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="キーの設計">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <DataType ID="02" Name="数値" BasicType="Number" Length="009" Decimal="0"/>
    <Table ID="10" Name="T">
      <TableField ID="1" Name="先頭" Alias="F1" DataTypeID="01" NotNull="true" SortKey="0010"/>
      <TableField ID="2" Name="二番" Alias="F2" DataTypeID="02" SortKey="0020"/>
      <TableField ID="3" Name="三番" Alias="F3" DataTypeID="01" SortKey="0030"/>
      <TableKey ID="1" SortKey="" Type="PK">
        <TableKeyField FieldID="2" SortKey="0020"/>
        <TableKeyField FieldID="1" SortKey="0010"/>
      </TableKey>
      <TableKey ID="2" SortKey="900" Type="XK">
        <TableKeyField FieldID="1" SortKey="0010" AscDesc="A"/>
        <TableKeyField FieldID="3" SortKey="0020" AscDesc="D"/>
      </TableKey>
    </Table>
  </System>`,
      'keys.xead',
    ),
  );
  const table = definition.documents[0]!.tables[0]!;
  // 構成順はSortKey属性順（物理順ではない）。fieldsは安定した項目IDのまま。
  expect(table.keys[0]).toEqual({
    type: 'PK',
    fields: ['1', '2'],
    id: '1',
    sortKey: '',
    components: [
      { field: '1', sortKey: '0010' },
      { field: '2', sortKey: '0020' },
    ],
  });
  // XKの昇降は値ごとに残る。XKは降順(D)を含んでいても取込では値を変えない。
  expect(table.keys[1]).toEqual({
    type: 'XK',
    fields: ['1', '3'],
    id: '2',
    sortKey: '900',
    components: [
      { field: '1', sortKey: '0010', ascDesc: 'A' },
      { field: '3', sortKey: '0020', ascDesc: 'D' },
    ],
  });
});

test('keeps unknown TableKey/TableKeyField attributes with the node they came from', () => {
  const { definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="未知属性のキー">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="10" Name="T">
      <TableField ID="1" Name="F1" Alias="A1" DataTypeID="01" SortKey="0010"/>
      <TableField ID="2" Name="F2" Alias="A2" DataTypeID="01" SortKey="0020"/>
      <TableKey ID="1" SortKey="" Type="PK" Custom="キーの痕跡">
        <TableKeyField FieldID="1" SortKey="0010" Hint="構成の痕跡"/>
        <TableKeyField FieldID="2" SortKey="0020"/>
      </TableKey>
    </Table>
  </System>`,
      'unknown.xead',
    ),
  );
  const table = definition.documents[0]!.tables[0]!;
  // キー要素の未知属性はキーに、構成要素の未知属性はその構成要素に残る。
  // SortKeyが無い構成要素は原典のgetAttributeと同じ""扱いで先頭に来る（XeadElement.compareTo）。
  expect(table.keys[0]).toEqual({
    type: 'PK',
    fields: ['1', '2'],
    id: '1',
    sortKey: '',
    components: [
      { field: '1', sortKey: '0010', attributes: { Hint: '構成の痕跡' } },
      { field: '2', sortKey: '0020' },
    ],
    attributes: { Custom: 'キーの痕跡' },
  });
});

test('runtime keys stay projection-only: token order fields without invented metadata', () => {
  const { definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="キーの実行">
    <Table ID="AT010" Name="T">
      <Field ID="C1" Name="一" Type="CHAR" Size="5" Nullable="F"/>
      <Field ID="C2" Name="二" Type="CHAR" Size="5" Nullable="F"/>
      <Key Type="PK" Fields="C1;C2"/>
      <Key Type="SK" Fields="C2"/>
    </Table>
  </System>`,
    ),
  );
  const table = definition.documents[0]!.tables[0]!;
  // E08 retains source node IDs for stable editing, not native business IDs or component metadata.
  expect(table.keys.every((key) => !!key.id && !key.sortKey && !key.components)).toBe(true);
  expect(table.keys.map(({ type, fields }) => ({ type, fields }))).toEqual([
    { type: 'PK', fields: ['C1', 'C2'] },
    { type: 'SK', fields: ['C2'] },
  ]);
});

test('duplicate table ids keep each table key projection separate and physical order stable', () => {
  const { definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="重複IDのキー">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="7" Name="最初" SortKey="S1">
      <TableField ID="1" Name="F1" Alias="A1" DataTypeID="01" SortKey="0010"/>
      <TableKey ID="1" SortKey="" Type="PK"><TableKeyField FieldID="1"/></TableKey>
    </Table>
    <Table ID="7" Name="二番" SortKey="S2">
      <TableField ID="1" Name="G1" Alias="B1" DataTypeID="01" SortKey="0010"/>
      <TableKey ID="1" SortKey="" Type="PK"><TableKeyField FieldID="1" Hint="二番目の側"/></TableKey>
    </Table>
  </System>`,
      'dup-keys.xead',
    ),
  );
  const [first, second] = definition.documents[0]!.tables;
  // 業務IDが重複しても、出自（nodeId）で対応付けるため項目・キー・未知属性が混ざらない。
  // 構成要素が1つもメタデータを持たないキーは、旧形式と同じ形（components無し）で投影される。
  expect(first?.keys[0]).toEqual({
    type: 'PK',
    fields: ['1'],
    id: '1',
    sortKey: '',
  });
  expect(second?.keys[0]).toEqual({
    type: 'PK',
    fields: ['1'],
    id: '1',
    sortKey: '',
    components: [{ field: '1', attributes: { Hint: '二番目の側' } }],
  });
});

test('design keys without identity attributes keep native identity separate from provenance', () => {
  const { definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="最小の設計">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="10" Name="T">
      <TableField ID="1" Name="F1" Alias="A1" DataTypeID="01" SortKey="0010"/>
      <TableKey Type="PK"><TableKeyField FieldID="1"/></TableKey>
    </Table>
  </System>`,
      'minimal.xead',
    ),
  );
  const table = definition.documents[0]!.tables[0]!;
  // ID/SortKey/AscDescが無い設計ファイルでは、失われた属性を補ってメタデータを作らない。
  expect(table.keys).toEqual([{ type: 'PK', fields: ['1'], sourceNodeId: expect.any(String) }]);
  expect(exportNativeDefinitionsXml(definition.documents[0]!)).toContain('<TableKey Type="PK">');
});

test('source identities follow ID-less keys, duplicate keys, and repeated subsystem instances after reorder', () => {
  const { definition } = importOf(
    file(
      `<System Name="Repeated">
    <Subsystem ID="1" Name="Design"><SubsystemTable TableID="2" Instance="first"/><SubsystemTable TableID="2" Instance="second"/></Subsystem>
    <Table ID="2" Name="Table" SubsystemID="1"><TableField ID="3" Name="Code"/>
      <TableKey Type="PK" Hint="id-less"><TableKeyField FieldID="3"/></TableKey>
      <TableKey ID="4" Type="SK" Hint="first"><Extra>one</Extra><TableKeyField FieldID="3"/></TableKey>
      <TableKey ID="4" Type="XK" Hint="second"><Extra>two</Extra><TableKeyField FieldID="3"/></TableKey>
    </Table></System>`,
      'repeat.xead',
    ),
  );
  const doc = definition.documents[0]!;
  const before = scanBookmarkOwners(doc).filter(({ collection }) => collection === 'keys');
  expect(before).toHaveLength(3);
  expect(new Set(before.map(({ ids }) => ids[1])).size).toBe(3);
  const hit = scanHits(doc, 'second', true, ['SubsystemTable'])[0]!;
  expect(hit.address.ids[1]).toMatch(/^source:/);
  doc.diagrams[0]!.nodes.reverse();
  doc.tables[0]!.keys.reverse();
  expect(resolveModelerScanHit(doc, 'second', hit, true)).toBe(true);
  expect(scanBookmarkOwners(doc).filter(({ collection }) => collection === 'keys')).toEqual(
    [...before].reverse(),
  );
  const next = editScanText(doc, hit.address, 'renamed')!;
  expect(next.diagrams[0]!.nodes.map(({ instance }) => instance)).toEqual(['renamed', 'first']);
  expect(next.sourceTree).toBe(doc.sourceTree);
  const xml = exportNativeDefinitionsXml(next);
  expect(xml).toMatch(/<TableKey[^>]+Hint="second"[^>]*>\s*<Extra>two<\/Extra>/);
  expect(xml).toMatch(/<TableKey[^>]+Hint="first"[^>]*>\s*<Extra>one<\/Extra>/);
  expect(xml).toContain('Instance="renamed"');
  const removed = {
    ...next,
    diagrams: next.diagrams.map((diagram) => ({ ...diagram, nodes: diagram.nodes.slice(1) })),
  };
  expect(
    scanBookmarkOwners(removed).some(
      ({ collection, ids }) => collection === 'diagramNodes' && ids[1] === hit.address.ids[1],
    ),
  ).toBe(false);
});

test('unresolvable source key/component pairing is reported explicitly, never silently emptied', () => {
  const files = file(
    `<?xml version="1.0"?><System Name="対応破綻のキー">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="10" Name="T">
      <TableField ID="1" Name="F1" Alias="A1" DataTypeID="01" SortKey="0010" Custom="keep"/>
      <TableKey ID="1" SortKey="" Type="PK" Custom="キーの痕跡">
        <TableKeyField FieldID="1" SortKey="0010" Hint="構成の痕跡"/>
      </TableKey>
    </Table>
  </System>`,
    'pairing.xead',
  );
  const { bundle, sources } = importLegacyFiles({ name: '対応破綻', files: [files] });
  const trees = Object.fromEntries(sources.map((source) => [source.document.id, source.tree]));
  // 正常な対応では未知属性がキー／構成要素に残る。
  const intact = applicationFromLegacy(bundle, trees);
  expect(intact.documents[0]!.tables[0]!.keys[0]).toMatchObject({
    attributes: { Custom: 'キーの痕跡' },
    components: [{ attributes: { Hint: '構成の痕跡' } }],
  });
  // キー元ノードが探せない対応破綻は、未知属性を黙って空にせず明示的に報告する。
  const brokenKey = structuredClone(bundle);
  brokenKey.documents[0]!.tables[0]!.keys[0]!.nodeId = 'n999999';
  expect(() => applicationFromLegacy(brokenKey, trees)).toThrow(LegacyImportError);
  expect(() => applicationFromLegacy(brokenKey, trees)).toThrow(/元定義との対応が壊れています/);
  // 構成要素の元ノードも同じ（元ツリーに全ノードが存在する限り起きない破綻の検出）。
  const brokenComponent = structuredClone(bundle);
  const key = brokenComponent.documents[0]!.tables[0]!.keys[0]!;
  key.components = [
    ...(key.components ?? []),
    { nodeId: 'n999999', path: '/System/Table[1]/TableKey[1]/TableKeyField[9]', field: '1' },
  ];
  expect(() => applicationFromLegacy(brokenComponent, trees)).toThrow(LegacyImportError);
  expect(() => applicationFromLegacy(brokenComponent, trees)).toThrow(/キーの構成/);
});
