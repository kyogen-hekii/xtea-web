import {
  MODEL_ID_MAX_LENGTH,
  type ModelDocument,
  type ModelKey,
  type ModelKeyComponent,
  type ModelTable,
} from './application';

/**
 * キーIDと構成メタデータ（M09）を、UIに依存しない純粋なモデル変換として扱う。
 *
 * 原典（Modeler 1.4.50、固定ソースは1.4.49 `68f1535b`）の表現:
 * - TableKey要素: ID（テーブル内一意）、Type（PK/SK/FK/XK。追加後は変更不可）、
 *   SortKey（キー一覧の並び順。PKは常に""で一覧先頭、表示は"*TOP"）。
 * - TableKeyField要素: FieldID、SortKey（構成順。追加時に既存最大+10を4桁ゼロ埋め）、
 *   AscDesc（"A"/"D"。XKの追加時だけ"A"を書き、昇降切替メニューはA↔Dを切り替える。
 *   属性が無い場合の切替は原典でも何もしない）。
 * - 構成変更は、当該キーをテーブル関連（RelationshipのTableKey1ID/TableKey2ID）が
 *   参照している間は禁止（S5586/S2536）。同じ項目の2重組込みも禁止（S5595）。
 * - キー一覧の並びはSortKey属性文字列の昇順・安定（XeadTreeNode.compareToと
 *   Collections.sort）。昇降はXKだけが意味を持ち、一覧のA/D列はXK以外では"-"表示。
 *
 * Web定義では keys[].fields 配列順が構成順の一意の情報源で、components[i]が
 * fields[i]の任意メタデータを持つ。componentsがあるときは必ずfieldsと整列する
 * （同じ長さ・components[i].field === fields[i]）。メタデータを持たないキーは
 * {type, fields} のまま残り、編集で必要になったときだけ原典と同じ既定値を新設する。
 * すべての変換は入力のtable/key/項目を書き換えず、変化がなければ同一オブジェクトを返す。
 */

/** 原典のgetFormattedNumberString(n,4)と同じ最小4桁ゼロ埋め（TableKeyField@SortKeyの採番）。 */
const MIN_NATIVE_COMPONENT_WIDTH = 4;

/** 原典の新規キー追加でType別に付く初期一覧順（Modeler.java 20537-20544）。 */
const NEW_KEY_LIST_ORDER: Record<'SK' | 'FK' | 'XK', string> = { SK: '010', FK: '010', XK: '900' };

/** 原典のキー種別の表示名（Res_ja S5007/S5014/S5011/S5015）。 */
export const KEY_TYPE_LABELS: Record<string, string> = {
  PK: '一次識別子(PK)',
  SK: '二次識別子(SK)',
  FK: '外部キー(FK)',
  XK: 'インデックス(XK)',
};

/**
 * 構成要素のネイティブ順序値。原典のgetAttribute("SortKey")と同じく、
 * 属性が無いものは空文字列として扱い、コード単位の文字列比較で昇順になる。
 */
export function keyComponentOrder(component: ModelKeyComponent): string {
  return component.sortKey ?? '';
}

/**
 * キー一覧のネイティブ順。一覧の先頭は常にPK（原典では自動追加され一覧順が空のため
 * 自然に先頭になる。旧形式のWeb定義でPKの一覧順が欠けている場合も、表示だけPKを
 * 先頭に置く。保存データの配列順・メタデータは書き換えない）。PK以外はSortKey属性
 * 文字列の昇順・安定（同値・欠落は""扱いで元の配列順を保つ。Collections.sortと同じ）。
 */
export function nativeKeyListOrder(table: ModelTable): ModelKey[] {
  const primary = table.keys.filter((key) => key.type === 'PK');
  const others = table.keys
    .filter((key) => key.type !== 'PK')
    .map((key, index) => ({ key, index, order: key.sortKey ?? '' }))
    .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : a.index - b.index))
    .map((entry) => entry.key);
  return [...primary, ...others];
}

