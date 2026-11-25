import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import type { StatementRefusal } from './application-operator-input';
import { sqlitePath } from './sqlite-path';

export type StatementDiagnostic = Readonly<{
  id: string;
  attempt: number;
  reason: string;
  position: number;
  source: StatementRefusal['source'];
}>;

/** Host-only sidecar, not an HTTP selector or notice namespace. The caller
 * owns the authenticated record binding and the sidecar lifetime. No SQL,
 * literal, credential, exception text or guest-provided ID is stored. */
export class StatementDiagnosticStore {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    this.#db = new DatabaseSync(sqlitePath(path));
    try {
      this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
        CREATE TABLE IF NOT EXISTS statement_diagnostics (
          record TEXT NOT NULL, attempt INTEGER NOT NULL, id TEXT NOT NULL,
          reason TEXT NOT NULL, position INTEGER NOT NULL, source TEXT NOT NULL,
          PRIMARY KEY (record, attempt)
        ) STRICT, WITHOUT ROWID`);
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }
  close() {
    this.#db.close();
  }
  createRecord() {
    const id = randomUUID();
    let attempt = 0;
    return Object.freeze({
      id,
      nextAttempt: () => ++attempt,
      append: (ordinal: number, refusal: StatementRefusal): StatementDiagnostic => {
        if (ordinal < 1 || ordinal > attempt || !/^[a-z][a-z-]{0,63}$/.test(refusal.reason))
          throw new Error('Invalid statement diagnostic evidence.');
        // A retry of a durable append keeps the first ID; a fresh statement
        // attempt (including next()'s retry) always has its own ordinal.
        this.#db
          .prepare(`INSERT INTO statement_diagnostics VALUES (?,?,?,?,?,?)
          ON CONFLICT(record,attempt) DO NOTHING`)
          .run(id, ordinal, randomUUID(), refusal.reason, refusal.offset + 1, refusal.source);
        return Object.freeze(
          this.#db
            .prepare(`SELECT id,attempt,reason,position,source
          FROM statement_diagnostics WHERE record=? AND attempt=?`)
            .get(id, ordinal) as StatementDiagnostic,
        );
      },
    });
  }
  /** Small, ordered keyset pages; row/entry size is bounded, total history is not. */
  read(record: string, after = 0, limit = 100): StatementDiagnostic[] {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      throw new Error('Invalid statement diagnostic page.');
    return this.#db
      .prepare(`SELECT id,attempt,reason,position,source
      FROM statement_diagnostics WHERE record=? AND attempt>? ORDER BY attempt LIMIT ?`)
      .all(record, after, limit) as StatementDiagnostic[];
  }
}

export type StatementDiagnosticRecord = ReturnType<StatementDiagnosticStore['createRecord']>;
export function formatStatementDiagnostic(entry: StatementDiagnostic) {
  return `TableOperator SQL: 文を実行できませんでした（${entry.reason}、位置 ${entry.position}、診断 ${entry.id}）。`;
}
