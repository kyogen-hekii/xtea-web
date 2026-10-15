import { expect, test } from 'vitest';
import {
  addKeyComponent,
  addTableKey,
  keyCompositionBlock,
  keyRelationships,
  nativeKeyListOrder,
  newDocument,
  newField,
  newTable,
  fieldDeleteBlock,
  removeKeyComponent,
  setPrimaryKeyFields,
  toggleKeyComponentDirection,
  validateApplication,
  type ModelKey,
  type ModelKeyComponent,
  type ModelTable,
} from '@xtea/model';

/** Web作成の表。原典と同じく、テーブル作成時のPK（ID=1、一覧順=""）を持つ。 */
function webTable(): ModelTable {
  const table = newTable('T1', 'キーの表');
  table.fields = [
    { ...newField('ID', '識別子'), nullable: false },
    newField('NAME', '名称'),
    newField('DATE', '日付'),
    newField('AMOUNT', '金額'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'], id: '1', sortKey: '' }];
  return table;
}

function relation(id: string, from: string, to: string, key1?: string, key2?: string) {
  return {
    id,
    type: 'FAMILY',
    from,
    to,
    attributes: {
      ...(key1 !== undefined ? { TableKey1ID: key1 } : {}),
      ...(key2 !== undefined ? { TableKey2ID: key2 } : {}),
    },
  };
}

test('adds keys with the native type-specific defaults and keeps type fixed afterwards', () => {
  let table = webTable();
  // 原典の新規追加と同じ: SK/FKは一覧順010、XKは900、IDはテーブル内数値IDの最大+1。
  table = addTableKey(table, 'XK');
  expect(table.keys.map((key) => [key.type, key.id, key.sortKey, key.fields])).toEqual([
    ['PK', '1', '', ['ID']],
    ['XK', '2', '900', []],
  ]);
  table = addTableKey(table, 'SK');
  expect(table.keys[2]).toMatchObject({ type: 'SK', id: '3', sortKey: '010' });
  // PKは追加しない（原典では自動追加専用）。未知の種別でも変わらない。
  expect(addTableKey(table, 'PK')).toBe(table);
  expect(addTableKey(table, 'UNKNOWN')).toBe(table);
});

test('adds and removes key components with native SortKey numbering and XK direction', () => {
  const relationships = newDocument('design', 'D1', '文書').relationships;
  let table = webTable();
  table = addTableKey(table, 'XK');
  table = addKeyComponent(relationships, table, table.keys[1]!, 'DATE');
  let next = table.keys[1]!;
  expect(next.fields).toEqual(['DATE']);
  // 原典と同じく、追加時にSortKey="0010"とAscDesc="A"が付く。
  expect(next.components).toEqual([{ field: 'DATE', sortKey: '0010', ascDesc: 'A' }]);
  table = addKeyComponent(relationships, table, table.keys[1]!, 'AMOUNT');
  next = table.keys[1]!;
  expect(next.fields).toEqual(['DATE', 'AMOUNT']);
  expect(next.components?.[1]).toEqual({ field: 'AMOUNT', sortKey: '0020', ascDesc: 'A' });
  // 同じ項目の2重組込みは不可（S5595）。未知の項目も不可。
  expect(addKeyComponent(relationships, table, next, 'AMOUNT')).toBe(table);
  expect(addKeyComponent(relationships, table, next, 'GHOST')).toBe(table);
  // 昇降切替はA↔D。原典の切替処理に種別条件はないため、非XKでも既存A/Dは切替できる。
  table = toggleKeyComponentDirection(table, next, 'DATE');
  expect(table.keys[1]!.components?.[0]?.ascDesc).toBe('D');
  expect(table.keys[1]!.components?.[1]?.ascDesc).toBe('A');
  expect(toggleKeyComponentDirection(table, table.keys[1]!, 'AMOUNT')).not.toBe(table);
  // 非XKでも、既存のA/Dは切替できる（値が有る場合だけ。欠落・未知は原典と同じく不変）。
  const skWithDirection: ModelTable = {
    ...webTable(),
    keys: [
      { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
      {
        type: 'SK',
        fields: ['NAME', 'DATE'],
        id: '2',
        sortKey: '010',
        components: [
          { field: 'NAME', sortKey: '0010', ascDesc: 'D' },
          { field: 'DATE', sortKey: '0020', ascDesc: 'Z' },
        ],
      },
    ],
  };
  const flipped = toggleKeyComponentDirection(skWithDirection, skWithDirection.keys[1]!, 'NAME');
  expect(flipped.keys[1]!.components?.[0]?.ascDesc).toBe('A');
  expect(flipped.keys[1]!.fields).toEqual(['NAME', 'DATE']);
  // 未知の値（Z）と無い値は原典と同じく不変。勝手にAへ正規化しない。
  expect(toggleKeyComponentDirection(skWithDirection, skWithDirection.keys[1]!, 'DATE')).toBe(
    skWithDirection,
  );
  const skTable = addTableKey(webTable(), 'SK');
  expect(toggleKeyComponentDirection(skTable, skTable.keys[1]!, 'DATE')).toBe(skTable);
  // 除去は残りのSortKeyを振り直さない（原典の欠番のまま）。
  table = removeKeyComponent(relationships, table, table.keys[1]!, 'DATE');
  expect(table.keys[1]!.fields).toEqual(['AMOUNT']);
  expect(table.keys[1]!.components).toEqual([{ field: 'AMOUNT', sortKey: '0020', ascDesc: 'A' }]);
  // 全て外すとcomponentsも外れ、旧形式と同じ形へ戻る。
  let empty = removeKeyComponent(relationships, table, table.keys[1]!, 'AMOUNT');
  expect(empty.keys[1]).toEqual({ type: 'XK', fields: [], id: '2', sortKey: '900' });
});

test('metadata-free keys stay metadata-free until an edit needs metadata', () => {
  const relationships = newDocument('design', 'D1', '文書').relationships;
  const table = webTable();
  table.keys = [{ type: 'SK', fields: ['NAME'] }];
  // 旧形式のSKへの追加は、XKでない限りメタデータを新設しない。
  const grown = addKeyComponent(relationships, table, table.keys[0]!, 'DATE');
  expect(grown.keys[0]).toEqual({ type: 'SK', fields: ['NAME', 'DATE'] });
  // XKは昇降の既定"A"が必要なため、{field}整列付きでcomponentsを新設する。
  const xkTable: ModelTable = { ...table, keys: [{ type: 'XK', fields: ['NAME'] }] };
  const grownXk = addKeyComponent(relationships, xkTable, xkTable.keys[0]!, 'DATE');
  expect(grownXk.keys[0]).toEqual({
    type: 'XK',
    fields: ['NAME', 'DATE'],
    components: [{ field: 'NAME' }, { field: 'DATE', ascDesc: 'A' }],
  });
  const removed = removeKeyComponent(relationships, grown, grown.keys[0]!, 'DATE');
  expect(removed.keys[0]).toEqual({ type: 'SK', fields: ['NAME'] });
});

test('imported gaps and widths survive a component add, and width growth renumbers uniformly', () => {
  const relationships = newDocument('design', 'D1', '文書').relationships;
  const table = webTable();
  // 原典と同じく、削除・移動の痕跡（欠番・桁違い）はそのまま保持される。
  const imported: ModelKey = {
    type: 'XK',
    fields: ['DATE', 'AMOUNT'],
    id: '4',
    sortKey: '900',
    components: [
      { field: 'DATE', sortKey: '0010', ascDesc: 'D' },
      { field: 'AMOUNT', sortKey: '0040', ascDesc: 'A' },
    ],
  };
  const withGap: ModelTable = { ...table, keys: [table.keys[0]!, imported] };
  const grown = addKeyComponent(relationships, withGap, withGap.keys[1]!, 'NAME');
  expect(grown.keys[1]!.components?.map((component) => component.sortKey)).toEqual([
    '0010',
    '0040',
    '0050',
  ]);
  expect(grown.keys[1]!.components?.[0]).toEqual({
    field: 'DATE',
    sortKey: '0010',
    ascDesc: 'D',
  });
  // 9990を超えると原典の4桁採番は折り返して順序を壊すため、桁を広げて既存も振り直す。
  const wide: ModelKey = {
    type: 'XK',
    fields: ['DATE', 'AMOUNT'],
    components: [
      { field: 'DATE', sortKey: '9980', ascDesc: 'A' },
      { field: 'AMOUNT', sortKey: '9990', ascDesc: 'A' },
    ],
  };
  const wideTable: ModelTable = { ...table, keys: [table.keys[0]!, wide] };
  const grownWide = addKeyComponent(relationships, wideTable, wideTable.keys[1]!, 'NAME');
  expect(grownWide.keys[1]!.components?.map((component) => component.sortKey)).toEqual([
    '00010',
    '00020',
    '00030',
  ]);
  expect(grownWide.keys[1]!.fields).toEqual(['DATE', 'AMOUNT', 'NAME']);
});

test('composition changes are blocked for keys referenced by table relationships', () => {
  const relationships = [
    relation('R1', 'T1', 'T2', '1', '9'),
    relation('R2', 'T3', 'T1', undefined, '2'),
  ];
  const table = addTableKey(webTable(), 'SK');
  const pk = table.keys[0]!;
  const sk = table.keys[1]!;
  // PK（ID=1）はT1→T2の関係のTable1側で参照されている。SK（ID=2）はT3→T1のTable2側。
  expect(keyRelationships(relationships, 'T1', pk)).toEqual([relationships[0]]);
  expect(keyCompositionBlock(relationships, 'T1', pk)).toContain('キー定義は変更できません');
  expect(keyRelationships(relationships, 'T1', sk)).toEqual([relationships[1]]);
  // 参照されていないキーは自由に編集できる。キーIDが無いキーは参照を特定できない。
  expect(keyCompositionBlock(relationships, 'T1', { type: 'XK', fields: [] })).toBeUndefined();
  expect(keyCompositionBlock([], 'T1', pk)).toBeUndefined();
  // 追加・除去の両方がブロックされ、入力はそのまま返る。
  expect(addKeyComponent(relationships, table, sk, 'NAME')).toBe(table);
  expect(removeKeyComponent(relationships, table, sk, 'ID')).toBe(table);
});

test('native list order is the stable SortKey order with PK first', () => {
  const table = webTable();
  const unordered: ModelTable = {
    ...table,
    keys: [
      { type: 'SK', fields: ['NAME'], id: '2', sortKey: '020' },
      { type: 'XK', fields: ['DATE'], id: '3', sortKey: '010' },
      table.keys[0]!,
      { type: 'FK', fields: ['AMOUNT'], id: '4' },
    ],
  };
  // PK（sortKey=""）が先頭、以降はSortKey文字列昇順。SortKeyが無いキー（FK）は""扱いで
  // PKと同順のため、元の配列順（安定）が保たれる（PKが配列の後ろにあっても先頭へ来る）。
  expect(nativeKeyListOrder(unordered).map((key) => key.type)).toEqual(['PK', 'FK', 'XK', 'SK']);
  expect(nativeKeyListOrder(webTable())).toEqual(webTable().keys);
});

test('primary key replacement keeps key metadata and stays aligned with components', () => {
  const table = webTable();
  const imported: ModelTable = {
    ...table,
    keys: [
      {
        type: 'PK',
        fields: ['ID', 'DATE'],
        id: '1',
        sortKey: '',
        components: [
          { field: 'ID', sortKey: '0010' },
          { field: 'DATE', sortKey: '0020' },
        ],
      },
      { type: 'SK', fields: ['NAME'], id: '2', sortKey: '010' },
    ],
  };
  // PKからDATEを外し、AMOUNTを加える。PKのキーID・一覧順・SKはそのまま。
  const next = setPrimaryKeyFields([], imported, ['ID', 'AMOUNT']);
  expect(next.keys[0]).toEqual({
    type: 'PK',
    fields: ['ID', 'AMOUNT'],
    id: '1',
    sortKey: '',
    components: [
      { field: 'ID', sortKey: '0010' },
      { field: 'AMOUNT', sortKey: '0020' },
    ],
  });
  expect(next.keys[1]).toBe(imported.keys[1]);
  // PKが無いテーブルでは原典の自動追加相当（ID=1、一覧順=""）で新設する。
  const bare: ModelTable = { ...table, keys: [] };
  expect(setPrimaryKeyFields([], bare, ['ID']).keys).toEqual([
    { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
  ]);
  // メタデータの無い旧形式PKは、{field}だけの構成では旧形のまま保たれる。
  const legacy: ModelTable = { ...table, keys: [{ type: 'PK', fields: ['ID'] }] };
  expect(setPrimaryKeyFields([], legacy, ['ID', 'NAME']).keys[0]).toEqual({
    type: 'PK',
    fields: ['ID', 'NAME'],
  });
  // 関係使用中のPKは構成を変えられない。変換は何もせず同一オブジェクトを返す
  // （S5586と同じ規則。PKチェックボックス経路の迂回路もこれで塞がる）。
  const usedRelationships = [relation('R1', imported.id, 'T2', '1', '9')];
  expect(setPrimaryKeyFields(usedRelationships, imported, ['ID', 'AMOUNT'])).toBe(imported);
  // 関係で使われていないPKは、同じ呼び出しで通常どおり置き換えられる。
  expect(setPrimaryKeyFields([], imported, ['ID', 'AMOUNT']).keys[0]?.fields).toEqual([
    'ID',
    'AMOUNT',
  ]);
});

test('field deletion is refused for fields that belong to any key of the table (native S3858)', () => {
  const table = webTable();
  const imported: ModelTable = {
    ...table,
    keys: [
      {
        type: 'PK',
        fields: ['ID', 'DATE'],
        id: '1',
        sortKey: '',
        components: [
          { field: 'ID', sortKey: '0010' },
          { field: 'DATE', sortKey: '0020', ascDesc: 'D' },
        ],
      },
      { type: 'SK', fields: ['DATE', 'NAME'], id: '2', sortKey: '010' },
      { type: 'XK', fields: ['AMOUNT'], id: '3', sortKey: '900' },
    ],
  };
  // 原典の項目削除（deleteNodeのTableField枝）は、キー構成に含まれる項目の削除を
  // 関係の使用とは無関係に拒否する（S3858）。理由文も原典のメッセージどおり。
  expect(fieldDeleteBlock(imported, 'DATE')).toBe(
    'この項目はこのテーブルのいずれかのキーに含まれているため、削除できません。',
  );
  expect(fieldDeleteBlock(imported, 'ID')).toBeDefined();
  expect(fieldDeleteBlock(imported, 'AMOUNT')).toBeDefined();
  // どのキーにも含まれない項目は、これまでどおり削除できる。
  expect(fieldDeleteBlock(imported, 'GHOST')).toBeUndefined();
});

test('validation diagnoses duplicate key ids, broken alignment, duplicate components and stray directions', () => {
  const definition = {
    formatVersion: 2 as const,
    documents: [
      {
        ...newDocument('design', 'D1', '文書'),
        tables: [
          {
            ...webTable(),
            keys: [
              { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
              // キーIDの重複。
              { type: 'SK', fields: ['NAME'], id: '1', sortKey: '010' },
              // componentsとfieldsの整列崩れ。
              {
                type: 'XK',
                fields: ['DATE', 'AMOUNT'],
                id: '3',
                components: [{ field: 'DATE', ascDesc: 'A' }],
              },
              // 同じ項目の2重組込み。
              { type: 'FK', fields: ['NAME', 'NAME'], id: '4' },
              // 原典はXK以外にAscDescを書かない。保持はし、警告だけ出す。
              {
                type: 'SK',
                fields: ['DATE'],
                id: '5',
                components: [{ field: 'DATE', ascDesc: 'D' }],
              },
              // 原典ではPKは1つだけ（2つ目は自動追加以外に作れない）。
              { type: 'PK', fields: ['NAME'], id: '6', sortKey: '' },
            ],
          },
        ],
      },
    ],
    mappings: [],
  };
  const issues = validateApplication(definition);
  const messages = issues.map((issue) => issue.severity + ':' + issue.message);
  expect(messages).toContain('error:キーIDが重複しています: 1');
  expect(messages).toContain('error:キーの構成メタデータと項目の対応が壊れています: XK');
  expect(messages).toContain('error:キーに同じ項目が重複しています: NAME');
  expect(messages).toContain(
    'warning:インデックスキー以外の昇降指定は原典にありません。保持はしています: SK',
  );
  expect(messages).toContain('error:一次識別子(PK)は1つだけです。');
  // 正常な定義は診断を出さない。
  const clean = {
    formatVersion: 2 as const,
    documents: [
      {
        ...newDocument('design', 'D2', '正常'),
        tables: [
          {
            ...webTable(),
            keys: [
              { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
              {
                type: 'XK',
                fields: ['DATE', 'AMOUNT'],
                id: '2',
                sortKey: '900',
                components: [
                  { field: 'DATE', sortKey: '0010', ascDesc: 'A' },
                  { field: 'AMOUNT', sortKey: '0020', ascDesc: 'D' },
                ],
              },
            ],
          },
        ],
      },
    ],
    mappings: [],
  };
  expect(validateApplication(clean)).toEqual([]);
});

test('mixed or non-monotonic widths are renumbered on add so array order matches native lexical order', () => {
  const relationships = newDocument('design', 'D1', '文書').relationships;
  const base = webTable();
  // レビュー指摘（RV-04）と同じ反例: 既存が混在桁幅 [00010, 9990] のとき、最大文字数だけの
  // 判定では追加値 10000 が辞書順で 9990 より前になり、配列順と原典の表示順が矛盾していた。
  const mixed: ModelKey = {
    type: 'XK',
    fields: ['ID', 'NAME'],
    id: '2',
    sortKey: '900',
    components: [
      { field: 'ID', sortKey: '00010' },
      { field: 'NAME', sortKey: '9990' },
    ],
  };
  const mixedTable: ModelTable = { ...base, keys: [base.keys[0]!, mixed] };
  const appended = addKeyComponent(relationships, mixedTable, mixedTable.keys[1]!, 'DATE');
  expect(appended.keys[1]!.fields).toEqual(['ID', 'NAME', 'DATE']);
  const sortKeys = appended.keys[1]!.components!.map((component) => component.sortKey);
  expect(sortKeys).toEqual(['00010', '00020', '00030']);
  // 生成後の値列は非減少（文字列比較順＝配列順）で、桁幅はキー内で一様。
  expect([...sortKeys].sort()).toEqual(sortKeys);
  // 999/1000境界: 4桁の9990に5桁が続くときも、追加の機に一様幅へ振り直して矛盾を防ぐ。
  const many: ModelKeyComponent[] = Array.from({ length: 999 }, (_, index) => ({
    field: 'F' + index,
    sortKey: String((index + 1) * 10).padStart(4, '0'),
  }));
  const wide: ModelTable = {
    ...base,
    fields: base.fields.concat(
      many.map((component) => newField(component.field, '項目' + component.field)),
    ),
    keys: [
      base.keys[0]!,
      { type: 'XK', fields: many.map((component) => component.field), components: many, id: '2' },
    ],
  };
  const grown = addKeyComponent(relationships, wide, wide.keys[1]!, 'DATE');
  const grownKeys = grown.keys[1]!.components!.map((component) => component.sortKey);
  expect(grownKeys).toHaveLength(1000);
  expect(grownKeys[0]).toBe('00010');
  expect(grownKeys[998]).toBe('09990');
  // 1000番目は5桁幅て「10000」。先行の「09990」と文字列比較でも正しい昇順になる。
  expect(grownKeys[999]).toBe('10000');
  expect([...grownKeys].sort()).toEqual(grownKeys);
  // すでに非減少の欠番付き列は、追加でも1つも書き換えない（原典の欠番保持）。
  const sparse: ModelKey = {
    type: 'SK',
    fields: ['ID', 'NAME'],
    id: '2',
    sortKey: '010',
    components: [
      { field: 'ID', sortKey: '0010' },
      { field: 'NAME', sortKey: '0040' },
    ],
  };
  const sparseTable: ModelTable = { ...base, keys: [base.keys[0]!, sparse] };
  const kept = addKeyComponent(relationships, sparseTable, sparseTable.keys[1]!, 'DATE');
  expect(kept.keys[1]!.components!.map((component) => component.sortKey)).toEqual([
    '0010',
    '0040',
    '0050',
  ]);
  // すでに減少している手修正由来の列も、追加の機に配列順へ正規化する。
  const decreasing: ModelKey = {
    type: 'SK',
    fields: ['ID', 'NAME'],
    id: '2',
    sortKey: '010',
    components: [
      { field: 'ID', sortKey: '0010' },
      { field: 'NAME', sortKey: '0005' },
    ],
  };
  const decreasingTable: ModelTable = { ...base, keys: [base.keys[0]!, decreasing] };
  const normalized = addKeyComponent(
    relationships,
    decreasingTable,
    decreasingTable.keys[1]!,
    'DATE',
  );
  expect(normalized.keys[1]!.components!.map((component) => component.sortKey)).toEqual([
    '0010',
    '0020',
    '0030',
  ]);
  expect(normalized.keys[1]!.fields).toEqual(['ID', 'NAME', 'DATE']);
});

test('primary key completion allocates an unused numeric id instead of colliding (RV-02)', () => {
  // PKが無い設計テーブルにSK id="1"がある状態でPKを補完すると、未使用のid="2"が振られる。
  const withSk: ModelTable = {
    ...webTable(),
    keys: [{ type: 'SK', fields: ['NAME'], id: '1', sortKey: '010' }],
  };
  const filled = setPrimaryKeyFields([], withSk, ['ID']);
  expect(filled.keys).toEqual([
    { type: 'SK', fields: ['NAME'], id: '1', sortKey: '010' },
    { type: 'PK', fields: ['ID'], id: '2', sortKey: '' },
  ]);
  // キーが一つも無い新規テーブルでは、原典の自動追加と同じ id="1"。
  const bare: ModelTable = { ...webTable(), keys: [] };
  expect(setPrimaryKeyFields([], bare, ['ID']).keys).toEqual([
    { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
  ]);
  // 数値でないID・ID無しのキーは数えない。
  const odd: ModelTable = {
    ...webTable(),
    keys: [
      { type: 'SK', fields: ['NAME'], id: 'X7', sortKey: '010' },
      { type: 'FK', fields: ['DATE'] },
    ],
  };
  expect(setPrimaryKeyFields([], odd, ['ID']).keys[2]).toMatchObject({ id: '1' });
});

test('key id numbering stays exact beyond Number precision and never collides (RV-07)', () => {
  // レビュー指摘（RV-07）と同じ反例: 2^53のIDはNumberではmax+1===maxになり、
  // 同じIDを再生成していた。BigIntの厳密加算で未使用IDを振る。
  const huge: ModelTable = {
    ...webTable(),
    keys: [{ type: 'SK', fields: ['NAME'], id: '9007199254740992', sortKey: '010' }],
  };
  const added = addTableKey(huge, 'SK');
  expect(added.keys).toHaveLength(2);
  expect(added.keys[1]).toMatchObject({ type: 'SK', id: '9007199254740993' });
  // 既存キーは同一オブジェクトのまま（IDも参照も書き換えない）。
  expect(added.keys[0]).toBe(huge.keys[0]);
  expect(new Set(added.keys.map((key) => key.id)).size).toBe(2);
  // PK補完も同じ採番を使う。2^53と2^53+1が既にあるとき、PKは2^53+2。
  const filled = setPrimaryKeyFields(
    [],
    {
      ...webTable(),
      keys: [
        { type: 'SK', fields: ['NAME'], id: '9007199254740992', sortKey: '010' },
        { type: 'XK', fields: ['DATE'], id: '9007199254740993', sortKey: '900' },
      ],
    },
    ['ID'],
  );
  expect(filled.keys[2]).toMatchObject({ type: 'PK', id: '9007199254740994' });
  expect(filled.keys.slice(0, 2)).toEqual([
    { type: 'SK', fields: ['NAME'], id: '9007199254740992', sortKey: '010' },
    { type: 'XK', fields: ['DATE'], id: '9007199254740993', sortKey: '900' },
  ]);
  // 2^64-1も厳密に。Numberでは丸められて（Infinityではない。Infinityは約10^308超）
  // 往復検査から漏れていた大きさ。BigIntなら厳密に数える。
  const beyond = addTableKey(
    { ...webTable(), keys: [{ type: 'SK', fields: ['NAME'], id: '18446744073709551615' }] },
    'FK',
  );
  expect(beyond.keys[1]).toMatchObject({ type: 'FK', id: '18446744073709551616' });
  // 異常ID（非数値・非正準・負値・欠落）は数えず、書き換えもしない。生成値とは
  // 文字列としても一致しないため衝突しない（この表には正準IDが無いので"1"）。
  const odd = addTableKey(
    {
      ...webTable(),
      keys: [
        { type: 'SK', fields: ['NAME'], id: 'X7', sortKey: '010' },
        { type: 'XK', fields: ['DATE'], id: '007', sortKey: '900' },
        { type: 'FK', fields: ['AMOUNT'], id: '-5' },
        { type: 'SK', fields: ['ID'] },
      ],
    },
    'XK',
  );
  expect(odd.keys.map((key) => key.id)).toEqual(['X7', '007', '-5', undefined, '1']);
  expect(odd.keys[4]).toMatchObject({ type: 'XK', id: '1' });
});

test('key id numbering stays within the schema length limit at the digit ceiling (RV-08)', () => {
  const ceilingId = '9'.repeat(128); // schema上限ちょうどの有効ID。
  // レビュー指摘（RV-08）と同じ反例: 上限桁がすべて9のとき、BigIntのmax+1は129桁で
  // 保存不能になる。このときだけ未使用の最短の正準IDへ落ちる。
  const ceiling: ModelTable = {
    ...webTable(),
    keys: [
      { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
      { type: 'SK', fields: ['NAME'], id: ceilingId, sortKey: '010' },
    ],
  };
  const added = addTableKey(ceiling, 'XK');
  expect(added.keys).toHaveLength(3);
  expect(added.keys[2]).toMatchObject({ type: 'XK', id: '2' });
  // 既存キーは同一オブジェクト。IDも参照も書き換えない。
  expect(added.keys[0]).toBe(ceiling.keys[0]);
  expect(added.keys[1]).toBe(ceiling.keys[1]);
  // 生成IDはschema適合（128文字以内）で、表内に重複がない。
  expect((added.keys[2]!.id ?? '').length).toBeLessThanOrEqual(128);
  const ids = added.keys.map((key) => key.id);
  expect(new Set(ids).size).toBe(ids.length);
  // 保存できる定義（schema適合・診断なし）であることを全文検査で確かめる。
  const definition = {
    formatVersion: 2 as const,
    documents: [{ ...newDocument('design', 'D1', '文書'), tables: [added] }],
    mappings: [],
  };
  expect(validateApplication(definition)).toEqual([]);

  // PK補完でも同じ。PKが無く最大IDが上限桁のとき、PKは未使用の最短ID"1"。
  const noPk: ModelTable = {
    ...webTable(),
    keys: [{ type: 'SK', fields: ['NAME'], id: ceilingId, sortKey: '010' }],
  };
  const filled = setPrimaryKeyFields([], noPk, ['ID']);
  expect(filled.keys[1]).toMatchObject({ type: 'PK', id: '1' });
  expect(filled.keys[0]).toBe(noPk.keys[0]);

  // 小さいIDが既にあるときは、それらを避けて次の未使用ID。
  const gaps: ModelTable = {
    ...webTable(),
    keys: [
      { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
      { type: 'SK', fields: ['NAME'], id: '2', sortKey: '010' },
      { type: 'XK', fields: ['DATE'], id: ceilingId, sortKey: '900' },
    ],
  };
  expect(addTableKey(gaps, 'FK').keys[3]).toMatchObject({ id: '3' });
});

test('native list order keeps the PK first for legacy keys without list order (RV-06)', () => {
  // 旧Web形式: PKが配列の末尾にあり、どのキーにも一覧順が無い。表示だけPKを先頭へ。
  const legacy: ModelTable = {
    ...webTable(),
    keys: [
      { type: 'SK', fields: ['NAME'] },
      { type: 'PK', fields: ['ID'] },
      { type: 'FK', fields: ['DATE'], sortKey: '010' },
    ],
  };
  expect(nativeKeyListOrder(legacy).map((key) => key.type)).toEqual(['PK', 'SK', 'FK']);
  // 非PK同士は同値・欠落（""扱い）でも元の配列順の安定順を保つ。保存データは書き換えない。
  expect(legacy.keys[1]).toBe(legacy.keys[1]);
  expect(legacy.keys.map((key) => key.sortKey)).toEqual([undefined, undefined, '010']);
});

test('unknown direction values and disagreeing component orders are preserved with warnings', () => {
  const definition = {
    formatVersion: 2 as const,
    documents: [
      {
        ...newDocument('design', 'D1', '文書'),
        tables: [
          {
            ...webTable(),
            keys: [
              { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
              // XKの未知昇降値（RV-03）: 原値を保持し、未知値として可視化する。
              {
                type: 'XK',
                fields: ['DATE', 'AMOUNT'],
                id: '3',
                sortKey: '900',
                components: [
                  { field: 'DATE', sortKey: '0010', ascDesc: 'Z' },
                  { field: 'AMOUNT', sortKey: '0020' },
                ],
              },
              // 構成順の値が並び順と矛盾（RV-04の検出側）: 保持はし、警告だけ出す。
              {
                type: 'SK',
                fields: ['NAME', 'DATE'],
                id: '4',
                sortKey: '010',
                components: [{ field: 'NAME', sortKey: '0010' }, { field: 'DATE' }],
              },
            ],
          },
        ],
      },
    ],
    mappings: [],
  };
  const messages = validateApplication(definition).map(
    (issue) => issue.severity + ':' + issue.message,
  );
  expect(messages).toContain(
    'warning:昇降の値「Z」は原典のA/D以外です。保持はしていますが、切替はできません（原典もA/D以外は変化しません）。適用は昇順として扱われます: XK',
  );
  expect(messages).toContain(
    'warning:キーの構成順の値が並び順と一致していません。保持はしています: SK',
  );
  // 欠落した昇降値は未知値ではなく、警告の対象外。
  const missingOnly = {
    formatVersion: 2 as const,
    documents: [
      {
        ...newDocument('design', 'D2', '正常'),
        tables: [
          {
            ...webTable(),
            keys: [
              { type: 'PK', fields: ['ID'], id: '1', sortKey: '' },
              {
                type: 'XK',
                fields: ['DATE'],
                id: '3',
                sortKey: '900',
                components: [{ field: 'DATE', sortKey: '0010' }],
              },
            ],
          },
        ],
      },
    ],
    mappings: [],
  };
  expect(validateApplication(missingOnly)).toEqual([]);
});
