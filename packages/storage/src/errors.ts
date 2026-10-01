export class StorageError extends Error {
  constructor(
    message: string,
    public readonly status: 404 | 409 | 422 | 500 | 503,
    public readonly field?: string,
  ) {
    super(message);
  }
}
