import { spawnSync } from 'node:child_process';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { oneShotOperatorBootstrap, oneShotOperatorSource } from './application-operator-child';
import { callSQLiteHelper } from './sqlite-helper';
import { credentialSqlRules } from './connection-sql-policy';
import { SqliteResourceRefusal, terminalHostError } from './errors';
import type { PredicateCardinalityReason } from './application-derby-compare';
import { markOperatorStatementRefusal, type StatementLocation } from './application-operator-input';
import {
  workspaceBoundedOperatorRead,
  type WorkspaceBoundedOperatorRead,
} from './sqlite-workspace-view';

type ReadResult = {
  rows?: Record<string, string | null>[];
  error?: string;
  resourceRefusal?: { message: string };
  statementRefusal?: { reason: PredicateCardinalityReason; message: string };
};

function finishRead(result: ReadResult, completed: boolean, location?: StatementLocation) {
  if (typeof result.resourceRefusal?.message === 'string')
    throw new SqliteResourceRefusal(result.resourceRefusal.message);
  if (result.error) throw new Error(result.error);
  if (completed && result.statementRefusal) {
    const { reason, message } = result.statementRefusal;
    if (
      typeof message === 'string' &&
      (reason === 'scalar-cardinality' || reason === 'distinct-scalar-cardinality')
    ) {
      const error = terminalHostError(new Error(message));
      // Only the private statement executor supplies an attempt location.
      throw location
        ? markOperatorStatementRefusal(error, { kind: 'source-runtime', reason }, location)
        : error;
    }
  } else if (completed && result.rows) return result.rows;
  throw new Error('TableOperator SQL: SQLite隔離実行が異常終了しました。');
}
function snapshotLimit() {
  return terminalHostError(
    new Error('TableOperator SQL: DBスナップショットのリソース制限を超えました。'),
  );
}
function readDeadline() {
  return terminalHostError(new Error('TableOperator SQL: SQLite実行時間の上限を超えました。'));
}

// node:sqlite DatabaseSync does not expose sqlite3_progress_handler or
// sqlite3_interrupt. Worker.terminate() cannot interrupt a blocked SQLite call
// either: an OS process boundary is required for a synchronous, hard deadline.
// The main snapshot includes uncommitted changes. An owner may explicitly supply
// already-attached managed schemas; the child receives their serialized bytes,
// never host paths, and executes only a fixed, already-authorized SELECT.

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
  location?: StatementLocation,
): Record<string, string | null>[] {
  const bounded = (db as Partial<{ [workspaceBoundedOperatorRead]: WorkspaceBoundedOperatorRead }>)[
    workspaceBoundedOperatorRead
  ];
  return bounded
    ? bounded(sql, () => runBoundedOperatorReadInner(db, sql, params, schemas, location))
    : runBoundedOperatorReadInner(db, sql, params, schemas, location);
}

function runBoundedOperatorReadInner(
  db: DatabaseSync,
  sql: string,
  params: SQLInputValue[],
  schemas: readonly string[],
  location?: StatementLocation,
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
  if (pages * pageSize > 128_000_000) throw snapshotLimit();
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
    if (total > 128_000_000) throw snapshotLimit();
    const bytes = standaloneImage(serializable.serialize(schema));
    if (bytes.length !== size)
      throw new Error('TableOperator SQL: サブDBのスナップショットが不正です。');
    return { schema, snapshot: Buffer.from(bytes).toString('base64') };
  });
  if (total > 128_000_000) throw snapshotLimit();
  const input = {
    sql,
    credentialRules: credentialSqlRules(db),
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
  };
  const persistent = callSQLiteHelper('read', input);
  if (persistent.kind === 'deadline') throw readDeadline();
  if (persistent.kind === 'reply')
    return finishRead(JSON.parse(persistent.body) as ReadResult, true, location);
  const child = spawnSync(process.execPath, ['-e', oneShotOperatorBootstrap], {
    input: JSON.stringify({ source: oneShotOperatorSource, input }),
    encoding: 'utf8',
    timeout: 2_000,
    maxBuffer: 24_000_000,
    windowsHide: true,
  });
  if (child.error) {
    if ('code' in child.error) {
      if (child.error.code === 'ETIMEDOUT') throw readDeadline();
      if (child.error.code === 'ENOBUFS')
        throw terminalHostError(
          new Error('TableOperator SQL: SQLite隔離実行に失敗しました: ' + child.error.message),
        );
    }
    throw new Error('TableOperator SQL: SQLite隔離実行に失敗しました: ' + child.error.message);
  }
  let result: ReadResult;
  try {
    result = JSON.parse(child.stdout) as typeof result;
  } catch {
    throw new Error(
      'TableOperator SQL: SQLite隔離実行が終了しました: ' + (child.stderr || child.signal),
    );
  }
  return finishRead(result, child.status === 0, location);
}
