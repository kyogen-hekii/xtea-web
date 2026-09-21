import type { ModelField, ModelFunction, ModelTable, ScriptDialogField } from '@xtea/model';
import { primaryKey } from '@xtea/model';

/** Original XF300_KeyInputDialog texts (Res_ja of the pinned 1.3.34 driver source). */
export const KEY_INPUT_GUIDE = '＊キー値を入力して「OK」を押してください。';
export const KEY_NOT_FOUND = '＊指定されたキー値を持つデータが存在しません。';
export const KEY_NULL_REJECTED = '正しい値を指定してください。';
/** Shown when every key was supplied by the caller and the record is still missing (FunctionError38). */
export const KEY_RECORD_UNPROCESSABLE = '選択されたデータは現時点で処理できません。';

/** Numeric columns treat zero as their null value, strings and dates the empty text (XFUtility). */
const NUMERIC_KEY_TYPES = [
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'DOUBLE',
  'FLOAT',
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

/** Original nullValue comparison: 0 for numerics, empty text otherwise; unset values count too. */
export function isNullKeyValue(field: ModelField, value: unknown): boolean {
  if (value == null) return true;
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean')
    return false;
  const text = String(value);
  if (NUMERIC_KEY_TYPES.includes(field.type)) return text === '' || Number(text) === 0;
  return text === '';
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

/** Rejects null-valued keys the way the original OK handler does; returns the entered key map
 * with the original internal value types (numbers for numeric columns, text otherwise).
 * Missing entries fall back to the offered defaults, mirroring the reusable dialog fields. */
export function acceptKeyValues(
  fields: ModelField[],
  values: Record<string, unknown>,
  fallback: Record<string, unknown> = {},
): Record<string, string | number | boolean> {
  const entered: Record<string, string | number | boolean> = {};
  for (const field of fields) {
    const value = Object.hasOwn(values, field.id) ? values[field.id] : fallback[field.id];
    if (isNullKeyValue(field, value)) throw new Error(KEY_NULL_REJECTED);
    if (
      value !== '' &&
      typeof value !== 'string' &&
      typeof value !== 'number' &&
      typeof value !== 'boolean'
    )
      throw new Error(KEY_NULL_REJECTED);
    const text = String(value);
    if (!NUMERIC_KEY_TYPES.includes(field.type)) {
      entered[field.id] = text;
      continue;
    }
    if (['SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type)) {
      // Beyond double precision a JSON number would no longer identify the row; keep the text.
      if (
        /^-?\d+$/.test(text) &&
        (BigInt(text) > 9007199254740991n || BigInt(text) < -9007199254740991n)
      ) {
        entered[field.id] = text;
        continue;
      }
    }
    entered[field.id] = Number(text);
  }
  return entered;
}
