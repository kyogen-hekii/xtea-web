import { expect, test } from 'vitest';
import { applicationFromLegacy, importLegacyFiles } from './index';

const file = (text: string, name = 'test.xead') => ({
  name,
  base64: Buffer.from(text).toString('base64'),
});
const definitionOf = (text: string, name = 'test.xead') => {
  const { bundle, sources } = importLegacyFiles({ name: 'システム節', files: [file(text, name)] });
  return {
    definition: applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    ),
    tree: sources[0]!.tree,
  };
};

test('projects System descriptions, version, ref files, doc file format and ordered terms from a design file', () => {
  // 原典の属性対応: System@Descriptions/Version/RefFiles/DocFileFormat、
  // System/Terms@ID/Header/HtmlFileName/Descriptions/SortKey（modeler/help/System.HTML L23・L33・L51）。
  const { definition } = definitionOf(`<?xml version="1.0" encoding="UTF-8"?>
<System Name="受注生産" Version="1.4.50" RefFiles="参照元.xead" DocFileFormat="&lt;CURRENT&gt;\\&amp;ID&amp;NAME.xlsx" DDLCommentMark="--">
  <Terms ID="3" SortKey="0020" Header="用語B" Descriptions="説明1行目#EOL#説明2行目" HtmlFileName="https://example.com/b.html"/>
  <Terms ID="1" SortKey="0030" Header="用語C"/>
  <Terms ID="2" SortKey="0010" Header="用語A" HtmlFileName="&lt;CURRENT&gt;\\a.html;file:///C:/tmp/x.html" KeepUnknown="残す"/>
  <MaintenanceLog ID="9" Headder="1.4.49" SortKey="0001" Descriptions="旧い綴りの履歴"/>
</System>`);
  const document = definition.documents[0]!;
  expect(document.system).toBeDefined();
  const system = document.system!;
  expect(system.format).toBe(1);
  expect(system.version).toBe('1.4.50');
  expect(system.refFiles).toBe('参照元.xead');
  expect(system.docFileFormat).toBe('<CURRENT>\\&ID&NAME.xlsx');
  // #EOL#は取込の一点だけで改行へ復号される。System自身の説明が無い場合は空欄。
  expect(system.description).toBe('');
  // 一覧順はSortKey昇順（コード単位）。物理順（3,1,2）でもSortKey順（0010,0020,0030）で並ぶ。
  // 原文のID文字列（重複・欠落があり得る）はattributes.IDに残り、内部識別は元ツリーの
  // ノードIDで一意に決まる（RV-02）。
  expect(system.terms.map((term) => [term.attributes.ID, term.header, term.sortKey])).toEqual([
    ['2', '用語A', '0010'],
    ['3', '用語B', '0020'],
    ['1', '用語C', '0030'],
  ]);
  expect(new Set(system.terms.map((term) => term.id)).size).toBe(3);
  // 欠損フィールドは空欄のまま他の説明を消さない。#EOL#の復号と未知属性の保持。
  expect(system.terms[2]!.description).toBe('');
  expect(system.terms[1]!.description).toBe('説明1行目\n説明2行目');
  expect(system.terms[1]!.htmlFileName).toBe('https://example.com/b.html');
  expect(system.terms[1]!.attributes).toEqual({
    ID: '3',
    SortKey: '0020',
    Header: '用語B',
    Descriptions: '説明1行目#EOL#説明2行目',
    HtmlFileName: 'https://example.com/b.html',
  });
  expect(system.terms[2]!.attributes).toEqual({ ID: '1', SortKey: '0030', Header: '用語C' });
  expect(system.terms[2]!.htmlFileName).toBe('');
  expect(system.terms[0]!.attributes).toMatchObject({ KeepUnknown: '残す' });
  expect(system.terms[0]!.htmlFileName).toBe('<CURRENT>\\a.html;file:///C:/tmp/x.html');
  // 既知外のSystem属性（DDLCommentMark）と旧い綴り（Headder）は、attributesとsourceTreeに残る。
  expect(document.attributes).toMatchObject({
    Name: '受注生産',
    Version: '1.4.50',
    RefFiles: '参照元.xead',
    DocFileFormat: '<CURRENT>\\&ID&NAME.xlsx',
    DDLCommentMark: '--',
  });
  expect(document.sourceTree).toContain('Headder');
  expect(document.sourceTree).toContain('旧い綴りの履歴');
  expect(document.sourceTree).toContain('KeepUnknown');
  // 保存形式へのJSON往復でsystem節も落ちない。
  expect(JSON.parse(JSON.stringify(definition)).documents[0].system).toEqual(system);
});

