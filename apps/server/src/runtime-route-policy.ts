import type { MiddlewareHandler } from 'hono';
import { z } from 'zod';
import type { AuthEnvironment, AuthPrincipal } from './auth';

/** The allowlist is an additional boundary, not a grant. Function authority,
 * retained ownership, projection, post-body checks and asset scope remain
 * independently required after production runtime project admission. */
export type RuntimeProjectRoute =
  | { kind: 'presentation'; operation: string }
  | { kind: 'progress'; operation: 'request' | 'run' }
  | { kind: 'function'; functionId: string; operation: string }
  | { kind: 'retained'; runId: string; operation: string }
  | { kind: 'session'; operation: 'end' | 'tab-release' }
  | { kind: 'feedback'; operation: 'list' | 'download' | 'ack' }
  | {
      kind: 'recovery';
      operation: 'intent' | 'marker' | 'confirm' | 'acknowledge' | 'check' | 'end';
    };

const presentation = new Set([
  'presentation',
  'presentation/help',
  'presentation/help/download',
  'presentation/help/document',
  'presentation/images',
  'presentation/images/resolve',
  'presentation/images/download',
  'output-library',
]);
const direct = new Set([
  'POST start',
  'GET picker',
  'GET records',
  'POST records',
  'PUT records',
  'DELETE records',
  'GET field-options',
  'POST record',
  'POST aggregate',
  'PUT aggregate',
  'POST aggregate/row',
  'POST aggregate/add',
  'POST aggregate/check',
]);
// Admission here is not a grant. Direct record cancel still requires the
// current function grant and the caller's exact parked Session turn.
const switchedDirect = new Set([
  'POST aggregate/open',
  'POST aggregate/check/approval',
  'POST aggregate/close',
  'POST aggregate/delete',
  'POST record/cancel',
]);
const retained = new Set([
  'GET ',
  'DELETE ',
  'POST reply',
  'POST host-chooser',
  'POST query',
  'POST timer/heartbeat',
  'POST timer/stop',
  'POST output/excel',
  'GET presentation',
]);
const uuid = (value: string) => z.uuid().safeParse(value).success;
function segment(raw: string | undefined) {
  if (!raw) return undefined;
  try {
    const value = decodeURIComponent(raw);
    // eslint-disable-next-line no-control-regex -- path controls cannot form a safe selector.
    if (!value || value === '.' || value === '..' || /[\x00-\x1f\x7f/\\]/.test(value))
      return undefined;
    return value;
  } catch {
    return undefined;
  }
}

/** Classify the exact raw URL pathname. `project` comes only from the
 * authenticated principal; URL segments are selectors, never grants. */
