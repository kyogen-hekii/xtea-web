import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { editorSystemOf } from '@xtea/model';
import { StorageError } from './errors';
import { postgresAdapter } from './external-postgres';

export type ExternalRow = Record<string, null | string | number | boolean | Uint8Array>;
export type ExternalConnection = Readonly<{
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  tls: boolean;
  schema: string;
  writable: boolean;
}>;
export type ExternalResult = { rows: ExternalRow[]; count: number };
export interface ExternalAdapter {
  query(
    connection: ExternalConnection,
    sql: string,
    params?: readonly SQLInputValue[],
    tx?: string,
  ): ExternalResult;
}
export type ExternalTarget = Readonly<{
  id: string;
  connection: ExternalConnection;
  adapter: ExternalAdapter;
  table: ModelTable;
  name: string;
  from: string;
  tx?: string;
}>;

export const externalConfigFile = 'external-databases.json';
const projectHomes = new WeakMap<DatabaseSync, { path: string; check?: () => void }>();
const testAdapters = new WeakMap<DatabaseSync, ExternalAdapter>();
const projectAdapters = new Map<string, ExternalAdapter>();
const backingViews = new WeakMap<DatabaseSync, DatabaseSync>();
/** Host test seam. Must be explicitly released by the fixture. */
export function bindExternalProjectAdapter(path: string, adapter: ExternalAdapter) {
  const key = resolve(path);
  projectAdapters.set(key, adapter);
  return () => projectAdapters.delete(key);
}
export function externalAdapter(db: DatabaseSync) {
  const path = externalHome(db);
  return (
    testAdapters.get(db) ??
    (path ? projectAdapters.get(resolve(path)) : undefined) ??
    postgresAdapter
  );
}
export function bindExternalDirectory(db: DatabaseSync, path: string) {
  projectHomes.set(db, { path });
}
export function inheritExternalDirectory(
  view: DatabaseSync,
  backing: DatabaseSync,
  check: () => void,
) {
  const home = projectHomes.get(backing);
  if (home) {
    backingViews.set(view, backing);
    projectHomes.set(view, {
      path: home.path,
      check: () => {
        check();
        home.check?.();
      },
    });
  }
}
/** Host injection, never reachable from a definition, script or request. */
export function bindExternalAdapter(db: DatabaseSync, adapter: ExternalAdapter) {
  testAdapters.set(db, adapter);
}
export function externalHome(db: DatabaseSync) {
  const home = projectHomes.get(db);
  home?.check?.();
  const file = db.location();
  return home?.path ?? (file ? dirname(file) : undefined);
}
export function externalFailure(message: string, status: 422 | 409 = 422): never {
  throw new StorageError('外部DB: ' + message, status);
}
export function pgIdentifier(id: string) {
  if (!id || id.includes('\0') || Buffer.byteLength(id) > 63)
    externalFailure('PostgreSQL識別子の長さまたは文字が不正です。');
  return '"' + id.replaceAll('"', '""') + '"';
}

/** No credential is read from imported attributes or the editable document. */
export function externalConnection(
  path: string | undefined,
  document: string,
  id: string,
): ExternalConnection {
  if (!path) return externalFailure('プロジェクトの接続先がありません。');
  const file = join(path, externalConfigFile);
  if (!existsSync(file)) return externalFailure('PostgreSQLのサーバー割当がありません: ' + id);
  let parsed: unknown;
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 262144 || (process.platform !== 'win32' && stat.mode & 0o077))
      throw new Error();
    parsed = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return externalFailure('サーバー割当ファイルの形式またはアクセス権が不正です。');
  }
  const lookup = (value: unknown, key: string): unknown =>
    value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined;
  const value = lookup(lookup(parsed, document), id);
  if (value === undefined) return externalFailure('PostgreSQLのサーバー割当がありません: ' + id);
  const v = value as Partial<ExternalConnection> | null;
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    !['host', 'database', 'user', 'password', 'schema'].every((key) => {
      const entry = lookup(v, key);
      return (
        typeof entry === 'string' &&
        entry.length > 0 &&
        entry.length <= 1024 &&
        !entry.includes('\0')
      );
    }) ||
    !Number.isInteger(v.port) ||
    v.port! < 1 ||
    v.port! > 65535 ||
    typeof v.tls !== 'boolean' ||
    typeof v.writable !== 'boolean' ||
    !/^[A-Za-z0-9._:-]+$/.test(v.host!) ||
    /^(?:pg_|information_schema$)/i.test(v.schema!)
  )
    return externalFailure('PostgreSQLのサーバー割当が不正です: ' + id);
  pgIdentifier(v.schema!);
  return {
    host: v.host!,
    port: v.port!,
    database: v.database!,
    user: v.user!,
    password: v.password!,
    tls: v.tls,
    schema: v.schema!,
    writable: v.writable,
  };
}

