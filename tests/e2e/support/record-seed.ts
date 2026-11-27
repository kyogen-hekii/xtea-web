import { randomUUID } from 'node:crypto';

export function recordAttemptHeaders(headers?: Record<string, string>) {
  return { ...headers, 'X-Xtea-Record-Attempt': randomUUID() };
}

/** Each seed is one real XF200 create, even on the default workspace host.
 * Apply at positive setup call sites, never to admission/negative-control traffic. */
export function recordSeedHeaders(headers?: Record<string, string>) {
  return recordAttemptHeaders(headers);
}
