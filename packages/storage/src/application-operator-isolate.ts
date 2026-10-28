import { spawnSync } from 'node:child_process';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { numberKey } from './application-sql';
import {
  parseExactDecimal,
  formatExactDecimal,
  exactDecimalOperation,
  exactDecimalIs,
  exactDecimalScalarExtreme,
  exactDecimalCanonical,
  exactDecimalRound,
  exactDecimalKey,
  registerExactDecimalFunctions,
  exactRangeEvaluate,
  registerExactRangeFunctions,
} from './application-decimal';

// node:sqlite DatabaseSync does not expose sqlite3_progress_handler or
// sqlite3_interrupt. Worker.terminate() cannot interrupt a blocked SQLite call
// either: an OS process boundary is required for a synchronous, hard deadline.
// The main snapshot includes uncommitted changes. An owner may explicitly supply
// already-attached managed schemas; the child receives their serialized bytes,
// never host paths, and executes only a fixed, already-authorized SELECT.
const childSource = `
const { DatabaseSync, constants } = require('node:sqlite');
${numberKey.toString()}
const MAX_DIGITS = 2048;
const MAX_SCALE = 256;
${parseExactDecimal.toString()}
${formatExactDecimal.toString()}
${exactDecimalOperation.toString()}
${exactDecimalIs.toString()}
${exactDecimalScalarExtreme.toString()}
${exactDecimalCanonical.toString()}
${exactDecimalRound.toString()}
${exactDecimalKey.toString()}
${exactRangeEvaluate.toString()}
${registerExactDecimalFunctions.toString()}
${registerExactRangeFunctions.toString()}
try {
  const input = JSON.parse(require('node:fs').readFileSync(0, 'utf8'));
  const db = new DatabaseSync(':memory:');
  db.deserialize(Buffer.from(input.snapshot, 'base64'));
  for (const item of input.attachments) {
    if (!/^xtea_sub_[a-f0-9]{24}$/.test(item.schema)) throw new Error('Invalid sub-DB schema');
    db.prepare('ATTACH DATABASE ? AS "' + item.schema + '"').run(':memory:');
    db.deserialize(Buffer.from(item.snapshot, 'base64'), { dbName: item.schema });
  }
  db.function('xtea_number_key', { deterministic: true }, (value, scale) =>
    value === null ? null : numberKey(String(value), Number(scale)));
  db.function('xtea_upper', { deterministic: true }, (value) =>
    value === null ? null : String(value).toUpperCase());
  registerExactDecimalFunctions(db);
  registerExactRangeFunctions(db);
  const schemas = new Set(['main', ...input.attachments.map(item => item.schema)]);
  db.setAuthorizer((code, arg1, arg2, schema) => {
    if (code === constants.SQLITE_SELECT || code === constants.SQLITE_RECURSIVE || code === constants.SQLITE_FUNCTION)
      return constants.SQLITE_OK;
    if (code === constants.SQLITE_READ && (schema === null || schemas.has(schema))) return constants.SQLITE_OK;
    return constants.SQLITE_DENY;
  });
  const stmt = db.prepare(input.sql);
  stmt.setReadBigInts(true);
  const params = input.params.map(item => item.kind === 'bigint' ? BigInt(item.value)
    : item.kind === 'bytes' ? Buffer.from(item.value, 'base64') : item.value);
  const columns = stmt.columns();
  if (new Set(columns.map(c => c.name.toLowerCase())).size !== columns.length)
    throw new Error('TableOperator SQL: 同名の取得列には別名を指定してください。');
  const rows = [];
  let bytes = 0;
  for (const row of stmt.iterate(...params)) {
    const wire = Object.fromEntries(Object.entries(row).map(([key, value]) => [key,
      value === null ? null : value instanceof Uint8Array
        ? Buffer.from(value).toString('base64') : String(value)]));
    bytes += Object.values(wire).reduce((size, value) => size + (value == null ? 0 : value.length), 0);
    if (rows.length >= 100000 || bytes > 16000000)
      throw new Error('TableOperatorの結果がVM転送のリソース制限を超えました。');
    rows.push(wire);
  }
  process.stdout.write(JSON.stringify({ rows }));
} catch (error) {
  process.stdout.write(JSON.stringify({ error: String(error) }));
  process.exitCode = 1;
}
`;

