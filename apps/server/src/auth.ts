import { createHash, randomBytes } from 'node:crypto';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { setCookie } from 'hono/cookie';
import { z } from 'zod';
import { projectLoginSchema, userPasswordChangeSchema } from '@xtea/model';
import { RuntimeHostError, RuntimeSessions, type RuntimePrincipal } from './runtime-auth';
import { classifyRuntimeProjectRoute } from './runtime-route-policy';
import {
  OwnerIdentityCache,
  sameOwnerRevision,
  verifyOwnerForSession,
  type OwnerRevision,
} from './owner-credentials';

export const AUTH_COOKIE = 'xtea-auth';
const absoluteLifetime = 12 * 60 * 60 * 1000;
const idleLifetime = 30 * 60 * 1000;
const attemptWindow = 60 * 1000;
const loginSchema = z.object({ id: z.string().max(256), password: z.string().max(1024) }).strict();
const message = 'IDまたはパスワードを確認してください。';
const developmentOwnerId = 'dev-owner';

type Session = OwnerRevision & { created: number; lastSeen: number };
type OwnerPrincipal = {
  role: 'owner';
  id: string;
  generation: number;
  /** Server-side ownership key; never returned to a browser. */
  sessionKey: string;
};
export type AuthPrincipal = OwnerPrincipal | RuntimePrincipal;
export type AuthEnvironment = {
  Variables: {
    principal: AuthPrincipal;
    admissionComplete: boolean;
    logoutBlocked?: () => boolean;
  };
};

class AuthLimitError extends Error {}
const digest = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex');
// Non-credential label; never expose the server's ownership key to the browser.
const ownerLogoutLifetime = (principal: OwnerPrincipal) =>
  digest('owner-logout:' + principal.sessionKey);

/** Accept one canonical opaque token only; duplicate auth cookies are ambiguous. */
export function authCookie(header: string | undefined): string | undefined {
  const values = (header ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(AUTH_COOKIE + '='))
    .map((part) => part.slice(AUTH_COOKIE.length + 1));
  if (values.length !== 1 || !/^[A-Za-z0-9_-]{43}$/.test(values[0]!)) return undefined;
  const token = values[0]!;
  return Buffer.from(token, 'base64url').toString('base64url') === token ? token : undefined;
}