/** キーが表示上"*TOP"（一覧先頭の固定・一覧順編集不可）か。原典ではType==="PK"。 */
export function isTopKey(key: ModelKey): boolean {
  return key.type === 'PK';
}

/**
 * 当該キーを参照するテーブル関連。原典と同じ対応で、Relationshipの
 * TableKey1ID/TableKey2IDとテーブルIDの両方が一致するものだけを措定する。
 * キーにIDが無い（Web作成の旧形式キー等）場合、参照の措定はできないため空配列。
 * 関係の業務IDや名称ではなくキーIDで結ぶため、サンプル固有の値には依存しない。
 */
export function keyRelationships(
  relationships: ModelDocument['relationships'],
  tableId: string,
  key: ModelKey,
): ModelDocument['relationships'] {
  if (key.id === undefined) return [];
  return relationships.filter(
    (relation) =>
      (relation.from === tableId && String(relation.attributes.TableKey1ID ?? '') === key.id) ||
      (relation.to === tableId && String(relation.attributes.TableKey2ID ?? '') === key.id),
  );
}
/**
 * 構成変更（項目の追加・除去）が不可であるとき、その理由。UIの無効化と同じ根拠を
 * モデル側で持つ。原典の規則: 関係使用中は不可（S5586）、それ以外は可。
 */
export function keyCompositionBlock(
  relationships: ModelDocument['relationships'],
  tableId: string,
  key: ModelKey,
): string | undefined {
  return keyRelationships(relationships, tableId, key).length
    ? 'テーブル関連をともなうため、キー定義は変更できません。関連を削除してから変更してください。'
    : undefined;
}

function hasComponentMetadata(component: ModelKeyComponent): boolean {
  return (
    component.sortKey !== undefined ||
    component.ascDesc !== undefined ||
    (component.attributes !== undefined && Object.keys(component.attributes).length > 0)
  );
}

function keyHasMetadata(key: ModelKey): boolean {
  return (
    key.id !== undefined ||
    key.sortKey !== undefined ||
    key.components !== undefined ||
    (key.attributes !== undefined && Object.keys(key.attributes).length > 0)
  );
}

/**
 * 次のキーID。原典の新規追加と同じく、テーブル内の数値ID最大+1（整数で書かれたIDだけ
 * を数える。IDが無いキー・数値でないIDは無視）。PK補完（setPrimaryKeyFields）と
 * 新規キー追加（addTableKey）の双方で使う。
 *
 * 加算はNumberではなくBigIntで行う（RV-07）。2^53以上の整数ID（例:
 * "9007199254740992"。文字列schemaは受理する）はNumberではmax+1===maxとなり、
 * 同じIDを再生成して既存IDと衝突する。BigIntなら任意桁の10進整数を厳密に加算できる。
 * 旧実装のNumber往復検査との差も明確にする: 旧は2^53超で衝突したほか、約10^308超
 * （NumberがInfinityになる桁数）のIDを候補から漏らしていた。BigIntの受容は
 * 正準10進整数すべてを含む。
 *
 * 生成値はID文字数のschema上限（MODEL_ID_MAX_LENGTH）内でなければならない
 * （RV-08）。最大IDが上限桁すべて9（例: '9'.repeat(128)）のとき、max+1は上限を
 * 1桁超えて保存不能になるため、そのときだけ「未使用の最短の正準ID」へ落ちる。
 * 既存ID・関係参照はいずれの経路でも書き換えず、生成値は常にschema適合かつ未使用。
 * 上限内の未使用IDが見つからない場合はundefinedを返し、呼び出し側はテーブルを
 * 変えずに断念する（全IDを消し尽くすにはschema上限を超える個数のキーが必要で、
 * 実際の定義では到達しない保険）。
 */
