import type { ExecutionState } from '@xtea/model';
import { notifyHostFeedback } from './host-feedback-events';
import {
  currentAuthenticationRevision,
  holdActivity,
  notifyAuthenticationRequired,
  sameOriginReadInit,
  trackResponse,
} from './activity';

export type RuntimeIdentity = { id: string; project: string };
type RuntimeLifetime = {
  value: string;
  identity?: RuntimeIdentity;
  controller: AbortController;
};
let runtimeLifetime: RuntimeLifetime | undefined;

export function validRuntimeLifetime(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/.test(value);
}

/** A public freshness label, not a credential. Changing authentication aborts
 * old in-flight runtime requests; owner requests have no installed label. */
export function setRuntimeLifetime(value?: string, identity?: RuntimeIdentity) {
  if (value !== undefined && !validRuntimeLifetime(value)) {
    runtimeLifetime?.controller.abort();
    runtimeLifetime = undefined;
    throw Error('認証セッションを確認できません。');
  }
  if (
    runtimeLifetime?.value === value &&
    runtimeLifetime?.identity?.id === identity?.id &&
    runtimeLifetime?.identity?.project === identity?.project
  )
    return;
  runtimeLifetime?.controller.abort();
  runtimeLifetime =
    value === undefined ? undefined : { value, identity, controller: new AbortController() };
}

/** Never creates or authenticates a lifetime; used only to bind local cleanup
 * to the already installed runtime session. */
export function runtimeLifetimeSignal(value: string): AbortSignal {
  return runtimeLifetime?.value === value ? runtimeLifetime.controller.signal : AbortSignal.abort();
}

type Retirement = {
  dispose: (signal: AbortSignal) => Promise<void>;
  pending: Promise<void>;
  failed: boolean;
  controller?: AbortController;
  canEndSession?: () => boolean;
};

/** Runtime-only predecessor barrier. Register in effect cleanup synchronously;
 * a deferred first attempt allows React StrictMode's immediate effect replay.
 * A failed or timed-out disposal is retried only on a later explicit start. */
export class RuntimeRetirementBarrier {
  private readonly lifetime = new AbortController();
  private readonly entries = new Set<Retirement>();
  private readonly unresolvedStarts = new Set<object>();
  private readonly detached = new Map<string, { owner: object; release: () => void }>();
  private epoch = 0;
  constructor(private readonly timeoutMs = 10_000) {}

  get sessionGeneration() {
    return this.epoch;
  }

  /** An unknown dispatched start cannot be made safe by ending a session:
   * its request may still arrive after the end operation. */
  markStartUncertain(owner: object, generation = this.epoch) {
    if (!this.lifetime.signal.aborted && generation === this.epoch)
      this.unresolvedStarts.add(owner);
  }

  /** One blocker per exact stored attempt, surviving runner remounts. */
  holdDetached(key: string, raw: string) {
    this.ensureActive();
    const token = JSON.stringify([key, raw]);
    if (this.detached.has(token)) return;
    const owner = {};
    this.markStartUncertain(owner);
    const release = this.retire(
      async () => {
        throw Error('前のセッションを確認して終了してください。');
      },
      { generation: this.epoch, canEndSession: () => false },
    );
    if (!release) throw Error('前の子処理を安全に確認できません。');
    this.detached.set(token, { owner, release });
  }

  /** Called only after the matching authenticated server response and marker CAS. */
  resolveDetached(key: string, raw: string) {
    this.ensureActive();
    const token = JSON.stringify([key, raw]);
    const entry = this.detached.get(token);
    if (!entry) throw Error('前の子処理の状態が変更されました。');
    entry.release();
    this.unresolvedStarts.delete(entry.owner);
    this.detached.delete(token);
  }

  ensureActive() {
    if (this.lifetime.signal.aborted) throw Error('認証セッションが終了しました。');
  }

  retire(
    dispose: Retirement['dispose'],
    options: { generation?: number; canEndSession?: () => boolean } = {},
  ) {
    this.ensureActive();
    // A cleanup from the ended session must not poison its successor.
    if (options.generation !== undefined && options.generation !== this.epoch) return;
    const entry: Retirement = {
      dispose,
      pending: Promise.resolve(),
      failed: false,
      canEndSession: options.canEndSession,
    };
    this.entries.add(entry);
    this.attempt(entry);
    return () => {
      entry.controller?.abort();
      this.entries.delete(entry);
    };
  }

