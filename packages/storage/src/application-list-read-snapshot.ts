import type { DatabaseSync, SQLInputValue, SQLOutputValue } from 'node:sqlite';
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
export function listSnapshotRetention() {
  return { bytes: retainedBytes, keys: retainedKeys };
}
function refused(): never {
  throw new StorageError(
    '一覧の読取キーの保持上限（200000件・32 MiB／一覧・128 MiB／プロセス）を超えるため、検索を中止しました。条件を絞り込むか他の一覧を閉じて再検索してください。結果は省略していません。',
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
        if (
          !Number.isSafeInteger(bytes) ||
          bytes < KEY_OVERHEAD ||
          this.count >= LIST_SNAPSHOT_MAX_KEYS ||
          this.bytes + bytes > LIST_SNAPSHOT_MAX_BYTES ||
          retainedBytes + bytes > LIST_SNAPSHOT_PROCESS_MAX_BYTES
        )
          refused();
        // Reserve before allocating the retained tuple; all failure paths release.
        retainedBytes += bytes;
        this.bytes += bytes;
        retainedKeys++;
        this.count++;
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
