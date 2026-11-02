// Non-secret availability hints only. Never put messages, names, URLs or bytes
// on a global event: the receiving shell must read through its own transport.
const pending = new Set<string>();
const listeners = new Map<string, Set<() => void>>();
export const hostFeedbackScope = (project: string, revision: number, lifetime?: string) =>
  JSON.stringify([project, revision, lifetime ?? null]);
export const hasHostFeedbackHint = (scope: string) => pending.has(scope);
export const clearHostFeedbackHint = (scope: string) => {
  pending.delete(scope);
};
export function subscribeHostFeedback(scope: string, callback: () => void) {
  const set = listeners.get(scope) ?? new Set<() => void>();
  listeners.set(scope, set);
  set.add(callback);
  return () => {
    set.delete(callback);
    if (!set.size) listeners.delete(scope);
  };
}
/** Caller must first enforce its originating authentication/lifetime fence. */
export function notifyHostFeedback(
  response: Response,
  input: RequestInfo | URL,
  revision: number,
  lifetime?: string,
) {
  const hint = response.headers.get('X-Xtea-Host-Feedback');
  if (!['0', '1'].includes(hint ?? '') || typeof window === 'undefined') return;
  try {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    const match = /^\/api\/projects\/([0-9a-f-]{36})\/execute(?:\/|$)/i.exec(url.pathname);
    if (
      url.origin !== window.location.origin ||
      !match ||
      // Session retirement is confirmed from its body by the owning runner,
      // never from an availability header. Do not race an unnecessary journal
      // read against synchronous cancellation of the old feedback generation.
      /^\/api\/projects\/[^/]+\/execute\/session$/.test(url.pathname) ||
      /^\/api\/projects\/[^/]+\/execute\/host-feedback(?:$|\/[0-9a-f-]{36}\/(?:download|ack)$)/i.test(
        url.pathname,
      )
    )
      return;
    const scope = hostFeedbackScope(match[1]!, revision, lifetime);
    if (hint === '0' && !pending.has(scope)) return;
    if (hint === '1') pending.add(scope);
    if (pending.size > 512) pending.delete(pending.values().next().value!);
    for (const callback of listeners.get(scope) ?? []) callback();
  } catch {
    /* A malformed/non-local URL cannot announce local feedback. */
  }
}