  private attempt(entry: Retirement) {
    this.ensureActive();
    entry.failed = false;
    const controller = new AbortController();
    entry.controller = controller;
    const signal = AbortSignal.any([controller.signal, this.lifetime.signal]);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    let abort = () => {};
    const aborted = new Promise<never>((_resolve, reject) => {
      abort = () =>
        reject(Error('前の処理を終了できませんでした。接続を確認して再試行してください。'));
      if (signal.aborted) abort();
      else signal.addEventListener('abort', abort, { once: true });
    });
    const work = (async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      if (signal.aborted) throw Error('処理を終了できませんでした。');
      await entry.dispose(signal);
      if (signal.aborted) throw Error('処理を終了できませんでした。');
    })();
    const pending = Promise.race([work, aborted]).then(
      () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (entry.controller === controller) entry.controller = undefined;
        this.entries.delete(entry);
      },
      (error: unknown) => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        if (entry.controller === controller) entry.controller = undefined;
        entry.failed = true;
        throw error;
      },
    );
    entry.pending = pending;
    // A predecessor can fail before a successor asks to wait.
    void pending.catch(() => undefined);
  }

  async wait() {
    this.ensureActive();
    // Only already-registered predecessors belong to this start; a later
    // cleanup must not cause the successor to wait on its own retirement.
    // eslint-disable-next-line unicorn/no-useless-spread -- a live Set iterator would include later entries.
    const predecessors = [...this.entries];
    // Fix both retries and promises at the explicit-start boundary. A failure
    // during this wait must reject it, not be retried after another entry ends.
    for (const entry of predecessors) if (entry.failed) this.attempt(entry);
    const pending = predecessors.map((entry) => entry.pending);
    await Promise.all(pending);
    this.ensureActive();
  }

  /** Wait for registered disposal attempts to settle without retrying failures.
   * Only known, fully dispatched runs can be superseded by a confirmed session
   * end; an unknown start remains a recovery/re-authentication requirement. */
  async settleForSessionEnd() {
    this.ensureActive();
    for (;;) {
      // eslint-disable-next-line unicorn/no-useless-spread -- snapshot each pending attempt.
      const snapshot = [...this.entries].map((entry) => ({ entry, pending: entry.pending }));
      await Promise.allSettled(snapshot.map(({ pending }) => pending));
      this.ensureActive();
      if (
        [...this.entries].some(
          (entry) =>
            !snapshot.some((item) => item.entry === entry && item.pending === entry.pending),
        )
      )
        continue;
      this.requireSafeSessionEnd();
      return;
    }
  }

  private requireSafeSessionEnd() {
    if (
      this.unresolvedStarts.size ||
      [...this.entries].some((entry) => !entry.failed || !entry.canEndSession?.())
    )
      throw Error('前の起動結果を復元して終了するか、再ログインしてください。');
  }

  /** A successful, validated server session-end response is the boundary;
   * abort old attempts and reject late registrations from its prior epoch. */
  confirmSessionEnd() {
    this.ensureActive();
    this.requireSafeSessionEnd();
    this.epoch++;
    for (const entry of this.entries) entry.controller?.abort();
    this.entries.clear();
  }

  close() {
    this.lifetime.abort();
    this.entries.clear();
    this.unresolvedStarts.clear();
    this.detached.clear();
  }
}

/** A reload keeps its tab owner; a copied/opener sessionStorage must acquire a new one.
 * Web Locks prevent two live documents from claiming the same stored identity. */
let owner: Promise<string> | undefined;
let pageToken: string | undefined;
let tabRelease: { path: string; headers: Headers } | undefined;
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
                const notice = tabRelease;
                tabRelease = undefined;
                owner = undefined;
                pageToken = undefined;
                release();
                if (notice)
                  void fetch(notice.path, {
                    method: 'POST',
                    headers: notice.headers,
                    keepalive: true,
                  }).catch(() => {});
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

/** Capture exactly the marker the user is acknowledging. A later attempt or
 * different project must never be cleared by a stale acknowledgement. */
export function runtimeStartMarker(requestId: string) {
  return 'pending:' + requestId;
}

function runtimeIdentity(fetcher: typeof fetch): RuntimeIdentity | undefined {
  return fetcher === runtimeFetch
    ? runtimeLifetime?.identity
    : (fetcher as Partial<BoundRuntimeFetch>).runtimeIdentity;
}

/** Owner and unbound test paths retain the original key. Authenticated runtime
 * markers are isolated by exact project and user, not by a mutable cookie. */
export function runtimeMarkerKey(project: string, fetcher: typeof fetch = runtimeFetch) {
  const identity = runtimeIdentity(fetcher);
  if (identity && identity.project !== project) throw Error('認証プロジェクトが変更されました。');
  return identity
    ? `xtea-live-run:${project}:${encodeURIComponent(identity.id)}`
    : 'xtea-live-run:' + project;
}