/** In-memory sessions intentionally do not survive a server restart. */
export class OwnerSessions {
  private readonly sessions = new Map<string, Session>();
  private attempts: number[] = [];
  private active = 0;
  private readonly revocations = new Map<string, Promise<void>>();
  private revocationFailed = false;
  private readonly identity: OwnerIdentityCache;
  private readonly devOwner?: OwnerPrincipal;
  constructor(
    readonly root: string,
    private readonly options: {
      now?: () => number;
      maxConcurrent?: number;
      maxAttempts?: number;
      maxSessions?: number;
      onRevoke?: (sessionKey: string) => void | Promise<void>;
      identityCache?: OwnerIdentityCache;
      devSkipLogin?: boolean;
      isolateRevocationDrains?: boolean;
    } = {},
  ) {
    if (options.identityCache && options.identityCache.root !== root)
      throw Error('Owner identity cache root mismatch.');
    this.identity = options.identityCache ?? new OwnerIdentityCache(root);
    if (options.devSkipLogin)
      this.devOwner = {
        role: 'owner',
        id: developmentOwnerId,
        generation: 1,
        sessionKey: randomBytes(32).toString('hex'),
      };
  }
  get devSkipLogin() {
    return this.devOwner !== undefined;
  }
  private now() {
    return (this.options.now ?? Date.now)();
  }
  private revoke(key: string) {
    if (!this.sessions.delete(key) || !this.options.onRevoke) return;
    let work: Promise<void>;
    try {
      // The callback installs its admission barrier synchronously before it drains work.
      work = Promise.resolve(this.options.onRevoke(key));
    } catch {
      this.revocationFailed = true;
      return;
    }
    this.revocations.set(key, work);
    void work.then(
      () => this.revocations.delete(key),
      () => {
        this.revocations.delete(key);
        this.revocationFailed = true;
      },
    );
  }
  /** New logins wait for the sweep; existing workspace requests only wait for their own cleanup. */
  async waitForRevocations() {
    while (this.revocations.size) await Promise.allSettled(this.revocations.values());
    if (this.revocationFailed) throw Error('Owner session cleanup failed.');
  }
  async waitForRequestRevocations(key?: string) {
    if (!this.options.isolateRevocationDrains) return this.waitForRevocations();
    const work = key && this.revocations.get(key);
    if (work) await Promise.allSettled([work]);
    if (this.revocationFailed) throw Error('Owner session cleanup failed.');
  }
  private expired(session: Session, now: number) {
    return (
      now < session.lastSeen ||
      now - session.lastSeen >= idleLifetime ||
      now - session.created >= absoluteLifetime
    );
  }
  async login(id: string, password: string): Promise<string | undefined> {
    if (this.devOwner) return undefined; // Never read credentials in development mode.
    const now = this.now();
    this.attempts = this.attempts.filter((time) => time <= now && now - time < attemptWindow);
    if (
      this.active >= (this.options.maxConcurrent ?? 2) ||
      this.attempts.length >= (this.options.maxAttempts ?? 60)
    )
      throw new AuthLimitError();
    this.attempts.push(now);
    this.active++;
    let verified: Awaited<ReturnType<typeof verifyOwnerForSession>>;
    try {
      verified = await verifyOwnerForSession(this.root, id, password);
    } finally {
      this.active--;
    }
    if (!verified) return undefined;
    // Recovery can race the scrypt operation. Each later request also rechecks
    // the generation, so a just-recovered credential cannot keep a session alive.
    const current = this.identity.current();
    if (!sameOwnerRevision(current, verified)) return undefined;
    const nowAfterVerify = this.now();
    for (const [key, session] of this.sessions)
      if (this.expired(session, nowAfterVerify) || !sameOwnerRevision(session, current))
        this.revoke(key);
    await this.waitForRevocations();
    const afterDrain = this.identity.current();
    if (!sameOwnerRevision(afterDrain, verified)) return undefined;
    const issued = this.now();
    if (this.sessions.size >= (this.options.maxSessions ?? 1000)) throw new AuthLimitError();
    let token: string, key: string;
    do {
      token = randomBytes(32).toString('base64url');
      key = digest(token);
    } while (this.sessions.has(key));
    this.sessions.set(key, { ...verified, created: issued, lastSeen: issued });
    return token;
  }
  private currentSession(key: string, session: Session, touch: boolean): boolean {
    const now = this.now();
    if (this.expired(session, now)) {
      this.revoke(key);
      return false;
    }
    try {
      if (!sameOwnerRevision(this.identity.current(), session)) {
        this.revoke(key);
        return false;
      }
    } catch {
      // Corrupt/unavailable credential data never authenticates an old session.
      this.revoke(key);
      return false;
    }
    if (touch) session.lastSeen = now;
    return true;
  }
  resolve(token: string | undefined, touch = true): OwnerPrincipal | undefined {
    if (this.devOwner) return { ...this.devOwner };
    if (!token || authCookie(AUTH_COOKIE + '=' + token) !== token) return undefined;
    return this.resolveSessionKey(digest(token), touch);
  }
  /** Host-only lookup of an already hashed authentication token. */
  resolveSessionKey(key: string, touch = false): OwnerPrincipal | undefined {
    if (this.devOwner) return key === this.devOwner.sessionKey ? { ...this.devOwner } : undefined;
    if (!/^[0-9a-f]{64}$/.test(key)) return undefined;
    const session = this.sessions.get(key);
    if (!session || !this.currentSession(key, session, touch)) return undefined;
    return { role: 'owner', id: session.id, generation: session.generation, sessionKey: key };
  }
  /** Revalidate an already resolved principal after an asynchronous request body.
   * This never reparses the cookie or extends the idle deadline. */
  isCurrent(principal: AuthPrincipal | undefined): boolean {
    if (!principal || principal.role !== 'owner') return false;
    if (this.devOwner)
      return (
        principal.id === this.devOwner.id &&
        principal.generation === this.devOwner.generation &&
        principal.sessionKey === this.devOwner.sessionKey
      );
    const session = this.sessions.get(principal.sessionKey);
    return !!(
      session &&
      session.id === principal.id &&
      session.generation === principal.generation &&
      this.currentSession(principal.sessionKey, session, false)
    );
  }
  logout(token: string | undefined) {
    if (token && authCookie(AUTH_COOKIE + '=' + token) === token) this.revoke(digest(token));
  }
}

