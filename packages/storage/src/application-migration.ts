import { createHash, randomUUID } from 'node:crypto';
import { readSqlContext } from './sql-compatibility-context';
import {
  bindSqlCompatibilityContext,
  sqlConnectionRegister,
  type SqlCompatibilityContext,
} from '@xtea/model';
import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
import {
  primaryKey,
  sqliteRuntimeAffinity as affinity,
  nativeBinaryType,
  javaDoubleString,
  javaFloatString,
  javaNumericInput,
  parseSqlDefault,
  parseSqlTemporal,
  sqlOrdinalDate,
  sqlTimestampTime,
  sqlTimestampDate,
  sqlExtractTemporal,
  sqlDefaultCastType,
  sqlDefaultBinaryDescriptor as defaultBinaryType,
  sqlIdentityDeclaration,
  sqlDefaultTrimArguments,
  sqlDefaultNondeterministic,
  sqlDefaultCoalesceReceiver as coalesceReceiver,
  validateSqlDefaultCacheSafety,
  validateSqlDefaultArguments,
  validateSqlImplicitNumericCast,
  validateSqlLocateOffsetType,
  type SqlDefault,
  type SqlNativeContext,
  type ModelDocument,
  type ModelTable,
  type ModelField,
} from '@xtea/model';
import { existsSync } from 'node:fs';
import { DatabaseSync as SQLite } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import {
  bindSqlNativeFunctions,
  sqlNativeNumberCast,
  sqlNativeConnectionState,
  sqlNativeCastConstant,
  sqlNativeCompare,
  sqlNativeCompareBinary,
  sqlNativeIn,
  sqlNativeLike,
  sqlNativeSysfun,
  sqlNativeBoolean,
  sqlNativeTemporal,
  sqlNativeTemporalText,
  sqlNativeInt,
  sqlNativeSelectedString,
  validateSqlDefaultDependencies,
  sqlDependencyCollector,
  type SqlDefaultDependency,
  sqlNativeBinaryCast,
  sqlNativeBinaryConcat,
  sqlNativeBinaryLength,
  sqlNativeConcat,
} from './sql-native-functions';
import { applicationSqlValue, applicationTypeProblem } from './application-physical-values';
import {
  parseExactDecimal,
  formatExactDecimal,
  evaluateDerbyNumeric,
  type DerbyNumber,
  type DerbyNumericType,
} from './application-decimal';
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
import { externalTarget } from './external-database';
import { inspectExternalSchema, previewCatalogFingerprint } from './external-schema';

const q = (name: string) => '"' + name.replaceAll('"', '""') + '"';
const foldName = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const encode = (_key: string, value: unknown) =>
  typeof value === 'bigint' ? { integer: String(value) } : value;
const json = (value: unknown) => JSON.stringify(value, encode);
// Plan fingerprints need every BLOB byte, not a JSON object property per byte.
// SQL cells cannot be objects, so this binary tag cannot alias a text/number cell.
const planRow = (value: unknown) =>
  JSON.stringify(value, (key, cell: unknown) =>
    ArrayBuffer.isView(cell)
      ? {
          binary: {
            bytes: cell.byteLength,
            sha256: createHash('sha256')
              .update(new Uint8Array(cell.buffer, cell.byteOffset, cell.byteLength))
              .digest('hex'),
          },
        }
      : encode(key, cell),
  );
