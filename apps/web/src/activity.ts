/** Outstanding asynchronous work that can still change the UI without user input:
 * the boot render, requests until their bodies arrive, and scheduled debounces or
 * deferred focus restoration. The count is published on <html data-xtea-pending>
 * so browser tests can wait for a settled document instead of guessing readiness. */
let pending = 0;
function publish() {
  if (typeof document !== 'undefined')
    document.documentElement.dataset.xteaPending = String(pending);
}

/** Returns an idempotent release. */
export function holdActivity(): () => void {
  pending++;
  publish();
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    pending--;
    publish();
  };
}

/** Held from module evaluation until the root's first passive effects have started
 * their initial requests; main.tsx releases it. */
export const releaseBoot = holdActivity();

/** setTimeout whose callback still counts as pending work. Returns its cancel. */
export function activityTimeout(callback: () => void, ms?: number): () => void {
  const release = holdActivity();
  const timer = setTimeout(() => {
    try {
      callback();
    } finally {
      release();
    }
  }, ms);
  return () => {
    clearTimeout(timer);
    release();
  };
}

/** requestAnimationFrame whose callback still counts as pending work, e.g. focus
 * moved after the next render. Returns its cancel. */
export function activityFrame(callback: FrameRequestCallback): () => void {
  const release = holdActivity();
  const frame = requestAnimationFrame((time) => {
    try {
      callback(time);
    } finally {
      release();
    }
  });
  return () => {
    cancelAnimationFrame(frame);
    release();
  };
}

// Count the same end-of-body event without buffering/concatenating a second
// copy of potentially large bootstrap and recovery responses.
async function drainActivityBody(body: ReadableStream<Uint8Array> | null) {
  if (!body) return;
  const reader = body.getReader();
  try {
    while (!(await reader.read()).done) {
      // Only completion matters; the caller still owns the other branch.
    }
  } finally {
    reader.releaseLock();
  }
}

/** Keeps a request pending until its body has arrived (read from a clone, so the
 * caller's body is untouched), letting the consumer render before release. */
export async function trackResponse(request: Promise<Response>): Promise<Response> {
  const release = holdActivity();
  let response: Response;
  try {
    response = await request;
  } catch (error) {
    release();
    throw error;
  }
  if (response.body && typeof response.clone === 'function')
    void drainActivityBody(response.clone().body)
      .catch(() => undefined)
      .finally(release);
  else release();
  return response;
}

let authenticationRevision = 0;
export const currentAuthenticationRevision = () => authenticationRevision;
export const authenticationChanged = () => {
  authenticationRevision++;
};

/** A non-simple header supplies same-origin proof for API reads in browsers
 * without Fetch Metadata. Never attach it to a foreign URL or a mutation. */
export function sameOriginReadInit(
  input: RequestInfo | URL,
  init?: RequestInit,
): RequestInit | undefined {
  if (typeof window === 'undefined') return init;
  try {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    const method = (
      init?.method ?? (input instanceof Request ? input.method : 'GET')
    ).toUpperCase();
    if (
      url.origin === window.location.origin &&
      /^\/api(?:\/|$)/.test(url.pathname) &&
      ['GET', 'HEAD'].includes(method)
    ) {
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      headers.set('X-Xtea-Request', '1');
      return { ...init, headers };
    }
  } catch {
    // Invalid URLs are handled by fetch itself.
  }
  return init;
}

export function notifyAuthenticationRequired(response: Response, input: RequestInfo | URL) {
  if (response.status !== 401 || typeof window === 'undefined') return;
  try {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.href);
    if (
      url.origin === window.location.origin &&
      /^\/api(?:\/|$)/.test(url.pathname) &&
      url.pathname !== '/api/auth/login' &&
      url.pathname !== '/api/auth/runtime/login' &&
      url.pathname !== '/api/auth/logout'
    )
      window.dispatchEvent(new Event('xtea-auth-required'));
  } catch {
    // An invalid/non-URL input is not evidence of a local authentication failure.
  }
}
export const trackedFetch: typeof fetch = async (input, init) => {
  const response = await trackResponse(fetch(input, sameOriginReadInit(input, init)));
  notifyAuthenticationRequired(response, input);
  return response;
};
