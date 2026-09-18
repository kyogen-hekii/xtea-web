import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
import type {
  RuntimeDefinition,
  RuntimeRecord,
  RuntimeList,
  RuntimeDetail,
  RuntimeActivity,
} from '@xtea/model';
import { runtimeValuesSchema } from '@xtea/model';
import { StorageError } from './errors';
import { transaction } from './sqlite';

const hasTable = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name);
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const text = (value: SQLOutputValue | undefined) =>
  value === null || value === undefined ? null : String(value);
const display = (value: SQLOutputValue | undefined) => text(value)?.trimEnd() ?? '';
function select(db: DatabaseSync) {
  return (
    'SELECT d.*, e.TXKANJI AS managerName, ' +
    (hasTable(db, 'xtea_record_versions')
      ? "COALESCE((SELECT token FROM xtea_record_versions v WHERE v.key = d.CDBUMON), '')"
      : "''") +
    ' AS editToken FROM legacy_AT010 d LEFT JOIN legacy_AT020 e ON e.NRJYUGYOIN = d.NRKANRISYA'
  );
}
function record(
  value: Record<string, SQLOutputValue>,
  definition: RuntimeDefinition,
): RuntimeRecord {
  const raw = definition.fields.map((field) => text(value[field.id]));
  const revision = createHash('sha256')
    .update(JSON.stringify([raw, text(value.UPDCOUNTER), text(value.editToken)]))
    .digest('hex');
  return {
    key: display(value.CDBUMON),
    revision,
    counter: text(value.UPDCOUNTER),
    values: {
      ...Object.fromEntries(
        definition.fields.map((field) => [
          field.source,
          field.type === 'CHAR'
            ? (text(value[field.id])?.trimEnd() ?? null)
            : text(value[field.id]),
        ]),
      ),
      'AT020.TXKANJI': text(value.managerName)?.trimEnd() ?? null,
    },
  };
}
function keyValue(definition: RuntimeDefinition, key: string) {
  const field = definition.fields.find((field) => field.primaryKey)!;
  if (!key || key.length > field.maxLength || key.trimEnd() !== key)
    throw new StorageError('部門が見つかりません。', 404);
  return field.type === 'CHAR' ? key.padEnd(field.maxLength) : key;
}
export function runtimeRecord(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  key: string,
): RuntimeRecord {
  const statement = db.prepare(select(db) + ' WHERE d.CDBUMON = ?');
  statement.setReadBigInts(true);
  const value = statement.get(keyValue(definition, key));
  if (!value) throw new StorageError('部門が見つかりません。削除された可能性があります。', 404);
  return record(value, definition);
}
export function runtimeList(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  search = '',
  offset = 0,
  sort = definition.sort.source,
  direction: 'asc' | 'desc' = definition.sort.direction,
): RuntimeList {
  if (
    search.length > 100 ||
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    offset > 500_000 ||
    !definition.columns.some((column) => column.source === sort) ||
    !['asc', 'desc'].includes(direction)
  )
    throw new StorageError('検索条件・並び順・ページを確認してください。', 422);
  const source = sort === 'AT020.TXKANJI' ? 'e.TXKANJI' : 'd.' + quote(sort.split('.')[1]!);
  const where = ' WHERE instr(lower(d.TXBUMON), lower(?)) > 0';
  const limit = 50;
  const statement = db.prepare(
    select(db) +
      where +
      ' ORDER BY ' +
      source +
      ' ' +
      direction +
      ', d.CDBUMON ASC LIMIT ? OFFSET ?',
  );
  statement.setReadBigInts(true);
  return {
    records: statement.all(search, limit, offset).map((value) => record(value, definition)),
    total: Number(
      db.prepare('SELECT COUNT(*) AS total FROM legacy_AT010 d' + where).get(search)!.total,
    ),
    offset,
    limit,
  };
}
export function runtimeEmployees(db: DatabaseSync, search = '', offset = 0) {
  if (search.length > 100 || !Number.isSafeInteger(offset) || offset < 0 || offset > 50_000)
    throw new StorageError('従業員の検索条件を確認してください。', 422);
  const where =
    ' WHERE instr(lower(NRJYUGYOIN), lower(?)) > 0 OR instr(lower(TXKANJI), lower(?)) > 0';
  return {
    employees: db
      .prepare(
        'SELECT NRJYUGYOIN, TXKANJI FROM legacy_AT020' +
          where +
          ' ORDER BY NRJYUGYOIN LIMIT 50 OFFSET ?',
      )
      .all(search, search, offset)
      .map((value) => ({ key: display(value.NRJYUGYOIN), name: display(value.TXKANJI) })),
    total: Number(
      db.prepare('SELECT COUNT(*) AS total FROM legacy_AT020' + where).get(search, search)!.total,
    ),
    offset,
    limit: 50,
  };
}
export function runtimeDetail(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  key: string,
): RuntimeDetail {
  const current = runtimeRecord(db, definition, key);
  const padded = keyValue(definition, key);
  const related = (reverse: boolean) =>
    db
      .prepare(
        `SELECT d.CDBUMON AS code, d.TXBUMON AS name, h.DTHAKKOUNENGETSU AS start, h.DTSIKKOUNENGETSU AS end FROM legacy_AT011 h LEFT JOIN legacy_AT010 d ON d.CDBUMON = h.${reverse ? 'CDBUMON' : 'CDJYOUIBUMON'} WHERE h.${reverse ? 'CDJYOUIBUMON' : 'CDBUMON'} = ? ORDER BY h.DTHAKKOUNENGETSU, h.CDBUMON LIMIT 100`,
      )
      .all(padded)
      .map((row) => ({
        code: display(row.code),
        name: display(row.name),
        from: display(row.start),
        until: display(row.end),
      }));
  const count = (table: string, column: string) =>
    Number(
      db.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE ${column} = ?`).get(padded)!.total,
    );
  return {
    record: current,
    parents: related(false),
    children: related(true),
    memberships: db
      .prepare(
        'SELECT m.NRJYUGYOIN, m.DTSYOZOKUNENGETSU, e.TXKANJI FROM legacy_AT021 m LEFT JOIN legacy_AT020 e ON e.NRJYUGYOIN = m.NRJYUGYOIN WHERE m.CDBUMON = ? ORDER BY m.DTSYOZOKUNENGETSU, m.NRJYUGYOIN LIMIT 100',
      )
      .all(padded)
      .map((row) => ({
        employee: display(row.NRJYUGYOIN),
        name: display(row.TXKANJI),
        from: display(row.DTSYOZOKUNENGETSU),
      })),
    references: {
      hierarchy: count('legacy_AT011', 'CDBUMON'),
      children: count('legacy_AT011', 'CDJYOUIBUMON'),
      memberships: count('legacy_AT021', 'CDBUMON'),
    },
  };
}
function validateValues(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  input: Record<string, string | null>,
) {
  const parsed = runtimeValuesSchema.safeParse(input);
  if (!parsed.success) throw new StorageError('入力内容を確認してください。', 422);
  if (
    Object.keys(input).length !== definition.fields.length ||
    Object.keys(input).some((id) => !definition.fields.some((field) => field.id === id))
  )
    throw new StorageError('編集項目が定義と一致しません。再読み込みしてください。', 422);
  const values: Record<string, string | null> = {};
  for (const field of definition.fields) {
    const raw = input[field.id];
    const value = raw === null ? null : field.type === 'CHAR' ? raw?.trimEnd() : raw;
    if (value === undefined || (field.required && !value?.trim()))
      throw new StorageError(field.label + 'を入力してください。', 422, field.id);
    if (
      value !== null &&
      (value.length > field.maxLength ||
        Buffer.from(value).toString('utf8') !== value ||
        value.includes('\0'))
    )
      throw new StorageError(
        field.label + 'は' + field.maxLength + '文字以内で入力してください。',
        422,
        field.id,
      );
    values[field.id] =
      value === null ? null : field.type === 'CHAR' ? value.padEnd(field.maxLength) : value;
  }
  if (!db.prepare('SELECT 1 FROM legacy_AT020 WHERE NRJYUGYOIN = ?').get(values.NRKANRISYA!))
    throw new StorageError('管理者を登録済みの従業員から選んでください。', 422, 'NRKANRISYA');
  return values;
}
export function ensureHistory(db: DatabaseSync) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS xtea_record_versions (key TEXT PRIMARY KEY NOT NULL, token TEXT NOT NULL) STRICT; CREATE TABLE IF NOT EXISTS xtea_runtime_activity (id TEXT PRIMARY KEY NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL, name TEXT NOT NULL, at TEXT NOT NULL, before_json TEXT, after_json TEXT) STRICT;',
  );
}
function appendActivity(
  db: DatabaseSync,
  operation: RuntimeActivity['operation'],
  key: string,
  before: RuntimeRecord | null,
  after: RuntimeRecord | null,
) {
  db.prepare('INSERT INTO xtea_runtime_activity VALUES (?, ?, ?, ?, ?, ?, ?)').run(
    randomUUID(),
    operation,
    key,
    after?.values['AT010.TXBUMON'] ?? before?.values['AT010.TXBUMON'] ?? key,
    new Date().toISOString(),
    before ? JSON.stringify(before) : null,
    after ? JSON.stringify(after) : null,
  );
}
function conflict(current: RuntimeRecord, revision: string) {
  if (current.revision !== revision)
    throw new StorageError(
      '別の画面で変更されています。入力内容を控え、最新のデータを読み直してください。',
      409,
    );
}
export function createRuntimeRecord(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  input: Record<string, string | null>,
): RuntimeRecord {
  return transaction(db, () => {
    const values = validateValues(db, definition, input);
    if (db.prepare('SELECT 1 FROM legacy_AT010 WHERE CDBUMON = ?').get(values.CDBUMON!))
      throw new StorageError(
        'この部門コードは登録済みです。別のコードを入力してください。',
        409,
        'CDBUMON',
      );
    ensureHistory(db);
    const fields = definition.fields.map((field) => field.id);
    db.prepare(
      'INSERT INTO legacy_AT010 (' +
        fields.map(quote).join(', ') +
        ', UPDCOUNTER) VALUES (' +
        fields.map(() => '?').join(', ') +
        ', 0)',
    ).run(...fields.map((id) => values[id]!));
    db.prepare(
      'INSERT INTO xtea_record_versions VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET token = excluded.token',
    ).run(values.CDBUMON!, randomUUID());
    const result = runtimeRecord(db, definition, values.CDBUMON!.trimEnd());
    appendActivity(db, 'create', result.key, null, result);
    return result;
  });
}
export function updateRuntimeRecord(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  key: string,
  input: Record<string, string | null>,
  revision: string,
): RuntimeRecord {
  return transaction(db, () => {
    const before = runtimeRecord(db, definition, key);
    conflict(before, revision);
    const values = validateValues(db, definition, input);
    if (values.CDBUMON !== keyValue(definition, key))
      throw new StorageError('登録後の部門コードは変更できません。', 422, 'CDBUMON');
    if (
      before.counter === null ||
      !/^(0|[1-9]\d*)$/.test(before.counter) ||
      BigInt(before.counter) >= 2147483647n
    )
      throw new StorageError('元データの更新回数が不正、または上限に達しています。', 422);
    ensureHistory(db);
    const fields = definition.fields.filter((field) => !field.primaryKey).map((field) => field.id);
    db.prepare(
      'UPDATE legacy_AT010 SET ' +
        fields.map((id) => quote(id) + ' = ?').join(', ') +
        ', UPDCOUNTER = UPDCOUNTER + 1 WHERE CDBUMON = ?',
    ).run(...fields.map((id) => values[id]!), values.CDBUMON!);
    db.prepare(
      'INSERT INTO xtea_record_versions VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET token = excluded.token',
    ).run(values.CDBUMON!, randomUUID());
    const result = runtimeRecord(db, definition, key);
    appendActivity(db, 'update', key, before, result);
    return result;
  });
}
export function deleteRuntimeRecord(
  db: DatabaseSync,
  definition: RuntimeDefinition,
  key: string,
  revision: string,
) {
  transaction(db, () => {
    const detail = runtimeDetail(db, definition, key);
    conflict(detail.record, revision);
    const { hierarchy, children, memberships } = detail.references;
    const reasons = [
      hierarchy && `部門階層で${hierarchy}件`,
      children && `上位部門として${children}件`,
      memberships && `従業員の所属で${memberships}件`,
    ].filter(Boolean);
    if (reasons.length)
      throw new StorageError(reasons.join('、') + '参照されているため削除できません。', 409);
    ensureHistory(db);
    db.prepare('DELETE FROM legacy_AT010 WHERE CDBUMON = ?').run(keyValue(definition, key));
    db.prepare('DELETE FROM xtea_record_versions WHERE key = ?').run(keyValue(definition, key));
    appendActivity(db, 'delete', key, detail.record, null);
  });
}
export function runtimeActivity(db: DatabaseSync): RuntimeActivity[] {
  if (!hasTable(db, 'xtea_runtime_activity')) return [];
  return db
    .prepare(
      'SELECT id, operation, key, name, at FROM xtea_runtime_activity ORDER BY rowid DESC LIMIT 8',
    )
    .all() as RuntimeActivity[];
}
