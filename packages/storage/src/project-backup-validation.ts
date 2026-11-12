import { DatabaseSync, type SQLOutputValue } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  applicationSchema,
  modelTableSchema,
  primaryKey,
  unpadChar,
  type ApplicationDefinition,
  type ModelTable,
} from '@xtea/model';
import { StorageError } from './errors';
import { numberKeyMigrationDDL } from './numbering-keys';
import { parsedIndependentEvent } from './numbering-journal';
import { subDbBindings, subDbDDL, subDbTableBindingName } from './subdb';
import { sqlContextDDL, validateSqlContextVersions } from './sql-compatibility-context';

const fail = (message: string): never => {
  throw new StorageError('バックアップ: 管理用SQLite: ' + message, 422);
};
const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"';
/** Supported storage contracts, not a schema inferred from untrusted rows. Keep in
 * step with application-store/migration, project-assets and numbering-journal.
 * Different managed layouts need an explicit versioned migration, not CREATE IF NOT EXISTS repair. */
const mainDDL = `
CREATE TABLE xtea_definition_versions (revision INTEGER PRIMARY KEY, definition TEXT NOT NULL, created TEXT NOT NULL) STRICT;
CREATE TABLE xtea_application (id INTEGER PRIMARY KEY CHECK(id=1), draft INTEGER NOT NULL, active INTEGER, document TEXT) STRICT;
CREATE TABLE xtea_table_bindings (document TEXT NOT NULL, table_id TEXT NOT NULL, physical TEXT NOT NULL UNIQUE, definition TEXT NOT NULL, PRIMARY KEY(document,table_id)) STRICT;
CREATE TABLE xtea_app_versions (document TEXT NOT NULL, table_id TEXT NOT NULL, record_key TEXT NOT NULL, token TEXT NOT NULL, PRIMARY KEY(document,table_id,record_key)) STRICT;
CREATE TABLE xtea_app_history (id TEXT PRIMARY KEY, document TEXT NOT NULL, function_id TEXT NOT NULL, operation TEXT NOT NULL, at TEXT NOT NULL, before_json TEXT, after_json TEXT) STRICT;
CREATE TABLE xtea_schema_archives (id TEXT PRIMARY KEY, document TEXT NOT NULL, table_id TEXT NOT NULL, revision INTEGER NOT NULL, physical TEXT NOT NULL, definition TEXT NOT NULL) STRICT;
CREATE TABLE xtea_asset_state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT;
CREATE TABLE xtea_assets (path TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, metadata TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;
${subDbDDL};
${sqlContextDDL}
CREATE TABLE xtea_numbering_identity (id INTEGER PRIMARY KEY CHECK(id=1), journal TEXT NOT NULL) STRICT;
CREATE TABLE xtea_numbering_checkpoint (journal TEXT PRIMARY KEY, sequence INTEGER NOT NULL);
${numberKeyMigrationDDL}
CREATE TABLE legacy_data_import (id INTEGER PRIMARY KEY CHECK(id=1), report TEXT NOT NULL, original BLOB NOT NULL) STRICT;
`;
const journalDDL = `
CREATE TABLE identity (id TEXT PRIMARY KEY, version INTEGER NOT NULL);
CREATE TABLE events (sequence INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, target TEXT NOT NULL, before_state TEXT NOT NULL, after_state TEXT NOT NULL, occurred_at TEXT NOT NULL);
`;
type ObjectRow = { type: string; name: string; tbl_name: string; sql: string | null };
function objects(db: DatabaseSync) {
  return db
    .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
    .all() as ObjectRow[];
}
/** Only known identifiers/type names may lose their quotes. Quoted constraint
 * words are NOT keywords (e.g. INTEGER "PRIMARY" "KEY" is just a type name).
 * Keep literal/operator/constraint meaning; never execute input DDL as a probe. */