test('projects the same system section from a runtime file and assigns fallback ids to id-less terms', () => {
  const { definition } = definitionOf(
    `<?xml version="1.0"?><System Name="受注生産実行" Version="2.0" Descriptions="実行側の説明#EOL#2行目">
  <Terms SortKey="ZZ" Header="IDの無い用語" Descriptions="残す"/>
  <Terms ID="5" Header="あと"/>
</System>`,
    'test.xeaf',
  );
  const system = definition.documents[0]!.system!;
  expect(system.description).toBe('実行側の説明\n2行目');
  expect(system.version).toBe('2.0');
  // SortKey「ZZ」は欠落（空文字）より後。ID無しの用語も一意な内部識別を持つ。
  expect(system.terms.map((term) => [term.sortKey, term.header])).toEqual([
    ['', 'あと'],
    ['ZZ', 'IDの無い用語'],
  ]);
  const ids = system.terms.map((term) => term.id);
  expect(new Set(ids).size).toBe(ids.length);
  // 原文にID属性が無い用語はattributes.IDも持たない（内部識別で代用しない）。
  expect(system.terms[0]!.attributes).toMatchObject({ ID: '5' });
  expect(system.terms[1]!.attributes.ID).toBeUndefined();
});

test('keeps a unique internal identity when native Terms IDs are duplicated, missing or fallback-like', () => {
  // 明示IDの重複・欠落・ノードID風の明示ID（n2）が混在しても、編集・削除の対象は
  // 一意に決まる。原文のID文字列と未知属性、sourceTreeは壊れない（RV-02）。
  const { definition } = definitionOf(`<?xml version="1.0"?><System Name="重複ID">
  <Terms ID="7" SortKey="0010" Header="重複A" Descriptions="こちらを編集する" Keep="A"/>
  <Terms ID="7" SortKey="0020" Header="重複B" Descriptions="こちらは残す" Keep="B"/>
  <Terms SortKey="0030" Header="ID無し" Keep="none"/>
  <Terms ID="n2" SortKey="0040" Header="n2風" Keep="explicit"/>
</System>`);
  const system = definition.documents[0]!.system!;
  const ids = system.terms.map((term) => term.id);
  expect(new Set(ids).size).toBe(ids.length);
  // 原文のID文字列・内容・未知属性はそっくり残る。
  expect(
    system.terms.map((term) => [term.attributes.ID ?? '', term.header, term.description]),
  ).toEqual([
    ['7', '重複A', 'こちらを編集する'],
    ['7', '重複B', 'こちらは残す'],
    ['', 'ID無し', ''],
    ['n2', 'n2風', ''],
  ]);
  expect(system.terms.map((term) => term.attributes.Keep)).toEqual(['A', 'B', 'none', 'explicit']);
  expect(definition.documents[0]!.sourceTree).toContain('"ID":"7"');
  expect(definition.documents[0]!.sourceTree).toContain('"ID":"n2"');
});

test('imports very large legacy system texts up to the attribute ceiling', () => {
  // 旧属性と同じ天井までの説明・タイトルは取込で拒否されず、保存形式でも保持される（RV-03）。
  const longDescription = '説明' + 'あ'.repeat(20_001);
  const longHeader = '見' + '出'.repeat(241);
  const { definition } = definitionOf(
    `<?xml version="1.0"?><System Name="大きな説明" Descriptions="${longDescription}">
  <Terms ID="1" SortKey="0010" Header="${longHeader}"/>
</System>`,
  );
  // applicationFromLegacyはapplicationSchema.parseで検証するため、取込成功が保存形式の
  // 受理も意味する（saveApplicationと同じ検証）。
  const system = definition.documents[0]!.system!;
  expect(system.description).toBe(longDescription);
  expect(system.description.length).toBeGreaterThanOrEqual(20_001);
  expect(system.terms[0]!.header).toBe(longHeader);
});
