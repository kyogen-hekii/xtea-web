import {
  currentAuthenticationRevision,
  holdActivity,
  notifyAuthenticationRequired,
  sameOriginReadInit,
  trackResponse,
} from './activity';

/** A reload keeps its tab owner; a copied/opener sessionStorage must acquire a new one.
 * Web Locks prevent two live documents from claiming the same stored identity. */
let owner: Promise<string> | undefined;
export function initializeRuntimeTab(): Promise<string> {
  return (owner ??= new Promise((resolve, reject) => {
    const key = 'xtea-runtime-tab';
    const claim = (id: string) => {
      void navigator.locks
        .request('xtea-runtime-tab:' + id, { ifAvailable: true }, (lock) => {
          if (!lock) {
            claim(crypto.randomUUID());
            return;
          }
          sessionStorage.setItem(key, id);
          resolve(id);
          return new Promise<void>((release) => {
            window.addEventListener(
              'pagehide',
              () => {
                owner = undefined;
                release();
              },
              { once: true },
            );
          });
        })
        .catch(reject);
    };
    if (!navigator.locks) {
      reject(
        new Error('タブを分離できません。安全な接続とWeb Locks対応ブラウザーを使用してください。'),
      );
      return;
    }
    claim(sessionStorage.getItem(key) || crypto.randomUUID());
  }));
}

/** All runtime requests, including downloads and unload cancellation, use this seam. */
export const runtimeFetch: typeof fetch = async (input, init) => {
  const response = await trackResponse(deliver(input, sameOriginReadInit(input, init)));
  notifyAuthenticationRequired(response, input);
  if (response.status === 404 && typeof window !== 'undefined') {
    try {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        window.location.href,
      );
      if (
        url.origin === window.location.origin &&
        /^\/api\/projects\/[^/]+\/execute\/runs(?:\/|$)/.test(url.pathname)
      )
        await confirmRetainedAuthentication(
          init?.signal ?? (input instanceof Request ? input.signal : undefined),
        );
    } catch {
      // A malformed URL or unavailable auth proof must not reinterpret a 404.
    }
  }
  return response;
};

/** A 404 can mean a foreign/missing run OR revoked auth. Preserve it unless the
 * authoritative same-origin session check explicitly says signed out. */
async function confirmRetainedAuthentication(signal?: AbortSignal) {
  const revision = currentAuthenticationRevision();
  const release = holdActivity();
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) abort();
  else signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 5_000);
  try {
    const response = await fetch(
      '/api/auth/session',
      sameOriginReadInit('/api/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      }),
    );
    if (
      response.ok &&
      (await response.json()).authenticated === false &&
      currentAuthenticationRevision() === revision
    )
      window.dispatchEvent(new Event('xtea-auth-required'));
  } catch {
    // Offline, aborted, malformed and non-OK probes do not prove auth expiry.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    release();
  }
}

async function deliver(...[input, init]: Parameters<typeof fetch>): Promise<Response> {
  if (typeof input === 'string' && !input.includes('/execute')) return fetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (
    url.origin !== location.origin ||
    !/^\/api\/projects\/[^/]+\/execute(?:\/|$)/.test(url.pathname)
  )
    return fetch(input, init);
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  headers.set('X-Xtea-Tab', await initializeRuntimeTab());
  const key = 'xtea-live-run:' + url.pathname.split('/')[3];
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  // Persist BEFORE delivery: even a committed start whose response is lost must
  // suppress subsequent configured auto-starts. Only a new user start replaces it.
  const starting = method.toUpperCase() === 'POST' && /\/execute\/[^/]+\/start$/.test(url.pathname);
  const uncertain = starting ? 'pending:' + crypto.randomUUID() : undefined;
  if (uncertain) sessionStorage.setItem(key, uncertain);
  const response = await fetch(input, { ...init, headers });
  // A marker is a warning, never a replay journal. A lost owner must not auto-run writes.
  if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
    const state = await response.clone().json();
    if (typeof state.id === 'string' && typeof state.status === 'string') {
      const marker = sessionStorage.getItem(key);
      if (['running', 'waiting'].includes(state.status)) sessionStorage.setItem(key, state.id);
      else if (state.status === 'completed' && (marker === state.id || marker === uncertain))
        sessionStorage.removeItem(key);
      // Failed/cancelled/unknown outcomes may already contain commits. They
      // remain acknowledged only by an explicit new-start decision, not reload.
    }
  }
  return response;
}

export async function lostRuntime(project: string, live: boolean): Promise<boolean> {
  const key = 'xtea-live-run:' + project;
  const previous = sessionStorage.getItem(key);
  if (live || !previous) return false;
  if (previous.startsWith('pending:')) return true;
  // A completed response can race reload. Confirm its terminal state before warning;
  // this is a GET only, never an attempt to replay the start POST.
  try {
    const response = await runtimeFetch(
      '/api/projects/' +
        encodeURIComponent(project) +
        '/execute/runs/' +
        encodeURIComponent(previous),
    );
    const state = await response.json();
    if (response.ok && state.status === 'completed') {
      if (sessionStorage.getItem(key) === previous) sessionStorage.removeItem(key);
      return false;
    }
    return true; // Expiry/404 is persistent until an explicit new-start decision.
  } catch {
    return true; // Keep the marker and suppress auto-start when recovery is uncertain.
  }
}