function nextNativeKeyId(table: ModelTable): string | undefined {
  const used = new Set<string>();
  let max = 0n;
  for (const key of table.keys) {
    if (key.id === undefined) continue;
    used.add(key.id);
    // 正準な10進整数だけを数値最大の候補にする（"007"等の非正準表現・"X7"等の
    // 非数値は外す。生成値は正準表現なので、外れたIDと文字列として一致しない）。
    if (!/^-?\d+$/.test(key.id)) continue;
    const value = BigInt(key.id);
    if (value.toString() !== key.id) continue;
    if (value > max) max = value;
  }
  const next = (max + 1n).toString();
  if (next.length <= MODEL_ID_MAX_LENGTH && !used.has(next)) return next;
  // 上限桁のフォールバック: 1から順に、schema内で未使用の正準IDを探す。
  for (let n = 1n; n.toString().length <= MODEL_ID_MAX_LENGTH; n += 1n) {
    const candidate = n.toString();
    if (!used.has(candidate)) return candidate;
  }
  return undefined;
}

function withKey(table: ModelTable, key: ModelKey, next: ModelKey): ModelTable {
  return { ...table, keys: table.keys.map((item) => (item === key ? next : item)) };
}

/**
 * 新しいキーを追加する。typeは追加時にだけ決まり、以後変更しない（原典のルール）。
 * 既定値は原典の新規追加と同じ: ID=テーブル内の数値ID最大+1（数値でないID・無いIDは
 * 無視。schemaの文字数上限で最大+1を表現できないときは、未使用の最短の正準ID。
 * それも不可能ならテーブルを変えずに断念する。RV-08）、SortKeyはSK/FK="010"、
 * XK="900"（PKはテーブル作成時の自動追加専用のため追加しない）。空のキーは原典の
 * "*none"相当。PKの追加要求・未知の種別では元のテーブルをそのまま返す。
 */
export function addTableKey(table: ModelTable, type: string): ModelTable {
  if (!(type in NEW_KEY_LIST_ORDER)) return table;
  const id = nextNativeKeyId(table);
  if (id === undefined) return table;
  const key: ModelKey = {
    type,
    fields: [],
    id,
    sortKey: NEW_KEY_LIST_ORDER[type as keyof typeof NEW_KEY_LIST_ORDER],
    components: [],
  };
  return { ...table, keys: [...table.keys, key] };
}

/**
 * キーの構成に項目を1つ加える。原典のルールをモデル側でも検査する:
 * - 関係使用中のキーは不可（S5586）。
 * - 同じテーブルの項目で、まだ組み込まれていないものだけ可（S5595）。
 * componentsを導入・維持するときは必ずfieldsと整列させ、新構成要素のSortKeyは
 * 既存の整数最大+10を原典と同じ4桁ゼロ埋めで振る（欠番は原典と同じく保持）。
 * 9990超の採番や既存の混在桁幅で、新しく振った値の文字列比較順が配列順と
 * 矛盾する場合は、追加の機に全構成要素を配列順で一様な桁幅へ振り直す
 * （M08の項目SortKeyと同じ契約。矛盾しない通常の4桁の範囲では原典の値を
 * 1つも書き換えない。原典とのバイト列一致は主張しない）。
 * 数値でないSortKeyは原典ではparseIntが例外になるが、Webは0として耐える。
 * XKの新構成要素には原典と同じくAscDesc="A"を書く。すでに何もメタデータの無い
 * キーへ追加するときは、XKの"A"が必要な場合にだけ{field}整列付きでcomponentsを
 * 新設し、SortKeyは採番しない（Web作成キーの旧形を保つ）。
 */
