import { createHash, randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ProjectStore, RuntimeUser } from '@xtea/storage';
import { newProjectPasswordSchema } from '@xtea/model';
import { createStrongCredential, verifyStrongCredential } from './owner-credentials';
import { ProjectUsers, type UserAuthSnapshot } from './project-users';

export type RuntimePrincipal = {
  role: 'runtime';
  id: string;
  project: string;
  sessionKey: string;
  revision: number;
};
type SessionIdentity = Pick<UserAuthSnapshot, 'user' | 'credentialTag' | 'store'>;
type RuntimeSession = {
  snapshot: SessionIdentity;
  project: string;
  created: number;
  lastSeen: number;
};
const idle = 30 * 60_000,
  absolute = 12 * 60 * 60_000;
const keyOf = (token: string) => createHash('sha256').update(token, 'ascii').digest('hex');
const tokenValid = (value: string) =>
  /^[A-Za-z0-9_-]{43}$/.test(value) &&
  Buffer.from(value, 'base64url').toString('base64url') === value;
function valid(user: UserAuthSnapshot['user'], now: number) {
  return (
    user.enabled &&
    Number.isFinite(now) &&
    now > Date.parse(user.validFrom) &&
    (user.validUntil === null || now < Date.parse(user.validUntil))
  );
}
function same(a: SessionIdentity | undefined, b: SessionIdentity | undefined) {
  return (
    !!a &&
    !!b &&
    isDeepStrictEqual(a.user, b.user) &&
    a.store === b.store &&
    a.credentialTag === b.credentialTag
  );
}

