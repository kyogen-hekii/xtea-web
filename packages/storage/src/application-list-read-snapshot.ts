import type { DatabaseSync, SQLInputValue, SQLOutputValue, StatementSync } from 'node:sqlite';
import {
  sqlExecutionDependencyArguments,
  sqlPinnedExecutionDependencies,
} from './sql-execution-dependencies';
import { quoteIdentifier as quote } from './application-store';
import { StorageError } from './errors';

/** D14(a): one ordinary default-all read stops at this many frozen source slots
 * (including missing/rejected rows) or the scan time budget, between complete rows.
 * Explicit read-all bypasses both. Neither is a result cap: resume the same snapshot. */
export const LIST_READ_SCAN_LIMIT = 500;
// Leave 800 ms of D6(b)'s provisional 2 s target for first-page work outside the
// scan. A row is atomic, so the last row may overrun; rule budgets still apply.
export const LIST_READ_SCAN_BUDGET_MS = 1200;
export const LIST_SNAPSHOT_MAX_KEYS = 200_000;
export const LIST_SNAPSHOT_MAX_BYTES = 32 * 1024 * 1024;
export const LIST_SNAPSHOT_PROCESS_MAX_BYTES = 128 * 1024 * 1024;
// Conservative retention accounting, not an exact V8 object-size measurement.
const KEY_OVERHEAD = 96;
const PART_OVERHEAD = 32;
let retainedBytes = 0;
let retainedKeys = 0;
const rowAdmissions = new WeakMap<DatabaseSync, ((bytes: number) => boolean)[]>();
const ROW_FITS = 'xtea_list_capture_fits';
export function listSnapshotRetention() {
  return { bytes: retainedBytes, keys: retainedKeys };
}
function refused(kind = 'キー'): never {
  throw new StorageError(
    '一覧の読取' +
      kind +
      'の保持上限（200000件・32 MiB／一覧・128 MiB／プロセス）を超えるため、検索を中止しました。条件を絞り込むか他の一覧を閉じて再検索してください。結果は省略していません。',
    422,
  );
}

/** Host-only fixed membership/order. Owners must clear on replacement/disposal.
 * Values are tuples: field names are not repeated for every retained key. */