export function captureRuntimeAcknowledgement(
  project: string,
  expected?: string | null,
  fetcher: typeof fetch = runtimeFetch,
): () => boolean {
  const key = runtimeMarkerKey(project, fetcher);
  let observed: string | null;
  try {
    observed = expected === undefined ? sessionStorage.getItem(key) : expected;
  } catch {
    return () => false;
  }
  return () => {
    try {
      const current = sessionStorage.getItem(key);
      // A later invocation owns this marker. Do not unlock its warning by
      // acknowledging the earlier invocation.
      if (current && current !== observed) return false;
      if (observed && current === observed) sessionStorage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  };
}

/** A successful status does not prove which invocation produced the body. */
export function validRuntimeStartResponse(
  value: unknown,
  functionId: string,
): value is ExecutionState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Partial<ExecutionState>;
  if (
    typeof functionId !== 'string' ||
    !functionId ||
    typeof state.id !== 'string' ||
    !state.id ||
    state.functionId !== functionId ||
    !['running', 'waiting', 'completed', 'failed', 'cancelled'].includes(state.status ?? '') ||
    !Number.isInteger(state.commits) ||
    !Array.isArray(state.logs) ||
    !state.logs.every((line) => typeof line === 'string')
  )
    return false;
  if (
    state.pending &&
    (typeof state.pending.stepId !== 'string' ||
      !state.pending.stepId ||
      !state.pending.dialog ||
      typeof state.pending.dialog.kind !== 'string' ||
      !Array.isArray(state.pending.dialog.fields))
  )
    return false;
  if (
    state.console &&
    (!Array.isArray(state.console.lines) || typeof state.console.title !== 'string')
  )
    return false;
  return true;
}

/** Only the server's explicit, request-bound pre-dispatch disposition proves
 * this attempt did not start. A 4xx, parsed body or old request ID alone is
 * never enough. Callers must also own the originating runtime lifetime. */
export async function runtimeStartNotDispatched(response: Response, requestId: unknown) {
  if (response.status !== 409 || typeof requestId !== 'string') return false;
  try {
    const body: unknown = await response.clone().json();
    if (!body || typeof body !== 'object' || !('start' in body)) return false;
    const start = body.start;
    return (
      !!start &&
      typeof start === 'object' &&
      'requestId' in start &&
      start.requestId === requestId &&
      'disposition' in start &&
      start.disposition === 'not-dispatched'
    );
  } catch {
    return false;
  }
}

type BoundRuntimeFetch = typeof fetch & {
  runtimeSignal: AbortSignal;
  runtimeLabel?: string;
  runtimeIdentity?: RuntimeIdentity;
  assertRuntimeActive: () => void;
};

export type DetachedRuntimeIntent = {
  attemptId: string;
  lifetime: string;
  requestId: string;
  functionId: string;
  instance: string;
  processId: number;
  startedAt: number;
};
export type DetachedRuntimeMarker = { key: string; raw: string; intent?: DetachedRuntimeIntent };

export function detachedRuntimeMarkerKey(project: string, fetcher: typeof fetch = runtimeFetch) {
  const identity = runtimeIdentity(fetcher);
  if (identity && identity.project !== project) throw Error('認証プロジェクトが変更されました。');
  return identity
    ? `xtea-detached-start:${project}:${encodeURIComponent(identity.id)}`
    : 'xtea-detached-start:' + project;
}

function validDetachedIntent(value: unknown): value is DetachedRuntimeIntent {
  if (!value || typeof value !== 'object') return false;
  const input = value as Partial<DetachedRuntimeIntent>;
  return (
    validRuntimeLifetime(input.lifetime) &&
    typeof input.attemptId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.attemptId) &&
    typeof input.requestId === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.requestId) &&
    typeof input.functionId === 'string' &&
    !!input.functionId &&
    input.functionId.length <= 128 &&
    typeof input.instance === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.instance) &&
    Number.isInteger(input.processId) &&
    (input.processId ?? 0) > 0 &&
    (input.processId ?? 0) <= 4_294_967_295 &&
    Number.isSafeInteger(input.startedAt) &&
    (input.startedAt ?? 0) > 0
  );
}

