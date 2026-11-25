import {
  isLongTransfer,
  nativeBinaryType,
  primaryKey,
  validateInputFieldValue,
  type ModelField,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ScriptDialogField,
  type ScriptParameters,
} from '@xtea/model';
import { StorageError } from './errors';
import { applicationSqlValue } from './application-physical-values';
import { normalizeFieldValue } from './application-record-values';

export const HEADER_KEY_GUIDE = '＊キー値を入力して「OK」を押してください。';
export const HEADER_KEY_EMPTY = '正しい値を指定してください。';
export const HEADER_KEY_NOT_FOUND = '＊指定されたキー値を持つデータが存在しません。';

const numericTypes = new Set([
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'DECIMAL',
  'NUMERIC',
  'DOUBLE',
  'FLOAT',
  'DOUBLE PRECISION',
  'REAL',
]);
const numeric = (field: Pick<ModelField, 'type'>) => numericTypes.has(field.type);

export function headerKeyFields(fn: ModelFunction, table: ModelTable) {
  return (fn.headerKeys.length ? fn.headerKeys : primaryKey(table)).map((id) => {
    const field = table.fields.find((item) => item.id === id);
    if (!field) throw new StorageError('見出しキーの項目がありません: ' + id, 422);
    return field;
  });
}

/** XF300:1270–1277 compares the supplied object to the basic-type sentinel
 * (XFUtility:360–372,843–888), BEFORE text/SQL conversion. ADR 0007 replaces
 * Integer/Double boxing only: Web numeric zero is missing; string "0" is not.
 * Do not reuse reference/component isNull predicates here. */
export function missingHeaderKey(field: Pick<ModelField, 'type'>, value: unknown) {
  if (value === undefined) return true;
  if (numeric(field)) return typeof value === 'number' && value === 0;
  if (nativeBinaryType(field.type) || field.type === 'CLOB') return false;
  return value === '';
}

/** Only this admission fault belongs to the native fetch catch. Other validation
 * failures are still Web refusals, and the public adapter still propagates 422. */
export class NullHeaderKey extends StorageError {
  constructor(field: string) {
    super('見出しキーにNULLは指定できません: ' + field, 422, field);
  }
}

/** XF300:8396–8403 / XFUtility:919–945: form the search operand from an
 * initialized header cell, not the supplied arguments or a write value. */
export function initializedHeaderSearchValue(header: ModelField, detail: ModelField) {
  if (header.type === 'DATE') return null;
  return numeric(header) ? headerKeySqlValue(detail, '0') : '';
}

/** Qualified PRESENCE wins, including explicit NULL. Native XF300 dereferences
 * NULL in equals; never silently select using the bare value. */
export function suppliedHeaderKeys(
  table: ModelTable,
  fields: ModelField[],
  parameters: ScriptParameters,
) {
  const key: RecordValues = {};
  let required = false;
  for (const field of fields) {
    const source = table.id + '.' + field.id;
    const value = Object.hasOwn(parameters, source) ? parameters[source] : parameters[field.id];
    if (value === null) throw new NullHeaderKey(field.id);
    if (missingHeaderKey(field, value)) {
      required = true;
      continue;
    }
    if (!isLongTransfer(value) && !['string', 'number', 'boolean'].includes(typeof value))
      throw new StorageError('見出しキーを指定してください: ' + field.id, 422, field.id);
    if (typeof value === 'number' && !Number.isFinite(value))
      throw new StorageError('見出しキーの数値を確認してください: ' + field.id, 422, field.id);
    key[field.id] = isLongTransfer(value) ? value.$xteaLong : String(value);
  }
  return { key, required };
}

/** XF300_KeyInputDialog creates all key controls, initially empty, rather than
 * pre-filling a caller's partial key (XF300:8877–8890). Retry keeps the controls. */
export function headerKeyDialogFields(
  fields: ModelField[],
  previous: RecordValues = {},
): ScriptDialogField[] {
  return fields.map((field) => ({
    key: field.id,
    caption: field.name || field.id,
    type: numeric(field) ? 'NUMERIC' : field.type === 'DATE' ? 'DATE' : 'KANJI',
    area: 0,
    editable: true,
    // Binary key transport is Base64; storage sizes count bytes, not characters.
    size: nativeBinaryType(field.type)
      ? field.size > 0
        ? Math.ceil(field.size / 3) * 4
        : 10000
      : field.size,
    decimal: field.scale,
    value: previous[field.id] ?? '',
    comment: '',
    items: [],
  }));
}

/** Header controls return exact text (XF300:4481–4495; XFUtility:5098–5117),
 * NOT XFInputDialog's Integer/Float getValue. Keep BIGINT and decimal precision.
 * This validator is enabled only by the server-owned header-key wait. */
export function validateHeaderKeyDialogValue(
  field: ScriptDialogField,
  value: unknown,
  definition?: ModelField,
) {
  if (field.type !== 'NUMERIC') {
    const text = validateInputFieldValue(field, value);
    if (definition && nativeBinaryType(definition.type))
      applicationSqlValue(definition, String(text));
    return text;
  }
  if (typeof value !== 'string' && typeof value !== 'number')
    throw new Error(field.caption + 'の値・型を確認してください。');
  const text = String(value);
  if (
    text &&
    (!/^-?\d+(\.\d+)?$/.test(text) ||
      !Number.isFinite(Number(text)) ||
      (text.split('.')[1]?.length ?? 0) > field.decimal ||
      (field.size > 0 && text.replace(/[-.]/g, '').length > field.size))
  )
    throw new Error(field.caption + 'の値・型・桁数を確認してください。');
  // XFTextField.getStringNumber:5054–5094 supplies zero text for a blank number.
  const internal = text || (field.decimal ? '0.' + '0'.repeat(field.decimal) : '0');
  if (definition) applicationSqlValue(definition, headerKeySqlValue(definition, internal));
  return internal;
}

export function acceptedHeaderKeys(fields: ModelField[], values: ScriptParameters): RecordValues {
  const key: RecordValues = {};
  for (const field of fields) {
    const value = values[field.id];
    const text = value == null ? '' : String(value);
    // Empty binary is an actual zero-length BLOB, not an absent text key.
    if (missingHeaderKey(field, text)) throw new StorageError(HEADER_KEY_EMPTY, 422, field.id);
    key[field.id] = numeric(field) && text === '' ? '0' : text;
  }
  return key;
}

/** XFUtility.getTableOperationValue:904–923 converts a supplied numeric empty
 * STRING to zero only for SQL. It is not a missing-key signal. */
export function headerKeySqlValue(field: ModelField, value: string | null) {
  return numeric(field) ? normalizeFieldValue(field, value === '' ? '0' : value, true) : value;
}
