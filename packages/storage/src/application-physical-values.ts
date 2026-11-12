import type { SQLInputValue } from 'node:sqlite';
import {
  dataTypeProblem,
  nativeBinaryType,
  parseFiniteFloat32,
  type ModelField,
} from '@xtea/model';
import { StorageError } from './errors';
import { sqlValue } from './legacy-data';

/** Application-native fields have their own byte-object adapter. This is not an
 * extension of the Derby xtea-data file's FOR BIT DATA scalar type contract. */
export function applicationTypeProblem(field: Pick<ModelField, 'type' | 'size' | 'scale'>) {
  if (['DOUBLE', 'REAL', 'TIMETZ', 'TIMESTAMPTZ'].includes(field.type)) return null;
  if (!nativeBinaryType(field.type) && field.type !== 'CLOB') return dataTypeProblem(field);
  if (
    !Number.isSafeInteger(field.size) ||
    field.size < 0 ||
    !Number.isSafeInteger(field.scale) ||
    field.scale < 0
  )
    return '桁数定義が不正です。';
  return null;
}

/** XFUtility:902–923: native field/operation writes turn an internal numeric
 * empty string into zero. Keep this OUTSIDE applicationSqlValue/sqlValue so
 * legacy import, raw SQL, quoted SQL literals and generic inputs stay strict.
 * Never mutate the field's internal value used by scripts/group comparison. */
export function nativeFieldWriteValue(
  field: Pick<ModelField, 'type'>,
  value: string | null,
): string | null {
  return value === '' &&
    [
      'SMALLINT',
      'INTEGER',
      'BIGINT',
      'DECIMAL',
      'NUMERIC',
      'REAL',
      'FLOAT',
      'DOUBLE',
      'DOUBLE PRECISION',
    ].includes(field.type)
    ? '0'
    : value;
}

/** The scalar transport is canonical Base64 of the actual stored bytes. It is
 * never the script-facing native value. SQL NULL and an empty BLOB are distinct. */
export function applicationSqlValue(field: ModelField, value: string | null): SQLInputValue {
  if (field.type === 'CLOB') {
    const problem = applicationTypeProblem(field);
    if (problem) throw new StorageError(field.id + ': ' + problem, 422);
    if (value === null && !field.nullable)
      throw new StorageError(field.id + ': NULLにできない項目です。', 422);
    if (value !== null && field.size > 0 && value.length > field.size)
      throw new StorageError(field.id + ': 入力桁数を超えています。', 422);
    return value;
  }
  if (['DOUBLE', 'REAL', 'TIMETZ', 'TIMESTAMPTZ'].includes(field.type)) {
    if (value === null) {
      if (!field.nullable) throw new StorageError(field.id + ': NULLにできない項目です。', 422);
      return null;
    }
    const floating = ['DOUBLE', 'REAL'].includes(field.type);
    const valid = floating
      ? /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) &&
        Number.isFinite(field.type === 'REAL' ? parseFiniteFloat32(value) : Number(value))
      : /^(?:\d{4}-\d{2}-\d{2}[ T])?(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/.test(
          value,
        ) &&
        (field.type === 'TIMESTAMPTZ') === /^\d{4}-/.test(value) &&
        (!/^\d{4}-/.test(value) ||
          (Number.isFinite(Date.parse(value.slice(0, 10) + 'T00:00:00Z')) &&
            new Date(value.slice(0, 10) + 'T00:00:00Z').toISOString().slice(0, 10) ===
              value.slice(0, 10)));
    if (!valid) throw new StorageError(field.id + ': 型と値が一致しません。', 422);
    // SQLite REAL stores IEEE numeric values; timezone values retain their offset in TEXT.
    return floating ? (field.type === 'REAL' ? parseFiniteFloat32(value) : Number(value)) : value;
  }
  if (!nativeBinaryType(field.type))
    return sqlValue(
      {
        name: field.id,
        type: field.type as Parameters<typeof sqlValue>[0]['type'],
        size: field.size,
        scale: field.scale,
        nullable: field.nullable,
      },
      value,
    );
  const problem = applicationTypeProblem(field);
  if (problem) throw new StorageError(field.id + ': ' + problem, 422);
  if (value === null) {
    if (!field.nullable) throw new StorageError(field.id + ': NULLにできない項目です。', 422);
    return null;
  }
  const bytes = Buffer.from(value, 'base64');
  if (bytes.toString('base64') !== value)
    throw new StorageError(field.id + ': Base64の形式が正しくありません。', 422);
  if (['BINARY', 'VARBINARY'].includes(field.type) && field.size > 0 && bytes.length > field.size)
    throw new StorageError(field.id + ': バイナリの入力桁数を超えています。', 422);
  return bytes;
}

/** String(Buffer) decodes as UTF-8 and can make distinct binary keys equal. */
export function comparableSqlValue(value: SQLInputValue): string {
  return ArrayBuffer.isView(value)
    ? 'bytes:' + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')
    : String(value);
}