/** Obtain a server-bound attempt before any detached child can be dispatched. */
export async function requestDetachedRuntimeIntent(
  project: string,
  fetcher: typeof fetch,
  requestId: string,
  functionId: string,
  signal: AbortSignal,
): Promise<DetachedRuntimeIntent> {
  assertRuntimeFetchActive(fetcher);
  const response = await awaitRuntimeOperation(
    fetcher(`/api/projects/${encodeURIComponent(project)}/execute/session-recovery/intent`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId, functionId }),
      signal,
    }),
    signal,
  );
  const value: unknown = await awaitRuntimeOperation(response.json(), signal);
  assertRuntimeFetchActive(fetcher);
  if (response.status === 503)
    throw Error(
      '復旧データを確認できません。管理者がサーバーを再起動してから、もう一度確認してください。',
    );
  const label = (fetcher as Partial<BoundRuntimeFetch>).runtimeLabel ?? runtimeLifetime?.value;
  if (
    !response.ok ||
    !validDetachedIntent(value) ||
    value.requestId !== requestId ||
    value.functionId !== functionId ||
    (label && value.lifetime !== label)
  )
    throw Error(
      '子処理の起動準備を確認できません。画面を再読み込みして前のセッションを確認してください。',
    );
  return value;
}

/** Cache the registry's attempt for this principal. Acknowledging possible
 * commits cannot prove disposal or clear the server's row. */
export function markDetachedRuntimeStart(
  project: string,
  fetcher: typeof fetch,
  intent: DetachedRuntimeIntent,
) {
  assertRuntimeFetchActive(fetcher);
  if (!validDetachedIntent(intent)) throw Error('子処理の起動準備を確認できません。');
  const marker = JSON.stringify(intent);
  const key = detachedRuntimeMarkerKey(project, fetcher);
  if (sessionStorage.getItem(key) !== null) throw Error('前の子処理を先に解決してください。');
  sessionStorage.setItem(key, marker);
  return marker;
}

