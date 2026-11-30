import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { sqlitePath } from './sqlite-path';
import {
  applicationSchema,
  editorSystemOf,
  nativeBinaryType,
  newField,
  primaryKey,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { pathToFileURL } from 'node:url';
import {
  copySQLiteSnapshotSync,
  closeDatabase,
  retainSQLitePending,
  sweepRetainedSQLitePending,
  SQLiteHelperExitUnconfirmed,
} from './sqlite';
import { StorageError } from './errors';
import { applicationSqlValue, applicationTypeProblem } from './application-physical-values';
import { withOperatorReadAuthorization } from './application-operator-sql';
import { validateStoredReferenceGraph } from './application-record-values';
import { activeApplication } from './application-store';
import { attachVerifiedReadOnlyDatabase } from './connection-sql-policy';
import {
  bindExternalDirectory,
  inheritExternalDirectory,
  externalDialect,
  externalFailure,
  hasSQLiteSubDbBinding,
} from './external-database';
import { mapSubDbColumns } from './subdb-column-mapping';

export const subDbDDL = `CREATE TABLE xtea_subdb_bindings (document TEXT NOT NULL, id TEXT NOT NULL, sha256 TEXT NOT NULL, size INTEGER NOT NULL, PRIMARY KEY(document,id)) STRICT`;
export type SubDbBinding = { document: string; id: string; sha256: string; size: number };
const validId = (id: string) => /^[A-Za-z0-9_-]{1,128}$/.test(id);
const validDocument = (id: string) =>
  id.length > 0 && id.length <= 128 && [...id].every((character) => character.charCodeAt(0) >= 32);
const quote = (id: string) => '"' + id.replaceAll('"', '""') + '"';
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const fail = (message: string): never => {
  throw new StorageError('サブDB: ' + message, 422);
};

/** Missing table is the pre-I04 format, not an instruction to create it during reads. */
export function subDbBindings(db: DatabaseSync): SubDbBinding[] {
  const schema = db
    .prepare("SELECT type FROM sqlite_schema WHERE name='xtea_subdb_bindings'")
    .get();
  if (!schema) return [];
  if (schema.type !== 'table') return fail('管理表が不正です。');
  const rows = db
    .prepare('SELECT document,id,sha256,size FROM xtea_subdb_bindings ORDER BY document,id')
    .all();
  return rows.map((row) => {
    if (
      typeof row.document !== 'string' ||
      !validDocument(row.document) ||
      typeof row.id !== 'string' ||
      !validId(row.id) ||
      typeof row.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(row.sha256) ||
      typeof row.size !== 'number' ||
      !Number.isSafeInteger(row.size) ||
      row.size <= 0
    )
      return fail('管理情報が不正です。');
    return { document: row.document, id: row.id, sha256: row.sha256, size: row.size };
  });
}

export const subDbPath = (binding: SubDbBinding) => 'subdb/' + binding.sha256 + '.sqlite3';

/** Versioned logical marker in xtea_table_bindings, never a main SQLite table. */
export const subDbTableBindingName = (document: string, table: string) =>
  'xtea_remote_v1_' + digest(Buffer.from(JSON.stringify([document, table])));

function fileDigest(path: string) {
  path = sqlitePath(path);
  const fd = openSync(path, 'r');
  const hash = createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  let size = 0;
  try {
    let count: number;
    while ((count = readSync(fd, buffer, 0, buffer.length, null)) > 0) {
      size += count;
      hash.update(buffer.subarray(0, count));
    }
    return { size, sha256: hash.digest('hex') };
  } finally {
    closeSync(fd);
  }
}

/** Validate without reading an entire potentially large snapshot into memory. */
export function checkSubDbFile(directory: string, binding: SubDbBinding): string {
  const path = sqlitePath(join(directory, 'subdb', binding.sha256 + '.sqlite3'));
  const folder = dirname(path);
  if (!existsSync(folder) || !lstatSync(folder).isDirectory() || !existsSync(path))
    return fail(binding.id + ': ファイルがありません。');
  if (!lstatSync(path).isFile()) return fail(binding.id + ': 通常ファイルではありません。');
  const actual = fileDigest(path);
  if (actual.size !== binding.size || actual.sha256 !== binding.sha256)
    return fail(binding.id + ': ファイルのサイズまたはハッシュが一致しません。');
  return path;
}

/** Whole-project backups use the existing in-memory archive contract. */
export function subDbBytes(directory: string, binding: SubDbBinding): Buffer {
  const bytes = readFileSync(checkSubDbFile(directory, binding));
  if (bytes.length !== binding.size || digest(bytes) !== binding.sha256)
    return fail(binding.id + ': ファイルが読取中に変更されました。');
  return bytes;
}

export function validateSubDbSQLite(path: string) {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(sqlitePath(path), { readOnly: true, timeout: 5000 });
    if (
      db
        .prepare('PRAGMA quick_check')
        .all()
        .some((row) => row.quick_check !== 'ok')
    )
      fail('SQLiteの整合性を確認してください。');
  } finally {
    db?.close();
  }
}

