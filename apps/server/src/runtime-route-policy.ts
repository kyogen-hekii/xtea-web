import { z } from 'zod';

/** A route classification is not authorization. In particular, function grants,
 * retained ownership, safe response projection, the post-body principal check and
 * asset scope must all be enforced before admission may use this policy. */
export type RuntimeProjectRoute =
  | { kind: 'presentation'; operation: string }
  | { kind: 'function'; functionId: string; operation: string }
  | { kind: 'retained'; runId: string; operation: string }
  | { kind: 'session'; operation: 'end' };

const presentation = new Set([
  'presentation',
  'presentation/help',
  'presentation/help/download',
  'presentation/images',
  'presentation/images/resolve',
  'presentation/images/download',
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
const retained = new Set([
  'GET ',
  'DELETE ',
  'POST reply',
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

/** Closed-admission preparation for the exact API matrix. `project` comes only
 * from the authenticated principal; URL segments are selectors, never grants. */
export function classifyRuntimeProjectRoute(
  method: string,
  path: string,
  project: string,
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
  if (method === 'DELETE' && raw === 'session') return { kind: 'session', operation: 'end' };
  if (tail[0] === 'runs' && tail.length >= 2) {
    const runId = segment(tail[1]);
    if (runId && uuid(runId)) {
      const operation = tail.slice(2).join('/');
      if (retained.has(method + ' ' + operation)) return { kind: 'retained', runId, operation };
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
  if (direct.has(method + ' ' + operation)) return { kind: 'function', functionId, operation };
  if (
    tail.length === 3 &&
    segment(tail[2]) &&
    ((method === 'POST' && tail[1] === 'details') || (method === 'GET' && tail[1] === 'references'))
  )
    return { kind: 'function', functionId, operation: tail[1]! + '/:id' };
  return undefined;
}