export async function confirmDetachedRuntimeStart(
  project: string,
  marker: string,
  fetcher: typeof fetch,
  intent: DetachedRuntimeIntent,
  runId: string,
  signal: AbortSignal,
) {
  const key = detachedRuntimeMarkerKey(project, fetcher);
  if (sessionStorage.getItem(key) !== marker) throw Error('子処理の保存状況が変更されました。');
  const response = await awaitRuntimeOperation(
    fetcher(`/api/projects/${encodeURIComponent(project)}/execute/session-recovery/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: intent.attemptId, runId }),
      signal,
    }),
    signal,
  );
  const result: unknown = await awaitRuntimeOperation(response.json(), signal);
  assertRuntimeFetchActive(fetcher);
  if (
    !response.ok ||
    !result ||
    typeof result !== 'object' ||
    !('confirmed' in result) ||
    result.confirmed !== true ||
    !('attemptId' in result) ||
    result.attemptId !== intent.attemptId ||
    !('runId' in result) ||
    result.runId !== runId
  )
    throw Error('子処理の受領を確認できません。');
  if (sessionStorage.getItem(key) !== marker) throw Error('子処理の保存状況が変更されました。');
  sessionStorage.removeItem(key);
}

/** A malformed marker remains blocked; another user's key is never read. */
export function readDetachedRuntimeMarker(
  project: string,
  fetcher: typeof fetch,
): DetachedRuntimeMarker | undefined {
  assertRuntimeFetchActive(fetcher);
  const key = detachedRuntimeMarkerKey(project, fetcher);
  const raw = sessionStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    return { key, raw, ...(validDetachedIntent(parsed) ? { intent: parsed } : {}) };
  } catch {
    return { key, raw };
  }
}
export function hasUnknownDetachedRuntimeStart(project: string, fetcher: typeof fetch) {
  return !!readDetachedRuntimeMarker(project, fetcher);
}

/** The browser value is only a cache. The server records every intent before
 * dispatch and removes it only after exact confirmation or an authenticated
 * end/logout and drain; therefore an intact registry with no row is evidence
 * that this principal has no unknown live dispatch in this data root. */
export async function syncDetachedRuntimeMarker(
  project: string,
  fetcher: typeof fetch,
  isCurrent?: () => boolean,
) {
  const local = readDetachedRuntimeMarker(project, fetcher);
  if (!runtimeIdentity(fetcher)) return { marker: local, cleared: false };
  const signal = runtimeFetchSignal(fetcher);
  const response = await awaitRuntimeOperation(
    fetcher(`/api/projects/${encodeURIComponent(project)}/execute/session-recovery/marker`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      ...(signal ? { signal } : {}),
    }),
    signal,
  );
  const body: unknown = await awaitRuntimeOperation(response.json(), signal);
  assertRuntimeFetchActive(fetcher);
  // A superseded runner must not alter storage even if the lifetime itself is
  // still active (for example React StrictMode's first effect replay).
  if (isCurrent && !isCurrent()) throw new DOMException('実行画面が変更されました。', 'AbortError');
  if (response.status === 503)
    throw Error(
      '復旧データを確認できません。管理者がサーバーを再起動してから、もう一度確認してください。',
    );
  if (!response.ok || !body || typeof body !== 'object' || !('marker' in body))
    throw Error('前のセッションを確認できません。接続を確認して再試行してください。');
  // Do not let an older server response overwrite a newer local attempt.
  const key = detachedRuntimeMarkerKey(project, fetcher);
  if (sessionStorage.getItem(key) !== (local?.raw ?? null))
    throw Error('子処理の保存状況が変更されました。もう一度確認してください。');
  if (body.marker === null) {
    if (!('acknowledged' in body) || body.acknowledged !== false)
      throw Error('復旧データを確認できません。管理者がサーバーを再起動してください。');
    if (local) sessionStorage.removeItem(key);
    return { marker: undefined, cleared: !!local };
  }
  if (
    !validDetachedIntent(body.marker) ||
    !('acknowledged' in body) ||
    typeof body.acknowledged !== 'boolean'
  )
    throw Error('復旧データを確認できません。管理者がサーバーを再起動してください。');
  const raw = JSON.stringify(body.marker);
  if (local?.raw !== raw) sessionStorage.setItem(key, raw);
  return { marker: { key, raw, intent: body.marker }, cleared: false };
}

/** Record the user's explicit acknowledgement on the same authenticated row;
 * acknowledgement alone never removes or resolves the dispatch barrier. */
export async function acknowledgeDetachedRuntimeStart(
  project: string,
  fetcher: typeof fetch,
  marker: DetachedRuntimeMarker,
) {
  assertRuntimeFetchActive(fetcher);
  if (
    !marker.intent ||
    marker.key !== detachedRuntimeMarkerKey(project, fetcher) ||
    sessionStorage.getItem(marker.key) !== marker.raw
  )
    throw Error('子処理の保存状況が変更されました。もう一度確認してください。');
  const signal = runtimeFetchSignal(fetcher);
  const response = await awaitRuntimeOperation(
    fetcher(`/api/projects/${encodeURIComponent(project)}/execute/session-recovery/acknowledge`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: marker.intent.attemptId }),
      ...(signal ? { signal } : {}),
    }),
    signal,
  );
  const body: unknown = await awaitRuntimeOperation(response.json(), signal);
  assertRuntimeFetchActive(fetcher);
  if (
    !response.ok ||
    !body ||
    typeof body !== 'object' ||
    !('acknowledged' in body) ||
    body.acknowledged !== true ||
    !('attemptId' in body) ||
    body.attemptId !== marker.intent.attemptId ||
    sessionStorage.getItem(marker.key) !== marker.raw
  )
    throw Error('保存状況の確認を記録できません。接続を確認して再試行してください。');
}

/** Clear only after matching, authenticated server evidence and an exact local
 * compare. A cookie change, acknowledgement or edited marker cannot do this. */
export async function recoverDetachedRuntimeStart(
  project: string,
  fetcher: typeof fetch,
  marker: DetachedRuntimeMarker,
  action: 'check' | 'end',
): Promise<{ status: 'current' | 'alive' | 'ended' }> {
  assertRuntimeFetchActive(fetcher);
  if (!marker.intent || marker.key !== detachedRuntimeMarkerKey(project, fetcher))
    throw Error('前のセッションを確認できません。もう一度確認してください。');
  if (sessionStorage.getItem(marker.key) !== marker.raw)
    throw Error('子処理の保存状況が変更されました。もう一度確認してください。');
  const signal = runtimeFetchSignal(fetcher);
  const response = await awaitRuntimeOperation(
    fetcher(`/api/projects/${encodeURIComponent(project)}/execute/session-recovery/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attemptId: marker.intent.attemptId }),
      ...(signal ? { signal } : {}),
    }),
    signal,
  );
  const result: unknown = await awaitRuntimeOperation(response.json(), signal);
  assertRuntimeFetchActive(fetcher);
  if (response.status === 503)
    throw Error(
      '復旧データを確認できません。管理者がサーバーを再起動してから、もう一度確認してください。',
    );
  if (
    !response.ok ||
    !result ||
    typeof result !== 'object' ||
    !('status' in result) ||
    !['current', 'alive', 'ended'].includes(String(result.status)) ||
    !('attemptId' in result) ||
    result.attemptId !== marker.intent.attemptId
  )
    throw Error('前のセッションを確認できません。接続を確認して再試行してください。');
  if (sessionStorage.getItem(marker.key) !== marker.raw)
    throw Error('子処理の保存状況が変更されました。もう一度確認してください。');
  if (result.status === 'ended') sessionStorage.removeItem(marker.key);
  return { status: result.status as 'current' | 'alive' | 'ended' };
}

