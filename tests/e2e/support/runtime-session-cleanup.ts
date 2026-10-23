import type { APIRequestContext, APIResponse, BrowserContext, Request } from '@playwright/test';
import { randomUUID } from 'node:crypto';

type Owner = {
  origin: string;
  project: string;
  cookie: string;
  tab?: string;
  runs: Map<string, string>;
  unresolved: Set<symbol>;
};
const header = (headers: Record<string, string>, name: string) =>
  Object.entries(headers).find(([key]) => key.toLowerCase() === name)?.[1];
const runtimeCookie = (text: string | undefined) =>
  /(?:^|[;,]\s*)xtea-runtime=([\da-f-]{36})(?:;|$)/i.exec(text ?? '')?.[1];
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
  private async acquire(
    url: string,
    headers: Record<string, string>,
    setCookie?: string,
    fallbackCookie?: () => Promise<string | undefined>,
  ) {
    const scope = this.runtimeURL(url);
    if (!scope) return;
    const cookie =
      runtimeCookie(setCookie) ??
      runtimeCookie(header(headers, 'cookie')) ??
      (await fallbackCookie?.());
    if (!cookie) throw Error('Runtime test request has no owning xtea-runtime cookie: ' + url);
    const tab = header(headers, 'x-xtea-tab');
    const key = JSON.stringify([scope.origin, scope.project, cookie, tab]);
    let owner = this.owners.get(key);
    if (!owner) {
      owner = { ...scope, cookie, tab, runs: new Map(), unresolved: new Set() };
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
      const headers = new Headers({ 'X-Xtea-Tab': this.defaultTab });
      for (const [key, value] of Object.entries(typeof input === 'string' ? {} : input.headers()))
        headers.set(key, value);
      for (const [key, value] of Object.entries(options?.headers ?? {})) headers.set(key, value);
      const cookie = async () =>
        (await api.storageState()).cookies.find((cookie) => cookie.name === 'xtea-runtime')?.value;
      let response: APIResponse;
      try {
        response = await original.call(api, input, options);
      } catch (error) {
        if (this.runtimeURL(url)) {
          const owner = await this.acquire(url, Object.fromEntries(headers), undefined, cookie);
          owner!.unresolved.add(Symbol('failed API request'));
        }
        throw error;
      }
      if (runtimeCookie(response.headers()['set-cookie'])) this.cookieInvalidators.get(api)?.();
      if (this.runtimeURL(response.url())) {
        // runtimeState may publish a session BEFORE /start returns 409/422.
        const owner = (await this.acquire(
          response.url(),
          Object.fromEntries(headers),
          response.headers()['set-cookie'],
          cookie,
        ))!;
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
    const initialCookies = (await context.cookies()).filter(
      (cookie) => cookie.name === 'xtea-runtime',
    );
    let cookie = (await context.cookies(this.origin)).find(
      (cookie) => cookie.name === 'xtea-runtime',
    )?.value;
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
      if (!this.runtimeURL(request.url())) return;
      const snapshot = request.headers();
      const explicitCookie = runtimeCookie(header(snapshot, 'cookie'));
      const dispatchedCookie = explicitCookie ?? (stableCookie ? cookie : undefined);
      const work = this.track(
        (async () => {
          let headers: Record<string, string>;
          let completeHeaders = true;
          try {
            headers = await request.allHeaders();
          } catch (error) {
            if (!closedTarget(error) || !dispatchedCookie || (!explicitCookie && !stableCookie))
              throw error;
            headers = { ...snapshot, cookie: 'xtea-runtime=' + dispatchedCookie };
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
      this.track(
        (async () => {
          const { owner, token, completeHeaders } = await acquisition;
          try {
            // Content-Type is non-sensitive and already in the response snapshot;
            // another asynchronous allHeaders call only adds a target-close race.
            if (response.ok() && response.headers()['content-type']?.includes('application/json'))
              this.remember(owner, await response.json());
            if (completeHeaders) owner.unresolved.delete(token);
          } catch (error) {
            // An exact owner was acquired. Keep its token so finish MUST recover
            // the retained run; only successful server recovery/cancel/end passes.
            if (!closedTarget(error)) throw error;
          }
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
        Cookie: 'xtea-runtime=' + owner.cookie,
        ...(owner.tab ? { 'X-Xtea-Tab': owner.tab } : {}),
      },
      data: {},
    });
    const check = async (response: APIResponse, action: string) => {
      if (!response.ok() && response.status() !== 404)
        throw Error(
          'Runtime test ' +
            action +
            ' failed: ' +
            response.status() +
            ' ' +
            (await response.text()),
        );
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
            await check(response, 'retained execution recovery');
            if (response.ok()) this.remember(owner, await response.json());
          });
      for (const owner of owners) await cancel(owner);
      // Continue releasing other owners even if one observer/cancel/end failed;
      // report EVERY error, including 409, rather than masking or retrying it.
      for (const owner of owners)
        await attempt(async () => {
          await check(
            await api.delete(
              owner.origin + '/api/projects/' + owner.project + '/execute/session',
              options(owner),
            ),
            'session cleanup',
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