function tokens(sql: string | null, identifiers: Set<string>) {
  return (
    sql?.match(
      /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"(?:""|[^"])*"|`(?:``|[^`])*`|\[[^\]]*\]|[\w]+|[^\s]/g,
    ) ?? []
  )
    .filter((t) => !t.startsWith('--') && !t.startsWith('/*') && t !== ';')
    .map((t) => {
      if (t.startsWith("'")) return t;
      const quoted = ['"', '`', '['].includes(t[0]!);
      const value = (
        t.startsWith('"')
          ? t.slice(1, -1).replaceAll('""', '"')
          : t.startsWith('`')
            ? t.slice(1, -1).replaceAll('``', '`')
            : t.startsWith('[')
              ? t.slice(1, -1)
              : t
      ).toUpperCase();
      return quoted && !identifiers.has(value) ? 'quoted:' + value : value;
    });
}
/** Compare compiled semantics too, including PK ordinal, exact INTEGER type,
 * null/default/generated columns, rowid/STRICT flags and index enforcement.
 * In particular, events.sequence must be a rowid alias, not a nullable column. */
function tableStructure(db: DatabaseSync, name: string) {
  const table = db
    .prepare('PRAGMA table_list')
    .all()
    .find((t) => t.schema === 'main' && t.name === name)!;
  return {
    ncol: table.ncol,
    wr: table.wr,
    strict: table.strict,
    columns: db.prepare('PRAGMA table_xinfo(' + quote(name) + ')').all(),
    indexes: db
      .prepare('PRAGMA index_list(' + quote(name) + ')')
      .all()
      .map((index) => ({
        name: index.name,
        unique: index.unique,
        origin: index.origin,
        partial: index.partial,
        columns: db.prepare('PRAGMA index_xinfo(' + quote(String(index.name)) + ')').all(),
      }))
      .sort((a, b) => String(a.name).localeCompare(String(b.name))),
    foreignKeys: db.prepare('PRAGMA foreign_key_list(' + quote(name) + ')').all(),
  };
}
function reference(ddl: string) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(ddl);
    const schema = objects(db);
    const tables = new Map(
      schema.filter((o) => o.type === 'table').map((o) => [o.name, tableStructure(db, o.name)]),
    );
    const identifiers = new Set(
      [
        ...tables.keys(),
        ...[...tables.values()].flatMap((t) => t.columns.map((c) => String(c.name))),
        'INTEGER',
        'TEXT',
        'BLOB',
      ].map((name) => name.toUpperCase()),
    );
    return { schema, tables, identifiers };
  } finally {
    db.close();
  }
}
const mainContract = reference(mainDDL),
  journalContract = reference(journalDDL);
function validateObjects(
  db: DatabaseSync,
  contract: ReturnType<typeof reference>,
  exclusive = false,
) {
  const expected = contract.schema;
  const actual = objects(db),
    tables = new Set(expected.filter((o) => o.type === 'table').map((o) => o.name));
  // Old content has two supported forms (pre-STRICT and STRICT). Its rows are
  // migrated only after structural checks; it must not masquerade as a view.
  const protectedTables = new Set([...tables, ...(!exclusive ? ['xtea_content'] : [])]);
  for (const object of actual) {
    const known = expected.find((o) => o.name === object.name.toLowerCase());
    if (!exclusive && !known && !protectedTables.has(object.tbl_name.toLowerCase())) continue;
    if (
      !exclusive &&
      ((object.name === 'xtea_content' && object.type === 'table') ||
        (object.name === 'sqlite_autoindex_xtea_content_1' &&
          object.type === 'index' &&
          object.tbl_name === 'xtea_content' &&
          object.sql === null))
    )
      continue;
    if (
      !known ||
      object.name !== known.name ||
      object.type !== known.type ||
      object.tbl_name !== known.tbl_name ||
      !isDeepStrictEqual(
        tokens(object.sql, contract.identifiers),
        tokens(known.sql, contract.identifiers),
      )
    )
      fail('未対応の表・制約・index・trigger・viewです: ' + object.name);
  }
  const present = new Set(actual.filter((o) => o.type === 'table').map((o) => o.name));
  for (const object of expected) {
    if ((exclusive || present.has(object.tbl_name)) && !actual.some((o) => o.name === object.name))
      fail('必須の表・制約がありません: ' + object.name);
  }
  for (const [name, structure] of contract.tables)
    if (present.has(name) && !isDeepStrictEqual(tableStructure(db, name), structure))
      fail('管理表の列・主キー・rowid・制約が一致しません: ' + name);
  return { present, actual };
}
export function validateJournalManagement(db: DatabaseSync) {
  validateObjects(db, journalContract, true);
  const identities = db.prepare('SELECT * FROM identity').all();
  if (identities.length !== 1 || identities[0]!.version !== 1 || !uuid(identities[0]!.id))
    fail('未対応の採番journal識別子です');
  let lastLegacyKey = 0;
  db.prepare('SELECT * FROM events ORDER BY sequence')
    .all()
    .forEach((row, index) => {
      try {
        const event = parsedIndependentEvent(row);
        if (event.sequence !== index + 1) fail('採番journalの連続性・属性が不正です');
        if (
          !('kind' in event) &&
          event.target.keyVersion === undefined &&
          event.target.recordKey !== JSON.stringify([event.target.key]) &&
          event.target.recordKey !== JSON.stringify([unpadChar(event.target.key)])
        )
          lastLegacyKey = event.sequence;
      } catch (error) {
        fail(error instanceof Error ? error.message : '採番journalが不正です');
      }
    });
  return { lastLegacyKey };
}
const positive = (value: SQLOutputValue | undefined) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
const nonnegative = (value: SQLOutputValue | undefined) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const text = (value: SQLOutputValue | undefined) => typeof value === 'string' && value.length > 0;
const uuid = (value: unknown) => z.uuid().safeParse(value).success;
const date = (value: SQLOutputValue | undefined) =>
  typeof value === 'string' && z.iso.datetime().safeParse(value).success;