export function externalDialect(
  document: ModelDocument,
  id: string,
): 'postgresql' | 'unsupported' | undefined {
  if (!id) return;
  const definitions = editorSystemOf(document).subDBs.filter(
    (entry) => (entry.attributes.ID ?? entry.id) === id,
  );
  if (definitions.length !== 1) return;
  const name = definitions[0]!.attributes.Name ?? '';
  if (/^jdbc:postgresql:/i.test(name)) return 'postgresql';
  if (name && !/^jdbc:sqlite:/i.test(name)) return 'unsupported';
}

/** Existing explicit snapshot assignments remain authoritative (I04), even for
 * legacy JDBC metadata. Never fall back to an unbound or missing snapshot. */
export function hasSQLiteSubDbBinding(db: DatabaseSync, document: string, id: string) {
  return (
    !!db
      .prepare("SELECT 1 FROM main.sqlite_schema WHERE type='table' AND name='xtea_subdb_bindings'")
      .get() &&
    !!db
      .prepare('SELECT 1 FROM main.xtea_subdb_bindings WHERE document=? AND id=?')
      .get(document, id)
  );
}

const enlisted = new WeakMap<
  DatabaseSync,
  Map<string, { tx: string; connection: ExternalConnection }>
>();
const enlistmentKey = (document: string, id: string) => JSON.stringify([document, id]);
export function enlistExternal(
  db: DatabaseSync,
  document: string,
  target: ExternalTarget,
  tx: string,
) {
  const participants = enlisted.get(db) ?? new Map();
  const key = enlistmentKey(document, target.id);
  if (participants.has(key)) externalFailure('同じ外部接続が既に取引に参加しています。');
  participants.set(key, { tx, connection: target.connection });
  enlisted.set(db, participants);
  return () => {
    participants.delete(key);
  };
}
export function externalTarget(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
): ExternalTarget | undefined {
  const id = table.attributes.DB;
  const dialect = externalDialect(document, id ?? '');
  if (!dialect || !id || hasSQLiteSubDbBinding(db, document.id, id)) return;
  if (dialect !== 'postgresql')
    return externalFailure(id + ': 対応していないDB方言です（PostgreSQLのみ）。');
  const path = externalHome(db);
  const key = enlistmentKey(document.id, id);
  let bound = enlisted.get(db)?.get(key);
  for (let owner = backingViews.get(db); owner && !bound; owner = backingViews.get(owner))
    bound = enlisted.get(owner)?.get(key);
  const connection = bound?.connection ?? externalConnection(path, document.id, id);
  const name = table.attributes.ModuleID || table.id;
  return {
    id,
    connection,
    adapter: externalAdapter(db),
    table,
    name,
    from: pgIdentifier(connection.schema) + '.' + pgIdentifier(name),
    tx: bound?.tx,
  };
}

export function externalQuery(
  target: ExternalTarget,
  sql: string,
  params?: readonly SQLInputValue[],
) {
  return target.adapter.query(target.connection, sql, params, target.tx);
}

export function pgColumn(table: ModelTable, id: string) {
  const field = table.fields.find((item) => item.id === id && !item.virtual);
  if (!field) return externalFailure(table.id + ': 物理項目がありません: ' + id);
  return pgIdentifier(field.attributes.PhysicalID || id);
}

export type ExternalPredicate = {
  alias: string;
  sql: (bind: (value: SQLInputValue) => string) => string;
};

/** Values only; caller owns projection, keys and ordering. Never forwards authored SQL. */
export function externalRows(
  target: ExternalTarget,
  options: {
    fields: readonly string[];
    keys?: readonly (readonly [string, SQLInputValue])[];
    excludeKey?: readonly (readonly [string, SQLInputValue])[];
    order?: readonly { field: string; descending?: boolean }[];
    distinct?: boolean;
    limit: number;
    compiledPredicate?: ExternalPredicate;
  },
) {
  const { fields, keys = [], order = [] } = options;
  const args: SQLInputValue[] = [];
  const alias = options.compiledPredicate ? pgIdentifier(options.compiledPredicate.alias) : '';
  const column = (field: string) => (alias ? alias + '.' : '') + pgColumn(target.table, field);
  const bind = (value: SQLInputValue) => '$' + args.push(value);
  const equality = ([field, value]: readonly [string, SQLInputValue]) =>
    column(field) + (value === null ? ' IS NULL' : ' = ' + bind(value));
  const where = keys.map(equality);
  if (options.excludeKey?.length)
    where.push('NOT (' + options.excludeKey.map(equality).join(' AND ') + ')');
  if (options.compiledPredicate) where.push('(' + options.compiledPredicate.sql(bind) + ')');
  const projection = fields.map((id) => column(id) + ' AS ' + pgIdentifier(id));
  const sql =
    'SELECT ' +
    (options.distinct ? 'DISTINCT ' : '') +
    (projection.join(', ') || '1 AS present') +
    ' FROM ' +
    target.from +
    (alias ? ' AS ' + alias : '') +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    (order.length
      ? ' ORDER BY ' +
        order.map((item) => column(item.field) + (item.descending ? ' DESC' : '')).join(', ')
      : '') +
    ' LIMIT ' +
    options.limit;
  return externalQuery(target, sql, args).rows;
}