export function addKeyComponent(
  relationships: ModelDocument['relationships'],
  table: ModelTable,
  key: ModelKey,
  fieldId: string,
): ModelTable {
  if (!table.keys.includes(key)) return table;
  if (keyCompositionBlock(relationships, table.id, key)) return table;
  if (!table.fields.some((field) => field.id === fieldId)) return table;
  if (key.fields.includes(fieldId)) return table;
  const existing = key.components ?? [];
  const existingEntries: ModelKeyComponent[] = existing.length
    ? existing
    : key.fields.map((field) => ({ field }));
  // 採番の種。キーか構成要素がすでに順序メタデータ（SortKey等）を持つときだけ、
  // 新構成要素にも原典と同じ採番を行う。持たないWeb作成キーには導入しない。
  const seedSortKeys = existing.length > 0 || keyHasMetadata(key);
  const lastNativeOrder = existingEntries.reduce(
    (max, component) => Math.max(max, Number.parseInt(component.sortKey ?? '0', 10) || 0),
    0,
  );
  const width = Math.max(MIN_NATIVE_COMPONENT_WIDTH, String(lastNativeOrder + 10).length);
  let nextSortKey = String(lastNativeOrder + 10).padStart(width, '0');
  let renumbered = existingEntries;
  // 追加後のSortKey値列（欠落は原典のgetAttributeと同じ""扱い）が配列順に対して
  // 非減少でなければ、文字列比較順（原典の表示順）が配列順と矛盾する。混在桁幅
  // （例: ["00010","9990"]）や9990超の折返し相当が該当し、この場合だけ追加の機に
  // 全構成要素を配列順で一様な桁幅へ振り直す。
  if (seedSortKeys) {
    const values = [...existingEntries.map((component) => component.sortKey ?? ''), nextSortKey];
    const agrees = values.every((value, index) => index === 0 || values[index - 1]! <= value);
    if (!agrees) {
      const uniform = Math.max(
        width,
        ...existingEntries.map((component) => (component.sortKey ?? '').length),
      );
      nextSortKey = String((existingEntries.length + 1) * 10).padStart(uniform, '0');
      renumbered = existingEntries.map((component, position) => ({
        ...component,
        sortKey: String((position + 1) * 10).padStart(uniform, '0'),
      }));
    }
  }
  const introduceComponents =
    key.components !== undefined || keyHasMetadata(key) || key.type === 'XK';
  const component: ModelKeyComponent = {
    field: fieldId,
    ...(seedSortKeys ? { sortKey: nextSortKey } : {}),
    ...(key.type === 'XK' ? { ascDesc: 'A' as const } : {}),
  };
  const components = [...renumbered, component];
  return withKey(table, key, {
    ...key,
    fields: [...key.fields, fieldId],
    ...(introduceComponents ? { components } : {}),
  });
}

/**
 * キーから構成要素を1つ除く。関係使用中のキーは不可（S5586）。残りの構成要素の
 * SortKey・AscDesc・未知属性は原典と同じく欠番のまま保持し、振り直さない。
 * 除外後、構成要素が1つもメタデータを持たなくなったキーではcomponents配列を外し、
 * 旧形式と同じ形へ戻す。
 */
export function removeKeyComponent(
  relationships: ModelDocument['relationships'],
  table: ModelTable,
  key: ModelKey,
  fieldId: string,
): ModelTable {
  if (!table.keys.includes(key)) return table;
  if (keyCompositionBlock(relationships, table.id, key)) return table;
  if (!key.fields.includes(fieldId)) return table;
  const remaining = (key.components ?? []).filter((component) => component.field !== fieldId);
  const keepComponents = remaining.some(hasComponentMetadata);
  const next: ModelKey = {
    ...key,
    fields: key.fields.filter((id) => id !== fieldId),
    // スプレッドで古いcomponentsを引き継がない。メタデータが残らないときは
    // 明示的に外して旧形式と同じ形へ戻す。
    components: keepComponents ? remaining : undefined,
  };
  return withKey(table, key, next);
}

/**
 * 構成要素の昇順/降順を切り替える。原典の昇降切替（S884）と同じく、メニュー追加も
 * 処理本体もキー種別の条件を持たないため、どのキー種別の構成要素でも、現在"A"なら
 * "D"へ、"D"なら"A"へ切り替える。属性が無い場合やA/D以外の値は原典でも変化しない
 * ため、何もせず元のテーブルを返す（未知の値を正規化しない・無い値を作らない）。
 * 新規追加時の既定"A"は従来どおりXKだけ（Modeler.java L25831-25839）。
 * 構成の並び順・SortKey・他の構成要素は変わらない。
 */
