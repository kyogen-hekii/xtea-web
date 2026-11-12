export class StorageError extends Error {
  constructor(
    message: string,
    public readonly status: 401 | 404 | 409 | 422 | 500 | 503,
    public readonly field?: string,
  ) {
    super(message);
  }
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
