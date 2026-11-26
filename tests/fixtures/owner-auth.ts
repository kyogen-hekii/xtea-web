import { randomBytes } from 'node:crypto';
import { Agent, request as httpRequest } from 'node:http';
import type { ProjectStore } from '@xtea/storage';
import { createApp, type AppType } from '../../apps/server/src/app';
import { ownerIdentity, setupOwner } from '../../apps/server/src/owner-credentials';

async function login(
  request: (url: string, init: RequestInit) => Promise<Response>,
  id: string,
  password: string,
  origin: string,
) {
  const response = await request(origin + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin },
    body: JSON.stringify({ id, password }),
  });
  if (!response.ok) throw new Error('Test owner login failed with status ' + response.status);
  const cookie = response.headers.get('set-cookie')?.split(';')[0];
  if (!cookie?.startsWith('xtea-auth='))
    throw new Error('Test owner login did not issue a cookie.');
  const { ownerLogoutLifetime } = (await response.json()) as { ownerLogoutLifetime?: string };
  return { cookie, headers: { cookie, origin }, ownerLogoutLifetime };
}

/** Unit-side helper: obtains a real cookie through the public login route. */
export function loginOwner(
  app: Pick<AppType, 'request'>,
  id: string,
  password: string,
  origin = 'http://localhost',
) {
  return login(async (url, init) => app.request(url, init), id, password, origin);
}

/** Send the actual lifetime from login, without weakening switched logout admission. */
export function logoutOwner(
  app: Pick<AppType, 'request'>,
  owner: Awaited<ReturnType<typeof loginOwner>>,
) {
  return app.request(owner.headers.origin + '/api/auth/logout', {
    method: 'POST',
    headers: {
      ...owner.headers,
      'content-type': 'application/json',
      ...(owner.ownerLogoutLifetime
        ? { 'x-xtea-owner-logout-lifetime': owner.ownerLogoutLifetime }
        : {}),
    },
    body: '{}',
  });
}

// Unit fixtures provision only their own isolated roots. Passwords exist only in
// this process; an unexpected owner is never replaced or silently recovered.
const credentials = new Map<string, Promise<{ id: string; password: string }>>();
async function testOwner(root: string) {
  let pending = credentials.get(root);
  if (!pending) {
    pending = (async () => {
      if (ownerIdentity(root)) throw Error('Unit fixture root already has an unknown owner.');
      const id = 'test-owner';
      const password = randomBytes(32).toString('base64url');
      await setupOwner(root, id, password);
      return { id, password };
    })();
    credentials.set(root, pending);
  }
  return pending;
}

/** Close the test's own pooled sockets before a listening server is stopped/restarted.
 * Unlike the global fetch pool, this client has an explicit per-server lifetime. */
export function testHttpClient() {
  const agent = new Agent({ keepAlive: true });
  const request = (url: string, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      if (init.body != null && typeof init.body !== 'string') {
        reject(Error('Test HTTP client accepts only string request bodies.'));
        return;
      }
      const outgoing = httpRequest(
        url,
        {
          method: init.method,
          headers: Object.fromEntries(new Headers(init.headers)),
          agent,
        },
        (incoming) => {
          const chunks: Buffer[] = [];
          incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
          incoming.on('error', reject);
          incoming.on('end', () => {
            const headers = new Headers();
            for (const [name, value] of Object.entries(incoming.headers))
              for (const part of Array.isArray(value) ? value : value === undefined ? [] : [value])
                headers.append(name, part);
            const bytes = Buffer.concat(chunks);
            resolve(
              new Response(bytes.length ? new Uint8Array(bytes).buffer : null, {
                status: incoming.statusCode,
                headers,
              }),
            );
          });
        },
      );
      outgoing.on('error', reject);
      outgoing.end(init.body ?? undefined);
    });
  return { request, close: () => agent.destroy() };
}

/** Real HTTP servers use the same isolated owner and public login, including after restart. */
export async function loginServerOwner(
  root: string,
  origin: string,
  request: (url: string, init: RequestInit) => Promise<Response> = fetch,
) {
  const { id, password } = await testOwner(root);
  return login(request, id, password, origin);
}

/** A real locally provisioned/login owner, with explicit anonymous/raw requests still possible.
 * This is test-only; it never alters the server or fabricates a principal. */
export function ownerApp(store: ProjectStore, origins = ['http://localhost']) {
  const app = createApp(store, origins);
  const origin = origins[0]!;
  const request = app.request.bind(app);
  let cookie: Promise<string> | undefined;
  const ownerCookie = () =>
    (cookie ??= (async () => {
      const identity = await testOwner(store.root);
      return (await loginOwner({ request }, identity.id, identity.password, origin)).cookie;
    })());
  app.request = async (input, init, env, executionCtx) => {
    const url = new URL(input instanceof Request ? input.url : String(input), 'http://localhost');
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    if (url.origin === origin) {
      const existing = headers.get('cookie');
      if (!/(?:^|;\s*)xtea-auth=/.test(existing ?? '')) {
        const auth = await ownerCookie();
        headers.set('cookie', existing ? existing + '; ' + auth : auth);
      }
      // Real browser requests carry same-origin Fetch Metadata or a custom
      // marker. Hono's in-process client has neither, so send the exact Origin.
      if (!headers.has('origin')) headers.set('origin', origin);
    }
    return request(input, { ...init, headers }, env, executionCtx);
  };
  return Object.assign(app, { rawRequest: request });
}
