import type { APIRequestContext, APIResponse, BrowserContext, Request } from '@playwright/test';
import { randomUUID } from 'node:crypto';

type Owner = {
  origin: string;
  project: string;
  cookie: string;
  auth?: string;
  tab?: string;
  sessionId?: string;
  runs: Map<string, string>;
  unresolved: Set<symbol>;
};
const header = (headers: Record<string, string>, name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
const runtimeCookie = (text: string | undefined) =>
  /(?:^|[;,]\s*)xtea-runtime=([\da-f-]{36})(?:;|$)/i.exec(text ?? '')?.[1];
const authCookie = (text: string | undefined) => {
  const values = (text ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('xtea-auth='))
    .map((part) => part.slice('xtea-auth='.length));
  const token = values[0];
  return values.length === 1 &&
    token &&
    /^[A-Za-z0-9_-]{43}$/.test(token) &&
    Buffer.from(token, 'base64url').toString('base64url') === token
    ? token
    : undefined;
};
function stateCookieHeader(
  cookies: Awaited<ReturnType<APIRequestContext['storageState']>>['cookies'],
  url: string,
) {
  const request = new URL(url);
  return cookies
    .filter((cookie) => {
      const domain = cookie.domain?.replace(/^\./, '');
      const matchesDomain =
        !domain ||
        request.hostname === domain ||
        (cookie.domain.startsWith('.') && request.hostname.endsWith('.' + domain));
      const path = cookie.path || '/';
      const matchesPath =
        request.pathname === path ||
        request.pathname.startsWith(path.endsWith('/') ? path : path + '/');
      return (
        matchesDomain &&
        matchesPath &&
        (!cookie.secure || request.protocol === 'https:') &&
        (!cookie.expires || cookie.expires < 0 || cookie.expires * 1000 > Date.now())
      );
    })
    .map((cookie) => cookie.name + '=' + cookie.value)
    .join('; ');
}
const authMutation = (url: string, method: string, origin: string) => {
  const parsed = new URL(url);
  return (
    parsed.origin === origin &&
    /^\/api\/auth(?:\/|$)/.test(parsed.pathname) &&
    !['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())
  );
};
const closedTarget = (error: unknown) =>
  error instanceof Error &&
  /^(?:request|response)\.\w+: Target page, context or browser has been closed/.test(error.message);
const failures = (errors: unknown[]) => {
  if (errors.length)
    throw new AggregateError(errors, errors.map((error) => String(error)).join('\n'));
};

/** Test-owned sessions have an explicit lifetime, even when their pages/API contexts
 * close without clicking Session End. No production cap/expiry policy is changed. */
export class RuntimeSessionCleanup {
  private owners = new Map<string, Owner>();
  private pending = new Set<Promise<unknown>>();
  private cookieInvalidators = new WeakMap<APIRequestContext, () => void>();
  constructor(
    private origin: string,
    private defaultTab: string,
    // Legacy isolated mock cases may omit auth; the shared real-server fixture requires it.
    private requireAuth = false,
  ) {}
  private runtimeURL(url: string) {
    const parsed = new URL(url);
    const project = /^\/api\/projects\/([\da-f-]{36})\/execute(?:\/|$)/i.exec(parsed.pathname)?.[1];
    return parsed.origin === this.origin && project
      ? { origin: parsed.origin, project }
      : undefined;
  }
  private track<T>(work: Promise<T>) {
    this.pending.add(work);
    // Defer observer rejection to drain(), not an unhandled event-listener Promise.
    void work.catch(() => {});
    return work;
  }
  private async acquire(url: string, headers: Record<string, string>, setCookie?: string) {
    const scope = this.runtimeURL(url);
    if (!scope) return;
    const raw = header(headers, 'cookie');
    const cookie = runtimeCookie(setCookie) ?? runtimeCookie(raw);
    if (!cookie) throw Error('Runtime test request has no owning xtea-runtime cookie: ' + url);
    const auth = authCookie(raw);
    if (this.requireAuth && !auth)
      throw Error('Runtime test request has no unambiguous owning authentication session: ' + url);
    const tab = header(headers, 'x-xtea-tab');
    const key = JSON.stringify([scope.origin, scope.project, cookie, auth, tab]);
    let owner = this.owners.get(key);
    if (!owner) {
      owner = { ...scope, cookie, auth, tab, runs: new Map(), unresolved: new Set() };
      this.owners.set(key, owner);
    }
    return owner;
  }
  private remember(owner: Owner, body: unknown) {
    if (body && typeof body === 'object') {
      const state = body as {
        id?: unknown;
        status?: unknown;
        execution?: { id?: unknown; status?: unknown };
      };
      for (const run of [state, state.execution])
        if (run && typeof run.id === 'string' && typeof run.status === 'string')
          owner.runs.set(run.id, run.status);
    }
  }
  /** Public verb helpers delegate to fetch. Browser route.fetch does NOT; request
   * observation below independently owns that transport, including lost replies. */
  watchAPI(api: APIRequestContext) {
    const original = api.fetch;
    api.fetch = async (
      ...[input, options]: Parameters<APIRequestContext['fetch']>
    ): Promise<APIResponse> => {
      const url = new URL(typeof input === 'string' ? input : input.url(), this.origin).href;
      const method = options?.method ?? (typeof input === 'string' ? 'GET' : input.method());
      if (authMutation(url, method, this.origin)) this.cookieInvalidators.get(api)?.();
      const headers = new Headers({ 'X-Xtea-Tab': this.defaultTab });
      for (const [key, value] of Object.entries(typeof input === 'string' ? {} : input.headers()))
        headers.set(key, value);
      for (const [key, value] of Object.entries(options?.headers ?? {})) headers.set(key, value);
      const runtime = this.runtimeURL(url);
      // Force the exact cookie snapshot into the request instead of guessing what an
      // API context's implicit/default headers may have sent after a lost response.
      if (runtime && !headers.has('cookie') && typeof api.storageState === 'function') {
        const cookie = stateCookieHeader((await api.storageState()).cookies, url);
        if (cookie) headers.set('Cookie', cookie);
      }
      if (runtime && this.requireAuth && !authCookie(headers.get('cookie') ?? undefined))
        throw Error(
          'Runtime test request has no unambiguous owning authentication session: ' + url,
        );
      const dispatched = Object.fromEntries(headers);
      let response: APIResponse;
      try {
        response = await original.call(
          api,
          input,
          runtime ? { ...options, headers: dispatched, maxRedirects: 0 } : options,
        );
      } catch (error) {
        if (runtime) {
          const owner = await this.acquire(url, dispatched);
          owner!.unresolved.add(Symbol('failed API request'));
        }
        throw error;
      }
      const setCookie = response.headers()['set-cookie'];
      if (runtimeCookie(setCookie) || /(?:^|[,\n]\s*)xtea-auth=/i.test(setCookie ?? ''))
        this.cookieInvalidators.get(api)?.();
      if (this.runtimeURL(response.url())) {
        // runtimeState may publish a session BEFORE /start returns 409/422.
        const owner = (await this.acquire(response.url(), dispatched, setCookie))!;
        owner.sessionId = response.headers()['x-xtea-session-id'] ?? owner.sessionId;
        const token = Symbol('API response body');
        owner.unresolved.add(token);
        if (response.ok() && response.headers()['content-type']?.includes('application/json'))
          this.remember(owner, await response.json());
        owner.unresolved.delete(token);
      }
      return response;
    };
    return () => {
      api.fetch = original;
    };
  }
  async watchBrowser(context: BrowserContext) {
    // Know the exact credential before dispatch: a first route.fetch may create
    // a VM then lose its Set-Cookie along with the browser response. Do not guess
    // an owner from whichever cookie happens to be in storage during teardown.
    const allInitialCookies = await context.cookies();
    const initialCookies = allInitialCookies.filter((cookie) => cookie.name === 'xtea-runtime');
    const initialAuth = allInitialCookies.filter((cookie) => cookie.name === 'xtea-auth');
    const originCookies = await context.cookies(this.origin);
    const auth =
      initialAuth.length === 1 && initialAuth[0]!.path === '/'
        ? authCookie(originCookies.map((cookie) => cookie.name + '=' + cookie.value).join('; '))
        : undefined;
    let cookie = originCookies.find((cookie) => cookie.name === 'xtea-runtime')?.value;
    if (!cookie) {
      cookie = randomUUID();
      await context.addCookies([
        {
          name: 'xtea-runtime',
          value: cookie,
          url: this.origin,
          httpOnly: true,
          sameSite: 'Strict',
          secure: this.origin.startsWith('https:'),
        },
      ]);
    }
    // The server keeps a valid runtime cookie unchanged. Capture that credential
    // and synchronous per-request tab headers BEFORE any page-bound protocol call.
    // Fail closed if a caller changes the cookie jar: a later snapshot is not
    // evidence of which cookie a now-closed request actually dispatched.
    let stableCookie =
      /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i.test(cookie) &&
      (initialCookies.length === 0 ||
        (initialCookies.length === 1 && initialCookies[0]!.path === '/'));
    const invalidateCookie = () => {
      stableCookie = false;
    };
    this.cookieInvalidators.set(context.request, invalidateCookie);
    const restoreWriters = (['addCookies', 'clearCookies', 'setStorageState'] as const).map(
      (name) => {
        const original = context[name];
        if (typeof original !== 'function') return () => {};
        Reflect.set(context, name, (...args: unknown[]) => {
          invalidateCookie();
          return Reflect.apply(original, context, args);
        });
        return () => {
          Reflect.set(context, name, original);
        };
      },
    );
    const requests = new WeakMap<
      Request,
      Promise<{ owner: Owner; token: symbol; completeHeaders: boolean }>
    >();
    const begin = (request: Request) => {
      // A browser login/logout may replace its HttpOnly cookie even if the reply
      // is lost. Do not infer a later closed request's auth from the old jar.
      const url = new URL(request.url());
      if (
        url.origin === this.origin &&
        /^\/api\/auth(?:\/|$)/.test(url.pathname) &&
        authMutation(request.url(), request.method(), this.origin)
      )
        invalidateCookie();
      if (!this.runtimeURL(request.url())) return;
      const snapshot = request.headers();
      const rawCookie = header(snapshot, 'cookie');
      const explicitCookie = runtimeCookie(rawCookie);
      const dispatchedCookie = explicitCookie ?? (!rawCookie && stableCookie ? cookie : undefined);
      const dispatchedAuth =
        authCookie(rawCookie) ?? (!rawCookie && stableCookie ? auth : undefined);
      // Without complete headers, only the credential known at dispatch names the owner,
      // and only while the jar is unchanged.
      const dispatched = () =>
        dispatchedCookie &&
        (explicitCookie || stableCookie) &&
        (!this.requireAuth || dispatchedAuth)
          ? {
              ...snapshot,
              cookie:
                'xtea-runtime=' +
                dispatchedCookie +
                (dispatchedAuth ? '; xtea-auth=' + dispatchedAuth : ''),
            }
          : undefined;
      const work = this.track(
        (async () => {
          let headers: Record<string, string>;
          let completeHeaders = true;
          try {
            headers = await request.allHeaders();
          } catch (error) {
            const known = closedTarget(error) ? dispatched() : undefined;
            if (!known) throw error;
            headers = known;
            completeHeaders = false;
          }
          // A request cancelled before the network layer (for example by a reload) reports
          // only its provisional headers, without the Cookie the browser attaches on dispatch.
          const provisional = header(headers, 'cookie') ? undefined : dispatched();
          if (provisional) {
            headers = provisional;
            completeHeaders = false;
          }
          const owner = (await this.acquire(request.url(), headers))!;
          const token = Symbol('browser request');
          owner.unresolved.add(token);
          return { owner, token, completeHeaders };
        })(),
      );
      requests.set(request, work);
    };
    const observe = (response: import('@playwright/test').Response) => {
      const acquisition = requests.get(response.request());
      if (!acquisition) return;
      // Start reading at the response event: Chromium can drop the body while
      // the request's full headers are still being resolved. Do not use the
      // result until those headers establish the exact owner.
      const headers = response.headers();
      const body =
        response.ok() && headers['content-type']?.includes('application/json')
          ? response.json().then(
              (value: unknown) => ({ ok: true as const, value }),
              (error: unknown) => ({ ok: false as const, error }),
            )
          : undefined;
      this.track(
        (async () => {
          const { owner, token, completeHeaders } = await acquisition;
          // A failed start can still carry the exact observed Session.
          owner.sessionId = headers['x-xtea-session-id'] ?? owner.sessionId;
          const result = await body;
          if (result?.ok === false) {
            const { error } = result;
            const lostBody =
              error instanceof Error &&
              /^(?:response\.(?:json|body): )?Protocol error \(Network\.getResponseBody\): (?:No data found for resource with given identifier|No resource with given identifier found)\b/.test(
                error.message,
              );
            if (!closedTarget(error) && !lostBody) throw error;
            // The owner and request are known but the reply is not. Leave its
            // token unresolved so finish must recover before cancel/discard.
            return;
          }
          this.remember(owner, result?.value);
          if (completeHeaders) owner.unresolved.delete(token);
        })(),
      );
    };
    context.on('request', begin);
    context.on('response', observe);
    return () => {
      context.off('request', begin);
      context.off('response', observe);
      for (const restore of restoreWriters) restore();
      this.cookieInvalidators.delete(context.request);
    };
  }
  async drain() {
    const errors: unknown[] = [];
    while (this.pending.size) {
      const pending = [...this.pending];
      this.pending.clear();
      for (const result of await Promise.allSettled(pending))
        if (result.status === 'rejected') errors.push(result.reason);
    }
    failures(errors);
  }
  async finish(playwright: Pick<typeof import('@playwright/test'), 'request'>) {
    const errors: unknown[] = [];
    const attempt = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        errors.push(error);
      }
    };
    await attempt(() => this.drain());
    const api = await playwright.request.newContext();
    const owners = [...this.owners.values()];
    const options = (owner: Owner) => ({
      headers: {
        Cookie: 'xtea-runtime=' + owner.cookie + (owner.auth ? '; xtea-auth=' + owner.auth : ''),
        ...(owner.auth ? { Origin: owner.origin } : {}),
        ...(owner.tab ? { 'X-Xtea-Tab': owner.tab } : {}),
      },
      data: {},
    });
    const check = async (response: APIResponse, action: string, owner: Owner) => {
      if (response.status() === 404 && owner.auth) {
        // An authorization-masked 404 must not count as evidence that a run ended.
        const proof = await api.get(owner.origin + '/api/auth/session', {
          headers: { Cookie: 'xtea-auth=' + owner.auth, Origin: owner.origin },
        });
        if (!proof.ok() || !(await proof.json()).authenticated)
          throw Error('Runtime test ' + action + ' could not confirm its authentication session.');
      } else if (!response.ok() && response.status() !== 404) {
        throw Error(
          'Runtime test ' +
            action +
            ' failed: ' +
            response.status() +
            ' ' +
            (await response.text()),
        );
      }
    };
    const attemptedRuns = new Set<string>();
    const cancel = async (owner: Owner) => {
      for (const [id, status] of owner.runs)
        if (['running', 'waiting'].includes(status) && !attemptedRuns.has(id)) {
          attemptedRuns.add(id);
          await attempt(async () => {
            await check(
              await api.delete(
                owner.origin + '/api/projects/' + owner.project + '/execute/runs/' + id,
                options(owner),
              ),
              'cancellation',
              owner,
            );
          });
        }
    };
    try {
      // Cancel known runs before recovery; another tab's live run blocks reads.
      for (const owner of owners) await cancel(owner);
      for (const owner of owners)
        if (owner.unresolved.size)
          await attempt(async () => {
            // Only a dispatched, exactly owned request with an unobserved reply
            // authorizes this recovery GET. Never enumerate projects/other owners.
            const response = await api.get(
              owner.origin + '/api/projects/' + owner.project + '/execute',
              options(owner),
            );
            await check(response, 'retained execution recovery', owner);
            if (response.ok()) {
              owner.sessionId = response.headers()['x-xtea-session-id'] ?? owner.sessionId;
              this.remember(owner, await response.json());
            }
          });
      for (const owner of owners) await cancel(owner);
      // Continue releasing other owners even if one observer/cancel/end failed;
      // report EVERY error, including 409, rather than masking or retrying it.
      for (const owner of owners)
        await attempt(async () => {
          const request = options(owner);
          // Switched teardown is never the business End checkpoint. An owner
          // without an observed Session has no discard selector.
          if (!owner.sessionId) return;
          await check(
            await api.delete(owner.origin + '/api/projects/' + owner.project + '/execute/session', {
              ...request,
              headers: { ...request.headers, 'X-Xtea-Session-Id': owner.sessionId },
              data: { discard: true },
            }),
            'session cleanup',
            owner,
          );
        });
    } finally {
      await attempt(() => api.dispose());
    }
    failures(errors);
  }

  /** Close/unwatch even when draining or the test body fails. */
  async withBrowser(context: BrowserContext, use: (context: BrowserContext) => Promise<void>) {
    const unwatchBrowser = await this.watchBrowser(context);
    const unwatchAPI = this.watchAPI(context.request);
    const errors: unknown[] = [];
    const attempt = async (work: () => Promise<unknown>) => {
      try {
        await work();
      } catch (error) {
        errors.push(error);
      }
    };
    try {
      await attempt(() => use(context));
      await attempt(() => this.drain());
      await attempt(() => context.close());
      await attempt(() => this.drain());
    } finally {
      unwatchAPI();
      unwatchBrowser();
    }
    failures(errors);
  }
}