/** Call only after a successful, lifetime-labelled logout response. */
export function clearDetachedRuntimeStartAfterLogout(
  project: string,
  user: string,
  lifetime: string,
) {
  try {
    const key = `xtea-detached-start:${project}:${encodeURIComponent(user)}`;
    const marker = sessionStorage.getItem(key);
    if (!marker) return;
    const parsed: unknown = JSON.parse(marker);
    if (
      validDetachedIntent(parsed) &&
      parsed.lifetime === lifetime &&
      sessionStorage.getItem(key) === marker
    )
      sessionStorage.removeItem(key);
  } catch {
    // Leave an unreadable marker blocked rather than claiming disposal.
  }
}

/** Bind at shell creation, not when a delayed callback eventually runs. An old
 * runtime component can never fall back to an owner or newer-login transport. */
export function bindRuntimeFetch(value: string): typeof fetch {
  const lifetime = runtimeLifetime?.value === value ? runtimeLifetime : undefined;
  const signal = lifetime?.controller.signal ?? AbortSignal.abort();
  const assertRuntimeActive = () => {
    if (!lifetime || runtimeLifetime !== lifetime || signal.aborted)
      throw new DOMException('認証セッションが変更されました。', 'AbortError');
  };
  const bound: typeof fetch = (input, init) => {
    try {
      assertRuntimeActive();
      return runtimeRequest(input, init, lifetime, true);
    } catch (error) {
      return Promise.reject(error);
    }
  };
  return Object.assign(bound, {
    runtimeSignal: signal,
    runtimeLabel: lifetime?.value,
    runtimeIdentity: lifetime?.identity,
    assertRuntimeActive,
  });
}

/** Guard post-response body processing and delivery as well as network sends. */
export function assertRuntimeFetchActive(fetcher: typeof fetch) {
  (fetcher as Partial<BoundRuntimeFetch>).assertRuntimeActive?.();
}
export function runtimeFetchSignal(fetcher: typeof fetch): AbortSignal | undefined {
  return (fetcher as Partial<BoundRuntimeFetch>).runtimeSignal;
}

/** All runtime requests, including downloads and unload cancellation, use this seam. */
export const runtimeFetch: typeof fetch = (input, init) =>
  runtimeRequest(input, init, runtimeLifetime, false);

async function runtimeRequest(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  lifetime: RuntimeLifetime | undefined,
  bound: boolean,
) {
  // Capture before any async tab acquisition. A delayed request must not pick
  // up a newer login's label and run under the new cookie.
  const revision = currentAuthenticationRevision();
  const response = await trackResponse(
    deliver(input, sameOriginReadInit(input, init), lifetime, bound),
  );
  if (bound && (!lifetime || lifetime.controller.signal.aborted || runtimeLifetime !== lifetime))
    throw new DOMException('認証セッションが変更されました。', 'AbortError');
  if (!lifetime || (runtimeLifetime === lifetime && currentAuthenticationRevision() === revision))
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
          lifetime,
          lifetime ? revision : currentAuthenticationRevision(),
        );
    } catch {
      // A malformed URL or unavailable auth proof must not reinterpret a 404.
    }
  }
  if (bound && (!lifetime || lifetime.controller.signal.aborted || runtimeLifetime !== lifetime))
    throw new DOMException('認証セッションが変更されました。', 'AbortError');
  if (
    currentAuthenticationRevision() === revision &&
    (!lifetime || (runtimeLifetime === lifetime && !lifetime.controller.signal.aborted))
  )
    notifyHostFeedback(response, input, revision, lifetime?.value);
  return response;
}

/** A 404 can mean a foreign/missing run OR revoked auth. Preserve it unless the
 * authoritative same-origin session check explicitly says signed out. */
