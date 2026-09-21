import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { importLegacyFiles, applicationFromLegacy } from './index';

const fixture = (name: string) => ({
  name,
  base64: readFileSync(new URL('../../../tests/fixtures/legacy/' + name, import.meta.url)).toString(
    'base64',
  ),
});
const file = (text: string, name = 'test.xeaf') => ({
  name,
  base64: Buffer.from(text).toString('base64'),
});
const importOf = (...files: ReturnType<typeof fixture>[]) => {
  const { bundle, sources } = importLegacyFiles({ name: '並替投影', files });
  return {
    bundle,
    definition: applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    ),
  };
};
const definitionOf = (...files: ReturnType<typeof fixture>[]) => importOf(...files).definition;

test('projects design field order from TableField SortKey instead of physical element order', () => {
  // 原典と同じ状態: 物理順とSortKey順が一致しない設計ファイル（MfgOrder.xeadと同じ構造）。
  const definition = definitionOf(
    file(
      `<?xml version="1.0"?><System Name="順序の設計">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="10" Name="T">
      <TableField ID="1" Name="先頭" Alias="F1" DataTypeID="01" SortKey="0010"/>
      <TableField ID="2" Name="中間" Alias="F2" DataTypeID="01" SortKey="0020"/>
      <TableField ID="3" Name="最後" Alias="F3" DataTypeID="01" SortKey="0040"/>
      <TableField ID="4" Name="後から挿入" Alias="F4" DataTypeID="01" SortKey="0030"/>
      <TableKey Type="PK"><TableKeyField FieldID="1"/></TableKey>
    </Table>
  </System>`,
      'order.xead',
    ),
  );
  const table = definition.documents[0]!.tables[0]!;
  expect(table.fields.map((field) => field.id)).toEqual(['1', '2', '4', '3']);
  // ネイティブ属性は生のまま保持される（0010/0020/0030/0040、桁落ちのまま書き換えない）。
  expect(table.fields.map((field) => field.attributes.SortKey)).toEqual([
    '0010',
    '0020',
    '0030',
    '0040',
  ]);
  expect(table.fields[3]?.attributes.Alias).toBe('F3');
});

test('projects runtime field order from Field Order and keeps stable order when Order is absent', () => {
  const definition = definitionOf(
    file(
      `<?xml version="1.0"?><System Name="順序の実行">
    <Table ID="AT010" Name="T">
      <Field ID="C1" Name="一" Type="CHAR" Size="5" Nullable="F" Order="0010"/>
      <Field ID="C3" Name="三" Type="CHAR" Size="5" Nullable="F" Order="0030"/>
      <Field ID="C2" Name="二" Type="CHAR" Size="5" Nullable="F" Order="0020"/>
      <Key Type="PK" Fields="C1"/>
    </Table>
    <Table ID="AT020" Name="U">
      <Field ID="X1" Name="第一" Type="CHAR" Size="5" Nullable="F"/>
      <Field ID="X2" Name="第二" Type="CHAR" Size="5" Nullable="F"/>
      <Key Type="PK" Fields="X1"/>
    </Table>
  </System>`,
    ),
  );
  const [table, stable] = definition.documents[0]!.tables;
  expect(table?.fields.map((field) => field.id)).toEqual(['C1', 'C2', 'C3']);
  expect(table?.fields.map((field) => field.attributes.Order)).toEqual(['0010', '0020', '0030']);
  // Orderを持たない実行テーブルは、これまで通り物理順（安定）を保つ。
  expect(stable?.fields.map((field) => field.id)).toEqual(['X1', 'X2']);
});

test('imported design tables keep native attributes and source tree intact for modeler reorder', () => {
  const definition = definitionOf(fixture('mini.xead'));
  const table = definition.documents[0]!.tables[0]!;
  const field = table.fields[0]!;
  expect(field.attributes.NotNull).toBe('true');
  expect(definition.documents[0]!.sourceTree).toContain('TableField');
  expect(JSON.stringify(field.attributes)).not.toContain('[Circular');
});