function allowedOrigin(
  url: string,
  origin: string | undefined,
  fetchSite: string | undefined,
  allowed: string[],
) {
  if (
    !origin ||
    !allowed.includes(origin) ||
    (fetchSite !== undefined && !['same-origin', 'none'].includes(fetchSite))
  )
    return false;
  try {
    return new URL(url).origin === origin;
  } catch {
    return false;
  }
}
function isMutation(method: string) {
  return !['GET', 'HEAD', 'OPTIONS'].includes(method);
}

/** Reads may initialize sessions, run LoginScript or migrate storage. Browser
 * Fetch Metadata or a non-simple request header proves the caller is same-origin;
 * cross-origin browsers cannot set the latter without a permitted CORS preflight. */
function allowedRead(
  url: string,
  origin: string | undefined,
  fetchSite: string | undefined,
  marker: string | undefined,
  allowed: string[],
) {
  if (fetchSite !== undefined && !['same-origin', 'none'].includes(fetchSite)) return false;
  try {
    if (!allowed.includes(new URL(url).origin)) return false;
  } catch {
    return false;
  }
  if (origin) return allowedOrigin(url, origin, fetchSite, allowed);
  return fetchSite === 'same-origin' || marker === '1';
}
const runPath = /^\/api\/projects\/[^/]+\/execute\/runs(?:\/|$)/;
export const unauthenticatedStatus = (path: string) => (runPath.test(path) ? 404 : 401);

/** Recheck a staged mutation after its request body has been parsed. */
export function requireCurrentOwner(c: Context<AuthEnvironment>, sessions: OwnerSessions) {
  const principal = c.get('principal');
  if (!sessions.isCurrent(principal)) throw new HTTPException(401);
  if (c.get('logoutBlocked')?.())
    throw new HTTPException(409, { message: 'ログアウトのため実行を停止しました。' });
  return principal.sessionKey;
}

/** An admitted request body can finish after logout or a grant/disable edit.
 * Recheck the exact trusted principal after draining that identity's barrier. */
export async function currentPrincipalAfterBody(
  sessions: OwnerSessions,
  runtime: RuntimeSessions | undefined,
  principal: AuthPrincipal,
) {
  await sessions.waitForRequestRevocations(principal.sessionKey);
  if (principal.role === 'owner') {
    if (sessions.isCurrent(principal)) return true;
    await sessions.waitForRequestRevocations(principal.sessionKey);
    return false;
  }
  if (!runtime) return false;
  await runtime.waitForRequestRevocations(principal.sessionKey);
  const current = runtime.authorizationBySessionKey(principal.sessionKey)?.principal;
  if (
    current?.sessionKey === principal.sessionKey &&
    current.id === principal.id &&
    current.project === principal.project &&
    current.revision === principal.revision
  )
    return true;
  await runtime.waitForRequestRevocations(principal.sessionKey);
  return false;
}

