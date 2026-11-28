import { channel } from 'node:diagnostics_channel';

const unportedOwnerClose = channel('xtea.owner-close.unported');

/** Stage 12 trace point. The public host installs no recorder. */
export function observeUnportedOwnerClose<T extends Error>(error: T, operation?: string): T {
  if (unportedOwnerClose.hasSubscribers) unportedOwnerClose.publish({ error, operation });
  return error;
}

export class StorageError extends Error {
  constructor(
    message: string,
    public readonly status: 401 | 404 | 409 | 422 | 500 | 503,
    public readonly field?: string,
  ) {
    super(message);
  }
}

/** Host-only provenance: guest names/messages cannot manufacture this marker.
 * Keep the original object (including StorageError status/field/cause) intact. */
const terminalHostFailures = new WeakSet<Error>();
export function terminalHostError(cause: unknown): Error {
  const error = cause instanceof Error ? cause : new Error(String(cause));
  terminalHostFailures.add(error);
  return error;
}
/** Host-only control transfer: bypass business catches like a terminal refusal,
 * but abandon the execution's scopes instead of faulting the Session image. */
export const retireBorrowedWait = terminalHostError(new Error('Borrowed owner retired.'));

/** Web resource and wire limits must never become catchable business refusals. */
export function webLimitRefusal(message: string, status?: StorageError['status'], field?: string) {
  return terminalHostError(
    status === undefined ? new Error(message) : new StorageError(message, status, field),
  );
}

// Closed source shared by the main process and both SQLite child transports.
// SQLite sometimes replaces or swallows callback exceptions. Retain the first
// typed refusal on the executing connection, even on an apparent success.
function createSqliteResourceBoundary(mark: (error: Error) => void = () => {}) {
  type Turn = { refusal?: Error };
  const turns = new WeakMap<object, Turn>();
  let connection: object | undefined;
  class SqliteResourceRefusal extends Error {
    constructor(message: string) {
      super(message);
      const turn = connection && turns.get(connection);
      if (turn) turn.refusal ??= this;
      mark(this);
    }
  }
  function withSqliteResourceBoundary<T>(db: object, run: () => T): T {
    const previous = connection;
    const parent = turns.get(db);
    const turn: Turn = {};
    turns.set(db, turn);
    connection = db;
    try {
      const result = run();
      if (turn.refusal) throw turn.refusal;
      return result;
    } catch (error) {
      throw turn.refusal ?? error;
    } finally {
      connection = previous;
      if (parent) {
        turns.set(db, parent);
        if (turn.refusal) parent.refusal ??= turn.refusal;
      } else turns.delete(db);
    }
  }
  return { SqliteResourceRefusal, withSqliteResourceBoundary };
}
export const { SqliteResourceRefusal, withSqliteResourceBoundary } =
  createSqliteResourceBoundary(terminalHostError);
export function sqliteResourceBoundarySource() {
  return (
    'const {SqliteResourceRefusal,withSqliteResourceBoundary}=(' +
    createSqliteResourceBoundary.toString() +
    ')();'
  );
}

export function isTerminalHostError(error: unknown): error is Error {
  return error instanceof Error && terminalHostFailures.has(error);
}

/** An ordinary field/value validation count, not an unsupported definition,
 * script exception, ownership conflict or database/tool failure. Callers may
 * retain its diagnostic while completing the native validation checkpoint. */
export class FieldValidationError extends StorageError {
  constructor(message: string, field?: string) {
    super(message, 422, field);
  }
}

/** A clean speculative rule cannot suspend in a timer, but may correct its draft. */
export class TimerPreviewBoundaryError extends StorageError {
  constructor() {
    super('未確定の親処理があるため子のタイマー・コンソールを開けません。', 422);
  }
}