test('duplicate table ids project each source node separately in the design format', () => {
  const { bundle, definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="重複IDの設計">
    <DataType ID="01" Name="文字" BasicType="String" Length="005" Decimal="0"/>
    <Table ID="7" Name="最初" SortKey="S1">
      <TableField ID="1" Name="A" Alias="FA" DataTypeID="01" SortKey="0010" Custom="first"/>
    </Table>
    <Table ID="7" Name="二番" SortKey="S2">
      <TableField ID="2" Name="B" Alias="FB" DataTypeID="01" SortKey="0020" Custom="second-b"/>
      <TableField ID="3" Name="C" Alias="FC" DataTypeID="01" SortKey="0010" Custom="second-c"/>
    </Table>
  </System>`,
      'dup.xead',
    ),
  );
  const [first, second] = definition.documents[0]!.tables;
  // 第1表は自分の項目と属性のまま。
  expect(first?.fields.map((field) => field.id)).toEqual(['1']);
  expect(first?.fields[0]?.attributes.Custom).toBe('first');
  expect(first?.attributes.SortKey).toBe('S1');
  // 第2表は第1表ではなく自分の元ノードから投影される: 項目数・並び・属性が正しい。
  expect(second?.fields.map((field) => field.id)).toEqual(['3', '2']);
  expect(second?.fields.map((field) => field.attributes.SortKey)).toEqual(['0010', '0020']);
  expect(second?.fields.map((field) => field.attributes.Custom)).toEqual(['second-c', 'second-b']);
  expect(second?.attributes.SortKey).toBe('S2');
  // 重複は警告として診断に残る（投影前の拒否ではなく保持）。
  expect(bundle.documents[0]?.warnings.join(' ')).toContain('重複');
  // 原本は両方の表を保持したまま。
  expect(definition.documents[0]!.sourceTree).toContain('"Custom":"second-c"');
  expect(definition.documents[0]!.sourceTree).toContain('"Custom":"first"');
});

test('duplicate runtime table and function ids keep their own fields, orders and unknown attributes', () => {
  const { bundle, definition } = importOf(
    file(
      `<?xml version="1.0"?><System Name="重複IDの実行">
    <Table ID="AT010" Name="空の表">
      <Key Type="PK" Fields="X"/>
    </Table>
    <Table ID="AT010" Name="同名の表">
      <Field ID="B" Name="名前" Type="VARCHAR" Size="30" Nullable="F" Order="0020" SortKey="KEEP-B"/>
      <Field ID="C" Name="備考" Type="VARCHAR" Size="10" Order="0010" SortKey="KEEP-C"/>
      <Key Type="PK" Fields="B"/>
      <Refer ToTable="R" WithKeyFields="AT010.B" ToKeyFields="R.X"/>
    </Table>
    <Table ID="R" Name="参照先">
      <Field ID="X" Name="番号" Type="CHAR" Size="5" Nullable="F"/>
      <Key Type="PK" Fields="X"/>
    </Table>
    <Function ID="F1" Type="XF200" PrimaryTable="AT010" Custom="fn-1"><Column DataSource="AT010.B" Order="1"/></Function>
    <Function ID="F1" Type="XF200" PrimaryTable="R" Custom="fn-2"><Column DataSource="R.X" Order="1"/></Function>
  </System>`,
    ),
  );
  const [empty, second] = definition.documents[0]!.tables;
  // 第1表が本当に空なら、空という元ノードの事実がそのまま投影される（第2表の項目は付かない）。
  expect(empty?.fields).toEqual([]);
  expect(empty?.attributes.Name).toBe('空の表');
  // 先頭が空でも第2表の全項目が脱落しない。Order順・未知のSortKey・参照は自分の元ノードから。
  expect(second?.fields.map((field) => field.id)).toEqual(['C', 'B']);
  expect(second?.fields.map((field) => field.attributes.Order)).toEqual(['0010', '0020']);
  expect(
    Object.fromEntries(second?.fields.map((field) => [field.id, field.attributes.SortKey]) ?? []),
  ).toEqual({ B: 'KEEP-B', C: 'KEEP-C' });
  expect(second?.references[0]).toMatchObject({
    target: 'R',
    fields: ['AT010.B'],
    targetFields: ['R.X'],
  });
  // 機能も出自で対応付ける: 同じ業務IDでも自分の列・属性・参照先を持つ。
  const [fn1, fn2] = definition.documents[0]!.functions;
  expect(fn1?.attributes.Custom).toBe('fn-1');
  expect(fn1?.columns.map((column) => column.source)).toEqual(['AT010.B']);
  expect(fn2?.table).toBe('R');
  expect(fn2?.attributes.Custom).toBe('fn-2');
  expect(fn2?.columns.map((column) => column.source)).toEqual(['R.X']);
  const warnings = bundle.documents[0]?.warnings.join(' ') ?? '';
  expect(warnings).toContain('テーブルのID AT010 が重複');
  expect(warnings).toContain('機能のID F1 が重複');
  expect(definition.documents[0]!.sourceTree).toContain('"SortKey":"KEEP-C"');
  expect(definition.documents[0]!.sourceTree).toContain('"Custom":"fn-2"');
});

test('a broken source pairing is reported precisely instead of projecting an empty table', () => {
  const { bundle } = importLegacyFiles({
    name: '壊れた対応',
    files: [file('<System><Table ID="T"><Field ID="A" Type="CHAR" Size="5"/></Table></System>')],
  });
  const document = bundle.documents[0]!;
  // 元ツリーが無い場合は、項目を黙って落とさず条件を報告する。
  expect(() => applicationFromLegacy(bundle, {})).toThrow('元ツリーがありません');
  // ツリーと出自が对应しない場合も、空の表を黙って返さず報告する。
  const emptyTree = {
    [document.id]: {
      id: 'n0',
      name: 'System',
      path: '/System',
      attributes: {},
      text: '',
      children: [],
    },
  };
  expect(() => applicationFromLegacy(bundle, emptyTree)).toThrow('対応が壊れています');
});
