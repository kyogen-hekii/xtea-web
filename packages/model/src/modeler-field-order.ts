import type { ModelDocument, ModelField, ModelTable } from './application';

/**
 * テーブル項目の並替を、UIに依存しない純粋なモデル変換として提供する。
 *
 * 原典の並び順（Modeler 1.4.50 / TableField.HTML L36「一覧上で行を上下にドラッグすることで並び順を変更できます」）
 * は、各TableField要素のSortKey属性、実行仕様(.xeaf)では各Field要素のOrder属性で表現される。
 * 固定ソースでは XeadNode.compareTo が属性文字列をそのまま比較し、保存時に
 * updateFieldSortKey() が表示順へ 0010,0020,… と採番し直す（Modeler.java 8747, 19693）。
 * Web定義は配列順が並び順の一意の情報源で、旧式由来のテーブルはfield.attributesに
 * 同じ属性名でネイティブ順序を持つ。両者を常に一致させるのがこの変換の契約である。
 */

export type FieldMoveDirection = 'up' | 'down';

/** 旧形式が項目ごとに持つ並び順属性。設計.xeadはTableField@SortKey、実行.xeafはField@Order。 */
export type NativeFieldOrderAttribute = 'SortKey' | 'Order';

/** 原典のgetFormattedNumberStringと同じ最小4桁ゼロ埋め。 */
const MIN_NATIVE_ORDER_WIDTH = 4;

/**
 * 文書種別から、その形式のネイティブ順序属性を決める。属性の有無や内容から推測しない。
 * 取込元の形式（.xead設計 / .xeaf実行）だけが信頼できる文脈であり、どちらの形式でも
 * 保護対象でない属性（相手形式の属性や未知の属性）が項目に付いていることがあるため、
 * 呼び出し側が持つ文書種別をそのまま渡させる。
 */
export function nativeFieldOrderAttributeFor(
  kind: ModelDocument['kind'],
): NativeFieldOrderAttribute {
  return kind === 'design' ? 'SortKey' : 'Order';
}

/**
 * 採番に使う桁幅。表の中では常に同じ幅を使い、属性文字列の辞書順が数値順と一致する状態を
 * スキーマ上限（2000項目＝最大値20000）まで保つ。最小幅は原典と同じ4桁。
 * 999項目までは原典と同じ4桁表現、1000項目以上では5桁へ広げる。
 *
 * 既知の限界（原典との差）: 原典のgetFormattedNumberStringは9990を超えると下4桁へ
 * 折り返して順序を壊す。この変換は折り返さず桁を広げるため、1000項目以上の表では
 * 原典が書くバイト列と一致しない。ただし幅が表内で統一されているため、原典の
 * 文字列比較でも昇順に読める。1表内で幅が混在する値は書かない。
 */
function nativeOrderWidth(fieldCount: number): number {
  return Math.max(MIN_NATIVE_ORDER_WIDTH, String(fieldCount * 10).length);
}

function formatNativeOrder(position: number, width: number): string {
  return String(position).padStart(width, '0');
}

function carriesNativeOrder(table: ModelTable, attribute: NativeFieldOrderAttribute): boolean {
  return table.fields.some((field) => (field.attributes[attribute] ?? '') !== '');
}

/**
 * 項目IDが指す位置。見つからない場合は-1。
 */
export function tableFieldIndex(table: ModelTable, fieldId: string): number {
  return table.fields.findIndex((field) => field.id === fieldId);
}

/** 上下移動が可能か。先頭・末尾・空テーブル・1項目・未知IDでは移動しない。 */
export function canMoveTableField(
  table: ModelTable,
  fieldId: string,
  direction: FieldMoveDirection,
): boolean {
  const index = tableFieldIndex(table, fieldId);
  if (index < 0) return false;
  return direction === 'up' ? index > 0 : index < table.fields.length - 1;
}

/**
 * 項目を1つ上（または下）へ移動した新しいテーブルを返す。
 *
 * `nativeOrder`は呼び出し側が文書種別から決めて渡す（nativeFieldOrderAttributeFor）。
 * 推測はしない:
 * - テーブルのいずれかの項目がその属性を持つ場合、原典の保存時採番と同じ
 *   0010,0020,… を新しい配列順で全項目へ振り直し、属性と配列順を一致させる。
 *   部分的にしか属性がないテーブルでは、欠けた項目に補って全項目で一貫させる。
 * - 1項目も持たないWeb作成のテーブルには新たな属性を導入しない（配列順が唯一の並び順）。
 * - 指定された属性以外（相手形式の属性や未知の保存属性）は、値がどのような並びで
 *   あっても1つも書き換えない。曖昧な混在ケースでは、この形式の順序だけを更新し、
 *   他の属性は未知のメタデータとして保持する。
 *
 * 項目のID・別名・型・参照・キー構成とキー構成順・スクリプト・残りの属性は並替で
 * 変わらない。keys/references/scripts/attributes/positionは元のオブジェクトを
 * 参照のまま保持する。境界外・未知ID・移動不要な入力では元のテーブルをそのまま返す。
 * 入力のテーブルと項目オブジェクトは決して書き換えない。
 */
export function moveTableField(
  table: ModelTable,
  fieldId: string,
  direction: FieldMoveDirection,
  nativeOrder: NativeFieldOrderAttribute,
): ModelTable {
  if (!canMoveTableField(table, fieldId, direction)) return table;
  const index = tableFieldIndex(table, fieldId);
  const target = direction === 'up' ? index - 1 : index + 1;
  const fields = [...table.fields];
  const [moved] = fields.splice(index, 1);
  fields.splice(target, 0, moved!);
  if (!carriesNativeOrder(table, nativeOrder)) return { ...table, fields };
  return { ...table, fields: renumberNativeFieldOrder(fields, nativeOrder) };
}

/** Reconcile ordered projected fields with the native sort attribute before export. */
export function renumberNativeFieldOrder(
  fields: ModelField[],
  nativeOrder: NativeFieldOrderAttribute,
): ModelField[] {
  const width = nativeOrderWidth(fields.length);
  return fields.map((field, position) => ({
    ...field,
    attributes: {
      ...field.attributes,
      [nativeOrder]: formatNativeOrder((position + 1) * 10, width),
    },
  }));
}