export class ListReadSnapshot {
  state?: { keys: SQLOutputValue[][]; position: number; missing: number };
  private bytes = 0;
  private count = 0;
  clear() {
    retainedBytes -= this.bytes;
    retainedKeys -= this.count;
    this.bytes = this.count = 0;
    this.state = undefined;
  }
  private fits(bytes: number) {
    return (
      Number.isSafeInteger(bytes) &&
      bytes >= KEY_OVERHEAD &&
      this.count < LIST_SNAPSHOT_MAX_KEYS &&
      this.bytes + bytes <= LIST_SNAPSHOT_MAX_BYTES &&
      retainedBytes + bytes <= LIST_SNAPSHOT_PROCESS_MAX_BYTES
    );
  }
  private reserve(bytes: number, kind = 'キー') {
    if (!this.fits(bytes)) refused(kind);
    retainedBytes += bytes;
    this.bytes += bytes;
    retainedKeys++;
    this.count++;
  }
  /** Full raw row tuples for a standalone SQL read. Do not expose any tuple
   * until its statement/owned read lease has completed. Same retention pool. */
  captureRows(db: DatabaseSync, statement: StatementSync, params: SQLInputValue[]): string[] {
    this.clear();
    const fields = statement.columns().map((column) => column.name),
      rows: SQLOutputValue[][] = [];
    if (
      !fields.length ||
      new Set(fields.map((field) => field.toLowerCase())).size !== fields.length
    )
      throw new StorageError('一覧の読取列名が重複または空です。', 422);
    let admission = rowAdmissions.get(db);
    if (!admission) {
      admission = [];
      const stack = admission;
      // Only a scalar charge reaches JS here. It never receives a payload, and
      // every CASE for a row observes the same budget before Node can retain it.
      db.function(ROW_FITS, { deterministic: false, useBigIntArguments: true }, (value) =>
        stack.at(-1)?.(typeof value === 'number' || typeof value === 'bigint' ? Number(value) : NaN)
          ? 1
          : 0,
      );
      rowAdmissions.set(db, admission);
    }
    const sourceSql = statement.sourceSQL.trim().replace(/;$/, '');
    let source = '__xtea_capture_rows',
      charge = '__xtea_capture_charge';
    while (sourceSql.toLowerCase().includes(source.toLowerCase())) source += '_';
    while (sourceSql.toLowerCase().includes(charge.toLowerCase())) charge += '_';
    const column = (field: string) => quote(source) + '.' + quote(field);
    const terms = [
      String(KEY_OVERHEAD),
      ...fields.map((field) => {
        const id = column(field);
        return `(${PART_OVERHEAD} + CASE typeof(${id}) WHEN 'text' THEN 2 * length(CAST(${id} AS BLOB)) WHEN 'blob' THEN length(${id}) ELSE 8 END)`;
      }),
    ];
    const sum = (start: number, end: number): string => {
      if (end - start === 1) return terms[start]!;
      const middle = start + Math.floor((end - start) / 2);
      return '(' + sum(start, middle) + ' + ' + sum(middle, end) + ')';
    };
    const size = sum(0, terms.length),
      shared = quote(charge) + '.value';
    const projection = fields
      .map(
        (field) =>
          `CASE WHEN ${ROW_FITS}(${shared}) THEN ${column(field)} ELSE NULL END AS ${quote(field)}`,
      )
      .join(',');
    let currentCharge: number | undefined;
    admission.push((bytes) => {
      currentCharge = bytes;
      return this.fits(bytes);
    });
    try {
      // One scalar table-function value shares the balanced charge expression
      // without an extra payload result column (all 2000 remain available).
      // CROSS JOIN keeps one charge row correlated to each source row. Its
      // scalar-only WHERE call records the charge even for all-NULL payloads;
      // every CASE sees the same live budget, independent of column order.
      const guarded = db.prepare(
        `WITH ${quote(source)} AS MATERIALIZED (${sourceSql}) SELECT ${projection} FROM ${quote(source)} CROSS JOIN json_each(json_array(${size})) AS ${quote(charge)} WHERE ${ROW_FITS}(${shared})>=0`,
      );
      guarded.setReadBigInts(true);
      for (const row of guarded.iterate(...params)) {
        if (currentCharge === undefined)
          throw new StorageError('一覧の読取行サイズを確認できません。', 422);
        this.reserve(currentCharge, '行');
        currentCharge = undefined;
        rows.push(fields.map((field) => row[field]!));
      }
      this.state = { keys: rows, position: 0, missing: 0 };
      return fields;
    } catch (error) {
      this.clear();
      throw error;
    } finally {
      admission.pop();
    }
  }
  capture(
    db: DatabaseSync,
    from: string,
    where: string,
    params: SQLInputValue[],
    ordering: string,
    fields: string[],
  ) {
    this.clear();
    const size =
      KEY_OVERHEAD +
      ' + ' +
      fields
        .map((field) => {
          const id = quote(field);
          // length(blob) reads its size; length(CAST(text AS BLOB)) also handles NUL
          // and astral text, unlike SQLite's character length. No raw key is dumped.
          return `${PART_OVERHEAD} + CASE typeof(${id}) WHEN 'text' THEN 2 * length(CAST(${id} AS BLOB)) WHEN 'blob' THEN length(${id}) ELSE 8 END`;
        })
        .join(' + ');
    let chargeColumn = '__xtea_snapshot_charge';
    while (fields.some((field) => field.toLowerCase() === chargeColumn.toLowerCase()))
      chargeColumn += '_';
    // Guard projection before SQLite copies an individual oversized key to Node.
    // The host checks the count/cumulative/process budgets before retaining it.
    const singleKeyLimit = Math.min(
      LIST_SNAPSHOT_MAX_BYTES,
      LIST_SNAPSHOT_PROCESS_MAX_BYTES - retainedBytes,
    );
    const projection = fields
      .map(
        (field) =>
          `CASE WHEN (${size}) <= ${singleKeyLimit} THEN ${quote(field)} ELSE NULL END AS ${quote(field)}`,
      )
      .join(', ');
    const statement = db.prepare(
      `SELECT (${size}) AS ${quote(chargeColumn)}, ${projection} FROM ${from}${where} ORDER BY ${ordering}`,
    );
    statement.setReadBigInts(true);
    const keys: SQLOutputValue[][] = [];
    try {
      for (const row of statement.iterate(...params)) {
        const bytes = Number(row[chargeColumn]);
        // Reserve before allocating the retained tuple; all failure paths release.
        this.reserve(bytes);
        keys.push(fields.map((field) => row[field]!));
      }
      // No partially built source is observable, even if the last key refused.
      this.state = { keys, position: 0, missing: 0 };
    } catch (error) {
      this.clear();
      throw error;
    }
  }
}

/** Drain owned SQL reads before calling row rules. A retained XF310 detail
 * read must also drain its cursor, even in a borrowed business transaction:
 * its per-row offer savepoint rollback can invalidate a live SQLite cursor.
 * Driver's XFTableOperator materializes its Relation before next()/AR too. */
export function* listReadRows(
  db: DatabaseSync,
  statement: StatementSync,
  params: SQLInputValue[],
  snapshotBeforeRules = false,
): Generator<Record<string, SQLOutputValue>> {
  if (
    !snapshotBeforeRules &&
    (db.isTransaction ||
      !sqlPinnedExecutionDependencies(sqlExecutionDependencyArguments(statement.sourceSQL), params)
        .length)
  ) {
    yield* statement.iterate(...params);
    return;
  }
  const snapshot = new ListReadSnapshot();
  try {
    const fields = snapshot.captureRows(db, statement, params);
    for (const values of snapshot.state!.keys)
      yield Object.fromEntries(fields.map((field, index) => [field, values[index]!]));
  } finally {
    snapshot.clear();
  }
}