function assertDraftRevision(db: DatabaseSync, expectedRevision: number) {
  const state = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_application'")
    .get();
  const revision = state
    ? Number(db.prepare('SELECT draft FROM xtea_application WHERE id=1').get()?.draft ?? 0)
    : 0;
  if (revision !== expectedRevision) return fail('定義が変更されました。再試行してください。');
}

function validateActiveTablesOnRebind(db: DatabaseSync, document: string, id: string) {
  if (
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_application'").get()
  )
    return;
  const state = db.prepare('SELECT active,document FROM xtea_application WHERE id=1').get();
  if (!state?.active || state.document !== document) return;
  // Use runtime's read-through normalization (including legacy native reference
  // Order/key identity recovery), without rewriting stored historical revisions.
  const active = activeApplication(db).document;
  for (const table of active.tables.filter((item) => item.attributes.DB === id)) {
    const binding = db
      .prepare('SELECT definition FROM xtea_table_bindings WHERE document=? AND table_id=?')
      .get(document, table.id);
    if (!binding) return fail(id + ' / ' + table.id + ': 有効なテーブル割当がありません。');
    const stored = JSON.parse(String(binding.definition)) as ModelTable;
    if (stored.attributes.DB !== table.attributes.DB)
      return fail(id + ' / ' + table.id + ': 有効版とテーブル割当が一致しません。');
    // Runtime routes by the active DB declaration, not the binding's physical
    // marker. A legacy local copy must not bypass validation of the new snapshot.
    validateSubDbSchema(db, active, table);
  }
  // Validate the entire connected reference component, not just schemas on the
  // rebound ID. Reverse edges catch retained MAIN callers; forward edges retain
  // ordered aliases, nested references and other snapshot connections.
  const affected = new Set(
    active.tables.filter((table) => table.attributes.DB === id).map((table) => table.id),
  );
  let previous = -1;
  while (previous !== affected.size) {
    previous = affected.size;
    for (const table of active.tables)
      for (const reference of table.references)
        if (affected.has(table.id) || affected.has(reference.target)) {
          affected.add(table.id);
          affected.add(reference.target);
        }
  }
  validateStoredReferenceGraph(db, active, affected);
}

/** Local control-plane operation. The source is opened read-only by SQLite's online
 * backup API, which incorporates committed WAL pages. Publication is serialized by
 * the project's writer lock; content-addressed files are immutable and never reused
 * as an arbitrary host path. Old snapshots are retained after rebind/unbind. */