/** sqlite3_deserialize cannot open a WAL-mode image without a journal. The
 * serialized pager is self-contained; switch only the in-memory copy's header
 * to rollback-journal mode, never the live connection or managed file. */
function standaloneImage(data: Uint8Array): Buffer {
  const image = Buffer.from(data);
  if (image.length < 100 || image.subarray(0, 16).toString('binary') !== 'SQLite format 3\0')
    throw new Error('TableOperator SQL: SQLiteスナップショットが不正です。');
  if (image[18] === 2 && image[19] === 2) {
    image[18] = 1;
    image[19] = 1;
  } else if (image[18] !== 1 || image[19] !== 1) {
    throw new Error('TableOperator SQL: SQLiteジャーナル形式が不正です。');
  }
  return image;
}

export function runBoundedOperatorRead(
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[] = [],
  schemas: readonly string[] = [],
): Record<string, string | null>[] {
  const present = new Set(
    db
      .prepare('PRAGMA database_list')
      .all()
      .map((row) => String(row.name)),
  );
  if (
    schemas.length > 10 ||
    new Set(schemas).size !== schemas.length ||
    schemas.some((name) => !/^xtea_sub_[a-f0-9]{24}$/.test(name) || !present.has(name))
  )
    throw new Error('TableOperator SQL: サブDBの接続先が不正です。');
  const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count);
  const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size);
  if (pages * pageSize > 128_000_000)
    throw new Error('TableOperator SQL: DBスナップショットのリソース制限を超えました。');
  // Node 24.19 exposes serialize/deserialize; @types/node's sqlite declarations
  // have not yet included these runtime methods.
  const serializable = db as DatabaseSync & { serialize(schema?: string): Uint8Array };
  const snapshot = standaloneImage(serializable.serialize());
  let total = snapshot.length;
  const attachments = schemas.map((schema) => {
    const size =
      Number(db.prepare(`PRAGMA "${schema}".page_count`).get()!.page_count) *
      Number(db.prepare(`PRAGMA "${schema}".page_size`).get()!.page_size);
    total += size;
    if (total > 128_000_000)
      throw new Error('TableOperator SQL: DBスナップショットのリソース制限を超えました。');
    const bytes = standaloneImage(serializable.serialize(schema));
    if (bytes.length !== size)
      throw new Error('TableOperator SQL: サブDBのスナップショットが不正です。');
    return { schema, snapshot: Buffer.from(bytes).toString('base64') };
  });
  if (total > 128_000_000)
    throw new Error('TableOperator SQL: DBスナップショットのリソース制限を超えました。');
  const child = spawnSync(process.execPath, ['-e', childSource], {
    input: JSON.stringify({
      sql,
      snapshot: Buffer.from(snapshot).toString('base64'),
      attachments,
      params: params.map((value) =>
        typeof value === 'bigint'
          ? { kind: 'bigint', value: String(value) }
          : ArrayBuffer.isView(value)
            ? {
                kind: 'bytes',
                value: Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString(
                  'base64',
                ),
              }
            : { kind: 'primitive', value },
      ),
    }),
    encoding: 'utf8',
    timeout: 2_000,
    maxBuffer: 24_000_000,
    windowsHide: true,
  });
  if (child.error) {
    if ('code' in child.error && child.error.code === 'ETIMEDOUT')
      throw new Error('TableOperator SQL: SQLite実行時間の上限を超えました。');
    throw new Error('TableOperator SQL: SQLite隔離実行に失敗しました: ' + child.error.message);
  }
  let result: { rows?: Record<string, string | null>[]; error?: string };
  try {
    result = JSON.parse(child.stdout) as typeof result;
  } catch {
    throw new Error(
      'TableOperator SQL: SQLite隔離実行が終了しました: ' + (child.stderr || child.signal),
    );
  }
  if (result.error) throw new Error(result.error);
  if (!result.rows || child.status !== 0)
    throw new Error('TableOperator SQL: SQLite隔離実行が異常終了しました。');
  return result.rows;
}