async function confirmRetainedAuthentication(
  signal: AbortSignal | null | undefined,
  lifetime: RuntimeLifetime | undefined,
  revision: number,
) {
  const release = holdActivity();
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (
    signal?.aborted ||
    lifetime?.controller.signal.aborted ||
    (lifetime && runtimeLifetime !== lifetime)
  )
    abort();
  else {
    signal?.addEventListener('abort', abort, { once: true });
    lifetime?.controller.signal.addEventListener('abort', abort, { once: true });
  }
  const timer = setTimeout(abort, 5_000);
  try {
    const request = fetch(
      '/api/auth/session',
      sameOriginReadInit('/api/auth/session', {
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
      }),
    );
    const response = lifetime
      ? await awaitRuntimeOperation(request, controller.signal)
      : await request;
    if (!response.ok) return;
    const body = response.json();
    const data = lifetime ? await awaitRuntimeOperation(body, controller.signal) : await body;
    const changedLifetime =
      !!lifetime &&
      data.authenticated === true &&
      ((data.user?.role === 'runtime' &&
        typeof data.runtimeLifetime === 'string' &&
        /^[A-Za-z0-9_-]{22}$/.test(data.runtimeLifetime) &&
        data.runtimeLifetime !== lifetime.value) ||
        data.user?.role === 'owner');
    if (
      (data.authenticated === false || changedLifetime) &&
      (!lifetime || runtimeLifetime === lifetime) &&
      currentAuthenticationRevision() === revision
    )
      window.dispatchEvent(new Event('xtea-auth-required'));
  } catch {
    // Offline, aborted, malformed and non-OK probes do not prove auth expiry.
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    lifetime?.controller.signal.removeEventListener('abort', abort);
    release();
  }
}

/** Stop waiting promptly even if an adapter ignores AbortSignal. The underlying
 * request may already have committed, so abort does not clear its start marker. */