/** Default-deny admission for every API route; the public exceptions are explicit. */
export function admission(
  sessions: OwnerSessions,
  origins: string[],
  runtime?: RuntimeSessions,
  privateRecordPatch = false,
  privateCheckpointRetry = false,
): MiddlewareHandler<AuthEnvironment> {
  return async (c, next) => {
    const path = c.req.path,
      method = c.req.method;
    if (method === 'GET' && path === '/api/health') return next();
    const publicLogin =
      method === 'POST' && (path === '/api/auth/login' || path === '/api/auth/runtime/login');
    const publicRoute = (method === 'GET' && path === '/api/auth/session') || publicLogin;
    const token = authCookie(c.req.header('cookie'));
    const requestOrigin = c.req.header('origin');
    const fetchSite = c.req.header('sec-fetch-site');
    const originAllowed = isMutation(method)
      ? allowedOrigin(c.req.url, requestOrigin, fetchSite, origins)
      : allowedRead(c.req.url, requestOrigin, fetchSite, c.req.header('x-xtea-request'), origins);
    try {
      // Drain earlier revocations before resolving; do not admit a principal
      // resolved before an asynchronous cleanup or recovery completed.
      const key = token && digest(token);
      await sessions.waitForRequestRevocations(key);
      // A login issues its own token and does not need the previous cookie.
      let principal =
        publicLogin && !sessions.devSkipLogin
          ? undefined
          : (sessions.resolve(token, originAllowed) ?? runtime?.resolve(token, originAllowed));
      if (!principal && !publicLogin) await sessions.waitForRequestRevocations(key);
      // A failed runtime cleanup must never admit another runtime user, but it
      // must not lock the owner out of recovery or unrelated owner operations.
      if (
        principal?.role === 'runtime' ||
        (!principal && !!token && !publicLogin) ||
        (method === 'POST' && path === '/api/auth/runtime/login')
      ) {
        if (key && !publicLogin) await runtime?.waitForRequestRevocations(key);
        else await runtime?.waitForRevocations();
        if (principal?.role === 'runtime') {
          const current = runtime?.authorizationBySessionKey(principal.sessionKey)?.principal;
          if (
            !current ||
            current.id !== principal.id ||
            current.project !== principal.project ||
            current.revision !== principal.revision ||
            current.sessionKey !== principal.sessionKey
          ) {
            await runtime?.waitForRequestRevocations(principal.sessionKey);
            principal = undefined;
          }
        }
      }
      if (!publicRoute && !principal)
        return c.json({ error: '認証が必要です。' }, runPath.test(path) ? 404 : 401);
      if (!originAllowed)
        return c.json({ error: '別のサイトからのアクセスは許可されていません。' }, 403);
      // Runtime principals reach only their own account and the exact scoped
      // project execution routes. The downstream allowlist, lifetime, grant,
      // retained-owner and response guards remain independent requirements.
      if (
        principal?.role === 'runtime' &&
        !(
          (method === 'GET' && path === '/api/auth/session') ||
          (method === 'POST' && (path === '/api/auth/logout' || path === '/api/auth/password')) ||
          classifyRuntimeProjectRoute(
            method,
            new URL(c.req.url).pathname,
            principal.project,
            privateRecordPatch,
            privateCheckpointRetry,
          )
        )
      )
        return c.json({ error: 'この操作は許可されていません。' }, runPath.test(path) ? 404 : 403);
      if (principal) c.set('principal', principal);
      c.set('admissionComplete', true);
    } catch {
      return c.json(
        { error: '認証セッションを終了できません。サーバーの状態を確認してください。' },
        503,
      );
    }
    await next();
  };
}