export function bindSubDb(
  directory: string,
  document: string,
  id: string,
  source: string,
  expectedRevision: number,
): SubDbBinding {
  if (!validDocument(document) || !validId(id)) return fail('IDが不正です: ' + id);
  source = sqlitePath(source);
  const mainFile = sqlitePath(join(directory, 'data.sqlite3'));
  directory = dirname(mainFile);
  sqlitePath(join(directory, '.subdb-XXXXXX', 'snapshot.sqlite3'));
  sqlitePath(join(directory, 'subdb', '0'.repeat(64) + '.sqlite3'));
  if (!source || !existsSync(source) || !lstatSync(source).isFile() || lstatSync(source).size < 100)
    return fail('読取元のSQLiteファイルがありません。');
  if (!existsSync(mainFile)) return fail('プロジェクトのDBがありません。');
  sweepRetainedSQLitePending(directory);
  const pending = mkdtempSync(join(directory, '.subdb-'));
  const snapshot = sqlitePath(join(pending, 'snapshot.sqlite3'));
  let cleanupPending = true;
  try {
    try {
      copySQLiteSnapshotSync(source, snapshot);
      validateSubDbSQLite(snapshot);
    } catch (error) {
      if (error instanceof SQLiteHelperExitUnconfirmed) {
        cleanupPending = false;
        retainSQLitePending(error, pending);
      }
      return fail('読取元をSQLiteとして取り込めません: ' + String(error));
    }
    const { sha256, size } = fileDigest(snapshot);
    const descriptor = openSync(snapshot, 'r+');
    try {
      fsyncSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
    const binding = { document, id, sha256, size };
    if (!binding.size) return fail('空のSQLiteファイルです。');
    const db = new DatabaseSync(sqlitePath(join(directory, 'data.sqlite3')), {
      timeout: 5000,
    });
    let destination = '',
      created = false,
      committed = false;
    try {
      db.exec('BEGIN IMMEDIATE');
      assertDraftRevision(db, expectedRevision);
      db.exec(subDbDDL.replace('CREATE TABLE ', 'CREATE TABLE IF NOT EXISTS '));
      subDbBindings(db); // Never overwrite a malformed existing mapping.
      const folder = join(directory, 'subdb');
      if (!existsSync(folder)) mkdirSync(folder, { mode: 0o700 });
      if (!lstatSync(folder).isDirectory()) return fail('保存フォルダが不正です。');
      destination = sqlitePath(join(folder, binding.sha256 + '.sqlite3'));
      if (existsSync(destination)) checkSubDbFile(directory, binding);
      else {
        renameSync(snapshot, destination);
        created = true;
      }
      db.prepare(
        'INSERT INTO xtea_subdb_bindings VALUES (?,?,?,?) ON CONFLICT(document,id) DO UPDATE SET sha256=excluded.sha256,size=excluded.size',
      ).run(document, id, binding.sha256, binding.size);
      validateActiveTablesOnRebind(db, document, id);
      db.exec('COMMIT');
      committed = true;
      return binding;
    } finally {
      try {
        if (db.isTransaction) db.exec('ROLLBACK');
      } finally {
        db.close();
        if (created && !committed) rmSync(destination, { force: true });
      }
    }
  } finally {
    if (cleanupPending) rmSync(pending, { recursive: true, force: true });
  }
}

export function unbindSubDb(
  directory: string,
  id: string,
  document: string,
  expectedRevision: number,
): boolean {
  if (!validId(id) || !validDocument(document)) return fail('IDが不正です: ' + id);
  const mainFile = sqlitePath(join(directory, 'data.sqlite3'));
  if (!existsSync(mainFile)) return fail('プロジェクトのDBがありません。');
  const db = new DatabaseSync(sqlitePath(mainFile), { timeout: 5000 });
  try {
    db.exec('BEGIN IMMEDIATE');
    assertDraftRevision(db, expectedRevision);
    const binding = subDbBindings(db).find((item) => item.id === id && item.document === document);
    if (binding)
      db.prepare('DELETE FROM xtea_subdb_bindings WHERE document=? AND id=?').run(
        binding.document,
        id,
      );
    db.exec('COMMIT');
    return !!binding;
  } finally {
    closeDatabase(db);
  }
}

type Attached = { document: string; id: string; sha256: string; size: number };
const attached = new WeakMap<DatabaseSync, Map<string, Attached>>();
// Private in-memory Session images resolve immutable attachments through the same
// verified project directory as their source. Their main database has no filename.
const imageDirectories = new WeakMap<DatabaseSync, string>();
const imageAttachments = new WeakMap<
  DatabaseSync,
  (document: string, id: string) => ReturnType<typeof ensurePhysicalSubDb>
>();
export function bindSubDbImageDirectory(db: DatabaseSync, directory: string) {
  imageDirectories.set(db, directory);
  bindExternalDirectory(db, directory);
}

/** The verified host resolver follows the active borrow, not general SQL. */
export function inheritSubDbImage(view: DatabaseSync, backing: DatabaseSync, check: () => void) {
  const directory = imageDirectories.get(backing);
  if (!directory) throw new Error('Missing workspace sub-DB directory.');
  bindSubDbImageDirectory(view, directory);
  inheritExternalDirectory(view, backing, check);
  imageAttachments.set(view, (document, id) => {
    check();
    return ensureSubDb(backing, directory, document, id);
  });
}

/** A stable, non-user-controlled schema name. Callers quote schema and table separately. */
export function subDbSchema(document: string, id: string) {
  if (!validDocument(document) || !validId(id)) return fail('IDが不正です: ' + id);
  return 'xtea_sub_' + digest(Buffer.from(JSON.stringify([document, id]))).slice(0, 24);
}
export function attachSubDb(db: DatabaseSync, directory: string, document: string, id: string) {
  const binding = subDbBindings(db).find((item) => item.document === document && item.id === id);
  if (!binding) return fail(id + ': SQLiteファイルが割り当てられていません。');
  const path = checkSubDbFile(directory, binding);
  const schema = subDbSchema(document, id);
  if (
    db
      .prepare('PRAGMA database_list')
      .all()
      .some((row) => row.name === schema)
  )
    return fail(id + ': 既に接続されています。');
  // SQLite's Windows VFS needs the extended path for long project/restore names.
  // pathToFileURL strips that prefix, so percent-encode the namespaced path instead.
  // A published backup is standalone: immutable prevents unverified WAL/SHM
  // sidecars from changing the contents after the main file hash is checked.
  const uri =
    (process.platform === 'win32'
      ? 'file:' + encodeURIComponent(sqlitePath(path))
      : pathToFileURL(path).href) + '?mode=ro&immutable=1';
  attachVerifiedReadOnlyDatabase(db, uri, schema);
  const owned = attached.get(db) ?? new Map<string, Attached>();
  owned.set(schema, binding);
  attached.set(db, owned);
  return { schema, table: (name: string) => quote(schema) + '.' + quote(name) };
}

function resolveSubDbTableRaw(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  directory?: string,
) {
  const id = table.attributes.DB;
  if (!id) return fail(table.id + ': サブDBが指定されていません。');
  const dialect = externalDialect(document, id);
  if (dialect && !hasSQLiteSubDbBinding(db, document.id, id)) {
    if (dialect === 'unsupported')
      return externalFailure(id + ': 対応していないDB方言です（PostgreSQLのみ）。');
    return externalFailure(
      id + ' / ' + table.id + ': この操作のPostgreSQL接続には対応していません。',
    );
  }
  const definitions = editorSystemOf(document).subDBs.filter(
    (item) => (item.attributes.ID ?? item.id) === id,
  );
  if (definitions.length !== 1)
    return fail(id + ' / ' + table.id + ': 接続定義が未定義または重複しています。');
  directory ??= imageDirectories.get(db);
  const main = db.location();
  if (!main && !directory) return fail(id + ': プロジェクトの接続先がありません。');
  const target = ensureSubDb(db, directory ?? dirname(main!), document.id, id);
  const physical = table.attributes.ModuleID || table.id;
  if (/^sqlite_/i.test(physical)) return fail('内部表は指定できません: ' + physical);
  const row = db
    .prepare(
      `SELECT name,type FROM ${quote(target.schema)}.sqlite_schema WHERE type IN ('table','view') AND name=? COLLATE NOCASE`,
    )
    .get(physical);
  if (!row) return fail(id + ' / ' + table.id + ': 物理テーブルがありません。');
  const actual = String(row.name);
  const listed = db
    .prepare(`PRAGMA ${quote(target.schema)}.table_list`)
    .all()
    .find((item) => item.name === actual);
  if (!listed || !['table', 'view'].includes(String(listed.type)))
    return fail(id + ' / ' + table.id + ': 通常テーブル・ビュー以外は未対応です。');
  const columns = db
    .prepare(`PRAGMA ${quote(target.schema)}.table_info(${quote(actual)})`)
    .all()
    .map((item) => String(item.name));
  const byId = mapSubDbColumns(table, columns, (reason) =>
    fail(id + ' / ' + table.id + ': ' + reason),
  );
  const view = row.type === 'view';
  const mapped = [...byId].some(([field, column]) => field !== column);
  const root = target.table(actual);
  // Preserve the installed column order for mapped raw wildcard reads; an
  // unchanged view retains its existing declared projection order.
  const order = new Map(columns.map((name, index) => [name, index]));
  const entries = [...byId];
  if (mapped) entries.sort((a, b) => order.get(a[1])! - order.get(b[1])!);
  // Project mapped names at the shared read boundary. Every consumer above it
  // uses logical columns, including key predicates and result labels.
  const projection =
    mapped || view
      ? 'SELECT ' +
        entries.map(([field, column]) => quote(column) + ' AS ' + quote(field)).join(',') +
        ' FROM ' +
        root
      : undefined;
  const grant = { schema: target.schema, physical: actual, fields: [...byId.values()] };
  if (projection)
    withOperatorReadAuthorization(db, document, () => db.prepare(projection), [], undefined, grant);
  return {
    ...grant,
    byId,
    columns: projection ? entries.map(([field]) => field) : columns,
    from: projection ? '(' + projection + ')' : root,
    mapped,
    view,
  };
}

// Old active bindings may already have been created by a previous release
// without schema validation. Cache only for this connection, immutable
// snapshot and exact definition; resolveRaw checks the file hash every time.
const validatedLegacy = new WeakMap<DatabaseSync, Map<string, string>>();

/** Resolve a declared sub-DB table without ever falling back to a main copy. */
export function resolveSubDbTable(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  directory?: string,
) {
  const remote = resolveSubDbTableRaw(db, document, table, directory);
  const bindingsTable = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_table_bindings'")
    .get();
  const stored = bindingsTable
    ? db
        .prepare('SELECT physical FROM xtea_table_bindings WHERE document=? AND table_id=?')
        .get(document.id, table.id)
    : undefined;
  if (
    stored?.physical !== subDbTableBindingName(document.id, table.id) ||
    table.fields.some((field) => !field.virtual && field.type === 'REAL')
  ) {
    // Existing applied markers predate E18's binary32 REAL value contract.
    // An immutable snapshot/definition is validated once per connection even
    // when its physical marker already has the current I04 format.
    const binding = subDbBindings(db).find(
      (item) => item.document === document.id && item.id === table.attributes.DB,
    );
    if (!binding) return fail(table.id + ': SQLiteファイルが割り当てられていません。');
    const key = JSON.stringify([document.id, table.id]);
    const signature = digest(
      Buffer.from(JSON.stringify([table, binding, stored?.physical ?? null])),
    );
    const cache = validatedLegacy.get(db);
    if (cache?.get(key) !== signature) {
      validateResolvedSubDbSchema(db, table, remote);
      const verified = cache ?? new Map<string, string>();
      verified.set(key, signature);
      validatedLegacy.set(db, verified);
    }
  }
  return remote;
}

// SQLite affinities are used only for read-only schema validation. Refuse a
// mismatch rather than modifying the snapshot or silently coercing values.
function sqliteAffinity(type: string) {
  const value = type.toUpperCase();
  if (value.includes('INT')) return 'INTEGER';
  if (/CHAR|CLOB|TEXT/.test(value)) return 'TEXT';
  if (!value || value.includes('BLOB')) return 'BLOB';
  if (/REAL|FLOA|DOUB/.test(value)) return 'REAL';
  return 'NUMERIC';
}
function expectedAffinity(type: string) {
  return ['SMALLINT', 'INTEGER', 'BIGINT'].includes(type)
    ? 'INTEGER'
    : ['DOUBLE', 'REAL'].includes(type)
      ? 'REAL'
      : type.includes('BIT DATA') || nativeBinaryType(type)
        ? 'BLOB'
        : 'TEXT';
}

/** Shared by apply and active-binding replacement; performs no source DDL. */
export function validateSubDbSchema(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  directory?: string,
) {
  const remote = resolveSubDbTableRaw(db, document, table, directory);
  validateResolvedSubDbSchema(db, table, remote);
}

function validateResolvedSubDbSchema(
  db: DatabaseSync,
  table: ModelTable,
  remote: ReturnType<typeof resolveSubDbTableRaw>,
) {
  const schema = quote(remote.schema),
    physical = quote(remote.physical);
  const columns = db.prepare(`PRAGMA ${schema}.table_info(${physical})`).all();
  const indexes = db.prepare(`PRAGMA ${schema}.index_list(${physical})`).all();
  const createSql = String(
    db
      .prepare(`SELECT sql FROM ${schema}.sqlite_schema WHERE type='table' AND name=?`)
      .get(remote.physical)?.sql ?? '',
  );
  const bareSql = createSql.replace(
    /'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\//g,
    ' ',
  );
  if (/\bCOLLATE\b/i.test(bareSql)) return fail(table.id + ': 物理照合順序の変換は未対応です。');
  const logicalByColumn = new Map([...remote.byId].map(([id, column]) => [column, id]));
  const keys = columns
    .filter((column) => Number(column.pk) > 0)
    .sort((a, b) => Number(a.pk) - Number(b.pk))
    .map((column) => logicalByColumn.get(String(column.name)));
  if (remote.view) {
    if (!primaryKey(table).length) return fail(table.id + ': 主キーを定義してください。');
    // Views have no physical constraints: check PK/UNIQUE result semantics.
    // Modeler.java:10261-10285 defines PK/SK as PRIMARY KEY/UNIQUE; 10326-10358
    // emits XK as a non-unique index. Nullable SK tuples follow SQL UNIQUE:
    // any NULL exempts the tuple, while PK values must always be present.
    // An SK without fields emits no constraint (Modeler.java:10261-10285).
    for (const key of table.keys.filter((key) => key.type === 'PK' || key.type === 'SK')) {
      const fields = key.fields.map(quote);
      if (!fields.length && key.type === 'SK') continue;
      if (
        !fields.length ||
        (key.type === 'PK' &&
          db
            .prepare(
              'SELECT 1 FROM ' +
                remote.from +
                ' WHERE ' +
                fields.map((field) => field + ' IS NULL').join(' OR ') +
                ' LIMIT 1',
            )
            .get()) ||
        db
          .prepare(
            'SELECT 1 FROM ' +
              remote.from +
              ' WHERE ' +
              fields.map((field) => field + ' IS NOT NULL').join(' AND ') +
              ' GROUP BY ' +
              fields.join(',') +
              ' HAVING COUNT(*) > 1 LIMIT 1',
          )
          .get()
      )
        return fail(table.id + ': ビューのキーが重複しているか主キーがNULLです。');
    }
  } else if (!keys.length || JSON.stringify(keys) !== JSON.stringify(primaryKey(table)))
    return fail(table.id + ': 物理主キーが定義と一致しません。');
  for (const field of table.fields.filter((field) => !field.virtual)) {
    const problem = applicationTypeProblem(field);
    if (problem) return fail(field.id + ': ' + problem);
    const column = columns.find((item) => item.name === remote.byId.get(field.id))!;
    if (
      (!remote.view || column.type) &&
      sqliteAffinity(String(column.type ?? '')) !== expectedAffinity(field.type)
    )
      return fail(table.id + '/' + field.id + ': 物理型が定義と一致しません。');
    // INTEGER PRIMARY KEY DESC is not a rowid alias and may accept NULL. An
    // actual rowid alias has no separate primary-key index.
    const rowidKey =
      keys.length === 1 &&
      keys[0] === field.id &&
      String(column.type).toUpperCase() === 'INTEGER' &&
      !indexes.some((index) => index.origin === 'pk');
    if (
      !remote.view &&
      (!field.nullable || keys.includes(field.id)) &&
      !column.notnull &&
      !rowidKey
    )
      return fail(table.id + '/' + field.id + ': 必須制約がありません。');
  }
  const unique = indexes
    .filter((index) => Number(index.unique) === 1 && Number(index.partial) === 0)
    .flatMap((index) => {
      const columns = db
        .prepare(`PRAGMA ${schema}.index_xinfo(${quote(String(index.name))})`)
        .all()
        .filter((column) => Number(column.key) === 1);
      // Expressions have null names, and non-binary collation changes equality.
      return columns.every((column) => typeof column.name === 'string' && column.coll === 'BINARY')
        ? [columns.map((column) => logicalByColumn.get(String(column.name)))]
        : [];
    });
  unique.push(keys);
  if (
    !remote.view &&
    table.keys.some(
      (key) =>
        key.type === 'SK' &&
        !unique.some((items) => JSON.stringify(items) === JSON.stringify(key.fields)),
    )
  )
    return fail(table.id + ': ユニークキーがありません。');
  const fields = table.fields.filter((field) => !field.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const counterColumn = columns.find((column) => column.name === remote.byId.get(counter));
  if (counter !== '*NONE' && counterColumn && !fields.some((field) => field.id === counter)) {
    if (sqliteAffinity(String(counterColumn.type ?? '')) !== 'INTEGER')
      return fail(table.id + '/' + counter + ': 更新番号の物理型が一致しません。');
    fields.push({ ...newField(counter, counter), type: 'INTEGER', size: 10, nullable: false });
  }
  const statement = db.prepare(
    'SELECT ' + fields.map((field) => quote(field.id)).join(',') + ' FROM ' + remote.from,
  );
  statement.setReadBigInts(true);
  let index = 0;
  for (const row of statement.iterate()) {
    index++;
    for (const field of fields) {
      const value = row[field.id];
      const binary = expectedAffinity(field.type) === 'BLOB';
      if (value != null && binary !== value instanceof Uint8Array)
        return fail(table.id + '/' + field.id + ': 行 ' + index + ' の物理値型が一致しません。');
      const wire =
        value == null
          ? null
          : value instanceof Uint8Array
            ? Buffer.from(value).toString('base64')
            : String(value);
      if (
        wire !== null &&
        ['SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type) &&
        field.size > 0 &&
        wire.replace(/^-/, '').length > field.size
      )
        return fail(
          table.id + '/' + field.id + ': 行 ' + index + ' の値が型・桁数と一致しません。',
        );
      let normalized;
      try {
        normalized = applicationSqlValue(field, wire);
      } catch {
        return fail(
          table.id + '/' + field.id + ': 行 ' + index + ' の値が型・桁数と一致しません。',
        );
      }
      if (
        field.type === 'REAL' &&
        value !== null &&
        (typeof value !== 'number' || normalized !== value)
      )
        return fail(
          table.id +
            '/' +
            field.id +
            ': 行 ' +
            index +
            ' のREAL値はbinary32表現ではありません。副DBを同じ表現に変換して再バインドしてください。',
        );
    }
  }
}

/** Backup/restore checks every bound active schema, including legacy bindings,
 * without requiring absent snapshots to be rebound. Attach one connection ID at
 * a time so recovery does not fail merely because a project declares more than
 * SQLite's ten slots. */
export function validateAppliedSubDbSchemas(db: DatabaseSync, directory: string) {
  if (
    !db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_application'").get()
  )
    return;
  const state = db.prepare('SELECT active,document FROM xtea_application WHERE id=1').get();
  if (!state?.active || typeof state.document !== 'string') return;
  const row = db
    .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
    .get(state.active);
  if (!row) return fail('有効な定義版がありません。');
  const docs = applicationSchema
    .parse(JSON.parse(String(row.definition)))
    .documents.filter((item) => item.id === state.document);
  if (docs.length !== 1) return fail('有効な文書定義が不正です。');
  const doc = docs[0]!;
  const bindings = subDbBindings(db);
  const selected = doc.tables.filter((table) => {
    const id = table.attributes.DB;
    return !!id && bindings.some((item) => item.document === doc.id && item.id === id);
  });
  for (const id of new Set(selected.map((table) => table.attributes.DB!))) {
    const schema = subDbSchema(doc.id, id);
    const existed = db
      .prepare('PRAGMA database_list')
      .all()
      .some((item) => item.name === schema);
    try {
      for (const table of selected.filter((item) => item.attributes.DB === id))
        validateSubDbSchema(db, doc, table, directory);
    } finally {
      if (
        !existed &&
        db
          .prepare('PRAGMA database_list')
          .all()
          .some((item) => item.name === schema)
      ) {
        db.exec('DETACH DATABASE ' + quote(schema));
        attached.get(db)?.delete(schema);
      }
    }
  }
}

/** Reuse only our own verified readonly attachment for this connection and binding.
 * SQLite cannot DETACH a read database while a transaction holds it, so it remains
 * attached until connection close; SQLite's attachment limit is an explicit error. */
export function ensureSubDb(db: DatabaseSync, directory: string, document: string, id: string) {
  const attach = imageAttachments.get(db);
  return attach ? attach(document, id) : ensurePhysicalSubDb(db, directory, document, id);
}

function ensurePhysicalSubDb(db: DatabaseSync, directory: string, document: string, id: string) {
  const binding = subDbBindings(db).find((item) => item.document === document && item.id === id);
  if (!binding) return fail(id + ': SQLiteファイルが割り当てられていません。');
  const path = checkSubDbFile(directory, binding);
  const schema = subDbSchema(document, id);
  const present = db
    .prepare('PRAGMA database_list')
    .all()
    .find((row) => row.name === schema);
  if (present) {
    const owned = attached.get(db)?.get(schema);
    const canonical = (file: string) => {
      const resolved = realpathSync.native(file);
      return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
    };
    if (
      !owned ||
      owned.document !== document ||
      owned.id !== id ||
      owned.sha256 !== binding.sha256 ||
      owned.size !== binding.size ||
      !present.file ||
      canonical(String(present.file)) !== canonical(path)
    )
      return fail(id + ': 既存の接続先が管理情報と一致しません。');
    return { schema, table: (name: string) => quote(schema) + '.' + quote(name) };
  }
  try {
    return attachSubDb(db, directory, document, id);
  } catch (error) {
    if (error instanceof Error && /too many attached databases/i.test(error.message))
      return fail(id + ': 同時接続できるサブDB数の上限を超えました。');
    throw error;
  }
}