const wire = (value: SQLInputValue | SQLOutputValue | undefined): string | null =>
  value == null
    ? null
    : ArrayBuffer.isView(value)
      ? Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('base64')
      : String(value);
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
    .prepare('SELECT type,name,tbl_name,sql FROM main.sqlite_schema ORDER BY type,name')
    .all();
  const tables = db.prepare('PRAGMA main.table_list').all();
  const rows = schema
    .filter(
      (item) =>
        item.type === 'table' &&
        (!String(item.name).startsWith('sqlite_') || item.name === 'sqlite_sequence'),
    )
    .map((item) => {
      const name = String(item.name);
      const columns = db.prepare('PRAGMA main.table_xinfo(' + q(name) + ')').all();
      const rowid = tables.some(
        (table) => table.schema === 'main' && table.name === name && !table.wr,
      )
        ? ['rowid', '_rowid_', 'oid'].find(
            (alias) => !columns.some((column) => String(column.name).toLowerCase() === alias),
          )
        : undefined;
      // SELECT * omits implicit identity. Use arrays to avoid collisions with
      // arbitrary user column names, and an unshadowed SQLite rowid alias.
      const statement = db.prepare(
        'SELECT ' + (rowid ? q(rowid) + ',' : '') + '* FROM main.' + q(name),
      );
      statement.setReturnArrays(true);
      statement.setReadBigInts(true);
      return [
        item.name,
        statement
          .all()
          .map((row) => planRow(row))
          .sort(),
      ];
    });
  let journal: unknown = null;
  const path = db.location();
  const journalPath = path ? sqlitePath(path + '.numbers') : undefined;
  if (journalPath && existsSync(journalPath)) {
    const log = new SQLite(sqlitePath(journalPath), { readOnly: true });
    try {
      journal = [
        log.prepare('SELECT * FROM identity').all(),
        log.prepare('SELECT * FROM events ORDER BY sequence').all(),
      ];
    } finally {
      log.close();
    }
  }
  // v2 invalidates outstanding v1 plans instead of accepting a changed encoding.
  // Tokens are inspection guards, not persisted data or checkpoint payloads.
  return hash(json({ format: 2, revision, document, schema, rows, journal }));
}
export type MigrationChange = {
  table: string;
  name: string;
  action: 'create' | 'reuse' | 'alter' | 'remove';
  additions: string[];
  differences: string[];
  errors: string[];
  destructive: boolean;
  externalRepairs?: { field: string; size?: number; nullable?: boolean }[];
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
  pendingExternalDdl?: boolean;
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
/** Derby numeric operands expose values, not SQL lexemes. Keep decimal scale
 * (BigDecimal.toPlainString), unlike the business-decimal canonical formatter;
 * exponent literals are DOUBLE and use the shared Java string adapter. */
function nativeNumericText(sql: string, kind: 'exact' | 'approximate'): string {
  if (kind === 'approximate') {
    const value = Number(sql);
    if (!Number.isFinite(value) || (value === 0 && /[1-9]/.test(sql.split(/[eE]/)[0]!)))
      throw new StorageError('日時constructorのDOUBLE引数が範囲外です。', 422);
    return javaDoubleString(value === 0 ? 0 : value);
  }
  const match = /^([+-]?)(\d*)(?:\.(\d*))?$/.exec(sql)!;
  const whole = (match[2] || '0').replace(/^0+(?=\d)/, '');
  const fraction = match[3] ?? '';
  const negative = match[1] === '-' && /[1-9]/.test(whole + fraction);
  return (negative ? '-' : '') + whole + (fraction.length ? '.' + fraction : '');
}
type NativeNumber = DerbyNumber;
type DefaultNumberType = DerbyNumericType;
const decodeDefault = (sql: string): string | null =>
  /^NULL$/i.test(sql)
    ? null
    : /^(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'/.test(sql)
      ? sql.slice(sql.indexOf("'") + 1, -1).replaceAll("''", "'")
      : sql;
const resultArguments = (node: SqlDefault): SqlDefault[] =>
  node.kind === 'case'
    ? node.args.filter((_arg, i) => i % 2 === 1 || i === node.args.length - 1)
    : node.kind === 'scalar' && node.name === 'NULLIF'
      ? [node.args[0]!]
      : 'args' in node
        ? node.args
        : [];
function defaultCastSize(node: Extract<SqlDefault, { kind: 'cast' }>): number {
  if (node.size >= 0) return node.size;
  const source = validateSqlDefaultArguments(node.args[0]!);
  if (source === 'number') {
    const type = defaultNumberType(node.args[0]!);
    // G:6965–6973 -> CastNode:224–266: omitted datatype-function length
    // uses internal precision, sign and (only for scale > 0) a decimal point.
    // NumericTypeCompiler.getCastToCharWidth is the separate implicit path.
    const precision = type.family === 'double' ? 52 : type.family === 'real' ? 23 : type.precision;
    return precision + 1 + (type.scale > 0 ? 1 : 0);
  }
  if (source === 'string')
    return Math.min(defaultStringType(node.args[0]!).width, node.target === 'CHAR' ? 254 : 32672);
  return source === 'DATE'
    ? 10
    : source === 'TIME'
      ? 8
      : source === 'TIMESTAMP'
        ? 29
        : source === 'boolean'
          ? 5
          : 1;
}
type DefaultStringType = {
  width: number;
  varying: boolean;
  family: 'CHAR' | 'VARCHAR' | 'LONG VARCHAR' | 'CLOB';
};
/** ConcatenationOperatorNode:392–499: result family follows DECLARED types,
 * not current values. CHAR+CHAR promotes at 254; a varying operand promotes
 * at 4000; LONG stays LONG unless CLOB dominates. */
function defaultStringType(node: SqlDefault): DefaultStringType {
  const descriptor = (width: number, family: DefaultStringType['family']): DefaultStringType => ({
    width,
    family,
    varying: family !== 'CHAR',
  });
  if (
    (node.kind === 'input' || node.kind === 'cast') &&
    validateSqlDefaultArguments(node) === 'string'
  )
    return descriptor(
      node.kind === 'cast' ? defaultCastSize(node) : node.size,
      node.target === 'CHAR'
        ? 'CHAR'
        : node.target === 'CLOB'
          ? 'CLOB'
          : ['LONGVARCHAR', 'LONG VARCHAR'].includes(node.target)
            ? 'LONG VARCHAR'
            : 'VARCHAR',
    );
  if (node.kind === 'atom' && node.valueKind === 'string')
    return descriptor(decodeDefault(node.sql)!.length, 'CHAR');
  if (node.kind === 'register')
    return node.connection === 'CURRENT ISOLATION'
      ? descriptor(2, 'CHAR')
      : descriptor(node.sql === 'CURRENT_ROLE' ? 258 : 128, 'VARCHAR');
  if (node.kind === 'builtin' && ['TRIM', 'SUBSTR'].includes(node.name)) {
    const source = defaultStringType(node.args[0]!);
    const length =
      node.name === 'SUBSTR' && node.args[2]?.kind === 'atom' && node.args[2].valueKind === 'number'
        ? Number(node.args[2].sql)
        : source.width;
    return descriptor(
      Math.min(source.width, length),
      source.family === 'CLOB' ? 'CLOB' : 'VARCHAR',
    );
  }
  const types = resultArguments(node)
    .filter((arg) => validateSqlDefaultArguments(arg) === 'string')
    .map(defaultStringType);
  const clob = types.some((type) => type.family === 'CLOB'),
    long = types.some((type) => type.family === 'LONG VARCHAR');
  if (node.kind === 'concat') {
    const sum = types.reduce(
      (width, type) => width + (clob && type.family === 'LONG VARCHAR' ? 32768 : type.width),
      0,
    );
    if (clob) return descriptor(Math.min(2147483647, sum), 'CLOB');
    if (long || (types.some((type) => type.varying) && sum > 4000))
      return descriptor(32700, 'LONG VARCHAR');
    return descriptor(sum, sum > 254 || types.some((type) => type.varying) ? 'VARCHAR' : 'CHAR');
  }
  const family = clob
    ? 'CLOB'
    : long
      ? 'LONG VARCHAR'
      : types.some((type) => type.varying)
        ? 'VARCHAR'
        : 'CHAR';
  return descriptor(Math.max(0, ...types.map((type) => type.width)), family);
}
/** A declared inferred LONG result is not proof of a SQLLongvarchar receiver:
 * BinaryOperatorNode:495–537 chooses the higher-precedence operand (right on
 * ties), whereas constant folding uses the result DVD. Do not claim its
 * >32700 behavior without that provenance. The bounded fallback agrees for
 * small/NULL values and visibly refuses oversized uncertain values. */
function defaultConcatFamily(node: Extract<SqlDefault, { kind: 'concat' }>): string {
  const family = defaultStringType(node).family;
  if (family !== 'LONG VARCHAR') return family;
  const rank = { CHAR: 0, VARCHAR: 1, 'LONG VARCHAR': 2, CLOB: 3 };
  const [left, right] = node.args;
  const receiver =
    rank[defaultStringType(left!).family] > rank[defaultStringType(right!).family] ? left! : right!;
  return (receiver.kind === 'cast' || receiver.kind === 'input') &&
    defaultStringType(receiver).family === 'LONG VARCHAR'
    ? family
    : 'unverified LONG VARCHAR';
}
/** Binary result lineage for COALESCE's post-selection setWidth. Hex
 * literals are VARBIT (G:12002–12021), not fixed BIT. Conditions and NULLIF's
 * comparison operand never contribute to the result descriptor. */
function nativeBinaryValue(sql: string): Uint8Array | null {
  if (sql === 'NULL') return null;
  const bytes = /^X'([0-9a-f]*)'$/i.exec(sql);
  if (!bytes)
    throw new StorageError('DEFAULT: binary値の共有adapterはraw bytesを必要とします。', 422);
  return Buffer.from(bytes[1]!, 'hex');
}
function implicitNumberType(character: SqlDefault, numeric: DefaultNumberType): DefaultNumberType {
  validateSqlImplicitNumericCast(character, ['real', 'double'].includes(numeric.family));
  const width = defaultStringType(character).width;
  return numeric.family === 'decimal'
    ? { ...numeric, precision: numeric.precision + 2 * width, scale: numeric.scale + width }
    : numeric;
}
function defaultNumberType(node: SqlDefault): DefaultNumberType {
  if (node.kind === 'register' && node.connection === 'IDENTITY_VAL_LOCAL')
    return { family: 'decimal', precision: 31, scale: 0 };
  if (node.kind === 'calendar') return { family: 'bigint', bits: 64, precision: 19, scale: 0 };
  if (node.kind === 'sysfun')
    return node.name === 'SIGN'
      ? { family: 'integer', bits: 32, precision: 10, scale: 0 }
      : { family: 'double', precision: 15, scale: 0 };
  if (node.kind === 'extract')
    return node.field === 'SECOND' && validateSqlDefaultArguments(node.args[0]!) === 'TIMESTAMP'
      ? { family: 'double', precision: 15, scale: 0 }
      : { family: 'integer', bits: 32, precision: 10, scale: 0 };
  if (node.kind === 'builtin') return { family: 'integer', precision: 10, scale: 0, bits: 32 };
  if (node.kind === 'cast' || node.kind === 'input') {
    if (['DECIMAL', 'NUMERIC'].includes(node.target))
      return { family: 'decimal', precision: node.size, scale: node.scale };
    if (node.target === 'REAL') return { family: 'real', precision: 7, scale: 0 };
    if (node.target === 'DOUBLE') return { family: 'double', precision: 15, scale: 0 };
    const bits = node.target === 'SMALLINT' ? 16 : node.target === 'BIGINT' ? 64 : 32;
    return {
      family: bits === 64 ? 'bigint' : 'integer',
      bits,
      precision: bits === 16 ? 5 : bits === 32 ? 10 : 19,
      scale: 0,
    };
  }
  if (node.kind === 'atom' && node.valueKind === 'number') {
    if (node.numericKind === 'approximate') return { family: 'double', precision: 15, scale: 0 };
    const value = parseExactDecimal(nativeNumericText(node.sql, 'exact'));
    if (
      node.sql.includes('.') ||
      value.coefficient < -9223372036854775808n ||
      value.coefficient > 9223372036854775807n
    )
      return {
        family: 'decimal',
        precision:
          value.coefficient === 0n
            ? value.scale
            : Math.max(value.scale, value.coefficient.toString().replace('-', '').length),
        scale: value.scale,
      };
    const bits = value.coefficient >= -2147483648n && value.coefficient <= 2147483647n ? 32 : 64;
    return {
      family: bits === 32 ? 'integer' : 'bigint',
      bits,
      precision: bits === 32 ? 10 : 19,
      scale: 0,
    };
  }
  if (node.kind === 'numeric' && node.operator === 'SQRT')
    return { family: 'double', precision: 15, scale: 0 };
  const operands = resultArguments(node).filter(
    (arg) => validateSqlDefaultArguments(arg) === 'number',
  );
  let types = operands.map(defaultNumberType);
  if (
    node.kind === 'numeric' &&
    node.args.some((arg) => validateSqlDefaultArguments(arg) === 'string')
  ) {
    const numeric = types[0]!;
    types = node.args.map((arg) => {
      if (validateSqlDefaultArguments(arg) === 'number') return defaultNumberType(arg);
      return implicitNumberType(arg, numeric);
    });
  }
  if (!types.length)
    return node.kind === 'numeric' && node.operator === 'ABS'
      ? { family: 'double', precision: 15, scale: 0 }
      : { family: 'integer', bits: 32, precision: 10, scale: 0 };
  if (node.kind === 'numeric' && ['ABS', 'NEGATE', 'POSITIVE'].includes(node.operator))
    return types[0]!;
  if (types.some((type) => type.family === 'double'))
    return { family: 'double', precision: 15, scale: 0 };
  if (types.some((type) => type.family === 'real'))
    return { family: 'real', precision: 7, scale: 0 };
  if (!types.some((type) => type.family === 'decimal'))
    return types.reduce((a, b) => (a.precision >= b.precision ? a : b));
  const a = types[0]!,
    b = types[1] ?? a;
  if (node.kind !== 'numeric' || !['+', '-', '*', '/'].includes(node.operator)) {
    const scale = Math.max(...types.map((type) => type.scale));
    return {
      family: 'decimal',
      precision: Math.min(
        31,
        scale + Math.max(...types.map((type) => type.precision - type.scale)),
      ),
      scale,
    };
  }
  // NumericTypeCompiler:383–510. Implicit strings are cast to the numeric
  // side's descriptor (including its extra character width for DECIMAL).
  const scale =
    node.operator === '/'
      ? Math.max(31 - a.precision + a.scale - b.scale, 0)
      : node.operator === '*'
        ? a.scale + b.scale
        : Math.max(a.scale, b.scale);
  const precision =
    node.operator === '/'
      ? scale + a.precision - a.scale + b.precision
      : node.operator === '*'
        ? a.precision + b.precision
        : scale + Math.max(a.precision - a.scale, b.precision - b.scale) + 1;
  return { family: 'decimal', precision: Math.min(31, precision), scale: Math.min(31, scale) };
}
function castDefaultNumber(
  text: string | null,
  type: DefaultNumberType,
  character = false,
  sourceFamily?: DefaultNumberType['family'],
  foldedConstant = false,
): NativeNumber | null {
  if (text === null) return null;
  const value = sqlNativeNumberCast(text, { ...type, sourceFamily, foldedConstant }, character)!;
  return {
    ...type,
    text: value,
    numericKind: ['real', 'double'].includes(type.family) ? 'approximate' : 'exact',
  };
}
/** The shared DEFAULT AST's numeric constants use the existing exact arithmetic
 * adapter. Integer division truncates; INTEGER/BIGINT overflow is not promoted
 * to SQLite REAL. No project SQL, routines or functions are executed here. */
function sysfunParameterType(node: Extract<SqlDefault, { kind: 'sysfun' }>): DefaultNumberType {
  return node.name === 'RAND'
    ? { family: 'integer', bits: 32, precision: 10, scale: 0 }
    : { family: 'double', precision: 15, scale: 0 };
}
function nativeNumber(node: SqlDefault): NativeNumber | null {
  if (node.kind === 'register' && node.connection === 'IDENTITY_VAL_LOCAL')
    return castDefaultNumber(sqlNativeConnectionState(node.connection), defaultNumberType(node));
  if (node.kind === 'sysfun') {
    const args = node.args.map((arg) => {
      const value = nativeNumber(arg);
      return value === null ? null : sqlNativeNumberCast(value.text, sysfunParameterType(node));
    });
    const text = sqlNativeSysfun(node.name, args),
      type = defaultNumberType(node);
    return text === null
      ? null
      : { ...type, text, numericKind: type.family === 'double' ? 'approximate' : 'exact' };
  }
  if (node.kind === 'extract') {
    const source = validateSqlDefaultArguments(node.args[0]!);
    const value = sqlExtractTemporal(
      node.field,
      decodeDefault(evaluateNativeDefault(node.args[0]!)),
      source === 'string' ? undefined : (source as 'DATE' | 'TIME' | 'TIMESTAMP'),
      node.sqlContext?.formatProfile,
    );
    const type = defaultNumberType(node);
    return value === null
      ? null
      : {
          ...type,
          numericKind: type.family === 'double' ? 'approximate' : 'exact',
          text:
            type.family === 'double' ? javaDoubleString(value === 0 ? 0 : value) : String(value),
        };
  }
  if (node.kind === 'atom' && node.valueKind === 'null') return null;
  if (node.kind === 'atom' && node.valueKind === 'number') {
    const text = nativeNumericText(node.sql, node.numericKind);
    return { text, numericKind: node.numericKind, ...defaultNumberType(node) };
  }
  if (node.kind === 'builtin')
    return castDefaultNumber(decodeDefault(evaluateDefaultBuiltin(node)), defaultNumberType(node));
  if (node.kind === 'cast' || node.kind === 'case' || node.kind === 'scalar') {
    const type = defaultNumberType(node);
    if (node.kind === 'cast') {
      const arg = node.args[0]!;
      let text =
        validateSqlDefaultArguments(arg) === 'number'
          ? (nativeNumber(arg)?.text ?? null)
          : decodeDefault(evaluateNativeDefault(arg));
      if (validateSqlDefaultArguments(arg) === 'string') text = constantCastText(node, text);
      // CastNode:526–544 folds a literal CHAR -> integer via Double.longValue;
      // an implicit runtime cast instead uses SQLInteger.parseInt (strict).
      if (
        validateSqlDefaultArguments(arg) === 'string' &&
        foldedDefaultConstant(arg) &&
        ['integer', 'bigint'].includes(type.family) &&
        text !== null
      ) {
        const value = javaNumericInput.parseDouble(text);
        text = String(
          Number.isNaN(value)
            ? 0n
            : value >= 9223372036854775808
              ? 9223372036854775807n
              : value <= -9223372036854775808
                ? -9223372036854775808n
                : BigInt(Math.trunc(value)),
        );
        return castDefaultNumber(text, type);
      }
      return castDefaultNumber(
        text,
        type,
        validateSqlDefaultArguments(arg) === 'string',
        validateSqlDefaultArguments(arg) === 'number' ? defaultNumberType(arg).family : undefined,
        foldedDefaultConstant(node),
      );
    }
    if (node.kind === 'scalar')
      return castDefaultNumber(decodeDefault(evaluateDefaultScalar(node)), type);
    const chosen = chooseDefault(node);
    const value = chosen ? nativeNumber(chosen) : null;
    // ConditionalNode:268–277 casts only differing type precedence. Same-family
    // DECIMAL arms retain their value's scale while exposing the merged binder descriptor.
    return value?.family === type.family
      ? { ...value, ...type }
      : castDefaultNumber(value?.text ?? null, type);
  }
  if (node.kind !== 'numeric') throw new StorageError('数値式の引数の型が不正です。', 422);
  const descriptor = defaultNumberType(node);
  const values = node.args.map((arg) =>
    validateSqlDefaultArguments(arg) === 'string'
      ? castDefaultNumber(
          decodeDefault(evaluateNativeDefault(arg)),
          implicitNumberType(
            arg,
            defaultNumberType(
              node.args.find((item) => validateSqlDefaultArguments(item) === 'number')!,
            ),
          ),
          true,
        )
      : nativeNumber(arg),
  );
  if (values.some((value) => value === null)) return null;
  const args = values as NativeNumber[];
  return evaluateDerbyNumeric(
    node.operator,
    descriptor,
    args,
    (message) => new StorageError(message, 422),
  );
}
function fixedDefaultLength(node: SqlDefault): number | undefined {
  if (node.kind === 'input' && node.target === 'REAL') return 4;
  const type = validateSqlDefaultArguments(node);
  if (type === 'string') {
    const string = defaultStringType(node);
    return string.varying ? undefined : string.width;
  }
  // Binary width is a maximum, not the runtime byte count. The native dynamic
  // LENGTH callback's -2 descriptor must never become a constant SQL value.
  if (type === 'binary') return undefined;
  if (type === 'number') {
    const number = defaultNumberType(node);
    return number.family === 'decimal'
      ? Math.floor(number.precision / 2) + 1
      : number.family === 'real'
        ? 4
        : number.family === 'integer'
          ? number.bits === 16
            ? 2
            : 4
          : 8;
  }
  return type === 'DATE'
    ? 4
    : type === 'TIME'
      ? 3
      : type === 'TIMESTAMP'
        ? 10
        : type === 'boolean'
          ? 1
          : undefined;
}
/** Shared binder/value seam for row predicates. Inputs carry only validated
 * definition descriptors; no data is read and no session value is guessed. */
export function fixedNumericBinding(node: SqlDefault) {
  validateDefaultCacheSafety(node);
  validateSqlDefaultArguments(node);
  validateDefaultCapabilities(node);
  return {
    descriptor: defaultNumberType(node),
    operands: node.kind === 'numeric' ? node.args.map(defaultNumberType) : [],
    length:
      node.kind === 'builtin' && node.name === 'LENGTH'
        ? fixedDefaultLength(node.args[0]!)
        : undefined,
  };
}
/** Closed, non-executable dependency metadata; source text is always quoted. */
export function guardSqlDefaultDependencies(
  value: string,
  dependencies: readonly SqlDefaultDependency[],
): string {
  if (!dependencies.length) return value;
  const metadata = literal(JSON.stringify(dependencies));
  // Pins are transported in SQL, but validated once at the common execution
  // boundary before SQLite can skip a scan or evaluate any argument.
  return dependencies.some((dependency) => dependency.bindingContext !== undefined)
    ? '(xtea_sql_execution_context(' + metadata + ',' + value + '))'
    : '(xtea_sql_default_context(' + metadata + ',' + value + '))';
}
/** Generic row-expression bridge to the DEFAULT binder and native catalog.
 * Only the compiler supplies input SQL; authored SQL never enters this seam. */
export function lowerSqlNativeExpression(
  node: SqlDefault,
  input: (slot: number, target: string) => string,
  nativeContext?: SqlNativeContext,
  guardDependencies = true,
) {
  validateDefaultCacheSafety(node);
  const attach = (value: SqlDefault): SqlDefault => ({
    ...value,
    ...(nativeContext ? { nativeContext } : {}),
    ...(value.kind === 'input'
      ? { sql: input(value.slot, value.target) }
      : 'args' in value
        ? { args: value.args.map(attach) }
        : {}),
  });
  const bound = bindDefaultCaseResults(attach(node), true);
  validateSqlDefaultArguments(bound);
  validateDefaultCapabilities(bound);
  const type = validateSqlDefaultArguments(bound);
  const descriptor = type === 'number' ? defaultNumberType(bound) : undefined;
  const string =
    type === 'string'
      ? {
          ...defaultStringType(bound),
          clob: defaultStringType(bound).family === 'CLOB',
          long: defaultStringType(bound).family === 'LONG VARCHAR',
        }
      : undefined;
  // Reuse DEFAULT's closed dependency guard for predicate replay too. Context
  // withdrawal must not leave an old compiled Calendar/identity profile live.
  const dependencies = defaultDependencies(bound);
  const value = type === 'number' ? numericOperand(bound) : expressionOperand(bound);
  return {
    sql: guardDependencies ? guardSqlDefaultDependencies(value, dependencies) : value,
    dependencies,
    type,
    descriptor,
    string,
    binary: type === 'binary' ? defaultBinaryType(bound) : undefined,
  };
}
export function fixedNumericConstant(node: SqlDefault): DerbyNumber | null {
  validateSqlDefaultArguments(node);
  validateDefaultCapabilities(node);
  const result = nativeNumber(node);
  if (result && result.precision > 31)
    throw new StorageError('31桁を超える数値定数のSQL adapterは未対応です。', 422);
  return result;
}
function defaultAscii(node: SqlDefault): boolean {
  const type = validateSqlDefaultArguments(node);
  if (type !== 'string') return true;
  if (node.kind === 'atom')
    return (decodeDefault(node.sql) ?? '').split('').every((char) => char.charCodeAt(0) <= 127);
  if (node.kind === 'cast') return defaultAscii(node.args[0]!);
  return 'args' in node && resultArguments(node).every(defaultAscii);
}
function defaultInt(value: NativeNumber | null): number | null {
  if (!value) return null;
  return sqlNativeInt(value.text, value.numericKind === 'approximate');
}
function evaluateDefaultBuiltin(node: Extract<SqlDefault, { kind: 'builtin' }>): string {
  const dynamic = currentDefault(node),
    source = node.args[0]!;
  if (['UPPER', 'LOWER'].includes(node.name))
    return (
      '(xtea_sql_case(' + (node.name === 'UPPER' ? '1' : '0') + ',' + stringOperand(source) + '))'
    );
  if (dynamic) {
    const sourceSQL =
      validateSqlDefaultArguments(source) === 'string'
        ? stringOperand(source)
        : expressionOperand(source);
    if (node.name === 'LENGTH')
      return validateSqlDefaultArguments(source) === 'binary'
        ? '(xtea_sql_binary_length(' + sourceSQL + '))'
        : '(xtea_sql_length(' + (fixedDefaultLength(source) ?? -1) + ',' + sourceSQL + '))';
    if (node.name === 'TRIM')
      return (
        '(xtea_sql_trim(' +
        sourceSQL +
        ',' +
        stringOperand(node.args[1]!) +
        ',' +
        literal(node.mode ?? 'BOTH') +
        '))'
      );
    const start = node.args[node.name === 'LOCATE' ? 2 : 1];
    const number = (arg: SqlDefault | undefined, missing: string) =>
      arg
        ? validateSqlDefaultArguments(arg) === 'null'
          ? 'NULL'
          : numericOperand(arg)
        : literal(missing);
    if (node.name === 'LOCATE')
      return (
        '(xtea_sql_locate(' +
        sourceSQL +
        ',' +
        stringOperand(node.args[1]!) +
        ',' +
        number(start, '1') +
        ',' +
        (start && ['real', 'double'].includes(defaultNumberType(start).family) ? 1 : 0) +
        '))'
      );
    const length = node.args[2];
    const flags =
      (start && ['real', 'double'].includes(defaultNumberType(start).family) ? 1 : 0) |
      (length && ['real', 'double'].includes(defaultNumberType(length).family) ? 2 : 0);
    return (
      '(xtea_sql_substring(' +
      sourceSQL +
      ',' +
      number(start, '1') +
      ',' +
      number(length, '') +
      ',' +
      defaultStringType(source).width +
      ',' +
      flags +
      '))'
    );
  }
  if (node.name === 'LENGTH') {
    const constant = fixedDefaultLength(source);
    if (dynamic) {
      if (constant !== undefined)
        return (
          '(CASE WHEN ' +
          expressionOperand(source) +
          ' IS NULL THEN NULL ELSE ' +
          constant +
          ' END)'
        );
      if (!defaultAscii(source))
        throw new StorageError(
          'DEFAULT: 動的UTF-16 LENGTHには共通native文字adapterが必要です。',
          422,
        );
      return '(length(' + expressionOperand(source) + '))';
    }
    const value = decodeDefault(evaluateNativeDefault(source));
    if (value === null) return 'NULL';
    return String(
      constant ??
        (validateSqlDefaultArguments(source) === 'binary'
          ? Number(sqlNativeBinaryLength(Buffer.from(value.slice(2, -1), 'hex')))
          : value.length),
    );
  }
  if (node.name === 'TRIM') {
    // TernaryOperatorNode evaluates receiver then trim operand even if NULL.
    const sourceSQL = expressionOperand(source);
    if (currentDefault(node.args[1]!))
      throw new StorageError('DEFAULT: 動的TRIM文字にはnative文字adapterが必要です。', 422);
    const character = decodeDefault(evaluateNativeDefault(node.args[1]!));
    if (character === null) return 'NULL';
    if (character.length !== 1)
      throw new StorageError('DEFAULT: TRIM文字はUTF-16で1文字です。', 422);
    if (dynamic)
      return (
        '(' +
        (node.mode === 'LEADING' ? 'ltrim' : node.mode === 'TRAILING' ? 'rtrim' : 'trim') +
        '(' +
        sourceSQL +
        ',' +
        literal(character) +
        '))'
      );
    let value = decodeDefault(sourceSQL);
    if (value === null) return 'NULL';
    if (node.mode !== 'TRAILING') while (value.startsWith(character)) value = value.slice(1);
    if (node.mode !== 'LEADING') while (value.endsWith(character)) value = value.slice(0, -1);
    return literal(value);
  }
  // Evaluate every argument in source order before the method's NULL checks.
  // Keep getInt conversion separate: SUBSTR checks NULL first, LOCATE calls
  // start.getInt first (SQLChar:2375–2400,2450–2487).
  const sourceSQL = expressionOperand(source);
  const haystack = node.name === 'LOCATE' ? node.args[1]! : undefined;
  const haystackSQL = haystack ? expressionOperand(haystack) : undefined;
  const startNode = node.args[node.name === 'LOCATE' ? 2 : 1];
  if (
    (startNode && currentDefault(startNode)) ||
    (node.args[2] && node.name === 'SUBSTR' && currentDefault(node.args[2]))
  )
    throw new StorageError('DEFAULT: 動的文字位置にはnative整数adapterが必要です。', 422);
  const startValue = startNode ? nativeNumber(startNode) : undefined;
  const lengthValue =
    node.name === 'SUBSTR' && node.args[2] ? nativeNumber(node.args[2]) : undefined;
  if (
    node.name === 'SUBSTR' &&
    (sourceSQL === 'NULL' || startValue === null || lengthValue === null)
  )
    return 'NULL';
  const start = startValue === undefined ? 1 : defaultInt(startValue);
  const length = lengthValue === undefined ? undefined : defaultInt(lengthValue);
  if (node.name === 'LOCATE' && (sourceSQL === 'NULL' || haystackSQL === 'NULL')) return 'NULL';
  const from = start ?? 1;
  if (from < 1)
    throw new StorageError(
      dynamic
        ? 'DEFAULT: 動的NULLと範囲検査の順序を保持するnative文字位置adapterが必要です。'
        : 'DEFAULT: 文字の開始位置は1以上です。',
      422,
    );
  if (node.name === 'SUBSTR') {
    const maximum = defaultStringType(source).width,
      size = length ?? maximum - from + 1;
    if (from > maximum || size < 0 || size > maximum - from + 1)
      throw new StorageError(
        dynamic
          ? 'DEFAULT: 動的NULLと範囲検査の順序を保持するnative文字位置adapterが必要です。'
          : 'DEFAULT: SUBSTRの位置/長さが宣言幅の範囲外です。',
        422,
      );
    if (dynamic) {
      if (!defaultAscii(source))
        throw new StorageError(
          'DEFAULT: 動的UTF-16 SUBSTRには共通native文字adapterが必要です。',
          422,
        );
      return '(substr(' + sourceSQL + ',' + from + ',' + size + '))';
    }
    const text = decodeDefault(sourceSQL);
    return literal(text === null ? null : text.slice(from - 1, from - 1 + size));
  }
  if (dynamic) {
    if (!defaultAscii(source) || !defaultAscii(haystack!))
      throw new StorageError(
        'DEFAULT: 動的UTF-16 LOCATEには共通native文字adapterが必要です。',
        422,
      );
    const needle = sourceSQL,
      text = haystackSQL!,
      found = 'instr(substr(' + text + ',' + from + '),' + needle + ')';
    return (
      '(CASE WHEN ' +
      needle +
      ' IS NULL OR ' +
      text +
      ' IS NULL THEN NULL WHEN ' +
      needle +
      " = '' THEN " +
      from +
      ' WHEN ' +
      found +
      '=0 THEN 0 ELSE ' +
      found +
      '+' +
      (from - 1) +
      ' END)'
    );
  }
  const needle = decodeDefault(sourceSQL),
    text = decodeDefault(haystackSQL!);
  return needle === null || text === null
    ? 'NULL'
    : String(needle === '' ? from : text.indexOf(needle, from - 1) + 1);
}
function defaultComparisonKind(args: SqlDefault[]): string {
  if (args.some((arg) => validateSqlDefaultArguments(arg) === 'number'))
    return args.some((arg) => defaultNumberType(arg).family === 'double')
      ? 'double'
      : args.some((arg) => defaultNumberType(arg).family === 'real')
        ? 'real'
        : 'decimal';
  return args.map(validateSqlDefaultArguments).find((type) => type !== 'null') ?? 'string';
}
function defaultCondition(node: SqlDefault): boolean | null {
  if (node.kind !== 'predicate') {
    const value = evaluateNativeDefault(node);
    return /^NULL$/i.test(value) ? null : /^TRUE$/i.test(value);
  }
  const a = node.args[0]!;
  if (node.operator === 'LIKE') {
    const values = node.args.map((arg) => decodeDefault(evaluateNativeDefault(arg)));
    return sqlNativeLike(values[0]!, values[1]!, node.args.length === 3 ? values[2]! : undefined);
  }
  if (node.operator === 'IN') {
    if (node.args.some((arg) => validateSqlDefaultArguments(arg) === 'binary')) {
      const values = node.args.slice(1).map((arg) => nativeBinaryValue(evaluateNativeDefault(arg)));
      const left = nativeBinaryValue(evaluateNativeDefault(a));
      if (left === null) return null;
      let unknown = false;
      for (const value of values) {
        const comparison = sqlNativeCompareBinary(left, value);
        if (comparison === 0) return true;
        if (comparison === null) unknown = true;
      }
      return unknown ? null : false;
    }
    // InListOperatorNode.preprocess:128–145 rewrites a singleton to '='.
    if (node.args.length === 2) return defaultCondition({ ...node, operator: '=' });
    const value = (arg: SqlDefault) =>
      validateSqlDefaultArguments(arg) === 'number'
        ? (nativeNumber(arg)?.text ?? null)
        : decodeDefault(evaluateNativeDefault(arg));
    const values = node.args.slice(1).map(value);
    return sqlNativeIn(defaultComparisonKind(node.args), values, value(a));
  }
  if (node.operator === 'NOT') {
    const value = defaultCondition(a);
    return value === null ? null : !value;
  }
  if (['AND', 'OR'].includes(node.operator)) {
    const left = defaultCondition(a);
    if (node.operator === 'AND' && left === false) return false;
    if (node.operator === 'OR' && left === true) return true;
    const right = defaultCondition(node.args[1]!);
    return node.operator === 'AND'
      ? left === false || right === false
        ? false
        : left === null || right === null
          ? null
          : true
      : left === true || right === true
        ? true
        : left === null || right === null
          ? null
          : false;
  }
  const left = decodeDefault(evaluateNativeDefault(a));
  if (node.operator === 'IS NULL') return left === null;
  if (node.operator === 'IS NOT NULL') return left !== null;
  const right = decodeDefault(evaluateNativeDefault(node.args[1]!));
  if (left === null || right === null) return null;
  const type = validateSqlDefaultArguments(a);
  const numeric = type === 'number';
  const kind = numeric ? defaultComparisonKind(node.args) : type;
  const comparison =
    type === 'binary'
      ? sqlNativeCompareBinary(
          nativeBinaryValue(evaluateNativeDefault(a)),
          nativeBinaryValue(evaluateNativeDefault(node.args[1]!)),
        )!
      : sqlNativeCompare(kind, left, right)!;
  return node.operator === '='
    ? comparison === 0
    : node.operator === '<>'
      ? comparison !== 0
      : node.operator === '<'
        ? comparison < 0
        : node.operator === '>'
          ? comparison > 0
          : node.operator === '<='
            ? comparison <= 0
            : comparison >= 0;
}
function chooseDefault(node: Extract<SqlDefault, { kind: 'case' }>): SqlDefault | undefined {
  for (let i = 0; i < node.args.length - 1; i += 2)
    if (defaultCondition(node.args[i]!) === true) return node.args[i + 1];
  return node.args.at(-1);
}
/** Keep evaluated values, not selected AST nodes: NULLIF's cached left value
 * must serve both comparison and result (G:12566–12598, DERBY-6569). */
function evaluateDefaultScalar(node: Extract<SqlDefault, { kind: 'scalar' }>): string {
  const values = node.args.map(evaluateNativeDefault);
  if (node.name === 'NULLIF') {
    const left = decodeDefault(values[0]!),
      right = decodeDefault(values[1]!);
    const comparison =
      validateSqlDefaultArguments(node) === 'binary'
        ? sqlNativeCompareBinary(nativeBinaryValue(values[0]!), nativeBinaryValue(values[1]!))
        : sqlNativeCompare(defaultComparisonKind(node.args), left, right);
    return comparison === 0 ? 'NULL' : values[0]!;
  }
  // Array first, then receiver again, then select. Never cast unselected DVDs.
  evaluateNativeDefault(coalesceReceiver(node));
  return values.find((value) => decodeDefault(value) !== null) ?? 'NULL';
}
/** One model-owned policy serves editing/publication and all value emitters.
 * Storage only translates its pure diagnostic to the established HTTP error. */
export function validateDefaultCacheSafety(node: SqlDefault): void {
  try {
    validateSqlDefaultCacheSafety(node);
  } catch (error) {
    throw new StorageError(error instanceof Error ? error.message : String(error), 422);
  }
}
function scalarOperand(
  node: Extract<SqlDefault, { kind: 'scalar' }>,
  operand: (arg: SqlDefault) => string,
): string {
  const args = node.args.map(operand);
  const receiver = node.name === 'COALESCE' ? coalesceReceiver(node) : undefined;
  return node.name === 'NULLIF'
    ? '(xtea_sql_nullif(' + literal(defaultComparisonKind(node.args)) + ',' + args.join(',') + '))'
    : '(xtea_sql_coalesce_receiver(' + [...args, operand(receiver!)].join(',') + '))';
}
/** Numeric SQL is TEXT between shared native operations; never SQLite REAL.
 * Static type descriptors stay separate from the value's BigDecimal scale. */
function numericOperand(node: SqlDefault): string {
  if (node.kind === 'input') return node.sql;
  if (node.kind === 'register') return evaluateNativeDefault(node);
  if (!currentDefault(node)) return literal(nativeNumber(node)?.text ?? null);
  const type = defaultNumberType(node);
  const cast = (arg: SqlDefault, force = false) => {
    const source = validateSqlDefaultArguments(arg);
    const sql = source === 'number' ? numericOperand(arg) : expressionOperand(arg);
    if (!force && source === 'number' && defaultNumberType(arg).family === type.family) return sql;
    return (
      '(xtea_sql_number_cast(' +
      literal(
        JSON.stringify({
          ...type,
          sourceFamily: source === 'number' ? defaultNumberType(arg).family : undefined,
        }),
      ) +
      ',' +
      (source === 'string' ? 1 : 0) +
      ',' +
      sql +
      '))'
    );
  };
  if (node.kind === 'cast') return cast(node.args[0]!, true);
  if (node.kind === 'case')
    return (
      '(CASE ' +
      node.args
        .slice(0, -1)
        .map((arg, i) => (i % 2 === 0 ? 'WHEN ' + expressionOperand(arg) : 'THEN ' + cast(arg)))
        .join(' ') +
      ' ELSE ' +
      cast(node.args.at(-1)!) +
      ' END)'
    );
  if (node.kind === 'scalar') {
    const sql = scalarOperand(node, numericOperand);
    // Only COALESCE normalizes the selected DVD to its merged descriptor.
    return node.name === 'COALESCE'
      ? '(xtea_sql_number_cast(' + literal(JSON.stringify(type)) + ',0,' + sql + '))'
      : sql;
  }
  if (
    node.kind === 'builtin' ||
    node.kind === 'extract' ||
    node.kind === 'sysfun' ||
    node.kind === 'calendar'
  )
    return evaluateNativeDefault(node);
  if (node.kind !== 'numeric')
    throw new StorageError('DEFAULT: 動的数値の型を確定できません。', 422);
  const args = node.args.map((arg) => {
    if (validateSqlDefaultArguments(arg) !== 'string') return numericOperand(arg);
    const implicit = implicitNumberType(
      arg,
      defaultNumberType(node.args.find((item) => validateSqlDefaultArguments(item) === 'number')!),
    );
    return (
      '(xtea_sql_number_cast(' +
      literal(JSON.stringify(implicit)) +
      ',1,' +
      expressionOperand(arg) +
      '))'
    );
  });
  return (
    '(xtea_sql_number(' +
    literal(node.operator) +
    ',' +
    literal(JSON.stringify(type)) +
    ',' +
    args[0] +
    ',' +
    (args[1] ?? 'NULL') +
    '))'
  );
}
function selectedStringSQL(
  node: Extract<SqlDefault, { kind: 'case' | 'scalar' }>,
  sql: string,
): string {
  const descriptor = defaultStringType(node);
  return (
    '(xtea_sql_selected_string(' +
    literal(node.kind === 'case' ? 'CASE' : node.name) +
    ',' +
    descriptor.width +
    ',' +
    (descriptor.varying ? 1 : 0) +
    ',' +
    sql +
    '))'
  );
}
function stringOperand(node: SqlDefault): string {
  if (validateSqlDefaultArguments(node) === 'binary') return expressionOperand(node);
  if (!currentDefault(node)) {
    const value = decodeDefault(evaluateNativeDefault(node));
    if (value === null) return 'NULL';
    // Both carriers are accepted by the same catalog. Prefer compact native
    // TEXT when UTF-8 round-trips losslessly; unconditional UTF-16 hex grows a
    // legal 32700-char DEFAULT beyond the SQL/schema reader's 100000 limit.
    // NUL and unpaired surrogates still need the exact raw UTF-16 carrier.
    return !value.includes('\0') && Buffer.from(value, 'utf8').toString('utf8') === value
      ? literal(value)
      : "X'" + Buffer.from(value, 'utf16le').toString('hex') + "'";
  }
  return expressionOperand(node);
}
function expressionOperand(node: SqlDefault): string {
  const sql = evaluateNativeDefault(node);
  return /^(?:N'|(?:DATE|TIME|TIMESTAMP)\s+')/.test(sql) ? literal(decodeDefault(sql)) : sql;
}
function evaluateDefaultExpression(
  node: Exclude<
    SqlDefault,
    { kind: 'atom' | 'current' | 'register' | 'numeric' | 'temporal' | 'input' }
  >,
): string {
  const type = validateSqlDefaultArguments(node);
  const dynamic = currentDefault(node);
  if (node.kind === 'calendar') {
    const context = node.nativeContext!;
    const [receiver, other] = node.args;
    const receiverType = validateSqlDefaultArguments(receiver!);
    const otherType = validateSqlDefaultArguments(other!);
    const sql =
      otherType === 'null'
        ? 'NULL'
        : node.operator === 'TIMESTAMPADD'
          ? numericOperand(other!)
          : expressionOperand(other!);
    return (
      '(xtea_sql_calendar(' +
      literal(node.operator) +
      ',' +
      literal(node.interval) +
      ',' +
      literal(receiverType === 'null' ? 'TIMESTAMP' : receiverType) +
      ',' +
      expressionOperand(receiver!) +
      ',' +
      literal(otherType === 'null' ? 'TIMESTAMP' : otherType) +
      ',' +
      sql +
      ',' +
      context.currentDateSQL +
      ',' +
      literal(JSON.stringify(context.calendarProfile)) +
      '))'
    );
  }
  if (node.kind === 'sysfun') {
    if (!dynamic) return nativeNumber(node)?.text ?? 'NULL';
    const type = literal(JSON.stringify(sysfunParameterType(node)));
    const args = node.args.map((arg) =>
      node.name === 'RAND' &&
      validateSqlDefaultArguments(arg) === 'number' &&
      ['real', 'double'].includes(defaultNumberType(arg).family) &&
      !foldedDefaultConstant(arg)
        ? '(xtea_sql_integer_get(' + numericOperand(arg) + ',1))'
        : '(xtea_sql_number_cast(' + type + ',0,' + numericOperand(arg) + '))',
    );
    return (
      '(xtea_sql_sysfun(' + literal(node.name) + (args.length ? ',' + args.join(',') : '') + '))'
    );
  }
  if (node.kind === 'extract') {
    if (!dynamic) return nativeNumber(node)?.text ?? 'NULL';
    return (
      '(xtea_sql_extract(' +
      literal(node.field) +
      ',' +
      literal(validateSqlDefaultArguments(node.args[0]!)) +
      ',' +
      (validateSqlDefaultArguments(node.args[0]!) === 'string'
        ? stringOperand(node.args[0]!)
        : expressionOperand(node.args[0]!)) +
      '))'
    );
  }
  if (node.kind === 'builtin') return evaluateDefaultBuiltin(node);
  if (dynamic && type === 'number') return numericOperand(node);
  if (node.kind === 'case' || node.kind === 'scalar') {
    if (dynamic) {
      if (node.kind === 'case') {
        const sql =
          '(CASE ' +
          node.args
            .slice(0, -1)
            .map((arg, i) =>
              i % 2 === 0
                ? 'WHEN ' + expressionOperand(arg)
                : 'THEN ' + (type === 'string' ? stringOperand(arg) : expressionOperand(arg)),
            )
            .join(' ') +
          ' ELSE ' +
          (type === 'string'
            ? stringOperand(node.args.at(-1)!)
            : expressionOperand(node.args.at(-1)!)) +
          ' END)';
        return type === 'string' ? selectedStringSQL(node, sql) : sql;
      }
      const sql = scalarOperand(node, type === 'string' ? stringOperand : expressionOperand);
      if (type === 'string') return selectedStringSQL(node, sql);
      if (node.name === 'COALESCE' && type === 'binary') {
        const descriptor = defaultBinaryType(node);
        return (
          '(xtea_sql_binary_normalize(' +
          literal(descriptor.target) +
          ',' +
          descriptor.width +
          ',' +
          sql +
          '))'
        );
      }
      return sql;
    }
    if (type === 'number') return nativeNumber(node)?.text ?? 'NULL';
    const chosen = node.kind === 'case' ? chooseDefault(node) : undefined;
    const sql =
      node.kind === 'scalar'
        ? evaluateDefaultScalar(node)
        : chosen
          ? evaluateNativeDefault(chosen)
          : 'NULL';
    if (node.kind === 'scalar' && node.name === 'COALESCE' && type === 'binary') {
      const descriptor = defaultBinaryType(node);
      return literal(
        sqlNativeBinaryCast(nativeBinaryValue(sql), descriptor.target, descriptor.width, true),
      );
    }
    if (type === 'string') {
      const descriptor = defaultStringType(node);
      return literal(
        sqlNativeSelectedString(
          node.kind === 'case' ? 'CASE' : node.name,
          decodeDefault(sql),
          descriptor.width,
          descriptor.varying,
        ),
      );
    }
    return sql;
  }
  if (node.kind === 'predicate') {
    if (!dynamic) {
      const result = defaultCondition(node);
      return result === null ? 'NULL' : result ? 'TRUE' : 'FALSE';
    }
    const argTypes = node.args.map(validateSqlDefaultArguments);
    if (node.operator === 'LIKE')
      return (
        '(xtea_sql_like(' +
        stringOperand(node.args[0]!) +
        ',' +
        stringOperand(node.args[1]!) +
        ',' +
        (node.args.length === 3 ? '1,' + stringOperand(node.args[2]!) : '0,NULL') +
        '))'
      );
    if (node.operator === 'IN') {
      if (argTypes.includes('binary'))
        return (
          '(xtea_sql_binary_key(' +
          expressionOperand(node.args[0]!) +
          ') IN (' +
          node.args
            .slice(1)
            .map((arg) => 'xtea_sql_binary_key(' + expressionOperand(arg) + ')')
            .join(',') +
          '))'
        );
      if (node.args.length === 2) return expressionOperand({ ...node, operator: '=' });
      const sql = (arg: SqlDefault) =>
        validateSqlDefaultArguments(arg) === 'number'
          ? numericOperand(arg)
          : validateSqlDefaultArguments(arg) === 'string'
            ? stringOperand(arg)
            : expressionOperand(arg);
      return (
        '(xtea_sql_in(' +
        literal(defaultComparisonKind(node.args)) +
        ',' +
        [...node.args.slice(1), node.args[0]!].map(sql).join(',') +
        '))'
      );
    }
    if (['AND', 'OR'].includes(node.operator)) {
      const left = expressionOperand(node.args[0]!),
        right = expressionOperand(node.args[1]!);
      const short = node.operator === 'AND' ? 0 : 1;
      return (
        '(CASE ' +
        left +
        ' WHEN ' +
        short +
        ' THEN ' +
        short +
        ' WHEN ' +
        (1 - short) +
        ' THEN ' +
        right +
        ' ELSE CASE ' +
        right +
        ' WHEN ' +
        short +
        ' THEN ' +
        short +
        ' ELSE NULL END END)'
      );
    }
    if (!node.operator.startsWith('IS ') && !['AND', 'OR', 'NOT'].includes(node.operator)) {
      const numeric = argTypes.includes('number');
      const kind = numeric
        ? defaultComparisonKind(node.args)
        : (argTypes.find((type) => type !== 'null') ?? 'string');
      const args = node.args.map((arg) =>
        validateSqlDefaultArguments(arg) === 'null'
          ? 'NULL'
          : numeric
            ? numericOperand(arg)
            : validateSqlDefaultArguments(arg) === 'string'
              ? stringOperand(arg)
              : expressionOperand(arg),
      );
      return kind === 'binary'
        ? '(xtea_sql_binary_compare(' + args.join(',') + ') ' + node.operator + ' 0)'
        : '(xtea_sql_compare(' +
            literal(kind) +
            ',' +
            args.join(',') +
            ') ' +
            node.operator +
            ' 0)';
    }
    const args = node.args.map((arg, i) =>
      argTypes[i] === 'string' && !node.operator.startsWith('IS ')
        ? '(rtrim(' + expressionOperand(arg) + ", ' '))"
        : expressionOperand(arg),
    );
    return node.operator === 'NOT'
      ? '(NOT ' + args[0] + ')'
      : '(' + args[0] + ' ' + node.operator + (args.length === 2 ? ' ' + args[1] : '') + ')';
  }
  if (node.kind === 'concat') {
    if (dynamic)
      return type === 'binary'
        ? '(xtea_sql_binary_concat(' + node.args.map(expressionOperand).join(',') + '))'
        : '(xtea_sql_concat(' +
            literal(defaultConcatFamily(node)) +
            ',' +
            node.args.map(stringOperand).join(',') +
            '))';
    const args = node.args.map((arg) => decodeDefault(evaluateNativeDefault(arg)));
    if (args.includes(null)) return 'NULL';
    if (type === 'binary')
      return literal(
        sqlNativeBinaryConcat(
          Buffer.from(args[0]!.slice(2, -1), 'hex'),
          Buffer.from(args[1]!.slice(2, -1), 'hex'),
        ),
      );
    return literal(sqlNativeConcat(defaultConcatFamily(node), args[0]!, args[1]!));
  }
  if (type === 'number') {
    if (dynamic)
      throw new StorageError(
        'DEFAULT: 動的な数値CASTにはinsert-timeのnative数値adapterが必要です。',
        422,
      );
    return nativeNumber(node)?.text ?? 'NULL';
  }
  const source = validateSqlDefaultArguments(node.args[0]!);
  if (type === 'binary') {
    if (dynamic)
      return (
        '(xtea_sql_binary_cast(' +
        literal(node.target) +
        ',' +
        node.size +
        ',' +
        expressionOperand(node.args[0]!) +
        '))'
      );
    const value = decodeDefault(evaluateNativeDefault(node.args[0]!));
    return literal(
      sqlNativeBinaryCast(
        value === null ? null : Buffer.from(value.slice(2, -1), 'hex'),
        node.target,
        node.size,
      ),
    );
  }
  if (dynamic) {
    let arg =
      source === 'string'
        ? constantCastSQL(node, stringOperand(node.args[0]!))
        : expressionOperand(node.args[0]!);
    if (source === 'null') return arg;
    if (['DATE', 'TIME', 'TIMESTAMP', 'boolean'].includes(type) && source === type) return arg;
    if (type === 'string') {
      if (['DATE', 'TIME', 'TIMESTAMP'].includes(source))
        arg =
          '(xtea_sql_temporal_text(' +
          literal(source) +
          ',' +
          arg +
          ',' +
          (foldedDefaultConstant(node) ? 1 : 0) +
          ',' +
          (node.nativeContext
            ? literal(JSON.stringify(node.nativeContext.calendarProfile))
            : 'NULL') +
          '))';
      const value =
        source === 'number'
          ? defaultNumberType(node.args[0]!).family === 'real'
            ? '(xtea_sql_real_text(' + numericOperand(node.args[0]!) + '))'
            : numericOperand(node.args[0]!)
          : source === 'boolean'
            ? '(xtea_sql_boolean_text(' + arg + '))'
            : arg;
      const strict =
        source !== 'string' &&
        !(source === 'number' && defaultNumberType(node.args[0]!).family === 'decimal');
      return (
        '(xtea_sql_character(' +
        literal(node.target) +
        ',' +
        defaultCastSize(node) +
        ',' +
        (strict ? 1 : 0) +
        ',' +
        value +
        '))'
      );
    }
    if (source === 'TIMESTAMP' && type === 'DATE') return jdbcDateSQL('(substr(' + arg + ',1,10))');
    if (source === 'TIMESTAMP' && type === 'TIME') return temporalExpression(node.args[0]!, 'TIME');
    if (source === 'DATE' && type === 'TIMESTAMP')
      return '(' + jdbcDateSQL(arg) + " || ' 00:00:00')";
    if (type === 'TIMESTAMP' && source === 'string' && !foldedDefaultConstant(node))
      return (
        '(xtea_sql_timestamp_cast(' +
        "xtea_sql_temporal('TIMESTAMP','cast',0," +
        arg +
        ')' +
        ',' +
        literal(JSON.stringify(node.nativeContext!.calendarProfile)) +
        '))'
      );
    if (['DATE', 'TIME', 'TIMESTAMP'].includes(type))
      return (
        '(xtea_sql_temporal(' +
        literal(type) +
        ',' +
        literal(
          source === 'string' ? (foldedDefaultConstant(node) ? 'cast' : 'cast-string') : source,
        ) +
        ',0,' +
        arg +
        '))'
      );
    if (type === 'boolean' && source === 'string') return '(xtea_sql_boolean(' + arg + '))';
    throw new StorageError('DEFAULT: この動的CAST系列にはnative adapterが必要です。', 422);
  }
  let text =
    source === 'number'
      ? (nativeNumber(node.args[0]!)?.text ?? null)
      : decodeDefault(evaluateNativeDefault(node.args[0]!));
  if (text === null) return 'NULL';
  if (source === 'string') text = constantCastText(node, text)!;
  if (type === 'string') {
    const size = defaultCastSize(node);
    if (source === 'number' && defaultNumberType(node.args[0]!).family === 'real')
      text = javaFloatString(Number(text));
    if (['DATE', 'TIME', 'TIMESTAMP'].includes(source))
      text = sqlNativeTemporalText(
        source as 'DATE' | 'TIME' | 'TIMESTAMP',
        text,
        foldedDefaultConstant(node),
        node.nativeContext?.calendarProfile,
      )!;
    if (source === 'boolean') text = text.toLowerCase();
    if (
      text.length > size &&
      source !== 'string' &&
      (node.args[0]!.kind === 'atom' ||
        !(source === 'number' && defaultNumberType(node.args[0]!).family === 'decimal')) &&
      /[^ ]/.test(text.slice(size))
    )
      throw new StorageError('DEFAULT: 固定長値の文字CASTで切捨てが起きます。', 422);
    return literal(node.target === 'CHAR' ? text.slice(0, size).padEnd(size) : text.slice(0, size));
  }
  if (type === 'boolean') {
    const result = sqlNativeBoolean(text);
    return result === null ? 'NULL' : result ? 'TRUE' : 'FALSE';
  }
  return (
    node.target +
    ' ' +
    literal(
      source === 'string' && !foldedDefaultConstant(node)
        ? sqlNativeTemporal(
            type as 'DATE' | 'TIME' | 'TIMESTAMP',
            'cast-string',
            false,
            text,
            node.sqlContext?.formatProfile,
          )!
        : parseSqlTemporal(
            type as 'DATE' | 'TIME' | 'TIMESTAMP',
            text,
            source === 'DATE' || source === 'TIME' || source === 'TIMESTAMP' ? source : undefined,
            node.sqlContext?.formatProfile,
          ),
    )
  );
}
/** Only validated ISO DATE SQL reaches this emitter. Mirror the common
 * sqlTimestampDate character/JDBC coercion at INSERT time, not publication. */
function jdbcDateSQL(sql: string): string {
  return "(xtea_sql_timestamp_part('DATE','string'," + sql + '))';
}
function temporalExpression(
  node: SqlDefault,
  target: 'DATE' | 'TIME' | 'TIMESTAMP',
  binary = false,
): string {
  const source = validateSqlDefaultArguments(node);
  if (!currentDefault(node)) {
    const sql = evaluateNativeDefault(node),
      value = decodeDefault(sql);
    if (value === null) return 'NULL';
    if (!binary)
      return expressionOperand({
        kind: 'temporal',
        type: target,
        args: [node],
        sql: '',
        sqlContext: node.sqlContext,
        ...(node.nativeContext ? { nativeContext: node.nativeContext } : {}),
      });
    return literal(
      target === 'TIME'
        ? sqlTimestampTime(value, source === 'TIME', node.sqlContext?.formatProfile)
        : sqlTimestampDate(value, source === 'DATE', node.sqlContext?.formatProfile),
    );
  }
  const sql = expressionOperand(node);
  if (source === target) return sql;
  if (source === 'string')
    return binary
      ? '(xtea_sql_timestamp_part(' +
          literal(target) +
          ',' +
          literal(source) +
          ',' +
          stringOperand(node) +
          '))'
      : '(xtea_sql_temporal(' +
          literal(target) +
          ',' +
          literal(source) +
          ',0,' +
          stringOperand(node) +
          '))';
  if (source === 'TIMESTAMP' && target === 'DATE') return jdbcDateSQL('(substr(' + sql + ',1,10))');
  if (source === 'TIMESTAMP' && target === 'TIME')
    return "(xtea_sql_timestamp_part('TIME','TIMESTAMP'," + sql + '))';
  throw new StorageError(
    'DEFAULT: この動的文字/数値の日時変換にはinsert-timeのnative値adapterが必要です。',
    422,
  );
}
function currentDefault(node: SqlDefault): boolean {
  // Locale-dependent constants must be reparsed on later INSERT under the
  // project's then-current profile, just like DefaultNode's stored VALUES.
  if (
    node.sqlContext?.formatProfile &&
    (node.kind === 'temporal' ||
      node.kind === 'extract' ||
      (node.kind === 'atom' && node.valueKind === 'temporal') ||
      (node.kind === 'cast' && ['DATE', 'TIME', 'TIMESTAMP'].includes(node.target)) ||
      (node.kind === 'builtin' && ['UPPER', 'LOWER'].includes(node.name)))
  )
    return true;
  if (
    (node as SqlDefault & { runtimeDefault?: true }).runtimeDefault ||
    (node.kind === 'sysfun' && ['RAND', 'RANDOM'].includes(node.name))
  )
    return true;
  if (node.kind === 'builtin' && node.name === 'LENGTH' && node.args[0]!.kind === 'current')
    return false;
  return (
    node.kind === 'input' ||
    node.kind === 'register' ||
    node.kind === 'calendar' ||
    node.kind === 'current' ||
    ('args' in node && node.args.some(currentDefault))
  );
}
/** Whether binding replaces this subtree with a ConstantNode. Do not fold
 * arithmetic/CASE/COALESCE or decimal-target CASTs: their runtime failures
 * must remain lazy in an unselected CASE arm (CastNode:279–377). */
function foldedDefaultConstant(node: SqlDefault): boolean {
  if (node.kind === 'atom') return node.valueKind !== 'null';
  if (node.kind === 'temporal' && node.args.length === 1) {
    const arg = node.args[0]!;
    // UnaryDateTimestampOperatorNode:141–160 replaces literal DATE/TIMESTAMP
    // with a constant; TIME(string) is a CAST in sqlgrammar.jj:7517–7525.
    return node.type === 'TIME'
      ? validateSqlDefaultArguments(arg) === 'string' && foldedDefaultConstant(arg)
      : foldedDefaultConstant(arg) || (arg.kind === 'atom' && arg.valueKind === 'null');
  }
  if (node.kind !== 'cast' || !foldedDefaultConstant(node.args[0]!)) return false;
  const source = validateSqlDefaultArguments(node.args[0]!);
  const target = sqlDefaultCastType(node.target);
  if (source === 'number')
    return (
      node.target === 'CHAR' ||
      (target === 'number' && !['DECIMAL', 'NUMERIC'].includes(node.target))
    );
  if (source === 'string')
    return (
      !['string', 'binary', 'null'].includes(target) &&
      !['DECIMAL', 'NUMERIC'].includes(node.target)
    );
  return node.target === 'CHAR' || (source === 'boolean' && target === 'boolean');
}
/** TIME(string) is CastNode in G:7517–7525; DATE/TIMESTAMP constructors
 * are UnaryDateTimestampOperatorNode and must not inherit its preprocessing. */
function constantStringCastTarget(node: SqlDefault): string | undefined {
  if (!foldedDefaultConstant(node)) return undefined;
  if (node.kind === 'cast' && validateSqlDefaultArguments(node.args[0]!) === 'string')
    return node.target;
  if (
    node.kind === 'temporal' &&
    node.type === 'TIME' &&
    node.args.length === 1 &&
    validateSqlDefaultArguments(node.args[0]!) === 'string'
  )
    return 'TIME';
  return undefined;
}
function constantCastText(node: SqlDefault, value: string | null): string | null {
  const target = constantStringCastTarget(node);
  return target ? sqlNativeCastConstant(target, value) : value;
}
function constantCastSQL(node: SqlDefault, value: string): string {
  const target = constantStringCastTarget(node);
  return target ? '(xtea_sql_cast_constant(' + literal(target) + ',' + value + '))' : value;
}
/** Bind availability and persisted dependency collection use exactly the
 * same operation classification. A TIMESTAMP target alone says nothing about
 * calendar use: NULL, same-type copies and folded string casts need none. */
function needsNativeCalendar(node: SqlDefault): boolean {
  if (node.kind === 'calendar') return true;
  if (node.kind !== 'cast') return false;
  const source = validateSqlDefaultArguments(node.args[0]!);
  return (
    (node.target === 'TIMESTAMP' && source === 'string' && !foldedDefaultConstant(node)) ||
    (node.target === 'CHAR' &&
      ['DATE', 'TIME', 'TIMESTAMP'].includes(source) &&
      foldedDefaultConstant(node)) ||
    (sqlDefaultCastType(node.target) === 'string' && source === 'TIMESTAMP')
  );
}
/** One dependency closure for both binding and later DEFAULT evaluation.
 * Common temporal syntax is profile-invariant (the adapter always tries it
 * first). Record only conversions that need its locale fallback; never fold
 * runtime CASE/arithmetic/EXTRACT expressions merely to discover dependencies. */
function defaultDependencies(node: SqlDefault, field?: ModelField): SqlDefaultDependency[] {
  const collector = sqlDependencyCollector();
  const { add, temporal } = collector;
  const stringInput = (
    type: 'DATE' | 'TIME' | 'TIMESTAMP',
    source: 'parse' | 'constructor' | 'constant-cast',
    arg: SqlDefault,
    expression: string,
  ) => {
    if (validateSqlDefaultArguments(arg) !== 'string') return;
    if (arg.kind === 'atom' && arg.valueKind === 'string')
      temporal(type, source, decodeDefault(arg.sql)!);
    else add({ kind: 'context-input', operation: type + ':' + source, value: expression });
  };
  const seen = new WeakSet<SqlDefault>();
  if (
    field &&
    node.kind === 'atom' &&
    node.valueKind === 'string' &&
    ['DATE', 'TIME', 'TIMESTAMP'].includes(field.type)
  )
    temporal(field.type as 'DATE' | 'TIME' | 'TIMESTAMP', 'parse', decodeDefault(node.sql)!);
  const visit = (value: SqlDefault, origin = value.sql): void => {
    if (seen.has(value)) return;
    seen.add(value);
    // Synthesized casts can have no authored SQL of their own. Keep their
    // parent source rather than losing provenance at the bind boundary.
    const source = value.sql || origin;
    // Immutable Driver connection values do not depend on owner-configured D15 identity.
    if (value.kind === 'register' && !value.connection) add({ kind: 'register', name: value.sql });
    if (value.kind === 'builtin' && ['UPPER', 'LOWER'].includes(value.name))
      add({ kind: 'case', value: source });
    if (value.sqlContext?.formatProfile && needsNativeCalendar(value))
      add({ kind: 'calendar', value: source });
    if (value.kind === 'atom' && value.valueKind === 'temporal')
      temporal(value.type, 'literal', decodeDefault(value.sql)!);
    if (value.kind === 'temporal') {
      if (value.args.length === 1)
        stringInput(
          value.type,
          constantStringCastTarget(value) ? 'constant-cast' : 'constructor',
          value.args[0]!,
          source,
        );
      else if (value.type === 'TIMESTAMP') {
        stringInput('DATE', 'parse', value.args[0]!, source);
        stringInput('TIME', 'parse', value.args[1]!, source);
      }
    }
    if (value.kind === 'cast' && ['DATE', 'TIME', 'TIMESTAMP'].includes(value.target))
      stringInput(
        value.target as 'DATE' | 'TIME' | 'TIMESTAMP',
        constantStringCastTarget(value) ? 'constant-cast' : 'parse',
        value.args[0]!,
        source,
      );
    if (value.kind === 'extract' && validateSqlDefaultArguments(value.args[0]!) === 'string') {
      const arg = value.args[0]!;
      let independent = false;
      if (arg.kind === 'atom' && arg.valueKind === 'string')
        try {
          sqlExtractTemporal(value.field, decodeDefault(arg.sql));
          independent = true;
        } catch {
          /* Locale fallback remains with the shared adapter. */
        }
      if (!independent)
        add({ kind: 'context-input', operation: 'extract:' + value.field, value: source });
    }
    if ('args' in value) value.args.forEach((arg) => visit(arg, source));
    if (value.kind === 'case' && value.selector) visit(value.selector, source);
    if (value.kind === 'predicate' && value.betweenLeft) visit(value.betweenLeft, source);
  };
  visit(node);
  return collector.values();
}
function requireNativeCalendarContext(node: SqlDefault): SqlNativeContext {
  const context = node.nativeContext,
    profile = context?.calendarProfile;
  if (
    !profile ||
    profile.kind !== 'fixed-offset' ||
    !Number.isInteger(profile.offsetMilliseconds) ||
    Math.abs(profile.offsetMilliseconds) > 86400000 ||
    !context?.currentDateSQL
  )
    throw new StorageError(
      'D15: JDBC日時演算/文字変換（JDBC Calendar/profile、JDBC getString、JDBC toString/calendar）には明示的calendar/clock profileが必要です。host/JVM timezoneやUTCを推測しません。',
      422,
    );
  return context;
}
function validateDefaultCapabilities(node: SqlDefault, root = true): void {
  if (root) validateSqlDefaultDependencies(defaultDependencies(node), node.sqlContext);
  if (node.kind === 'atom' && node.valueKind === 'number') nativeNumber(node);
  if (node.kind === 'atom' && node.valueKind === 'temporal')
    sqlNativeTemporal(
      node.type,
      'literal',
      false,
      decodeDefault(node.sql)!,
      node.sqlContext?.formatProfile,
    );
  if (node.kind === 'calendar') {
    requireNativeCalendarContext(node);
    if (
      node.operator === 'TIMESTAMPADD' &&
      validateSqlDefaultArguments(node.args[1]!) !== 'null' &&
      !['integer', 'bigint'].includes(defaultNumberType(node.args[1]!).family)
    )
      throw new StorageError(
        'TernaryOperatorNode:889–897: TIMESTAMPADDのcountは整数型だけです。',
        422,
      );
  }
  if ('args' in node) node.args.forEach((arg) => validateDefaultCapabilities(arg, false));
  if (node.kind === 'builtin' && node.name === 'LOCATE' && node.args[2]) {
    const offset = node.args[2];
    // TernaryOperatorNode:730–740 requires JDBC Types.INTEGER, not merely
    // any numeric value whose getInt happens to succeed. Recheck here after
    // derived/query input descriptors have been resolved by the shared binder.
    if (validateSqlDefaultArguments(offset) !== 'null') {
      const type = defaultNumberType(offset);
      validateSqlLocateOffsetType(
        type.family === 'integer' && type.bits === 32 ? 'INTEGER' : type.family,
      );
    }
  }
  // Recheck resolved descriptors too: VARCHAR concatenation may have become
  // LONG at bind time even without an explicit LONG cast in authored text.
  const longArgs =
    'args' in node &&
    node.args.some(
      (arg) =>
        validateSqlDefaultArguments(arg) === 'string' &&
        defaultStringType(arg).family === 'LONG VARCHAR',
    );
  if (
    longArgs &&
    (node.kind === 'temporal' ||
      node.kind === 'extract' ||
      node.kind === 'numeric' ||
      (node.kind === 'cast' && !['string', 'boolean'].includes(sqlDefaultCastType(node.target))) ||
      (node.kind === 'scalar' && node.name === 'NULLIF') ||
      (node.kind === 'predicate' && node.operator !== 'LIKE' && !node.operator.startsWith('IS ')))
  )
    throw new StorageError(
      'CharTypeCompiler/DataTypeDescriptor: LONG VARCHARのこの変換/比較は原本で許可されません。',
      422,
    );
  if (node.kind === 'sysfun') {
    // StaticMethodCallNode:813–847 binds the implicit parameter CAST. Only
    // genuinely folded constants raise conversion errors in a dead arm.
    for (const arg of node.args)
      if (foldedDefaultConstant(arg))
        sqlNativeNumberCast(nativeNumber(arg)?.text ?? null, sysfunParameterType(node));
  }
  if (
    node.kind === 'predicate' &&
    node.operator === 'LIKE' &&
    node.args[2] &&
    foldedDefaultConstant(node.args[2])
  ) {
    const escape = decodeDefault(evaluateNativeDefault(node.args[2]));
    if (escape !== null && escape.length !== 1)
      throw new StorageError(
        'DEFAULT: LIKE ESCAPEはUTF-16で1文字です（LikeEscapeOperatorNode:284–290）。',
        422,
      );
  }
  if (
    node.kind === 'numeric' &&
    ['+', '-', '*', '/', 'MOD', 'POSITIVE', 'NEGATE'].includes(node.operator) &&
    node.args.every((arg) => validateSqlDefaultArguments(arg) === 'null')
  )
    throw new StorageError(
      'DEFAULT: NULLだけの数値式は静的数値型を安全に確定できません。型付きCASTを指定してください。',
      422,
    );
  if (
    node.kind === 'numeric' &&
    node.operator === 'MOD' &&
    node.args.some(
      (arg) =>
        validateSqlDefaultArguments(arg) === 'number' &&
        ['decimal', 'real', 'double'].includes(defaultNumberType(arg).family),
    )
  )
    throw new StorageError('DEFAULT: MODの引数の型は整数だけです。', 422);
  if (node.kind === 'temporal' && foldedDefaultConstant(node)) {
    const arg = node.args[0]!;
    if (
      node.sqlContext?.formatProfile &&
      arg.kind === 'atom' &&
      validateSqlDefaultArguments(arg) !== 'number'
    ) {
      const source = validateSqlDefaultArguments(arg);
      sqlNativeTemporal(
        node.type,
        source === 'string' ? (constantStringCastTarget(node) ? 'cast' : 'constructor') : source,
        false,
        arg.valueKind === 'temporal'
          ? sqlNativeTemporal(
              arg.type,
              'literal',
              false,
              decodeDefault(arg.sql)!,
              node.sqlContext.formatProfile,
            )
          : constantCastText(node, decodeDefault(arg.sql)),
        node.sqlContext.formatProfile,
      );
    } else if (node.sqlContext?.formatProfile && validateSqlDefaultArguments(arg) === 'number') {
      evaluateNativeDefault({
        ...node,
        sqlContext: { ...node.sqlContext, territory: null, formatProfile: null },
      });
    } else evaluateNativeDefault(node);
  }
  if (node.kind === 'cast') {
    const source = validateSqlDefaultArguments(node.args[0]!);
    // CastNode:334–346: folded temporal -> CHAR uses JDBC toString();
    // runtime string -> TIMESTAMP and timestamp display use Calendar too.
    if (needsNativeCalendar(node)) requireNativeCalendarContext(node);

    if (foldedDefaultConstant(node)) {
      const arg = node.args[0]!;
      if (
        arg.kind === 'atom' &&
        ['DATE', 'TIME', 'TIMESTAMP'].includes(node.target) &&
        source === 'string'
      )
        parseSqlTemporal(
          node.target as 'DATE' | 'TIME' | 'TIMESTAMP',
          constantCastText(node, decodeDefault(arg.sql))!,
          undefined,
          node.sqlContext?.formatProfile,
        );
      else evaluateDefaultExpression(node);
    }
  }
}
/** ConditionalNode binds an implicit CAST only when result type precedence
 * differs. Keep the original definition text and shape for persistence; only
 * this value adapter's tree receives the same synthesized casts. */
function bindDefaultCaseResults(node: SqlDefault, runtime = false): SqlDefault {
  if (!('args' in node)) return node;
  // A dynamic parent must compile non-folded children rather than execute
  // them while rendering a dead CASE/AND/OR arm. This is local immutable
  // compiler provenance, never a persisted definition or global context.
  const mustRun = runtime || currentDefault(node);
  const bound: SqlDefault = {
    ...node,
    args: node.args.map((arg) => bindDefaultCaseResults(arg, mustRun)),
    ...(mustRun && !foldedDefaultConstant(node) ? { runtimeDefault: true as const } : {}),
  };
  if (bound.kind === 'builtin' && bound.name === 'TRIM')
    return { ...bound, args: sqlDefaultTrimArguments(bound) };
  if (bound.kind === 'builtin' && ['UPPER', 'LOWER'].includes(bound.name)) {
    const source = validateSqlDefaultArguments(bound.args[0]!);
    if (source !== 'string' && source !== 'null')
      return {
        ...bound,
        args: [
          {
            kind: 'cast',
            target: 'VARCHAR',
            size: source === 'DATE' ? 10 : source === 'TIME' ? 8 : source === 'boolean' ? 5 : 29,
            scale: 0,
            args: bound.args,
            sql: '',
            sqlContext: bound.sqlContext,
            nativeContext: bound.nativeContext,
          },
        ],
      };
  }
  if (bound.kind !== 'case') return bound;
  const results = resultArguments(bound).filter(
    (arg) => validateSqlDefaultArguments(arg) !== 'null',
  );
  if (
    results.some(
      (arg) =>
        validateSqlDefaultArguments(arg) === 'string' &&
        defaultStringType(arg).family === 'LONG VARCHAR',
    ) &&
    results.some((arg) => validateSqlDefaultArguments(arg) !== 'string')
  )
    throw new StorageError(
      'ConditionalNode:251–277: LONG VARCHARと別Java系列のCASE結果は原本で型互換ではありません。',
      422,
    );
  const target = validateSqlDefaultArguments(bound);
  return {
    ...bound,
    args: bound.args.map((arg, i): SqlDefault => {
      const source = validateSqlDefaultArguments(arg);
      const condition = i % 2 === 0 && i !== bound.args.length - 1;
      // ConditionalNode:263–277 inserts a CAST only for a different type
      // precedence. CHAR -> VARCHAR is not COALESCE's strict setWidth path.
      if (!condition && target === 'string' && source === 'string') {
        const result = defaultStringType(bound),
          operand = defaultStringType(arg);
        if (result.varying && !operand.varying && defaultStringType(bound).family !== 'CLOB')
          return {
            kind: 'cast',
            target: 'VARCHAR',
            size: result.width,
            scale: 0,
            args: [arg],
            sql: '',
            sqlContext: bound.sqlContext,
          };
      }
      if (condition || source === target || source === 'null') return arg;
      if (!['boolean', 'DATE', 'TIME', 'TIMESTAMP'].includes(target)) return arg; // numeric/character families retain their descriptors below
      return {
        kind: 'cast',
        target: target === 'boolean' ? 'BOOLEAN' : target,
        size: 0,
        scale: 0,
        args: [arg],
        ...(bound.nativeContext || arg.nativeContext
          ? { nativeContext: bound.nativeContext ?? arg.nativeContext }
          : {}),
        sql: 'CAST(' + arg.sql + ' AS ' + target.toUpperCase() + ')',
        sqlContext: bound.sqlContext,
      };
    }),
  };
}
function nativeDefault(node: SqlDefault): string {
  validateDefaultCacheSafety(node);
  validateSqlDefaultArguments(node);
  const bound = bindDefaultCaseResults(node);
  validateDefaultCapabilities(bound);
  return evaluateNativeDefault(bound);
}
function evaluateNativeDefault(node: SqlDefault): string {
  if (node.kind === 'input') {
    if (!node.sql) throw new StorageError('行入力は検証済みcompilerから束縛してください。', 422);
    return node.sql;
  }
  if (node.kind === 'current') return node.name;
  if (node.kind === 'register' && node.connection)
    return '(xtea_sql_connection(' + literal(node.connection) + '))';
  if (node.kind === 'register') {
    if (!node.sqlContext)
      throw new StorageError(
        'D15: SQLiteには原本のDB接続identity/schema/SQL authorization roleがありません。明示的なSQL互換contextの判断待ちです。Webログインから値を推測しません: ' +
          node.sql,
        422,
      );
    sqlConnectionRegister(node.sql, node.sqlContext); // Bind-time roles-off refusal.
    return '(xtea_sql_register(' + literal(node.sql) + '))';
  }
  if (node.kind === 'atom') {
    if (node.valueKind === 'temporal' && node.sqlContext?.formatProfile)
      return (
        '(xtea_sql_temporal(' +
        literal(node.type) +
        ",'literal',0," +
        literal(decodeDefault(node.sql)!) +
        '))'
      );
    return node.valueKind === 'temporal'
      ? node.type +
          ' ' +
          literal(
            parseSqlTemporal(
              node.type,
              decodeDefault(node.sql)!,
              undefined,
              node.sqlContext?.formatProfile,
              true,
            ),
          )
      : node.sql;
  }
  if (node.kind === 'numeric') {
    if (currentDefault(node)) return numericOperand(node);
    return nativeNumber(node)?.text ?? 'NULL';
  }
  if (node.kind !== 'temporal') return evaluateDefaultExpression(node);
  const numericArgs = node.args.map((arg) =>
    validateSqlDefaultArguments(arg) === 'number' && !currentDefault(arg)
      ? nativeNumber(arg)
      : undefined,
  );
  const args = node.args.map(evaluateNativeDefault);
  if (args.some((arg) => /^NULL$/i.test(arg))) return 'NULL';
  const decode = (arg: string) => {
    const quoted = /^(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'((?:[^']|'')*)'$/i.exec(arg);
    return quoted ? quoted[1]!.replaceAll("''", "'") : arg;
  };
  if (currentDefault(node)) {
    if (
      (args.length === 1 && args[0] === 'CURRENT_' + node.type) ||
      (args.length === 1 &&
        args[0] === 'CURRENT_TIMESTAMP' &&
        ['DATE', 'TIME'].includes(node.type)) ||
      (node.type === 'TIMESTAMP' && args.join(',') === 'CURRENT_DATE,CURRENT_TIME')
    )
      return 'CURRENT_' + node.type;
    // Only AST-derived current values and common-adapter constants enter this
    // expression. SQLite's clock remains statement-stable at INSERT, including
    // after reopening; native input text is never executed as SQL.
    if (node.type === 'TIMESTAMP' && args.length === 2) {
      const date = temporalExpression(node.args[0]!, 'DATE', true);
      const time = temporalExpression(node.args[1]!, 'TIME', true);
      return '(' + date + " || ' ' || " + time + ')';
    }
    if (args.length === 1) {
      const source = validateSqlDefaultArguments(node.args[0]!);
      if (source === node.type) return args[0]!;
      if (source === 'TIMESTAMP' && node.type === 'DATE')
        return jdbcDateSQL('(substr(' + args[0] + ',1,10))');
      if (source === 'TIMESTAMP' && node.type === 'TIME')
        return "(xtea_sql_timestamp_part('TIME','TIMESTAMP'," + args[0] + '))';
    }
    if (args.length === 1) {
      const arg = node.args[0]!,
        source = validateSqlDefaultArguments(arg);
      if (source === 'number' || source === 'string')
        return (
          '(xtea_sql_temporal(' +
          literal(node.type) +
          ',' +
          literal(
            source === 'string'
              ? node.type === 'TIME'
                ? foldedDefaultConstant(node)
                  ? 'cast'
                  : 'cast-string'
                : 'constructor'
              : source,
          ) +
          ',' +
          (source === 'number' && ['real', 'double'].includes(defaultNumberType(arg).family)
            ? 1
            : 0) +
          ',' +
          (source === 'number' ? numericOperand(arg) : constantCastSQL(node, stringOperand(arg))) +
          '))'
        );
      return temporalExpression(arg, node.type);
    }
    throw new StorageError('日時constructorのclock引数の型が不正です: ' + node.sql, 422);
  }
  const numeric = numericArgs[0];
  let value = numeric ? numeric.text : decode(args[0]!);
  if (!numeric) value = constantCastText(node, value)!;
  if (node.type === 'DATE' && numeric) {
    // DATE uses getInt(), not the seven-digit ordinal-string overload. Retain
    // approximate kind even when Double.toString(1e0) has become "1.0".
    const days =
      numeric.numericKind === 'approximate'
        ? BigInt(Math.trunc(Number(value)))
        : BigInt(value.split('.')[0]!);
    if (days < 1n || days > 3652059n)
      throw new StorageError('DATE(number)の日数が範囲外です。', 422);
    // Derby 10.12 SQLDate.computeDateFunction: 1970-01-01 plus n-1 days.
    const dayDate = new Date(Date.UTC(1970, 0, 1) + (Number(days) - 1) * 86400000);
    if (dayDate.getUTCFullYear() > 9999)
      throw new StorageError('DATE(number)の年が範囲外です。', 422);
    value = dayDate.toISOString().slice(0, 10);
  } else if (node.type === 'DATE' && /^\d{7}$/.test(value)) {
    const year = Number(value.slice(0, 4)),
      day = Number(value.slice(4));
    value = sqlOrdinalDate(String(year).padStart(4, '0') + String(day).padStart(3, '0'));
  } else if (node.type === 'TIMESTAMP' && args.length === 2)
    value =
      sqlTimestampDate(
        value,
        validateSqlDefaultArguments(node.args[0]!) === 'DATE',
        node.sqlContext?.formatProfile,
      ) +
      ' ' +
      sqlTimestampTime(
        decode(args[1]!),
        validateSqlDefaultArguments(node.args[1]!) === 'TIME',
        node.sqlContext?.formatProfile,
      );
  else if (node.type === 'TIMESTAMP' && /^\d{14}$/.test(value)) {
    value =
      value.slice(0, 4) +
      '-' +
      value.slice(4, 6) +
      '-' +
      value.slice(6, 8) +
      ' ' +
      value.slice(8, 10) +
      ':' +
      value.slice(10, 12) +
      ':' +
      value.slice(12);
  }
  const source = node.args.length === 1 ? validateSqlDefaultArguments(node.args[0]!) : undefined;
  if (node.type === 'TIME' && source === 'string' && !foldedDefaultConstant(node.args[0]!))
    return (
      'TIME ' +
      literal(
        sqlNativeTemporal('TIME', 'cast-string', false, value, node.sqlContext?.formatProfile),
      )
    );
  return (
    node.type +
    ' ' +
    literal(
      parseSqlTemporal(
        node.type,
        value,
        source === 'DATE' || source === 'TIME' || source === 'TIMESTAMP' ? source : undefined,
        node.sqlContext?.formatProfile,
      ),
    )
  );
}
export function defaultSQL(
  field: ModelField,
  context?: SqlCompatibilityContext | null,
): string | undefined {
  if (field.attributes.WebDefault !== undefined)
    return literal(convert(field, field.attributes.WebDefault));
  let native = field.attributes.Default?.trim();
  if (!native) return undefined;
  try {
    const node = bindSqlCompatibilityContext(parseSqlDefault(native), context);
    const dependencies = defaultDependencies(bindDefaultCaseResults(node), field);
    validateSqlDefaultDependencies(dependencies, context);
    const guarded = (value: string): string => guardSqlDefaultDependencies(value, dependencies);
    if (
      context?.formatProfile &&
      node.kind === 'atom' &&
      node.valueKind === 'string' &&
      ['DATE', 'TIME', 'TIMESTAMP'].includes(field.type)
    ) {
      const text = decodeDefault(node.sql)!;
      parseSqlTemporal(
        field.type as 'DATE' | 'TIME' | 'TIMESTAMP',
        text,
        undefined,
        context.formatProfile,
      );
      return guarded(
        '(xtea_sql_temporal(' + literal(field.type) + ",'cast',0," + literal(text) + '))',
      );
    }
    native = nativeDefault(node);
    if (sqlDefaultNondeterministic(node) && validateSqlDefaultArguments(node) !== field.type)
      throw new StorageError(
        'DEFAULT: ColumnDefinitionNode:633–650: nondeterministic日時DEFAULTの結果型は列にstorableではありません。',
        422,
      );
    if (currentDefault(node)) {
      // Bind-dependent elements are checked even when the value arm is cold
      // or NULL; unrelated runtime errors retain the original lazy expression.
      if (
        dependencies.some((dependency) => dependency.kind === 'register') &&
        validateSqlDefaultArguments(node) === 'string'
      ) {
        if (!['CHAR', 'VARCHAR', 'CLOB'].includes(field.type))
          throw new StorageError(
            'SQL接続registerのこの列型へのDEFAULT代入adapterは未対応です: ' + field.type,
            422,
          );
        return guarded(
          '(xtea_sql_register_assignment(' +
            literal(field.type) +
            ',' +
            field.size +
            ',' +
            native +
            '))',
        );
      }
      return guarded(native);
    }
  } catch (error) {
    throw new StorageError(
      field.id +
        ': SQLiteで安全に解釈できない既定値SQLです。' +
        '共有SQL adapter: ' +
        (error instanceof Error ? error.message : String(error)) +
        ' 変更: DEFAULT ' +
        field.id +
        ' → ' +
        native,
      422,
    );
  }
  // Native Modeler Default is SQL, not a Web literal. Accept SQLite constants
  // only; never execute an opaque imported SQL fragment or another DB's syntax.
  if (/^(CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP)$/i.test(native)) return native.toUpperCase();
  const bytes = /^X'([0-9a-f]*)'$/i.exec(native);
  if (bytes) {
    if (!nativeBinaryType(field.type) && !field.type.endsWith('FOR BIT DATA'))
      throw new StorageError(
        field.id +
          ': バイナリSQL既定値には共通バイナリ型adapterが必要です。変更: DEFAULT → ' +
          native,
        422,
      );
    // E18 validated the hex atom. Validate size/null semantics through exactly
    // the same adapter as existing bytes; never reinterpret it as text/Base64.
    convert(field, Buffer.from(bytes[1]!, 'hex').toString('base64'));
    return native;
  }
  const quoted = /^(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'((?:[^']|'')*)'$/i.exec(native);
  if (quoted) {
    let text = quoted[1]!.replaceAll("''", "'");
    if (field.type === 'DATE' || field.type === 'TIME' || field.type === 'TIMESTAMP')
      text = parseSqlTemporal(
        field.type,
        text,
        /^(DATE|TIME|TIMESTAMP)\s/.exec(native)?.[1] as 'DATE' | 'TIME' | 'TIMESTAMP' | undefined,
        context?.formatProfile,
      );
    return literal(convert(field, text));
  }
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
/** Compare physical DEFAULT behavior, not its value after the field adapter has
 * already normalized it. Probe only the finite shared native grammar in an
 * isolated SQLite connection: no project tables, functions, triggers or effects.
 * Unmanaged defaults never call this helper. */
