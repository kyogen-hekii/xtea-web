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
    void response
      .clone()
      .arrayBuffer()
      .catch(() => undefined)
      .finally(release);
  else release();
  return response;
}

export const trackedFetch: typeof fetch = (input, init) => trackResponse(fetch(input, init));
