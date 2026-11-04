import { createHash, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  primaryKey,
  nativeBinaryType,
  parseCreateTable,
  sqlTokens,
  type ModelDocument,
  type ModelTable,
  type ModelField,
} from '@xtea/model';
import { existsSync } from 'node:fs';
import { DatabaseSync as SQLite } from 'node:sqlite';
import { applicationSqlValue, applicationTypeProblem } from './application-physical-values';
import { parseExactDecimal, formatExactDecimal } from './application-decimal';
import { StorageError } from './errors';
import { validateMigrationTriggers } from './application-migration-triggers';
import {
  unmanagedTableClauses,
  unmanagedForeignKeys,
  migrationObjects,
  validateMigrationObjects,
  renameStagedTable,
  type MigrationObjects,
} from './application-migration-objects';
import { inspectReferencePredicate } from './application-reference-predicate';
import { retainTableSQL, type RetainedTableSQL } from './application-migration-table-sql';
import { validateStoredReferenceGraph, normalizeFieldValue } from './application-record-values';
import { validateSubDbSchema, subDbTableBindingName } from './subdb';

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const encode = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? { integer: String(value) } : value;
const json = (value: unknown) => JSON.stringify(value, encode);
const wire = (value: SQLInputValue | SQLOutputValue | undefined): string | null =>
  value == null
    ? null
    : ArrayBuffer.isView(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')
      : String(value);
const affinity = (type: string) =>
  ['SMALLINT', 'INTEGER', 'BIGINT'].includes(type)
    ? 'INTEGER'
    : ['DOUBLE', 'REAL'].includes(type)
      ? 'REAL'
      : type.includes('BIT DATA') || nativeBinaryType(type)
        ? 'BLOB'
        : 'TEXT';
const literal = (value: SQLInputValue) =>
  value === null
    ? 'NULL'
    : value instanceof Uint8Array
      ? "X'" + Buffer.from(value).toString('hex') + "'"
      : typeof value === 'bigint' || typeof value === 'number'
        ? String(value)
        : "'" + String(value).replaceAll("'", "''") + "'";
const exists = (db: DatabaseSync, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);

/** Copies must preserve cardinality independently of conflict/trigger behavior.
 * The caller holds the migration transaction/savepoint, so both counts are from
 * the same writer-serialized state. Keep SQLite's full integer precision. */
function requireCompleteCopy(db: DatabaseSync, source: string, target: string) {
  const count = (table: string) => {
    const statement = db.prepare('SELECT COUNT(*) AS n FROM ' + q(table));
    statement.setReadBigInts(true);
    return statement.get()!.n;
  };
  const before = count(source),
    after = count(target);
  if (before !== after)
    throw new StorageError(
      source +
        ' → ' +
        target +
        ': コピー行数が一致しません（元 ' +
        String(before) +
        ' / コピー ' +
        String(after) +
        '）。元データを保持しました。',
      422,
    );
}

/** Includes ALL committed values, constraints, bindings and active/draft pointers, not
 * just row counts or connection-local data_version. The caller holds a read/write
 * transaction so inspection and publication cannot observe mixed snapshots. */
export function applicationPlanToken(db: DatabaseSync, revision: number, document: string): string {
  const schema = db
    .prepare('SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name')
    .all();
  const tables = db.prepare('PRAGMA table_list').all();
  const rows = schema
    .filter(
      (item) =>
        item.type === 'table' &&
        (!String(item.name).startsWith('sqlite_') || item.name === 'sqlite_sequence'),
    )
    .map((item) => {
      const name = String(item.name);
      const columns = db.prepare('PRAGMA table_xinfo(' + q(name) + ')').all();
      const rowid = tables.some(
        (table) => table.schema === 'main' && table.name === name && !table.wr,
      )
        ? ['rowid', '_rowid_', 'oid'].find(
            (alias) => !columns.some((column) => String(column.name).toLowerCase() === alias),
          )
        : undefined;
      // SELECT * omits implicit identity. Use arrays to avoid collisions with
      // arbitrary user column names, and an unshadowed SQLite rowid alias.
      const statement = db.prepare('SELECT ' + (rowid ? q(rowid) + ',' : '') + '* FROM ' + q(name));
      statement.setReturnArrays(true);
      statement.setReadBigInts(true);
      return [
        item.name,
        statement
          .all()
          .map((row) => json(row))
          .sort(),
      ];
    });
  let journal: unknown = null;
  const path = db.location();
  if (path && existsSync(path + '.numbers')) {
    const log = new SQLite(path + '.numbers', { readOnly: true });
    try {
      journal = [
        log.prepare('SELECT * FROM identity').all(),
        log.prepare('SELECT * FROM events ORDER BY sequence').all(),
      ];
    } finally {
      log.close();
    }
  }
  return hash(json({ revision, document, schema, rows, journal }));
}
export type MigrationChange = {
  table: string;
  name: string;
  action: 'create' | 'reuse' | 'alter' | 'remove';
  additions: string[];
  differences: string[];
  errors: string[];
  destructive: boolean;
};
type Binding = { table_id: string; physical: string; definition: string };
type Entry = {
  table: ModelTable;
  physical: string;
  old?: ModelTable;
  columns: Record<string, SQLOutputValue>[];
  source: Record<string, string>;
  change: MigrationChange;
  rebuild: boolean;
  additive: boolean;
  indexChange: boolean;
  remote?: boolean;
  retained?: RetainedTableSQL;
};
const keyShape = (table: ModelTable) =>
  table.keys.map((key) => ({
    type: key.type,
    fields: key.fields,
    descending:
      key.type === 'XK' ? key.fields.map((_, i) => key.components?.[i]?.ascDesc === 'D') : [],
  }));
function indexMatches(
  db: DatabaseSync,
  physical: string,
  name: string,
  key: ModelTable['keys'][number],
) {
  const index = db
    .prepare('PRAGMA index_list(' + q(physical) + ')')
    .all()
    .find((index) => index.name === name);
  const columns = db
    .prepare('PRAGMA index_xinfo(' + q(name) + ')')
    .all()
    .filter((column) => column.key);
  return (
    Boolean(index?.unique) === (key.type === 'SK') &&
    json(columns.map((column) => [column.name, Boolean(column.desc), column.coll])) ===
      json(
        key.fields.map((field, i) => [
          field,
          key.type === 'XK' && key.components?.[i]?.ascDesc === 'D',
          'BINARY',
        ]),
      )
  );
}
const indexPrefix = (document: string, physical: string) =>
  'xtea_idx_' + hash(document + '\0' + physical).slice(0, 16) + '_';
const managedPrefixes = (document: string, physical: string, tableIds: string[]) => [
  indexPrefix(document, physical),
  ...tableIds.map((id) => 'xtea_idx_' + hash(document + '\0' + id).slice(0, 16) + '_'),
];
function createIndexes(
  db: DatabaseSync,
  document: string,
  table: ModelTable,
  physical: string,
  oldId?: string,
) {
  const prefix = indexPrefix(document, physical);
  const owned = managedPrefixes(document, physical, [...new Set([table.id, oldId ?? table.id])]);
  const wanted = table.keys.map((key, index) =>
    key.type !== 'PK' && key.fields.length
      ? prefix + hash(json(keyShape(table)[index])).slice(0, 16)
      : '',
  );
  for (const existing of db.prepare('PRAGMA index_list(' + q(physical) + ')').all()) {
    const index = wanted.indexOf(String(existing.name));
    if (
      owned.some((prefix) => String(existing.name).startsWith(prefix)) &&
      (index < 0 || !indexMatches(db, physical, String(existing.name), table.keys[index]!))
    )
      db.exec('DROP INDEX ' + q(String(existing.name)));
  }
  for (const [index, key] of table.keys.entries()) {
    if (key.type === 'PK' || !key.fields.length) continue;
    const name = wanted[index]!;
    db.exec(
      'CREATE ' +
        (key.type === 'SK' ? 'UNIQUE ' : '') +
        'INDEX IF NOT EXISTS ' +
        q(name) +
        ' ON ' +
        q(physical) +
        ' (' +
        key.fields
          .map(
            (field, i) =>
              q(field) + (key.type === 'XK' && key.components?.[i]?.ascDesc === 'D' ? ' DESC' : ''),
          )
          .join(',') +
        ')',
    );
  }
}
function bindings(db: DatabaseSync, document: string): Binding[] {
  return exists(db, 'xtea_table_bindings')
    ? (db
        .prepare('SELECT table_id,physical,definition FROM xtea_table_bindings WHERE document=?')
        .all(document) as Binding[])
    : [];
}
function convert(field: ModelField, value: string | null, original?: ModelField): SQLInputValue {
  const binary = (type: string) => nativeBinaryType(type) || type.endsWith('FOR BIT DATA');
  // No implicit text/base64 reinterpretation on schema changes. A BLOB-backed
  // FOR BIT DATA column may move to a native binary type without changing bytes.
  if (value !== null && original && binary(field.type) !== binary(original.type))
    throw new StorageError(
      field.id + ': バイナリと文字の自動変換はできません。元データを保持しました。',
      422,
    );
  if (value !== null && field.type === 'CHAR') {
    // Only U+0020 padding within a known original CHAR width is disposable.
    // VARCHAR whitespace, tabs/newlines and Unicode spaces are business values.
    if (
      value.length > field.size &&
      original?.type === 'CHAR' &&
      value.length <= original.size &&
      /^ *$/.test(value.slice(field.size))
    )
      value = value.slice(0, field.size);
    value = value.padEnd(field.size);
  }
  if (
    value !== null &&
    ['SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type) &&
    /^-?(0|[1-9]\d*)\.0+$/.test(value)
  )
    value = value.split('.')[0]!;
  // Scale changes may add/remove only zeroes. No floating-point coercion or rounding.
  if (
    value !== null &&
    ['DECIMAL', 'NUMERIC'].includes(field.type) &&
    /^-?(0|[1-9]\d*)(\.\d+)?$/.test(value)
  ) {
    const [whole, fraction = ''] = value.split('.');
    if (fraction.length > field.scale && /[^0]/.test(fraction.slice(field.scale)))
      throw new StorageError(field.id + ': 小数桁の縮小で値が失われます。', 422);
    value =
      whole + (field.scale ? '.' + fraction.slice(0, field.scale).padEnd(field.scale, '0') : '');
  }
  const normalized = normalizeFieldValue(field, value);
  return applicationSqlValue(field, normalized);
}
function existingValue(field: ModelField, value: SQLOutputValue | undefined): string | null {
  // Imported/unbound tables have no previous definition. Never treat arbitrary
  // preexisting TEXT as a Base64 encoding of a newly requested native BLOB.
  if (nativeBinaryType(field.type) && value != null && !(value instanceof Uint8Array))
    throw new StorageError(
      field.id + ': 既存値はバイナリではありません。元データを保持しました。',
      422,
    );
  return wire(value);
}
function defaultSQL(field: ModelField): string | undefined {
  if (field.attributes.WebDefault !== undefined)
    return literal(convert(field, field.attributes.WebDefault));
  let native = field.attributes.Default?.trim();
  if (!native) return undefined;
  try {
    // E18 owns the finite SQL-default grammar. Parse without executing SQL, then
    // require exactly that expression (not extra column/table clauses). Removing
    // parenthesis tokens is safe only AFTER its real parser accepted the nesting.
    const parsed = parseCreateTable('CREATE TABLE defaults (value VARCHAR DEFAULT ' + native + ')');
    const canonical = parsed.table.fields[0]?.attributes.Default;
    const atoms = (sql: string) =>
      sqlTokens(sql)
        .filter((token) => token !== '(' && token !== ')')
        .map((token) => token.toUpperCase());
    if (
      parsed.table.fields.length !== 1 ||
      parsed.table.keys.length ||
      !canonical ||
      json(atoms(native)) !== json(atoms(canonical))
    )
      throw new Error('既定値以外の構文です。');
    native = canonical;
  } catch (error) {
    throw new StorageError(
      field.id +
        ': SQLiteで安全に解釈できない既定値SQLです。' +
        '共有SQL adapter: ' +
        (error instanceof Error ? error.message : String(error)),
      422,
    );
  }
  // Native Modeler Default is SQL, not a Web literal. Accept SQLite constants
  // only; never execute an opaque imported SQL fragment or another DB's syntax.
  if (/^(CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP)$/i.test(native)) return native.toUpperCase();
  const quoted = /^(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'((?:[^']|'')*)'$/i.exec(native);
  if (quoted) return literal(convert(field, quoted[1]!.replaceAll("''", "'")));
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(native)) {
    const number = native
      .replace(/^([+-]?)\./, (_match, sign: string) => sign + '0.')
      .replace(/\.(?=e|$)/i, '.0');
    return literal(convert(field, formatExactDecimal(parseExactDecimal(number))));
  }
  if (/^(NULL|TRUE|FALSE)$/i.test(native))
    return literal(convert(field, native.toUpperCase() === 'NULL' ? null : native.toLowerCase()));
  throw new StorageError(
    field.id + ': SQLiteで安全に解釈できない既定値SQLです。Web初期値を明示してください: ' + native,
    422,
  );
}
function defaultValue(db: DatabaseSync, field: ModelField): string | null {
  const sql = defaultSQL(field);
  if (sql === undefined) return null;
  const statement = db.prepare('SELECT ' + sql + ' AS value');
  statement.setReadBigInts(true);
  const result = statement.get()!.value;
  return field.type === 'BOOLEAN' && (result === 1n || result === 0n)
    ? String(Boolean(result))
    : wire(result);
}
function entries(
  db: DatabaseSync,
  document: ModelDocument,
  imported: (id: string) => string,
): Entry[] {
  const bound = bindings(db, document.id);
  const foreignKeys = unmanagedForeignKeys(db);
  const claimed = new Set<string>();
  return document.tables.map((table) => {
    // Rename is explicit and one-shot. Once applied the new binding wins.
    const direct = bound.find((item) => item.table_id === table.id);
    const renameSource = bound.find((item) => item.table_id === table.attributes.WebRenameFrom);
    const directDefinition = direct ? (JSON.parse(direct.definition) as ModelTable) : undefined;
    const consumedRename =
      directDefinition?.attributes.WebRenameFrom === table.attributes.WebRenameFrom &&
      directDefinition?.attributes.WebRenameOperation === table.attributes.WebRenameOperation;
    const binding = table.attributes.WebRenameFrom && !consumedRename ? renameSource : direct;
    if (table.attributes.DB) {
      const physical = subDbTableBindingName(document.id, table.id);
      const old = binding ? (JSON.parse(binding.definition) as ModelTable) : undefined;
      const unchanged = binding?.physical === physical && old && json(old) === json(table);
      const change: MigrationChange = {
        table: table.id,
        name: table.name,
        action: unchanged ? 'reuse' : binding ? 'alter' : 'create',
        additions: [],
        differences: ['サブDB ' + table.attributes.DB + ' を読取専用で検証（外部DDLなし）'],
        errors: [],
        destructive: false,
      };
      if (table.attributes.WebRenameFrom && !binding)
        change.errors.push(
          '改名前のテーブル割当が見つかりません: ' + table.attributes.WebRenameFrom,
        );
      if (document.attributes.NumberingTable === table.id)
        change.errors.push(
          'サブDB ' + table.attributes.DB + ' / ' + table.id + ' は採番の更新先にできません。',
        );
      if (
        claimed.has(physical) ||
        db.prepare('SELECT 1 FROM sqlite_schema WHERE name=? COLLATE NOCASE').get(physical)
      )
        change.errors.push('サブDBの管理割当名が競合しています: ' + table.id);
      claimed.add(physical);
      try {
        validateSubDbSchema(db, document, table);
      } catch (error) {
        change.errors.push(error instanceof Error ? error.message : String(error));
      }
      return {
        table,
        physical,
        old,
        columns: [],
        source: {},
        change,
        rebuild: false,
        additive: false,
        indexChange: false,
        remote: true,
      };
    }
    const importedCandidate = imported(table.id);
    const archivedImport =
      !binding &&
      importedCandidate &&
      exists(db, 'xtea_schema_archives') &&
      db.prepare('SELECT 1 FROM xtea_schema_archives WHERE physical=?').get(importedCandidate);
    const importedPhysical = archivedImport ? '' : importedCandidate;
    const generated = 'app_' + hash(document.id + '\0' + table.id).slice(0, 24);
    let physical = binding?.physical || importedPhysical || generated;
    // A removed table is retained for recovery, not implicitly resurrected by
    // reusing its former logical ID. New owners get a fresh physical binding.
    if (!binding && !importedPhysical) {
      let suffix = 1;
      while (exists(db, physical)) physical = generated + '_' + suffix++;
    }
    const old = binding ? (JSON.parse(binding.definition) as ModelTable) : undefined;
    const columns = exists(db, physical)
      ? db.prepare('PRAGMA table_xinfo(' + q(physical) + ')').all()
      : [];
    const change: MigrationChange = {
      table: table.id,
      name: table.name,
      action: columns.length ? 'reuse' : 'create',
      additions: [],
      differences: [],
      errors: [],
      destructive: false,
    };
    if (old?.attributes.DB)
      change.errors.push(
        'サブDBから主DBへの移行は未対応です。元データを保持して確認してください: ' + table.id,
      );
    if (
      !primaryKey(table).length ||
      primaryKey(table).some(
        (key) => !table.fields.some((field) => field.id === key && !field.virtual),
      )
    )
      change.errors.push('主キーに物理項目を指定してください。');
    for (const field of table.fields.filter((field) => !field.virtual)) {
      // Validate even empty tables and nullable fields before staging DDL. Do not
      // apply transfer-file identifier or scale ceilings to application fields.
      const problem = applicationTypeProblem(field);
      if (problem) change.errors.push(field.id + ': ' + problem);
    }
    if (direct && renameSource && !consumedRename && direct.physical !== renameSource.physical) {
      change.differences.push('改名先の旧割当を退避・置換: ' + table.id);
      change.destructive = true;
    }
    if (claimed.has(physical))
      change.errors.push('同じ移行元を複数のテーブルに割り当てることはできません。');
    claimed.add(physical);
    if (table.attributes.WebRenameFrom && !binding)
      change.errors.push('改名前のテーブル割当が見つかりません: ' + table.attributes.WebRenameFrom);
    if (old && old.id !== table.id)
      change.differences.push('テーブル改名: ' + old.id + ' → ' + table.id);
    // A recognized imported physical table need not be replaced just because
    // this is its first Web binding. Inspect its actual shape and every value.
    let rebuild = !columns.length || (!old && !importedPhysical);
    let onlyAdditions = Boolean(columns.length && (old || importedPhysical));
    const valueChanges: ModelField[] = [];
    const source: Record<string, string> = {};
    const used = new Set<string>();
    for (const field of table.fields.filter((field) => !field.virtual)) {
      const prior = old?.fields.find((item) => item.id === field.id);
      const consumed =
        prior?.attributes.WebRenameFrom === field.attributes.WebRenameFrom &&
        prior?.attributes.WebRenameOperation === field.attributes.WebRenameOperation &&
        columns.some((column) => column.name === field.id);
      const from =
        !consumed && field.attributes.WebRenameFrom ? field.attributes.WebRenameFrom : field.id;
      source[field.id] = from;
      if (used.has(from)) change.errors.push(field.id + ': 同じ移行元項目が複数指定されています。');
      used.add(from);
      const column = columns.find((item) => item.name === from);
      if (!column) {
        change.additions.push(field.id);
        change.differences.push(
          '項目追加: ' +
            field.id +
            ' ' +
            field.type +
            '(' +
            field.size +
            ',' +
            field.scale +
            ') ' +
            (field.nullable ? 'NULL可' : '必須') +
            (field.attributes.WebDefault !== undefined
              ? ' / 初期値 ' + field.attributes.WebDefault
              : ' / 既定値 ' + (field.attributes.Default ?? 'NULL')),
        );
        if (field.attributes.WebRenameFrom)
          change.errors.push(field.id + ': 改名前の項目がありません: ' + from);
      } else if (from !== field.id) change.differences.push('項目改名: ' + from + ' → ' + field.id);
      if (!column || from !== field.id) rebuild = true;
      if (from !== field.id) onlyAdditions = false;
      const physicalChange =
        column &&
        (String(column.type).toUpperCase() !== affinity(field.type) ||
          Boolean(column.notnull) !== (!field.nullable || primaryKey(table).includes(field.id)));
      const valueChange =
        column &&
        prior &&
        [prior.type, prior.size, prior.scale, prior.nullable].join() !==
          [field.type, field.size, field.scale, field.nullable].join();
      if (physicalChange || valueChange) {
        change.differences.push(
          '型・桁・必須: ' +
            field.id +
            ' → ' +
            field.type +
            '(' +
            field.size +
            ',' +
            field.scale +
            ') ' +
            (field.nullable ? 'NULL可' : '必須'),
        );
        if (physicalChange) {
          rebuild = true;
          onlyAdditions = false;
        } else valueChanges.push(field);
      } else if (column && !old) {
        // The imported physical values are authoritative; without an earlier
        // binding, prove that conversion would keep each representation exact.
        valueChanges.push(field);
      }
      try {
        const desired = defaultSQL(field);
        if (column && String(column.dflt_value ?? '') !== (desired ?? '')) {
          change.differences.push('初期値変更: ' + field.id + ' → ' + (desired ?? 'なし'));
          rebuild = true;
          onlyAdditions = false;
        }
        if (desired !== undefined) convert(field, defaultValue(db, field));
      } catch (error) {
        change.errors.push(String(error));
      }
    }
    // SQLite has no physical VARCHAR length/decimal precision constraint. A
    // validated definition change needs no replacement if its SQL shape and all
    // stored representations remain identical. This also composes with ADD COLUMN.
    // CHAR padding and decimal rescaling still rebuild when they change bytes.
    if (onlyAdditions && valueChanges.length) {
      const rows = db.prepare('SELECT * FROM ' + q(physical));
      rows.setReadBigInts(true);
      let n = 0;
      for (const row of rows.iterate()) {
        n++;
        try {
          for (const field of valueChanges) {
            const value = existingValue(field, row[field.id]);
            if (
              wire(
                convert(
                  field,
                  value,
                  old?.fields.find((item) => item.id === field.id),
                ),
              ) !== value
            ) {
              rebuild = true;
              onlyAdditions = false;
            }
          }
        } catch (error) {
          change.errors.push(table.id + ' 既存データ 行 ' + n + ': ' + String(error));
          break;
        }
      }
    }
    for (const field of old?.fields.filter((field) => !field.virtual) ?? [])
      if (!used.has(field.id)) {
        change.differences.push('項目除去（元の全値は退避表に保持）: ' + field.id);
        change.destructive = true;
        rebuild = true;
        onlyAdditions = false;
      }
    const keys = columns
      .filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk))
      .map((column) => String(column.name));
    if (columns.length && json(keys) !== json(primaryKey(table))) {
      change.differences.push(
        '主キー変更: ' + keys.join(',') + ' → ' + primaryKey(table).join(','),
      );
      rebuild = true;
      onlyAdditions = false;
    }
    if (old && json(keyShape(old)) !== json(keyShape(table))) {
      change.differences.push('キー・索引変更: ' + json(old.keys) + ' → ' + json(table.keys));
      change.destructive = true;
    }
    if (
      old &&
      (old.attributes.UpdateCounter || 'UPDCOUNTER') !==
        (table.attributes.UpdateCounter || 'UPDCOUNTER')
    ) {
      rebuild = true;
      onlyAdditions = false;
    }
    const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
    if (
      !old &&
      columns.length &&
      counter !== '*NONE' &&
      !table.fields.some((field) => !field.virtual && field.id === counter) &&
      !columns.some((column) => column.name === counter)
    ) {
      change.differences.push('更新カウンタ追加: ' + counter);
      rebuild = true;
      onlyAdditions = false;
    }
    // Appending constant/defaulted columns preserves original constraints and objects.
    const additive =
      onlyAdditions &&
      change.additions.length > 0 &&
      !change.errors.length &&
      table.fields
        .filter((field) => change.additions.includes(field.id))
        .every((field) => !/^CURRENT_(DATE|TIME|TIMESTAMP)$/.test(defaultSQL(field) ?? ''));
    if (additive) rebuild = false;
    let indexChange = false;
    if (columns.length) {
      const prefix = indexPrefix(document.id, physical);
      const owned = managedPrefixes(document.id, physical, [table.id, old?.id ?? table.id]);
      const names = table.keys.map((key, index) =>
        key.type !== 'PK' && key.fields.length
          ? prefix + hash(json(keyShape(table)[index])).slice(0, 16)
          : '',
      );
      const actual = db
        .prepare('PRAGMA index_list(' + q(physical) + ')')
        .all()
        .filter((index) => owned.some((prefix) => String(index.name).startsWith(prefix)))
        .map((index) => {
          const i = names.indexOf(String(index.name));
          return (
            String(index.name) +
            (i >= 0 && !indexMatches(db, physical, String(index.name), table.keys[i]!)
              ? '（定義不一致）'
              : '')
          );
        })
        .sort();
      const wanted = names.filter(Boolean).sort();
      if (json(actual) !== json(wanted)) {
        indexChange = true;
        change.differences.push('物理索引差: ' + actual.join(', ') + ' → ' + wanted.join(', '));
        if (actual.some((name) => !wanted.includes(name))) change.destructive = true;
      }
    }
    if (!old)
      change.differences.push(
        'キー・索引: ' + json(table.keys),
        '参照・依存: ' + json(table.references),
      );
    if (old && json(old.references) !== json(table.references))
      change.differences.push(
        '参照・依存変更: ' + json(old.references) + ' → ' + json(table.references),
      );
    if (old && json(old.attributes) !== json(table.attributes))
      change.differences.push(
        'テーブル属性変更: ' + json(old.attributes) + ' → ' + json(table.attributes),
      );
    if ((change.differences.length || rebuild) && columns.length) change.action = 'alter';
    if (rebuild && columns.length) change.destructive = true;
    let retained: RetainedTableSQL | undefined;
    if (columns.length) {
      const proposal = change.differences.join(' / ') || 'テーブル再構築';
      const unmanaged = unmanagedTableClauses(db, physical, foreignKeys);
      if (rebuild) {
        // Incoming FK actions can mutate other tables during DROP; outgoing FKs
        // are instead retained and enforced on the copy by SQLite itself.
        for (const object of unmanaged.filter(
          (object) =>
            object.startsWith('被参照外部キー ') ||
            object.startsWith('通常テーブルではない') ||
            object.startsWith('隠し列 '),
        ))
          change.errors.push(object + ': 安全な物理置換を確定できません。変更: ' + proposal);
        if (!change.errors.length) {
          try {
            retained = retainTableSQL(db, physical, table, old, columns, source, affinity);
            change.differences.push(
              ...retained.decisions.map((object) => '保持（句のSQLそのまま）: ' + object),
            );
          } catch (error) {
            change.errors.push(physical + ': ' + String(error) + '\n変更: ' + proposal);
          }
        }
      } else {
        for (const object of unmanaged)
          change.differences.push('保持（既存テーブルのまま）: ' + object);
      }
      const owned = managedPrefixes(document.id, physical, [table.id, old?.id ?? table.id]);
      for (const object of db
        .prepare(
          "SELECT type,name FROM sqlite_schema WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL",
        )
        .all(physical)) {
        if (
          object.type === 'index' &&
          owned.some((prefix) => String(object.name).startsWith(prefix))
        )
          continue;
        change.differences.push(
          '保持（SQLそのまま・依存を検査）: ' + object.type + ' ' + object.name,
        );
      }
    }
    for (const reference of table.references) {
      const target = document.tables.find((item) => item.id === reference.target);
      if (!target) continue; // structural definition validator reports this
      try {
        if (inspectReferencePredicate(db, target, reference).dynamic)
          change.differences.push(
            '動的参照 ' +
              table.id +
              '/' +
              reference.id +
              ': 構文のみ検査。利用者の値は推測せず、強制参照・強制の下流依存があれば拒否します。',
          );
      } catch (error) {
        change.errors.push(table.id + '/' + reference.id + ': ' + String(error));
      }
    }
    return {
      table,
      physical,
      old,
      columns,
      source,
      change,
      rebuild,
      additive,
      indexChange,
      retained,
    };
  });
}
function fieldSQL(table: ModelTable, field: ModelField, omitNull = false) {
  const value = defaultSQL(field);
  return (
    q(field.id) +
    ' ' +
    affinity(field.type) +
    (!omitNull && (!field.nullable || primaryKey(table).includes(field.id)) ? ' NOT NULL' : '') +
    (value !== undefined ? ' DEFAULT ' + value : '')
  );
}
function build(db: DatabaseSync, entry: Entry, name: string) {
  const { table, physical, columns, source } = entry;
  const fields = table.fields.filter((field) => !field.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  const retained = entry.retained;
  const definitions = fields.map((field) => {
    const original = retained?.columns.get(source[field.id]!);
    if (original?.generated) return original.raw;
    const clauses = original?.clauses.filter((clause) => clause.keep) ?? [];
    return (
      fieldSQL(
        table,
        field,
        clauses.some((clause) => clause.kind === 'NOT NULL' || clause.kind === 'NULL'),
      ) + clauses.map((clause) => clause.raw).join('')
    );
  });
  // Physical columns outside the old model (counters/import extensions) are not
  // owned by this migration. Keep their values and column constraints verbatim.
  const extras = columns.filter(
    (column) =>
      !fields.some((field) => field.id === column.name) &&
      !entry.old?.fields.some((field) => field.id === column.name && !field.virtual) &&
      !fields.some((field) => source[field.id] === column.name),
  );
  for (const column of extras)
    definitions.push(
      retained?.columns.get(String(column.name))?.raw ??
        q(String(column.name)) +
          ' ' +
          String(column.type) +
          (column.notnull ? ' NOT NULL' : '') +
          (column.dflt_value == null ? '' : ' DEFAULT ' + String(column.dflt_value)),
    );
  if (retained) {
    // Preserve physical column order, including interleaved generated/extensions.
    // Retained SELECT * views/triggers must not silently remap positional values.
    const bySource = new Map<string, string>();
    fields.forEach((field, i) => bySource.set(source[field.id]!, definitions[i]!));
    extras.forEach((column, i) =>
      bySource.set(String(column.name), definitions[fields.length + i]!),
    );
    const ordered: string[] = [];
    for (const column of columns) {
      const name = String(column.name),
        definition = bySource.get(name);
      if (definition !== undefined) {
        ordered.push(definition);
        bySource.delete(name);
      }
    }
    definitions.splice(0, definitions.length, ...ordered, ...bySource.values());
  }
  const addCounter =
    counter !== '*NONE' &&
    !fields.some((field) => field.id === counter) &&
    !extras.some((column) => column.name === counter);
  if (addCounter) definitions.push(q(counter) + ' INTEGER NOT NULL DEFAULT 0');
  const primary =
    (retained?.primaryPrefix ?? '') + 'PRIMARY KEY (' + primaryKey(table).map(q).join(',') + ')';
  let primaryAdded = Boolean(retained?.hasPrimary);
  for (const constraint of retained?.constraints ?? []) {
    if (constraint.primary && constraint.managed) {
      if (!primaryAdded) definitions.push(retained?.reusePrimary ? constraint.raw : primary);
      primaryAdded = true;
    } else definitions.push(constraint.raw);
  }
  if (!primaryAdded) definitions.push(primary);
  const withoutRowid =
    columns.length &&
    db
      .prepare('PRAGMA table_list')
      .all()
      .some((item) => item.name === physical && Boolean(item.wr));
  try {
    db.exec(
      'CREATE TABLE ' +
        q(name) +
        ' (' +
        definitions.join(',') +
        ')' +
        (retained ? retained.suffix : ' STRICT' + (withoutRowid ? ', WITHOUT ROWID' : '')),
    );
  } catch (error) {
    throw new StorageError(
      table.id +
        ': 管理外句を保持したDDLを作成できません: ' +
        (retained?.decisions.join(' / ') ?? '') +
        ': ' +
        String(error) +
        '\n変更: ' +
        entry.change.differences.join(' / '),
      422,
    );
  }
  if (columns.length) {
    const rowid =
      !withoutRowid &&
      ['rowid', '_rowid_', 'oid'].find(
        (alias) =>
          ![
            ...columns.map((column) => String(column.name)),
            ...fields.map((field) => field.id),
          ].some((name) => name.toLowerCase() === alias),
      );
    // An INTEGER PRIMARY KEY can report its own column name for SELECT rowid.
    // Alias explicitly so object-mode rows retain the separate identity slot.
    const rows = db.prepare(
      'SELECT ' + (rowid ? q(rowid) + ' AS ' + q(rowid) + ',' : '') + '* FROM ' + q(physical),
    );
    rows.setReadBigInts(true);
    const copyFields = fields.filter(
      (field) => !retained?.columns.get(source[field.id]!)?.generated,
    );
    const copyExtras = extras.filter(
      (column) => !retained?.columns.get(String(column.name))?.generated,
    );
    const oldCounter = entry.old?.attributes.UpdateCounter || 'UPDCOUNTER';
    const copyCounter = addCounter && columns.some((column) => column.name === oldCounter);
    const names = [
      ...(rowid ? [rowid] : []),
      ...copyFields.map((field) => field.id),
      ...copyExtras.map((column) => String(column.name)),
      ...(copyCounter ? [counter] : []),
    ];
    const insert = db.prepare(
      // Statement-level ABORT overrides retained IGNORE/REPLACE/ROLLBACK
      // policies during migration only; the stored constraint SQL is unchanged.
      'INSERT OR ABORT INTO ' +
        q(name) +
        ' (' +
        names.map(q).join(',') +
        ') VALUES (' +
        names.map(() => '?').join(',') +
        ')',
    );
    let n = 0;
    for (const row of rows.iterate()) {
      n++;
      try {
        insert.run(
          ...(rowid ? [row[rowid]!] : []),
          ...copyFields.map((field) =>
            convert(
              field,
              columns.some((column) => column.name === source[field.id])
                ? existingValue(field, row[source[field.id]!])
                : defaultValue(db, field),
              entry.old?.fields.find((item) => item.id === source[field.id]),
            ),
          ),
          ...copyExtras.map((column) => row[String(column.name)]!),
          ...(copyCounter ? [row[oldCounter]!] : []),
        );
      } catch (error) {
        throw new StorageError(
          table.id +
            ' 既存データ 行 ' +
            n +
            ': ' +
            (error instanceof Error ? error.message : String(error)),
          422,
        );
      }
    }
    requireCompleteCopy(db, physical, name);
  }
  if (retained?.sequence !== undefined) {
    const updated = db
      .prepare('UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name=?')
      .run(retained.sequence, name);
    if (!updated.changes)
      db.prepare('INSERT OR ABORT INTO sqlite_sequence(name,seq) VALUES(?,?)').run(
        name,
        retained.sequence,
      );
  }
  for (const [index, key] of table.keys.entries())
    if (key.type !== 'PK' && key.fields.length)
      db.exec(
        'CREATE ' +
          (key.type === 'SK' ? 'UNIQUE ' : '') +
          'INDEX ' +
          q(name + '_key_' + index) +
          ' ON ' +
          q(name) +
          ' (' +
          key.fields
            .map(
              (field, i) =>
                q(field) +
                (key.type === 'XK' && key.components?.[i]?.ascDesc === 'D' ? ' DESC' : ''),
            )
            .join(',') +
          ')',
      );
}
function stage(db: DatabaseSync, documentId: string, all: Entry[]): Map<string, string> {
  const staged = new Map<string, string>();
  for (const entry of all) {
    if (entry.change.errors.length) continue;
    if (entry.remote) {
      staged.set(entry.table.id, entry.physical);
      continue;
    }
    const name = 'xtea_stage_' + randomUUID().replaceAll('-', '');
    try {
      if (entry.additive || (!entry.rebuild && !entry.indexChange)) {
        for (const field of entry.table.fields.filter((field) =>
          entry.change.additions.includes(field.id),
        )) {
          try {
            db.exec(
              'ALTER TABLE ' + q(entry.physical) + ' ADD COLUMN ' + fieldSQL(entry.table, field),
            );
          } catch (error) {
            throw new StorageError(
              entry.table.id +
                '/' +
                field.id +
                ': ' +
                (error instanceof Error ? error.message : String(error)),
              422,
            );
          }
        }
        const rows = db.prepare('SELECT * FROM ' + q(entry.physical));
        rows.setReadBigInts(true);
        for (const row of rows.iterate())
          for (const field of entry.table.fields.filter((field) => !field.virtual))
            convert(
              field,
              existingValue(field, row[field.id]),
              entry.old?.fields.find((old) => old.id === field.id),
            );
        if (entry.additive)
          createIndexes(db, documentId, entry.table, entry.physical, entry.old?.id);
        staged.set(entry.table.id, entry.physical);
      } else {
        build(db, entry, name);
        staged.set(entry.table.id, name);
      }
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).replaceAll(
        name,
        entry.table.id,
      );
      entry.change.errors.push(
        /UNIQUE constraint failed/.test(message) ? 'ユニークキーの重複: ' + message : message,
      );
    }
  }
  return staged;
}
function validateGraph(
  db: DatabaseSync,
  document: ModelDocument,
  all: Entry[],
  staged: Map<string, string>,
) {
  if (all.some((entry) => entry.change.errors.length)) return;
  db.exec('SAVEPOINT xtea_reference_check');
  try {
    db.exec(
      'CREATE TABLE IF NOT EXISTS xtea_table_bindings (document TEXT NOT NULL, table_id TEXT NOT NULL, physical TEXT NOT NULL UNIQUE, definition TEXT NOT NULL, PRIMARY KEY(document,table_id)) STRICT',
    );
    db.prepare('DELETE FROM xtea_table_bindings WHERE document=?').run(document.id);
    for (const entry of all)
      db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)').run(
        document.id,
        entry.table.id,
        staged.get(entry.table.id)!,
        JSON.stringify(entry.table),
      );
    validateStoredReferenceGraph(db, document, undefined, true);
  } catch (error) {
    if (all[0]) all[0].change.errors.push(error instanceof Error ? error.message : String(error));
    else throw error;
  } finally {
    db.exec('ROLLBACK TO xtea_reference_check; RELEASE xtea_reference_check');
  }
}
export function inspectMigration(
  db: DatabaseSync,
  document: ModelDocument,
  imported: (id: string) => string,
): MigrationChange[] {
  db.exec('SAVEPOINT xtea_inspect');
  try {
    const all = entries(db, document, imported);
    const objects = inspectObjects(db, all);
    const staged = stage(db, document.id, all);
    validateGraph(db, document, all, staged);
    const changes = all.map((entry) => entry.change);
    for (const binding of bindings(db, document.id))
      if (!all.some((entry) => entry.physical === binding.physical)) {
        const old = JSON.parse(binding.definition) as ModelTable;
        const remoteMarker =
          old.attributes.DB &&
          binding.physical === subDbTableBindingName(document.id, binding.table_id);
        changes.push({
          table: binding.table_id,
          name: binding.table_id,
          action: 'remove',
          additions: [],
          differences: [
            remoteMarker
              ? 'サブDB割当を除去（外部データは変更しません）'
              : 'テーブル割当を除去（全値・定義は退避保持）',
            ...(remoteMarker
              ? []
              : [
                  '保持（物理テーブル ' +
                    binding.physical +
                    ' と、その管理外制約・索引・トリガー・ビュー・外部キーは変更しません）',
                ]),
          ],
          errors: [],
          destructive: !remoteMarker,
        });
      }
    if (
      !all.some((entry) => entry.change.errors.length) &&
      all.some((entry) => entry.rebuild || entry.additive || entry.indexChange) &&
      (objects?.objects.length || all.some((entry) => entry.rebuild && entry.columns.length))
    ) {
      try {
        publishMigration(db, document, 0, all, staged, objects);
      } catch (error) {
        if (changes[0]) changes[0].errors.push(migrationObjectError(error, all));
        else throw error;
      }
    }
    return changes;
  } finally {
    db.exec('ROLLBACK TO xtea_inspect; RELEASE xtea_inspect');
  }
}
export function executeMigration(
  db: DatabaseSync,
  document: ModelDocument,
  revision: number,
  imported: (id: string) => string,
) {
  const all = entries(db, document, imported);
  const objects = inspectObjects(db, all);
  const staged = stage(db, document.id, all);
  validateGraph(db, document, all, staged);
  if (all.some((entry) => entry.change.errors.length))
    throw new StorageError(all.flatMap((entry) => entry.change.errors).join('\n'), 422);
  publishMigration(db, document, revision, all, staged, objects);
}
function migrationObjectError(error: unknown, all: Entry[]) {
  return (
    (error instanceof Error ? error.message : String(error)) +
    '\n変更: ' +
    all
      .filter((entry) => entry.rebuild || entry.additive || entry.indexChange)
      .map((entry) => entry.table.id + ': ' + entry.change.differences.join(' / '))
      .join('\n')
  );
}
function inspectObjects(db: DatabaseSync, all: Entry[]): MigrationObjects | undefined {
  if (!all.some((entry) => entry.rebuild || entry.additive || entry.indexChange)) return;
  try {
    const objects = migrationObjects(db);
    for (const entry of all) {
      const related = new Set([entry.physical]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const object of objects.objects) {
          if (related.has(object.name)) continue;
          if (
            related.has(object.tbl_name) ||
            [...(objects.dependencies.get(object.name) ?? [])].some((dependency) =>
              related.has((JSON.parse(dependency) as string[])[1]!),
            )
          ) {
            related.add(object.name);
            changed = true;
          }
        }
      }
      for (const object of objects.objects)
        if (
          related.has(object.name) &&
          !entry.change.differences.some((text) => text.endsWith(object.type + ' ' + object.name))
        )
          entry.change.differences.push(
            '保持（SQLそのまま・依存を検査）: ' + object.type + ' ' + object.name,
          );
    }
    return objects;
  } catch (error) {
    if (all[0]) all[0].change.errors.push(migrationObjectError(error, all));
    else throw error;
  }
}
function publishMigration(
  db: DatabaseSync,
  document: ModelDocument,
  revision: number,
  all: Entry[],
  staged: Map<string, string>,
  objects?: MigrationObjects,
) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS xtea_schema_archives (id TEXT PRIMARY KEY, document TEXT NOT NULL, table_id TEXT NOT NULL, revision INTEGER NOT NULL, physical TEXT NOT NULL, definition TEXT NOT NULL) STRICT',
  );
  // Release the entire old ownership graph first. This supports explicit rename
  // chains/swaps and occupied targets without order-dependent binding overwrites.
  for (const binding of bindings(db, document.id)) {
    if (
      all.some(
        (entry) => entry.physical === binding.physical && entry.table.id === binding.table_id,
      )
    )
      continue;
    const old = JSON.parse(binding.definition) as ModelTable;
    const remoteMarker =
      old.attributes.DB &&
      binding.physical === subDbTableBindingName(document.id, binding.table_id);
    if (!remoteMarker && !all.some((entry) => entry.physical === binding.physical)) {
      db.prepare('INSERT INTO xtea_schema_archives VALUES (?,?,?,?,?,?)').run(
        randomUUID(),
        document.id,
        binding.table_id,
        revision,
        binding.physical,
        binding.definition,
      );
    }
    db.prepare('DELETE FROM xtea_table_bindings WHERE document=? AND table_id=?').run(
      document.id,
      binding.table_id,
    );
  }
  for (const entry of all) {
    const temporary = staged.get(entry.table.id)!;
    if (entry.remote) {
      db.prepare(
        'INSERT INTO xtea_table_bindings VALUES (?,?,?,?) ON CONFLICT(document,table_id) DO UPDATE SET physical=excluded.physical,definition=excluded.definition',
      ).run(document.id, entry.table.id, entry.physical, JSON.stringify(entry.table));
      continue;
    }
    // Metadata-only tables were validated directly. Index-only changes use a
    // temporary validation copy, never repeated DDL on the published indexes.
    if (!entry.rebuild && entry.columns.length) {
      if (temporary !== entry.physical) db.exec('DROP TABLE ' + q(temporary));
    } else {
      if (entry.columns.length) {
        const archive = 'xtea_archive_' + randomUUID().replaceAll('-', '');
        // CTAS targets are fresh unconstrained tables (no conflict policy or
        // triggers), but still assert completeness before recording/publication.
        db.exec('CREATE TABLE ' + q(archive) + ' AS SELECT * FROM ' + q(entry.physical));
        requireCompleteCopy(db, entry.physical, archive);
        db.prepare('INSERT INTO xtea_schema_archives VALUES (?,?,?,?,?,?)').run(
          randomUUID(),
          document.id,
          entry.old?.id ?? entry.table.id,
          revision,
          archive,
          JSON.stringify(entry.old ?? entry.table),
        );
        // Preserve non-platform indexes and triggers, or fail atomically if their
        // explicit SQL is incompatible with the requested columns.
        const owned = managedPrefixes(document.id, entry.physical, [
          entry.table.id,
          entry.old?.id ?? entry.table.id,
        ]);
        const objects = db
          .prepare(
            "SELECT type,name,sql FROM sqlite_schema WHERE tbl_name=? AND type IN ('index','trigger') AND sql IS NOT NULL",
          )
          .all(entry.physical)
          .filter(
            (object) =>
              object.type !== 'index' ||
              !owned.some((prefix) => String(object.name).startsWith(prefix)),
          );
        db.exec('DROP TABLE ' + q(entry.physical));
        renameStagedTable(db, temporary, entry.physical);
        for (const object of objects) {
          try {
            db.exec(String(object.sql));
            const retained = db
              .prepare('SELECT sql FROM sqlite_schema WHERE type=? AND name=?')
              .get(object.type!, object.name!);
            if (retained?.sql !== object.sql) throw new Error('SQL本文が変わりました。');
          } catch (error) {
            throw new StorageError(
              object.type +
                ' ' +
                object.name +
                ': 保持できません。変更: ' +
                entry.change.differences.join(' / ') +
                ': ' +
                String(error),
              422,
            );
          }
        }
      } else renameStagedTable(db, temporary, entry.physical);
      for (const index of db.prepare('PRAGMA index_list(' + q(entry.physical) + ')').all())
        if (String(index.name).startsWith(temporary + '_key_'))
          db.exec('DROP INDEX ' + q(String(index.name)));
    }
    createIndexes(db, document.id, entry.table, entry.physical, entry.old?.id);
    db.prepare(
      'INSERT INTO xtea_table_bindings VALUES (?,?,?,?) ON CONFLICT(document,table_id) DO UPDATE SET physical=excluded.physical,definition=excluded.definition',
    ).run(document.id, entry.table.id, entry.physical, JSON.stringify(entry.table));
  }
  if (objects) validateMigrationObjects(db, objects);
  else if (all.some((entry) => entry.rebuild || entry.additive || entry.indexChange))
    validateMigrationTriggers(db);
  const violations = db.prepare('PRAGMA foreign_key_check').all();
  if (violations.length)
    throw new StorageError('物理DBの外部キー制約に違反します: ' + json(violations), 422);
}
