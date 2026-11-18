/** HttpClient 4.1.2 DefaultHttpRequestRetryHandler (default: 3, false).
 * See docs/tasks/FIX-1118a.md for pinned JAR/class hashes and bytecode offsets.
 * Only request-execution I/O enters its loop, never response-entity consumption.
 */
export type HttpFailure = {
  kind:
    | 'io'
    | 'interrupted'
    | 'unknown-host'
    | 'connect'
    | 'tls'
    | 'protocol'
    | 'response'
    | 'safety';
  sent: boolean;
};
export function retryHttpRequest(failure: HttpFailure, entity: boolean, executionCount: number) {
  if (executionCount < 1 || executionCount > 3 || failure.kind !== 'io') return false;
  // handleAsIdempotent uses the entity-enclosing interface, not method names.
  return !entity || !failure.sent;
}