export function classifyRuntimeProjectRoute(
  method: string,
  path: string,
  project: string,
  privateRecordPatch = false,
  privateCheckpointRetry = false,
): RuntimeProjectRoute | undefined {
  const parts = path.split('/');
  if (parts[0] !== '' || parts[1] !== 'api' || parts[2] !== 'projects' || parts[4] !== 'execute')
    return undefined;
  const target = segment(parts[3]);
  if (!target || target !== project || !uuid(target)) return undefined;
  const tail = parts.slice(5);
  if (!tail.length || tail.some((part) => segment(part) === undefined)) return undefined;
  // Static route words must be literal. Encoded spellings should not turn an
  // unknown path into a different server operation after routing.
  const raw = tail.join('/');
  if (method === 'GET' && presentation.has(raw)) return { kind: 'presentation', operation: raw };
  if (
    method === 'GET' &&
    tail.length === 3 &&
    tail[0] === 'output-library' &&
    uuid(segment(tail[1]) ?? '') &&
    uuid(segment(tail[2]) ?? '')
  )
    return { kind: 'presentation', operation: 'output-library/download' };
  if (
    method === 'GET' &&
    tail.length === 3 &&
    tail[0] === 'progress' &&
    (tail[1] === 'request' || tail[1] === 'run') &&
    uuid(segment(tail[2]) ?? '')
  )
    return { kind: 'progress', operation: tail[1] };
  if (method === 'GET' && raw === 'host-feedback') return { kind: 'feedback', operation: 'list' };
  if (tail.length === 3 && tail[0] === 'host-feedback' && uuid(segment(tail[1]) ?? '')) {
    if (method === 'GET' && tail[2] === 'download')
      return { kind: 'feedback', operation: 'download' };
    if (method === 'POST' && tail[2] === 'ack') return { kind: 'feedback', operation: 'ack' };
  }
  if (method === 'DELETE' && raw === 'session') return { kind: 'session', operation: 'end' };
  if (method === 'POST' && raw === 'session/tab-release')
    return { kind: 'session', operation: 'tab-release' };
  if (
    method === 'POST' &&
    tail.length === 2 &&
    tail[0] === 'session-recovery' &&
    (tail[1] === 'intent' ||
      tail[1] === 'marker' ||
      tail[1] === 'confirm' ||
      tail[1] === 'acknowledge' ||
      tail[1] === 'check' ||
      tail[1] === 'end')
  )
    return { kind: 'recovery', operation: tail[1] };
  if (tail[0] === 'runs' && tail.length >= 2) {
    const runId = segment(tail[1]);
    if (runId && uuid(runId)) {
      const operation = tail.slice(2).join('/');
      if (
        retained.has(method + ' ' + operation) ||
        (privateCheckpointRetry && method === 'POST' && operation === 'checkpoint/retry')
      )
        return { kind: 'retained', runId, operation };
      if (
        method === 'GET' &&
        tail.length === 5 &&
        tail[2] === 'presentation' &&
        tail[3] === 'outputs' &&
        uuid(segment(tail[4]) ?? '')
      )
        return { kind: 'retained', runId, operation: 'presentation/outputs/:outputId' };
      return undefined;
    }
  }
  const functionId = segment(tail[0]);
  if (!functionId || tail.length < 2) return undefined;
  const operation = tail.slice(1).join('/');
  if (
    direct.has(method + ' ' + operation) ||
    (privateRecordPatch && method === 'PATCH' && operation === 'records') ||
    (privateCheckpointRetry && switchedDirect.has(method + ' ' + operation))
  )
    return { kind: 'function', functionId, operation };
  if (
    tail.length === 3 &&
    segment(tail[2]) &&
    ((method === 'POST' && tail[1] === 'details') || (method === 'GET' && tail[1] === 'references'))
  )
    return { kind: 'function', functionId, operation: tail[1]! + '/:id' };
  return undefined;
}

/** Hono decodes static route words before matching. Use the raw pathname for
 * policy so encoded static words cannot turn an unknown operation into a safe
 * one, and use Hono's decoded path only to mask retained-run denials as 404. */
export function runtimeProjectAllowlist(
  privateRecordPatch = false,
  privateCheckpointRetry = false,
): MiddlewareHandler<AuthEnvironment> {
  return async (c, next) => {
    const principal = c.get('principal');
    if (!principal || principal.role !== 'runtime') return next();
    const path = new URL(c.req.url).pathname;
    const method = c.req.method;
    const ownAccount =
      (method === 'GET' && path === '/api/auth/session') ||
      (method === 'POST' && (path === '/api/auth/logout' || path === '/api/auth/password'));
    if (
      ownAccount ||
      classifyRuntimeProjectRoute(
        method,
        path,
        principal.project,
        privateRecordPatch,
        privateCheckpointRetry,
      )
    )
      return next();
    const retained = /^\/api\/projects\/[^/]+\/execute\/runs(?:\/|$)/.test(c.req.path);
    return c.json({ error: 'この操作は許可されていません。' }, retained ? 404 : 403);
  };
}

/** The reserved `runs` route also matches an ordinary function ID of `runs`.
 * Only classify actual direct method/path pairs as direct; a run selector is
 * never itself authority. No delegation token or caller-supplied parent is used. */
export function isRuntimeDirectRoute(
  principal: AuthPrincipal,
  method: string,
  url: string,
  privateRecordPatch = false,
  privateCheckpointRetry = false,
): boolean {
  return (
    principal.role === 'runtime' &&
    classifyRuntimeProjectRoute(
      method,
      new URL(url).pathname,
      principal.project,
      privateRecordPatch,
      privateCheckpointRetry,
    )?.kind === 'function'
  );
}