/** Owner setup and recovery remain local CLI operations, never HTTP routes. */
export function ownerAuthRoutes(
  sessions: OwnerSessions,
  origins: string[],
  runtime?: RuntimeSessions,
  workspace?: Pick<
    import('@xtea/storage').ProjectStore,
    'settleAuthenticatedLogout' | 'workspaceLogoutStatus' | 'releaseAuthenticatedLogout'
  >,
) {
  const routes = new Hono<AuthEnvironment>();
  const developmentStatus = () => ({
    authenticated: true as const,
    user: { id: developmentOwnerId, role: 'owner' as const },
    protection: 'development' as const,
    devSkipLogin: true as const,
  });
  const limit = bodyLimit({
    maxSize: 4096,
    onError: (c) => c.json({ error: '入力が大きすぎます。' }, 413),
  });
  routes.use('/api/auth/*', async (c, next) => {
    const endpoint =
      (c.req.method === 'GET' && c.req.path === '/api/auth/session') ||
      (c.req.method === 'POST' &&
        (c.req.path === '/api/auth/login' ||
          c.req.path === '/api/auth/runtime/login' ||
          c.req.path === '/api/auth/logout' ||
          c.req.path === '/api/auth/password'));
    if (!endpoint) return next();
    c.header('Cache-Control', 'no-store');
    if (
      isMutation(c.req.method) &&
      !allowedOrigin(c.req.url, c.req.header('origin'), c.req.header('sec-fetch-site'), origins)
    )
      return c.json({ error: '別のサイトからのアクセスは許可されていません。' }, 403);
    if (
      isMutation(c.req.method) &&
      c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json'
    )
      return c.json({ error: 'JSON形式で送信してください。' }, 415);
    await next();
  });
  return routes
    .post('/api/auth/login', limit, async (c) => {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: message }, 400);
      }
      if (sessions.devSkipLogin) return c.json(developmentStatus());
      const input = loginSchema.safeParse(body);
      if (!input.success) return c.json({ error: message }, 401);
      try {
        const token = await sessions.login(input.data.id, input.data.password);
        if (!token) return c.json({ error: message }, 401);
        const principal = sessions.resolve(token);
        if (!principal) return c.json({ error: message }, 401);
        setCookie(c, AUTH_COOKIE, token, {
          httpOnly: true,
          sameSite: 'Strict',
          secure: new URL(c.req.url).protocol === 'https:',
          path: '/',
          maxAge: absoluteLifetime / 1000,
        });
        return c.json({
          authenticated: true as const,
          user: { id: principal.id, role: principal.role },
          protection: 'enforced' as const,
          ...(workspace && principal.role === 'owner'
            ? {
                workspaceLogout: true as const,
                ownerLogoutLifetime: ownerLogoutLifetime(principal),
              }
            : {}),
        });
      } catch (error) {
        return c.json(
          { error: '認証を完了できません。' },
          error instanceof AuthLimitError ? 429 : 503,
        );
      }
    })
    .post('/api/auth/runtime/login', limit, async (c) => {
      if (sessions.devSkipLogin || !runtime) return c.json({ error: message }, 401);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: message }, 400);
      }
      const input = projectLoginSchema.safeParse(body);
      if (!input.success) return c.json({ error: message }, 401);
      let token: string | undefined;
      try {
        token = await runtime.login(input.data.project, input.data.id, input.data.password);
      } catch (error) {
        if (error instanceof RuntimeHostError) return c.json({ error: error.message }, 503);
        throw error;
      }
      if (!token) return c.json({ error: message }, 401);
      const principal = runtime.resolve(token);
      const lifetime = principal && runtime.sessionLifetime(principal);
      if (!principal || !lifetime) return c.json({ error: message }, 401);
      setCookie(c, AUTH_COOKIE, token, {
        httpOnly: true,
        sameSite: 'Strict',
        secure: new URL(c.req.url).protocol === 'https:',
        path: '/',
        maxAge: absoluteLifetime / 1000,
      });
      return c.json({
        authenticated: true as const,
        user: { id: principal.id, role: principal.role, project: principal.project },
        runtimeLifetime: lifetime,
        protection: 'enforced' as const,
        ...(workspace ? { workspaceLogout: true as const } : {}),
      });
    })
    .get('/api/auth/session', async (c) => {
      const admitted = c.get('admissionComplete');
      const principal = admitted
        ? c.get('principal')
        : sessions.resolve(authCookie(c.req.header('cookie')));
      if (!admitted) {
        try {
          await sessions.waitForRevocations();
        } catch {
          return c.json({ error: '認証セッションを終了できません。' }, 503);
        }
      }
      if (principal && sessions.devSkipLogin) return c.json(developmentStatus());
      const logout = principal && workspace?.workspaceLogoutStatus(principal.sessionKey);
      if (principal?.role === 'runtime') {
        const lifetime = runtime?.sessionLifetime(principal);
        if (!lifetime)
          return c.json({ authenticated: false as const, protection: 'enforced' as const });
        return c.json({
          authenticated: true as const,
          user: { id: principal.id, role: principal.role, project: principal.project },
          runtimeLifetime: lifetime,
          protection: 'enforced' as const,
          ...(workspace ? { workspaceLogout: true as const } : {}),
          ...(logout ? { logout } : {}),
        });
      }
      return c.json(
        principal
          ? {
              authenticated: true as const,
              user: { id: principal.id, role: principal.role },
              protection: 'enforced' as const,
              ...(workspace && principal.role === 'owner'
                ? {
                    workspaceLogout: true as const,
                    ownerLogoutLifetime: ownerLogoutLifetime(principal),
                  }
                : {}),
              ...(logout ? { logout } : {}),
            }
          : { authenticated: false as const, protection: 'enforced' as const },
      );
    })
    .post('/api/auth/password', limit, async (c) => {
      const principal = c.get('principal');
      if (!runtime || principal?.role !== 'runtime') return c.json({ error: message }, 403);
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ error: message }, 400);
      }
      const input = userPasswordChangeSchema.safeParse(body);
      if (!input.success)
        return c.json({ error: '入力を確認してください。新しいパスワードは5文字以上です。' }, 422);
      const changed = await runtime.changePassword(
        authCookie(c.req.header('cookie')),
        input.data.currentPassword,
        input.data.password,
        () => {
          if (c.get('logoutBlocked')?.())
            throw new HTTPException(409, { message: 'ログアウトのため実行を停止しました。' });
        },
      );
      if (!changed) return c.json({ error: message }, 422);
      setCookie(c, AUTH_COOKIE, '', {
        httpOnly: true,
        sameSite: 'Strict',
        secure: new URL(c.req.url).protocol === 'https:',
        path: '/',
        maxAge: 0,
      });
      return c.json({ authenticated: false as const, protection: 'enforced' as const });
    })
    .post('/api/auth/logout', limit, async (c) => {
      if (sessions.devSkipLogin) return c.json(developmentStatus());
      const token = authCookie(c.req.header('cookie'));
      const principal = c.get('principal');
      let settlement;
      if (workspace) {
        const input = z
          .union([
            z.object({ retryId: z.uuid().optional() }).strict(),
            z.object({ releaseBusy: z.literal(true) }).strict(),
          ])
          .safeParse(await c.req.json().catch(() => null));
        if (!input.success) return c.json({ error: 'ログアウト要求が不正です。' }, 400);
        if (!principal || !(await currentPrincipalAfterBody(sessions, runtime, principal)))
          return c.json({ error: '認証が必要です。' }, 401);
        const project = principal.role === 'runtime' ? principal.project : undefined;
        if (
          principal.role === 'runtime' &&
          (!runtime?.sessionLifetime(principal) ||
            c.req.header('x-xtea-runtime-lifetime') !== runtime.sessionLifetime(principal))
        )
          return c.json({ error: '認証セッションが変更されました。' }, 401);
        if (
          principal.role === 'owner' &&
          c.req.header('x-xtea-owner-logout-lifetime') !== ownerLogoutLifetime(principal)
        )
          return c.json({ error: '認証セッションが変更されました。' }, 401);
        if ('releaseBusy' in input.data) {
          const logout = workspace.workspaceLogoutStatus(principal.sessionKey);
          if (!logout || !logout.sessions.some(({ status }) => status === 'busy'))
            return c.json({ error: '解除できる実行がありません。' }, 409);
          const released = await workspace.releaseAuthenticatedLogout(
            principal.sessionKey,
            project,
          );
          return c.json({ authenticated: true as const, logout, released }, 409);
        }
        if (input.data.retryId && !workspace.workspaceLogoutStatus(principal.sessionKey))
          return c.json({ error: 'ログアウトを開始してください。' }, 409);
        settlement = await workspace.settleAuthenticatedLogout(
          principal.sessionKey,
          project,
          input.data.retryId,
        );
        // A forced revocation can win while a timer drain or a trusted retry
        // decision is in flight. Do not deliver a live settlement to that login.
        try {
          if (!(await currentPrincipalAfterBody(sessions, runtime, principal)))
            return c.json({ error: '認証が必要です。' }, 401);
        } catch {
          return c.json({ error: '認証セッションを終了できません。' }, 503);
        }
        if (!settlement.complete)
          return c.json({ authenticated: true as const, logout: settlement }, 409);
      }
      let clearRecord: ReturnType<RuntimeSessions['detachedRecoveryRecord']>;
      let registryReadable = true;
      try {
        if (principal?.role === 'runtime' && runtime) {
          const record = runtime.detachedRecoveryRecord(principal);
          if (record?.intent.lifetime === runtime.sessionLifetime(principal)) clearRecord = record;
        }
      } catch {
        // Revoke the session, but do not tell the client that recovery was
        // confirmed while the durable registry cannot be inspected.
        registryReadable = false;
      }
      runtime?.logout(token);
      sessions.logout(token);
      setCookie(c, AUTH_COOKIE, '', {
        httpOnly: true,
        sameSite: 'Strict',
        secure: new URL(c.req.url).protocol === 'https:',
        path: '/',
        maxAge: 0,
      });
      try {
        await sessions.waitForRequestRevocations(principal?.sessionKey);
        if (principal?.role === 'runtime')
          await runtime?.waitForRequestRevocations(principal.sessionKey);
      } catch {
        return c.json({ error: '認証セッションを終了できません。' }, 503);
      }
      if (!registryReadable)
        return c.json(
          { error: '復旧データを確認できません。管理者がサーバーを再起動してください。' },
          503,
        );
      try {
        if (clearRecord && principal?.role === 'runtime')
          runtime?.clearDetachedRecovery(principal, clearRecord.intent);
      } catch {
        return c.json({ error: '認証セッションを終了できません。' }, 503);
      }
      return c.json({
        authenticated: false as const,
        protection: 'enforced' as const,
        ...(settlement ? { logout: settlement } : {}),
      });
    });
}
