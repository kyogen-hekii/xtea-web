import type { ModelField, ModelFunction, ModelTable, ScriptDialogField } from '@xtea/model';
import { primaryKey } from '@xtea/model';

/** Original XF300_KeyInputDialog texts (Res_ja of the pinned 1.3.34 driver source). */
export const KEY_INPUT_GUIDE = '＊キー値を入力して「OK」を押してください。';
export const KEY_NOT_FOUND = '＊指定されたキー値を持つデータが存在しません。';
export const KEY_NULL_REJECTED = '正しい値を指定してください。';
/** Shown when every key was supplied by the caller and the record is still missing (FunctionError38). */
export const KEY_RECORD_UNPROCESSABLE = '選択されたデータは現時点で処理できません。';
/** FunctionError5: an explicit Java null in the key map dereferences in the original null check
 * and cancels the frame through cancelWithException (rollback + RETURN_CODE 99). */
export const KEY_CANCELLED = 'エラーが発生しました。処理はキャンセルされます。';

/** Numeric basic types (getBasicTypeOf); their null value is the integer 0. */
export const NUMERIC_KEY_TYPES = [
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'DOUBLE',
  'FLOAT',
  'DOUBLE PRECISION',
  'REAL',
];

/** Primary-key fields of the header table in the function's key order. */
export function headerKeyFields(fn: ModelFunction, table: ModelTable): ModelField[] {
  const keys = fn.headerKeys.length ? fn.headerKeys : primaryKey(table);
  return keys.map((key) => {
    const field = table.fields.find((item) => item.id === key);
    if (!field) throw new Error('見出しキーの項目が定義にありません: ' + key);
    return field;
  });
}

/** The original check is `parmMap value.equals(field.getNullValue())` on Java types: only the
 * boxed Integer 0 equals the numeric null value and only "" equals the text one. Web number 0 is
 * mapped to Integer 0 because reachable Nashorn integer literals and JDBC INTEGER keys use that
 * box; string "0" remains supplied. Decimal-literal Double provenance is a separately recorded
 * compatibility prerequisite because JSON/ECMAScript values alone do not retain the Java box. */
export function isNullKeyValue(field: ModelField, value: unknown): boolean {
  if (value == null) return false;
  if (typeof value === 'number') return NUMERIC_KEY_TYPES.includes(field.type) && value === 0;
  if (typeof value === 'string') return !NUMERIC_KEY_TYPES.includes(field.type) && value === '';
  return false;
}

function keyDialogType(field: ModelField): ScriptDialogField['type'] {
  if (NUMERIC_KEY_TYPES.includes(field.type)) return 'NUMERIC';
  if (field.type === 'DATE') return 'DATE';
  if (/^(CHAR|VARCHAR|LONG VARCHAR)$/.test(field.type)) return 'ALPHA';
  return 'KANJI';
}

/** One editable field per key, like the original dialog; the last attempt pre-fills a retry. */
export function keyDialogFields(
  fields: ModelField[],
  lastValues: Record<string, unknown> = {},
): ScriptDialogField[] {
  return fields.map((field) => {
    const numeric = keyDialogType(field) === 'NUMERIC';
    const value = Object.hasOwn(lastValues, field.id) ? lastValues[field.id]! : numeric ? 0 : '';
    return {
      key: field.id,
      caption: field.name || field.id,
      type: keyDialogType(field),
      area: 0,
      editable: true,
      size: field.size,
      decimal: field.scale,
      value,
      comment: '',
      items: [],
    };
  });
}

/** The original OK handler: a field whose internal value equals the text null value "" rejects
 * the attempt (FunctionError23, dialog stays open) — an untouched numeric field reads back "0",
 * so it is accepted and simply searches for zero. Entered keys travel as the dialog's strings.
 * Missing entries fall back to the offered defaults, mirroring the reusable dialog fields. */
export function acceptKeyValues(
  fields: ModelField[],
  values: Record<string, unknown>,
  fallback: Record<string, unknown> = {},
): Record<string, string> {
  const entered: Record<string, string> = {};
  for (const field of fields) {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : fallback[field.id];
    if (value != null && typeof value === 'object') throw new Error(KEY_NULL_REJECTED);
    const text = value == null ? '' : String(value);
    const internal = NUMERIC_KEY_TYPES.includes(field.type) && text === '' ? '0' : text;
    if (internal === '') throw new Error(KEY_NULL_REJECTED);
    entered[field.id] = internal;
  }
  return entered;
}
