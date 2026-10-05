import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  primaryKey,
  fieldOptionDefinition,
  type ModelDocument,
  type ModelField,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { StorageError } from './errors';
import { sqlValue } from './legacy-data';

/** Shared value and referential checks for screen writes and script evaluators. */
export function fail(message: string, field?: string): never {
  throw new StorageError(message, 422, field);
}

export function wire(value: SQLOutputValue | undefined, trim = false): string | null {
  return value == null
    ? null
    : value instanceof Uint8Array
      ? Buffer.from(value).toString('base64')
      : trim
        ? String(value).trimEnd()
        : String(value);
}

export function normalized(
  table: ModelTable,
  values: RecordValues,
  skip: string[] = [],
): RecordValues {
  const result: RecordValues = {};
  for (const key of Object.keys(values))
    if (!table.fields.some((field) => field.id === key)) fail('定義にない項目です: ' + key);
  for (const field of table.fields.filter((field) => !field.virtual && !skip.includes(field.id))) {
    result[field.id] = normalizeFieldValue(
      field,
      values[field.id] ?? null,
      primaryKey(table).includes(field.id),
    );
  }
  return result;
}

export function normalizeFieldValue(
  field: ModelField,
  input: string | null,
  isKey = false,
): string | null {
  let value = input;
  if (
    value !== null &&
    ['DECIMAL', 'NUMERIC'].includes(field.type) &&
    /^-?\d+(\.\d+)?$/.test(value)
  ) {
    const [whole, fraction = ''] = value.split('.');
    if (fraction.length <= field.scale)
      value = whole + (field.scale ? '.' + fraction.padEnd(field.scale, '0') : '');
  }
  if (
    value !== null &&
    ['SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type) &&
    field.size > 0 &&
    value.replace(/^-/, '').length > field.size
  )
    fail(field.name + ': 入力桁数を超えています。', field.id);
  const option = fieldOptionDefinition(field);
  const booleanValue =
    option?.kind === 'boolean' &&
    value !== null &&
    option.values.some((item) =>
      field.type === 'CHAR' ? item.trimEnd() === value.trimEnd() : item === value,
    );
  if ((!field.nullable || isKey) && (value === null || (!value.trim() && !booleanValue)))
    fail(field.name + 'を入力してください。', field.id);
  if (value !== null && (Buffer.from(value).toString('utf8') !== value || value.includes('\0')))
    fail(field.name + ': 文字を確認してください。', field.id);
  try {
    const padded = value !== null && field.type === 'CHAR' ? value.padEnd(field.size) : value;
    sqlValue(
      {
        name: field.id,
        type: field.type as Parameters<typeof sqlValue>[0]['type'],
        size: field.size,
        scale: field.scale,
        nullable: field.nullable,
      },
      padded,
    );
    return padded;
  } catch (error) {
    if (error instanceof StorageError) fail(field.name + ': ' + error.message, field.id);
    throw error;
  }
}

export function validateUniqueKeys(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
  before?: RecordValues | null,
  skip: string[] = [],
) {
  const from = quote(physicalTable(db, document.id, table.id));
  for (const key of table.keys.filter((key) => ['PK', 'SK'].includes(key.type))) {
    if (key.fields.some((id) => values[id] == null || skip.includes(id))) continue;
    const where = key.fields.map((id) => quote(id) + ' = ?').join(' AND ');
    const exclude = before
      ? keyCondition(
          table,
          Object.fromEntries(primaryKey(table).map((id) => [id, before[id] ?? null])),
        )
      : null;
    const duplicate = db
      .prepare(
        'SELECT 1 FROM ' +
          from +
          ' WHERE ' +
          where +
          (exclude ? ' AND NOT (' + exclude.sql + ')' : ''),
      )
      .get(
        ...key.fields.map((id) => boundValue(table, id, values[id]!)),
        ...(exclude?.params ?? []),
      );
    if (duplicate) throw new StorageError('キーが重複しています。', 422, key.fields[0]);
  }
}

export function boundValue(
  table: ModelTable,
  fieldId: string,
  value: string | null,
): SQLInputValue {
  const field = table.fields.find((field) => field.id === fieldId);
  if (!field || field.virtual) fail('物理項目がありません: ' + fieldId);
  return sqlValue(
    {
      name: field.id,
      type: field.type as Parameters<typeof sqlValue>[0]['type'],
      size: field.size,
      scale: field.scale,
      nullable: field.nullable,
    },
    value !== null && field.type === 'CHAR' ? value.padEnd(field.size) : value,
  );
}

export function keyCondition(table: ModelTable, key: RecordValues) {
  const keys = primaryKey(table);
  if (Object.keys(key).length !== keys.length || keys.some((id) => key[id] == null))
    fail('レコードのキーを確認してください。');
  return {
    sql: keys.map((id) => quote(id) + ' = ?').join(' AND '),
    params: keys.map((id) => boundValue(table, id, key[id]!)),
  };
}

export function validateReferences(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
) {
  for (const reference of table.references) {
    const target = document.tables.find((item) => item.id === reference.target)!;
    const targetKeys = reference.targetFields.length ? reference.targetFields : primaryKey(target);
    const local = reference.fields.map((id) =>
      id.includes('.') ? id.slice(id.indexOf('.') + 1) : id,
    );
    if (
      local.every((id) => values[id] == null || values[id] === '') ||
      local.some(
        (id) =>
          table.fields.find((field) => field.id === id)?.nullable &&
          (values[id] == null || values[id] === ''),
      )
    )
      continue;
    const params = local.map((id, index) =>
      boundValue(target, targetKeys[index]!, values[id] ?? null),
    );
    if (reference.attributes.Acyclic === 'true' && target.id === table.id) {
      const visited = new Set([JSON.stringify(targetKeys.map((id) => values[id] ?? null))]);
      let next = local.map((id) => values[id] ?? null);
      while (next.every((value) => value != null && value !== '')) {
        const key = JSON.stringify(next);
        if (visited.has(key)) fail('参照関係が循環しています。', local[0]);
        visited.add(key);
        const statement = db.prepare(
          'SELECT ' +
            local.map(quote).join(',') +
            ' FROM ' +
            quote(physicalTable(db, document.id, table.id)) +
            ' WHERE ' +
            targetKeys.map((id) => quote(id) + ' = ?').join(' AND '),
        );
        statement.setReadBigInts(true);
        const row = statement.get(
          ...next.map((value, index) => boundValue(table, targetKeys[index]!, value)),
        );
        if (!row) break;
        next = local.map((id) =>
          wire(row[id], table.fields.find((field) => field.id === id)?.type === 'CHAR'),
        );
      }
    }
    if (
      reference.attributes.Optional !== 'T' &&
      !db
        .prepare(
          'SELECT 1 FROM ' +
            quote(physicalTable(db, document.id, target.id)) +
            ' WHERE ' +
            targetKeys.map((id) => quote(id) + ' = ?').join(' AND '),
        )
        .get(...params)
    )
      fail('参照先の' + target.name + 'が見つかりません。', local[0]);
  }
}

export function guardDelete(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  values: RecordValues,
) {
  for (const from of document.tables)
    for (const ref of from.references.filter((ref) => ref.enforce && ref.target === table.id)) {
      const keys = ref.targetFields.length ? ref.targetFields : primaryKey(table);
      const local = ref.fields.map((id) => (id.includes('.') ? id.slice(id.indexOf('.') + 1) : id));
      const params = local.map((id, index) => boundValue(from, id, values[keys[index]!] ?? null));
      if (
        db
          .prepare(
            'SELECT 1 FROM ' +
              quote(physicalTable(db, document.id, from.id)) +
              ' WHERE ' +
              local.map((id) => quote(id) + ' = ?').join(' AND '),
          )
          .get(...params)
      )
        throw new StorageError(from.name + 'から参照されているため削除できません。', 409);
    }
}