/** Runtime sessions cannot dispatch project data or execution until CP2C admission is implemented. */
export class RuntimeSessions {
  private readonly users: ProjectUsers;
  private readonly sessions = new Map<string, RuntimeSession>();
  private readonly revocations = new Set<Promise<void>>();
  private revocationFailed = false;
  private readonly dummySalt = randomBytes(16);
  private readonly dummyVerifier = randomBytes(32);
  private active = 0;
  private attempts: number[] = [];
  constructor(
    private readonly store: ProjectStore,
    private readonly now: () => number = Date.now,
  ) {
    this.users = new ProjectUsers(store.root);
  }
  /** Install the storage barrier synchronously, then drain every owned execution,
   * tab and aggregate frame. A failed cleanup blocks further admission. */
  private revoke(key: string) {
    if (!this.sessions.delete(key)) return;
    let work: Promise<void>;
    try {
      work = Promise.resolve(this.store.revokeAuthenticatedSession(key));
    } catch {
      this.revocationFailed = true;
      return;
    }
    this.revocations.add(work);
    void work.then(
      () => this.revocations.delete(work),
      () => {
        this.revocations.delete(work);
        this.revocationFailed = true;
      },
    );
  }
  async waitForRevocations() {
    while (this.revocations.size) await Promise.allSettled(this.revocations);
    if (this.revocationFailed) throw Error('Runtime session cleanup failed.');
  }
  private snapshot(project: string, id: string) {
    try {
      return this.users.authentication(project, id);
    } catch {
      return undefined;
    }
  }
  private async limited<T>(action: () => Promise<T>): Promise<T | undefined> {
    const now = this.now();
    this.attempts = this.attempts.filter((at) => at <= now && now - at < 60_000);
    if (this.active >= 2 || this.attempts.length >= 60) return undefined;
    this.attempts.push(now);
    this.active++;
    try {
      return await action();
    } finally {
      this.active--;
    }
  }
  async login(project: string, id: string, password: string): Promise<string | undefined> {
    return this.limited(async () => {
      const initial = this.snapshot(project, id);
      const matches = await verifyStrongCredential(
        password,
        initial?.salt ?? this.dummySalt,
        initial?.verifier ?? this.dummyVerifier,
      );
      if (!initial || !matches || !valid(initial.user, this.now())) return undefined;
      const current = this.snapshot(project, id);
      if (
        !same(initial, current) ||
        !current ||
        !valid(current.user, this.now()) ||
        !this.store.runtimeLoginAllowed(project, id)
      )
        return undefined;
      const now = this.now();
      for (const [key, session] of this.sessions)
        if (
          now < session.lastSeen ||
          now - session.lastSeen >= idle ||
          now - session.created >= absolute ||
          (session.project === project &&
            session.snapshot.user.id === id &&
            !same(session.snapshot, current))
        )
          this.revoke(key);
      await this.waitForRevocations();
      // Cleanup may have awaited an in-flight VM; a concurrent account change
      // must not turn an earlier scrypt result into a new session.
      const afterDrain = this.snapshot(project, id);
      if (
        !same(current, afterDrain) ||
        !afterDrain ||
        !valid(afterDrain.user, this.now()) ||
        !this.store.runtimeLoginAllowed(project, id)
      )
        return undefined;
      if (this.sessions.size >= 1000) return undefined;
      let token: string, key: string;
      do {
        token = randomBytes(32).toString('base64url');
        key = keyOf(token);
      } while (this.sessions.has(key));
      const issued = this.now();
      this.sessions.set(key, {
        snapshot: {
          user: afterDrain.user,
          credentialTag: afterDrain.credentialTag,
          store: afterDrain.store,
        },
        project,
        created: issued,
        lastSeen: issued,
      });
      return token;
    });
  }
  private resolveKey(
    key: string,
    touch: boolean,
  ): { principal: RuntimePrincipal; user: RuntimeUser; menuGrant: string } | undefined {
    if (!/^[0-9a-f]{64}$/.test(key)) return undefined;
    const session = this.sessions.get(key);
    if (!session) return undefined;
    const now = this.now();
    const current = this.snapshot(session.project, session.snapshot.user.id);
    if (
      now < session.lastSeen ||
      now - session.lastSeen >= idle ||
      now - session.created >= absolute ||
      !same(session.snapshot, current) ||
      !current ||
      !valid(current.user, now)
    ) {
      this.revoke(key);
      return undefined;
    }
    if (touch) session.lastSeen = now;
    return {
      principal: {
        role: 'runtime',
        id: current.user.id,
        project: session.project,
        sessionKey: key,
        revision: current.user.revision,
      },
      user: {
        ID: current.user.id,
        Name: current.user.name,
        EmployeeNo: current.user.employeeNumber,
        EmailAddress: current.user.email,
      },
      menuGrant: current.user.menuGrant,
    };
  }
  resolve(token: string | undefined, touch = true): RuntimePrincipal | undefined {
    if (!token || !tokenValid(token)) return undefined;
    return this.resolveKey(keyOf(token), touch)?.principal;
  }
  /** Host-only identity lookup: never accepts a runtime cookie, tab, header or user ID. */
  identityBySessionKey(
    key: string,
  ): { project: string; user: RuntimeUser; menuGrant: string } | undefined {
    const resolved = this.resolveKey(key, false);
    return (
      resolved && {
        project: resolved.principal.project,
        user: resolved.user,
        menuGrant: resolved.menuGrant,
      }
    );
  }
  /** Revalidate the server-held session and account revision; grants never come
   * from request parameters, cookies other than the opaque session, or tabs. */
  authorizationBySessionKey(
    key: string,
  ): { principal: RuntimePrincipal; menuGrant: string } | undefined {
    const resolved = this.resolveKey(key, false);
    return resolved && { principal: resolved.principal, menuGrant: resolved.menuGrant };
  }
  logout(token: string | undefined) {
    if (token && tokenValid(token)) this.revoke(keyOf(token));
  }
  async changePassword(
    token: string | undefined,
    currentPassword: string,
    password: string,
  ): Promise<boolean> {
    if (!newProjectPasswordSchema.safeParse(password).success) return false;
    return (
      (await this.limited(async () => {
        const principal = this.resolve(token, false);
        if (!principal) return false;
        const initial = this.snapshot(principal.project, principal.id);
        if (
          !initial ||
          !(await verifyStrongCredential(currentPassword, initial.salt, initial.verifier))
        )
          return false;
        const credential = await createStrongCredential(password);
        const current = this.resolve(token, false);
        const latest = this.snapshot(principal.project, principal.id);
        if (!current || current.sessionKey !== principal.sessionKey || !same(initial, latest))
          return false;
        try {
          this.users.reset(principal.project, principal.id, principal.revision, credential);
        } catch {
          return false;
        }
        for (const [key, session] of this.sessions)
          if (session.project === principal.project && session.snapshot.user.id === principal.id)
            this.revoke(key);
        await this.waitForRevocations();
        return true;
      })) ?? false
    );
  }
}