export function defaultMatches(
  field: ModelField,
  physicalSQL: string,
  context?: SqlCompatibilityContext | null,
): boolean {
  const desired = defaultSQL(field, context);
  if (desired === undefined) return false;
  // SQLite strips the required outer DEFAULT parentheses in table_info. Exact
  // generated text equality is safe; never evaluate unmanaged SQL to compare.
  if (physicalSQL === desired || (desired.startsWith('(') && physicalSQL === desired.slice(1, -1)))
    return true;
  let actual: SqlDefault;
  try {
    actual = parseSqlDefault(physicalSQL);
    nativeDefault(actual); // reject SQLite-only dynamic/locale values such as DATE('now')
  } catch {
    return false;
  }
  const contextual = (node: SqlDefault): boolean =>
    node.kind === 'current' ||
    node.kind === 'register' ||
    sqlDefaultNondeterministic(node) ||
    ('args' in node && node.args.some(contextual));
  if (contextual(actual) || /^(CURRENT_DATE|CURRENT_TIME|CURRENT_TIMESTAMP)$/i.test(desired))
    return actual.kind === 'current' && actual.name === desired.toUpperCase();
  const probe = new SQLite(':memory:');
  try {
    const signature = (name: string, expression: string) => {
      probe.exec(
        'CREATE TABLE ' +
          name +
          '(value ' +
          affinity(field.type) +
          ' DEFAULT (' +
          expression +
          ')) STRICT',
      );
      probe.exec('INSERT INTO ' + name + ' DEFAULT VALUES');
      const statement = probe.prepare('SELECT value,typeof(value) AS storage FROM ' + name);
      statement.setReadBigInts(true);
      const row = statement.get()!;
      return json([row.storage, wire(row.value)]);
    };
    return signature('actual', physicalSQL) === signature('expected', desired);
  } catch {
    return false;
  } finally {
    probe.close();
  }
}
function defaultValue(db: DatabaseSync, field: ModelField): string | null {
  bindSqlNativeFunctions(db);
  const sql = defaultSQL(field, readSqlContext(db).context);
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
      let pendingExternalDdl = false;
      try {
        const target = externalTarget(db, document, table);
        if (target) {
          if (old && old.attributes.DB !== table.attributes.DB)
            change.errors.push('既存表のDB間移動は未対応です。');
          const plan = inspectExternalSchema(target, old);
          previewCatalogFingerprint.set(change, plan.fingerprint);
          change.destructive = plan.destructive;
          if (plan.repairs.length) change.externalRepairs = plan.repairs;
          change.differences = [...plan.differences, ...plan.statements];
          change.additions = plan.additions;
          change.errors.push(...plan.errors);
          if (plan.statements.length) {
            pendingExternalDdl = true;
            if (plan.existing)
              change.differences.push('PostgreSQLの変更前データをサーバー側にバックアップします。');
            change.action = binding ? 'alter' : 'create';
            change.differences.push('参照データの検査はDDLを適用する取引内で行います。');
          }
        } else validateSubDbSchema(db, document, table);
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
        pendingExternalDdl,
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
      const identity = [
        field.type,
        ...(document.domains?.entries
          .filter((domain) => domain.id === field.domainId)
          .map((domain) => domain.sqlExpression) ?? []),
      ].some(sqlIdentityDeclaration);
      if (identity)
        change.errors.push(
          field.id + ': IDENTITY生成列の宣言は未対応です。通常列へ暗黙変換しません。',
        );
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
        const desired = defaultSQL(field, readSqlContext(db).context);
        // An unchanged definition does not claim ownership of externally added
        // defaults or normalize their exact spelling on every later inspection.
        // Explicit default/type/dimension edits still use the typed adapter.
        const unchangedDefault =
          prior &&
          from === field.id &&
          field.type === prior.type &&
          field.size === prior.size &&
          field.scale === prior.scale &&
          field.attributes.Default === prior.attributes.Default &&
          field.attributes.WebDefault === prior.attributes.WebDefault &&
          (desired === undefined ||
            (column?.dflt_value != null &&
              defaultMatches(field, String(column.dflt_value), readSqlContext(db).context)));
        if (column && !unchangedDefault && String(column.dflt_value ?? '') !== (desired ?? '')) {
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
        .every(
          (field) =>
            !/^(?:CURRENT_(DATE|TIME|TIMESTAMP)$|\()/.test(
              defaultSQL(field, readSqlContext(db).context) ?? '',
            ),
        );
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
            retained = retainTableSQL(
              db,
              physical,
              table,
              old,
              columns,
              source,
              affinity,
              (field, sql) => defaultMatches(field, sql, readSqlContext(db).context),
            );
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
        if (inspectReferencePredicate(db, target, reference, document).dynamic)
          change.differences.push(
            '動的参照 ' +
              table.id +
              '/' +
              reference.id +
              ': 構文のみ検査。D11(c): 強制参照とその依存キーは形を検査し、条件は使用時の利用者セッションで確認します。',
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
function fieldSQL(
  table: ModelTable,
  field: ModelField,
  omitNull = false,
  omitDefault = false,
  context?: SqlCompatibilityContext | null,
) {
  const value = omitDefault ? undefined : defaultSQL(field, context);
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
        clauses.some((clause) => clause.kind === 'DEFAULT'),
        readSqlContext(db).context,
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
              'ALTER TABLE ' +
                q(entry.physical) +
                ' ADD COLUMN ' +
                fieldSQL(entry.table, field, false, false, readSqlContext(db).context),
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
  bindSqlNativeFunctions(db);
  db.exec('SAVEPOINT xtea_inspect');
  try {
    const all = entries(db, document, imported);
    const objects = inspectObjects(db, document.id, all);
    const staged = stage(db, document.id, all);
    if (!all.some((entry) => entry.pendingExternalDdl)) validateGraph(db, document, all, staged);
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
/** Check the same DDL/default/index path as full apply, but publish only a new
 * independently creatable module. No unrelated bindings or active revision are touched. */
export function createIndependentModule(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  publish: boolean,
) {
  bindSqlNativeFunctions(db);
  const [entry] = entries(db, { ...document, tables: [table] }, () => '');
  if (
    !entry ||
    entry.old ||
    entry.columns.length ||
    entry.remote ||
    entry.change.action !== 'create'
  )
    throw new StorageError('既存モジュールの単独作成はできません。', 422);
  db.exec('SAVEPOINT xtea_module_create');
  try {
    const staged = stage(db, document.id, [entry]).get(table.id);
    if (!staged || entry.change.errors.length)
      throw new StorageError(entry.change.errors.join('\n') || 'モジュールを作成できません。', 422);
    renameStagedTable(db, staged, entry.physical);
    for (const row of db.prepare('PRAGMA index_list(' + q(entry.physical) + ')').all()) {
      if (String(row.name).startsWith(staged + '_key_'))
        db.exec('DROP INDEX ' + q(String(row.name)));
    }
    createIndexes(db, document.id, table, entry.physical);
    db.prepare('INSERT INTO xtea_table_bindings VALUES (?,?,?,?)').run(
      document.id,
      table.id,
      entry.physical,
      JSON.stringify(table),
    );
  } finally {
    if (!publish) db.exec('ROLLBACK TO xtea_module_create');
    db.exec('RELEASE xtea_module_create');
  }
  return { physical: entry.physical, differences: entry.change.differences };
}

/** Rebuild one stopped, dependency-free main module. Keep the original physical
 * table itself as the recovery snapshot, so its DDL and all values survive. */
export function replaceIndependentModule(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  physical: string,
  revision: number,
  publish: boolean,
) {
  bindSqlNativeFunctions(db);
  const [entry] = entries(db, { ...document, tables: [table] }, () => '');
  if (
    !entry?.old ||
    entry.physical !== physical ||
    entry.old.id !== table.id ||
    entry.remote ||
    (!entry.rebuild && json(keyShape(entry.old)) === json(keyShape(table)))
  )
    throw new StorageError('単独変更の対象となる項目・キーの変更がありません。', 422);
  if (entry.change.errors.length) throw new StorageError(entry.change.errors.join('\n'), 422);
  const owned = managedPrefixes(document.id, physical, [table.id]);
  const indexes = db.prepare('PRAGMA index_list(' + q(physical) + ')').all();
  if (
    indexes.some(
      (index) =>
        index.origin === 'c' && !owned.some((prefix) => String(index.name).startsWith(prefix)),
    )
  )
    throw new StorageError('管理外の索引がある表は一括適用してください。', 422);
  const pk = primaryKey(table);
  const pkField = pk.length === 1 ? table.fields.find((field) => field.id === pk[0]) : undefined;
  // The copy explicitly preserves rowid. Turning a different INTEGER column
  // into its alias would assign two potentially distinct values to one slot.
  if (
    pkField &&
    affinity(pkField.type) === 'INTEGER' &&
    !db.prepare(`SELECT wr FROM pragma_table_list WHERE schema='main' AND name=?`).get(physical)
      ?.wr &&
    (indexes.some((index) => index.origin === 'pk') ||
      !entry.columns.some(
        (column) =>
          column.pk === 1 && column.type === 'INTEGER' && column.name === entry.source[pkField.id],
      ))
  )
    throw new StorageError(
      '別の項目を行IDの別名にする INTEGER 主キー変更は単独変更できません。',
      422,
    );
  // Always use a copy here, even for a key-only edit. Let the shared clause
  // keeper prove equivalence for table constraints when entries didn't rebuild.
  entry.retained ??= retainTableSQL(
    db,
    physical,
    table,
    entry.old,
    entry.columns,
    entry.source,
    affinity,
    (field, sql) => defaultMatches(field, sql, readSqlContext(db).context),
  );
  let replacement: string;
  do replacement = 'app_' + randomUUID().replaceAll('-', '').slice(0, 24);
  while (exists(db, replacement));
  db.exec('SAVEPOINT xtea_module_replace');
  try {
    build(db, entry, replacement);
    for (const index of db.prepare('PRAGMA index_list(' + q(replacement) + ')').all())
      if (String(index.name).startsWith(replacement + '_key_'))
        db.exec('DROP INDEX ' + q(String(index.name)));
    createIndexes(db, document.id, table, replacement);
    if (publish) {
      db.exec(
        'CREATE TABLE IF NOT EXISTS xtea_schema_archives (id TEXT PRIMARY KEY, document TEXT NOT NULL, table_id TEXT NOT NULL, revision INTEGER NOT NULL, physical TEXT NOT NULL, definition TEXT NOT NULL) STRICT',
      );
      db.prepare('INSERT INTO xtea_schema_archives VALUES (?,?,?,?,?,?)').run(
        randomUUID(),
        document.id,
        table.id,
        revision,
        physical,
        JSON.stringify(entry.old),
      );
      db.prepare(
        'UPDATE xtea_table_bindings SET physical=?, definition=? WHERE document=? AND table_id=?',
      ).run(replacement, JSON.stringify(table), document.id, table.id);
    }
  } catch (error) {
    throw new StorageError(
      '単独変更のデータ検査に失敗しました: ' + String(error).replaceAll(replacement, table.id),
      422,
    );
  } finally {
    if (!publish) db.exec('ROLLBACK TO xtea_module_replace');
    db.exec('RELEASE xtea_module_replace');
  }
  return {
    physical: publish ? replacement : physical,
    differences: [
      ...entry.change.differences,
      '元の物理表・制約・全行を復元可能な退避表として保持します。',
    ],
  };
}

export function executeMigration(
  db: DatabaseSync,
  document: ModelDocument,
  revision: number,
  imported: (id: string) => string,
) {
  bindSqlNativeFunctions(db);
  const all = entries(db, document, imported);
  const objects = inspectObjects(db, document.id, all);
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
function inspectObjects(
  db: DatabaseSync,
  document: string,
  all: Entry[],
): MigrationObjects | undefined {
  if (!all.some((entry) => entry.rebuild || entry.additive || entry.indexChange)) return;
  try {
    const ignoredIndexes = new Set<string>();
    for (const entry of all) {
      const owned = managedPrefixes(document, entry.physical, [
        entry.table.id,
        entry.old?.id ?? entry.table.id,
      ]);
      for (const index of db.prepare('PRAGMA index_list(' + q(entry.physical) + ')').all()) {
        const name = String(index.name);
        if (owned.some((prefix) => name.startsWith(prefix))) ignoredIndexes.add(name);
      }
    }
    const objects = migrationObjects(db, ignoredIndexes);
    for (const entry of all) {
      if (entry.rebuild) {
        const impacts = new Map<string, string>();
        for (const column of entry.columns) {
          const name = String(column.name);
          const desired = entry.table.fields.find(
            (field) => !field.virtual && entry.source[field.id] === name,
          );
          const prior = entry.old?.fields.find((field) => !field.virtual && field.id === name);
          if (!desired && prior) impacts.set(foldName(name), '項目除去: ' + name);
          else if (desired && desired.id !== name)
            impacts.set(foldName(name), '項目改名: ' + name + ' → ' + desired.id);
          else if (
            desired &&
            ((prior && prior.type !== desired.type) ||
              String(column.type).toUpperCase() !== affinity(desired.type))
          )
            impacts.set(foldName(name), '型変更: ' + name + ' → ' + desired.type);
        }
        const affected = new Map(objects.objects.map((object) => [object.name, new Set<string>()]));
        const views = new Map(
          objects.objects
            .filter((object) => object.type === 'view')
            .map((object) => [foldName(object.name), object.name]),
        );
        let propagating = true;
        while (propagating) {
          propagating = false;
          for (const object of objects.objects) {
            const changes = affected.get(object.name)!;
            for (const dependency of objects.dependencies.get(object.name) ?? []) {
              const [schema, table, column] = JSON.parse(dependency) as string[];
              if (schema !== 'main') continue;
              const impact =
                foldName(table ?? '') === foldName(entry.physical)
                  ? impacts.get(foldName(column ?? ''))
                  : undefined;
              const parent = views.get(foldName(table ?? ''));
              // SQLite attributes nested reads to view relations. Propagate the
              // actual dependency graph, including renamed projected columns;
              // do not assume an outer alias has the physical column's name.
              for (const change of [
                ...(impact ? [impact] : []),
                ...(parent ? affected.get(parent)! : []),
              ]) {
                if (!changes.has(change)) {
                  changes.add(change);
                  propagating = true;
                }
              }
            }
          }
        }
        for (const object of objects.objects)
          for (const impact of affected.get(object.name)!)
            entry.change.errors.push(
              object.type + ' ' + object.name + ': 参照列を保持できません。変更: ' + impact,
            );
      }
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