function parsed(value: SQLOutputValue) {
  if (typeof value !== 'string') return fail('JSON属性が文字列ではありません');
  return JSON.parse(value) as unknown;
}
function recordKey(value: SQLOutputValue) {
  const key = parsed(value);
  if (
    !Array.isArray(key) ||
    key.some((v) => v !== null && typeof v !== 'string') ||
    JSON.stringify(key) !== value
  )
    fail('レコードキーが不正です');
}
function recordObject(value: SQLOutputValue) {
  const object = parsed(value);
  if (!object || typeof object !== 'object' || Array.isArray(object)) fail('監査JSONが不正です');
}
/** Validate both schema and relationships BEFORE any migration or numbering replay. */
export function validateProjectManagement(db: DatabaseSync): number {
  const { present, actual } = validateObjects(db, mainContract);
  validateSqlContextVersions(db);
  const applicationTables = [
    'xtea_application',
    'xtea_definition_versions',
    'xtea_table_bindings',
    'xtea_app_versions',
    'xtea_app_history',
  ];
  const hasApplication = applicationTables.some((t) => present.has(t));
  if (hasApplication && applicationTables.some((t) => !present.has(t)))
    fail('定義・binding・履歴の必須管理表がありません');
  if (
    !hasApplication &&
    [
      'xtea_schema_archives',
      'xtea_numbering_identity',
      'xtea_numbering_checkpoint',
      'xtea_numbering_key_migrations',
    ].some((t) => present.has(t))
  )
    fail('定義なしの管理表があります');
  if (present.has('xtea_asset_state') !== present.has('xtea_assets'))
    fail('資産の管理表が不完全です');
  if (present.has('xtea_asset_state')) {
    const rows = db.prepare('SELECT * FROM xtea_asset_state').all();
    if (
      rows.length !== 1 ||
      rows[0]!.id !== 1 ||
      rows[0]!.version !== 1 ||
      !nonnegative(rows[0]!.revision)
    )
      fail('資産の管理行が不正です');
  }
  if (actual.some((o) => o.name.toLowerCase() === 'xtea_content')) {
    const columns = db.prepare('PRAGMA table_xinfo(xtea_content)').all();
    if (
      columns.length !== 3 ||
      columns.some(
        (c, i) =>
          c.name !== ['path', 'mime', 'bytes'][i] ||
          c.type !== ['TEXT', 'TEXT', 'BLOB'][i] ||
          c.hidden !== 0 ||
          c.dflt_value !== null ||
          c.pk !== (i === 0 ? 1 : 0),
      )
    )
      fail('旧コンテンツの保存形式が不正です');
  }
  if (present.has('xtea_subdb_bindings')) subDbBindings(db);
  if (!hasApplication) return 0;
  const definitions = new Map<number, ApplicationDefinition>();
  for (const row of db.prepare('SELECT * FROM xtea_definition_versions ORDER BY revision').all()) {
    if (!positive(row.revision) || !date(row.created)) fail('定義履歴の属性が不正です');
    definitions.set(Number(row.revision), applicationSchema.parse(parsed(row.definition!)));
  }
  const states = db.prepare('SELECT * FROM xtea_application').all();
  if (states.length !== 1 || states[0]!.id !== 1) fail('定義の管理行が不正です');
  const state = states[0]!;
  if (!positive(state.draft) || !definitions.has(Number(state.draft)))
    fail('編集中の定義版がありません');
  const active = state.active == null ? undefined : definitions.get(Number(state.active));
  const activeDocs = active?.documents.filter(
    (d) => d.id === state.document && d.kind === 'runtime',
  );
  if (
    (state.active == null) !== (state.document == null) ||
    (state.active != null && (!positive(state.active) || activeDocs?.length !== 1))
  )
    fail('有効な定義版がありません');
  const documents = [...definitions.values()].flatMap((d) => d.documents);
  const knownDocument = (id: SQLOutputValue | undefined) =>
    typeof id === 'string' && documents.some((d) => d.id === id);
  const physicalTables = new Set(
    db
      .prepare('PRAGMA table_list')
      .all()
      .filter((row) => row.schema === 'main' && row.type === 'table')
      .map((row) => row.name),
  );
  const protectedNames = new Set(mainContract.tables.keys());
  protectedNames.add('xtea_content');
  function physical(physical: SQLOutputValue | undefined, table: ModelTable, archive = false) {
    if (typeof physical !== 'string') return fail('bindingの物理名が不正です');
    if (protectedNames.has(physical.toLowerCase()) || !physicalTables.has(physical))
      fail('bindingの物理表がありません: ' + physical);
    const columns = db.prepare('PRAGMA table_xinfo(' + quote(physical) + ')').all();
    if (table.fields.filter((f) => !f.virtual).some((f) => !columns.some((c) => c.name === f.id)))
      fail('bindingの物理列がありません: ' + table.id);
    const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
    if (
      counter !== '*NONE' &&
      !columns.some((c) => c.name === counter && /INT/i.test(String(c.type)))
    )
      fail('bindingの更新番号列がありません: ' + table.id);
    if (
      !archive &&
      !isDeepStrictEqual(
        columns
          .filter((c) => Number(c.pk) > 0)
          .sort((a, b) => Number(a.pk) - Number(b.pk))
          .map((c) => c.name),
        primaryKey(table),
      )
    )
      fail('bindingの物理主キーが一致しません: ' + table.id);
    if (!archive) {
      const unique = db
        .prepare('PRAGMA index_list(' + quote(physical) + ')')
        .all()
        .filter((i) => i.unique === 1 && i.partial === 0)
        .map((i) =>
          db
            .prepare('PRAGMA index_xinfo(' + quote(String(i.name)) + ')')
            .all()
            .filter((c) => c.key === 1)
            .map((c) => c.name),
        );
      if (
        table.keys.some(
          (k) => k.type === 'SK' && !unique.some((fields) => isDeepStrictEqual(fields, k.fields)),
        )
      )
        fail('bindingの物理ユニークキーがありません: ' + table.id);
    }
  }
  const bindings = db.prepare('SELECT * FROM xtea_table_bindings').all();
  for (const row of bindings) {
    const table = modelTableSchema.parse(parsed(row.definition!));
    if (
      !knownDocument(row.document) ||
      row.table_id !== table.id ||
      !documents.some(
        (d) =>
          d.id === row.document && d.kind === 'runtime' && d.tables.some((t) => t.id === table.id),
      )
    )
      fail('bindingの定義が一致しません');
    const marker =
      typeof row.document === 'string' &&
      table.attributes.DB &&
      row.physical === subDbTableBindingName(row.document, table.id);
    if (marker) {
      if (
        db
          .prepare('SELECT 1 FROM sqlite_schema WHERE name=? COLLATE NOCASE')
          .get(String(row.physical))
      )
        fail('サブDBの管理割当名が物理DBと競合します: ' + table.id);
    } else physical(row.physical, table); // Bound active sub-DB schemas are validated separately, including legacy bindings.
  }
  if (activeDocs?.[0]) {
    const document = activeDocs[0],
      bound = bindings.filter((row) => row.document === document.id);
    if (
      bound.length !== document.tables.length ||
      document.tables.some((table) => !bound.some((row) => row.table_id === table.id))
    )
      fail('有効版のbindingが不完全です');
    const shape = (table: ModelTable) => ({
      id: table.id,
      fields: table.fields.map((f) => ({
        id: f.id,
        type: f.type,
        size: f.size,
        scale: f.scale,
        nullable: f.nullable,
        virtual: f.virtual,
        physical: table.attributes.DB ? f.attributes.PhysicalID || f.id : '',
      })),
      keys: table.keys.map((k) => ({ type: k.type, fields: k.fields })),
      counter: table.attributes.UpdateCounter || 'UPDCOUNTER',
      // Empty and absent both designate main; every non-empty DB ID is exact.
      connection: table.attributes.DB || '',
      module: table.attributes.DB ? table.attributes.ModuleID || table.id : '',
    });
    for (const table of document.tables) {
      const row = bound.find((row) => row.table_id === table.id)!;
      if (!isDeepStrictEqual(shape(modelTableSchema.parse(parsed(row.definition!))), shape(table)))
        fail('有効版とbindingの定義が一致しません: ' + table.id);
    }
  }
  if (present.has('xtea_schema_archives'))
    for (const row of db.prepare('SELECT * FROM xtea_schema_archives').all()) {
      const table = modelTableSchema.parse(parsed(row.definition!));
      if (
        !uuid(row.id) ||
        !knownDocument(row.document) ||
        row.table_id !== table.id ||
        !positive(row.revision) ||
        !definitions.has(Number(row.revision))
      )
        fail('退避表の属性が不正です');
      physical(row.physical, table, true);
    }
  for (const row of db.prepare('SELECT * FROM xtea_app_versions').all()) {
    if (
      !knownDocument(row.document) ||
      !documents.some(
        (d) => d.id === row.document && d.tables.some((t) => t.id === row.table_id),
      ) ||
      !text(row.token)
    )
      fail('更新版の属性が不正です');
    recordKey(row.record_key!);
  }
  for (const row of db.prepare('SELECT * FROM xtea_app_history').all()) {
    if (!uuid(row.id) || !knownDocument(row.document) || !text(row.operation) || !date(row.at))
      fail('監査の属性が不正です');
    for (const value of [row.before_json, row.after_json]) if (value != null) recordObject(value);
  }
  if (present.has('xtea_numbering_identity')) {
    const rows = db.prepare('SELECT * FROM xtea_numbering_identity').all();
    if (rows.length !== 1 || rows[0]!.id !== 1 || !uuid(rows[0]!.journal))
      fail('採番識別子が不正です');
  }
  if (present.has('xtea_numbering_checkpoint')) {
    const rows = db.prepare('SELECT * FROM xtea_numbering_checkpoint').all();
    if (rows.length > 1 || rows.some((row) => !uuid(row.journal) || !nonnegative(row.sequence)))
      fail('採番反映位置が不正です');
    if (
      present.has('xtea_numbering_identity') &&
      rows.some(
        (row) =>
          row.journal !==
          db.prepare('SELECT journal FROM xtea_numbering_identity WHERE id=1').get()!.journal,
      )
    )
      fail('採番識別子と反映位置が一致しません');
  }
  if (present.has('xtea_numbering_key_migrations'))
    for (const row of db.prepare('SELECT * FROM xtea_numbering_key_migrations').all()) {
      const checkpoint =
        present.has('xtea_numbering_checkpoint') &&
        db
          .prepare('SELECT sequence FROM xtea_numbering_checkpoint WHERE journal=?')
          .get(row.journal!);
      if (
        !uuid(row.journal) ||
        row.version !== 2 ||
        !positive(row.sequence) ||
        !checkpoint ||
        Number(row.sequence) > Number(checkpoint.sequence)
      )
        fail('採番キー移行の属性が不正です');
      const original = z
        .array(
          z
            .object({
              document: z.string(),
              table_id: z.string(),
              record_key: z.string(),
              token: z.string().min(1),
            })
            .strict(),
        )
        .parse(parsed(row.original_versions!));
      for (const version of original) recordKey(version.record_key);
    }
  return definitions.size;
}