export function toggleKeyComponentDirection(
  table: ModelTable,
  key: ModelKey,
  fieldId: string,
): ModelTable {
  if (!table.keys.includes(key)) return table;
  // 原典の昇降切替（S884）は、メニュー追加（L7726-7734）も処理本体（L35197-35221）も
  // キー種別の条件を持たない。どのキー種別でも、現在"A"なら"D"へ、"D"なら"A"へ
  // 切り替える。属性が無い場合やA/D以外の値は原典でも変化しないため、何もせず
  // 元のテーブルを返す（未知の値を勝手に正規化しない）。
  const component = key.components?.find((item) => item.field === fieldId);
  const current = component?.ascDesc;
  if (current !== 'A' && current !== 'D') return table;
  const flipped = current === 'A' ? 'D' : 'A';
  return withKey(table, key, {
    ...key,
    components: (key.components ?? []).map((item) =>
      item.field === fieldId ? { ...item, ascDesc: flipped } : item,
    ),
  });
}

/**
 * 項目の削除が不可であるとき、その理由。原典の項目削除（deleteNodeのTableField枝、
 * Modeler.java 20934付近）は、このテーブルのいずれかのキーに含まれる項目の削除を
 * 拒否する（S3858「この項目はこのテーブルのいずれかのキーに含まれているため、
 * 削除できません。」）。キーに含まれない項目は、キーが関係で使われていようと
 * いまいと、この検査の対象外（構成からの除去は別のキー側操作が担う）。
 */
export function fieldDeleteBlock(table: ModelTable, fieldId: string): string | undefined {
  return table.keys.some((key) => key.fields.includes(fieldId))
    ? 'この項目はこのテーブルのいずれかのキーに含まれているため、削除できません。'
    : undefined;
}

/**
 * 主キーの構成を置き換える（Webの既存PKチェックボックスの経路）。関係使用中のPKは
 * 構成変更が不可のため（S5586と同じ規則。keyCompositionBlock）、この変換は何も
 * せず元のテーブルをそのまま返す。それ以外では、既存のPKキーオブジェクトの
 * メタデータ（id/sortKey/attributes）と他キーを保ったまま、fieldsだけを入れ替え、
 * componentsを整列させ直す（外れた構成要素は除去、加わった項目は{field}だけの
 * 要素として追加。昇降・採番はこの経路では導入しない）。
 * PKが無いテーブルでは原典の自動追加相当（一覧順=""）で新設する。IDは既存キーと
 * 重複しない未使用の数値（原典の新規追加と同じ最大+1。キーが無い新規テーブルなら"1"。
 * schemaの文字数上限で最大+1を表現できないときは、未使用の最短の正準ID。それも
 * 不可能ならテーブルを変えずに断念する。RV-08）。
 * PKが複数ある異常な入力では最初のPKだけを更新し、他は触らない。
 */
export function setPrimaryKeyFields(
  relationships: ModelDocument['relationships'],
  table: ModelTable,
  fields: string[],
): ModelTable {
  const current = table.keys.find((key) => key.type === 'PK');
  if (!current) {
    // 原典の自動追加相当（一覧順=""）。IDは既存キーと重複しない未使用の数値
    // （テーブル内の数値ID最大+1。新規のキー無しテーブルなら"1"）。
    const id = nextNativeKeyId(table);
    if (id === undefined) return table;
    return {
      ...table,
      keys: [...table.keys, { type: 'PK', fields, id, sortKey: '' }],
    };
  }
  if (keyCompositionBlock(relationships, table.id, current)) return table;
  const components = fields.map((field) => {
    const existing = (current.components ?? []).find((component) => component.field === field);
    return existing ?? { field };
  });
  const keepComponents = current.components !== undefined || components.some(hasComponentMetadata);
  return withKey(table, current, {
    ...current,
    fields,
    components: keepComponents ? components : undefined,
  });
}
