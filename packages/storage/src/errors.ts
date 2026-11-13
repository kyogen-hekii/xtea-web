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