export async function awaitRuntimeOperation<T>(
  request: Promise<T>,
  signal?: AbortSignal | null,
): Promise<T> {
  if (!signal) return request;
  let abort = () => {};
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new DOMException('通信を中止しました。', 'AbortError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
  try {
    return await Promise.race([request, stopped]);
  } finally {
    signal.removeEventListener('abort', abort);
  }
}

async function deliver(
  input: RequestInfo | URL,
  init: RequestInit | undefined,
  lifetime: RuntimeLifetime | undefined,
  bound: boolean,
): Promise<Response> {
  if (!bound && typeof input === 'string' && !input.includes('/execute')) return fetch(input, init);
  const url = new URL(input instanceof Request ? input.url : String(input), location.href);
  if (
    url.origin !== location.origin ||
    !/^\/api\/projects\/[^/]+\/execute(?:\/|$)/.test(url.pathname)
  ) {
    if (!bound || !lifetime) return fetch(input, init);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
    if (url.origin === location.origin && /^\/api(?:\/|$)/.test(url.pathname))
      headers.set('X-Xtea-Runtime-Lifetime', lifetime.value);
    const supplied = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const signal = AbortSignal.any([lifetime.controller.signal, ...(supplied ? [supplied] : [])]);
    const response = await awaitRuntimeOperation(
      fetch(input, { ...init, headers, signal }),
      signal,
    );
    if (signal.aborted || runtimeLifetime !== lifetime)
      throw new DOMException('認証セッションが変更されました。', 'AbortError');
    return response;
  }
  const headers = new Headers(input instanceof Request ? input.headers : undefined);
  new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
  const suppliedSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = lifetime
    ? AbortSignal.any([lifetime.controller.signal, ...(suppliedSignal ? [suppliedSignal] : [])])
    : suppliedSignal;
  const tab = initializeRuntimeTab();
  // Runtime callers must be released promptly even while the shared Web Locks
  // claim is stalled. The owner path keeps its existing acquisition behavior.
  headers.set('X-Xtea-Tab', lifetime ? await awaitRuntimeOperation(tab, signal) : await tab);
  if (lifetime && (signal?.aborted || runtimeLifetime !== lifetime))
    throw new DOMException('認証セッションが変更されました。', 'AbortError');
  if (lifetime) headers.set('X-Xtea-Runtime-Lifetime', lifetime.value);
  const rawProject = url.pathname.split('/')[3]!;
  if (lifetime?.identity && decodeURIComponent(rawProject) !== lifetime.identity.project)
    throw new DOMException('認証プロジェクトが変更されました。', 'AbortError');
  const page = (pageToken ??= crypto.randomUUID());
  headers.set('X-Xtea-Tab-Page', page);
  const releaseHeaders = new Headers({
    'Content-Type': 'application/json',
    'X-Xtea-Tab': headers.get('X-Xtea-Tab')!,
    'X-Xtea-Tab-Page': page,
  });
  if (lifetime) releaseHeaders.set('X-Xtea-Runtime-Lifetime', lifetime.value);
  tabRelease = {
    path: `/api/projects/${rawProject}/execute/session/tab-release`,
    headers: releaseHeaders,
  };
  const key = lifetime?.identity
    ? `xtea-live-run:${decodeURIComponent(rawProject)}:${encodeURIComponent(lifetime.identity.id)}`
    : 'xtea-live-run:' + rawProject;
  const method = init?.method ?? (input instanceof Request ? input.method : 'GET');
  // Persist BEFORE delivery: even a committed start whose response is lost must
  // suppress subsequent configured auto-starts. Only a new user start replaces it.
  const launch =
    method.toUpperCase() === 'POST'
      ? /\/execute\/([^/]+)\/(start|aggregate(?:\/open)?)$/.exec(url.pathname)
      : null;
  let requestId: unknown;
  let startEnvelope = false;
  if (launch && typeof init?.body === 'string') {
    try {
      const body = JSON.parse(init.body);
      requestId = body?.requestId;
      // Key-only aggregate reads are not launch attempts. A start envelope
      // has a numeric revision, unlike RecordValues (string or null).
      startEnvelope = typeof body?.definitionRevision === 'number';
    } catch {
      // An unparseable request can never establish a matching disposition.
    }
  }
  // Flat-key retained launches use an explicit header to distinguish a
  // potentially effectful start from the legacy snapshot/restore body.
  const flatLaunch =
    launch?.[2] === 'aggregate' && !startEnvelope ? headers.get('X-Xtea-Aggregate-Open') : null;
  if (flatLaunch !== null) requestId = flatLaunch;
  const starting = !!launch && (launch[2] !== 'aggregate' || startEnvelope || flatLaunch !== null);
  // The launcher generates a fresh UUID for each explicit start. Binding its
  // warning marker to that attempt prevents a late acknowledgement from
  // clearing another invocation's marker. Owner markers remain unchanged.
  const uncertain = starting
    ? lifetime &&
      typeof requestId === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)
      ? runtimeStartMarker(requestId)
      : 'pending:' + crypto.randomUUID()
    : undefined;
  const previous = uncertain && lifetime ? sessionStorage.getItem(key) : null;
  if (uncertain) sessionStorage.setItem(key, uncertain);
  const request = fetch(input, { ...init, headers, ...(signal ? { signal } : {}) });
  const response = lifetime ? await awaitRuntimeOperation(request, signal) : await request;
  // A transport may ignore abort; never install its late result in a new login.
  if (lifetime && (signal?.aborted || runtimeLifetime !== lifetime))
    throw new DOMException('認証セッションが変更されました。', 'AbortError');
  if (
    uncertain &&
    lifetime &&
    (await awaitRuntimeOperation(runtimeStartNotDispatched(response, requestId), signal))
  ) {
    if (signal?.aborted || runtimeLifetime !== lifetime)
      throw new DOMException('認証セッションが変更されました。', 'AbortError');
    // Restore, rather than erase, a different unresolved earlier attempt.
    // Likewise, a newer concurrent request owns its own marker.
    if (sessionStorage.getItem(key) === uncertain) {
      if (previous) sessionStorage.setItem(key, previous);
      else sessionStorage.removeItem(key);
    }
  }
  // A marker is a warning, never a replay journal. A lost owner must not auto-run writes.
  if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
    const body = response.clone().json();
    const state = lifetime ? await awaitRuntimeOperation(body, signal) : await body;
    if (lifetime && (signal?.aborted || runtimeLifetime !== lifetime))
      throw new DOMException('認証セッションが変更されました。', 'AbortError');
    let validStart = true;
    if (lifetime && starting) {
      try {
        validStart = validRuntimeStartResponse(state, decodeURIComponent(launch![1]!));
      } catch {
        validStart = false;
      }
    }
    if (validStart && typeof state.id === 'string' && typeof state.status === 'string') {
      const marker = sessionStorage.getItem(key);
      if (['running', 'waiting'].includes(state.status)) {
        // An old runtime response cannot replace another in-flight attempt.
        if (!lifetime || (starting ? marker === uncertain : !marker || marker === state.id))
          sessionStorage.setItem(key, state.id);
      } else if (
        state.status === 'completed' &&
        (lifetime && starting ? marker === uncertain : marker === state.id || marker === uncertain)
      )
        sessionStorage.removeItem(key);
      // Failed/cancelled/unknown outcomes may already contain commits. They
      // remain acknowledged only by an explicit new-start decision, not reload.
    }
  }
  return response;
}

export async function lostRuntime(
  project: string,
  live: boolean,
  fetcher: typeof fetch = runtimeFetch,
): Promise<boolean> {
  const key = runtimeMarkerKey(project, fetcher);
  const previous = sessionStorage.getItem(key);
  if (live || !previous) return false;
  if (previous.startsWith('pending:')) return true;
  // A completed response can race reload. Confirm its terminal state before warning;
  // this is a GET only, never an attempt to replay the start POST.
  try {
    const response = await fetcher(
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
