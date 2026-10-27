import type { SQLInputValue } from 'node:sqlite';
import { dataTypeProblem, nativeBinaryType, type ModelField } from '@xtea/model';
import { StorageError } from './errors';
import { sqlValue } from './legacy-data';

/** Application-native fields have their own byte-object adapter. This is not an
 * extension of the Derby xtea-data file's FOR BIT DATA scalar type contract. */
export function applicationTypeProblem(field: Pick<ModelField, 'type' | 'size' | 'scale'>) {
  if (!nativeBinaryType(field.type)) return dataTypeProblem(field);
  if (
    !Number.isSafeInteger(field.size) ||
    field.size < 0 ||
    !Number.isSafeInteger(field.scale) ||
    field.scale < 0
  )
    return '桁数定義が不正です。';
  return null;
}

/** The scalar transport is canonical Base64 of the actual stored bytes. It is
 * never the script-facing native value. SQL NULL and an empty BLOB are distinct. */
export function applicationSqlValue(field: ModelField, value: string | null): SQLInputValue {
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
