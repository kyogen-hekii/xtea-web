import { useEffect, useRef, useState, type FormEvent } from 'react';
import { authenticationChanged, sameOriginReadInit, trackedFetch, trackResponse } from './activity';
import { Icon, Loading, Notice } from './components';
import { Projects } from './Projects';
import { ProjectWorkspace, type ProjectSection } from './ProjectWorkspace';
import { RuntimeAccount, RuntimeLogin } from './RuntimeAuth';
import { RuntimeApplicationRunner, RuntimeExecutionProvider } from './RuntimeApplicationRunner';
import {
  clearDetachedRuntimeStartAfterLogout,
  setRuntimeLifetime,
  validRuntimeLifetime,
} from './runtime-fetch';

function useRoute() {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const update = () => setHash(window.location.hash);
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const match =
    /^#\/projects\/([a-f0-9-]+)(?:\/(modeler|editor|run|schema|definitions|migration|designer))?$/.exec(
      hash,
    );
  return {
    id: match?.[1],
    section: (match?.[2] ?? 'modeler') as ProjectSection,
  };
}
type LogoutProgress = {
  complete: boolean;
  sessions: {
    project: string;
    name: string;
    status: string;
    closingScriptFailed?: boolean;
    closingScript?: 'ran' | 'failed' | 'not-run';
    cleanupFailed?: boolean;
  }[];
};
const logoutLabels: Record<string, string> = {
  ended: '確定・終了済み',
  'committed-with-issues': '確定済み・終了処理に問題があります',
  conflict: '競合：変更は未確定のまま保持されています',
  busy: '実行中：変更は未確定です',
  failed: '終了できませんでした',
  pending: '未確定',
};
type AuthState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'ready'; id: string; devSkipLogin: boolean }
  | { kind: 'runtime'; id: string; project: string; lifetime: string }
  | { kind: 'error'; message: string };

export function App() {
  const route = useRoute();
  const [auth, setAuth] = useState<AuthState>({ kind: 'loading' });
  const [retry, setRetry] = useState(0);
  const [loginMode, setLoginMode] = useState<'owner' | 'runtime'>('owner');
  const [loggingOut, setLoggingOut] = useState(false);
  const [workspaceLogout, setWorkspaceLogout] = useState(false);
  const [ownerLogoutLifetime, setOwnerLogoutLifetime] = useState<string>();
  const [logoutProgress, setLogoutProgress] = useState<LogoutProgress>();
  const [logoutRequestFailed, setLogoutRequestFailed] = useState(false);
  const unconfirmedLogoutAttempt = useRef<string | undefined>(undefined);
  useEffect(() => {
    let active = true;
    setRuntimeLifetime(undefined);
    setAuth({ kind: 'loading' });
    void trackedFetch('/api/auth/session')
      .then(async (response) => {
        if (!response.ok) throw Error('認証状態を確認できません。');
        const data = await response.json();
        if (active) {
          setLogoutProgress(data.logout);
          setWorkspaceLogout(data.workspaceLogout === true);
          setOwnerLogoutLifetime(data.ownerLogoutLifetime);
        }
        if (data.authenticated === false) return { kind: 'signed-out' } as const;
        if (
          data.authenticated === true &&
          data.user?.role === 'runtime' &&
          typeof data.user.id === 'string' &&
          typeof data.user.project === 'string' &&
          validRuntimeLifetime(data.runtimeLifetime)
        )
          return {
            kind: 'runtime',
            id: data.user.id,
            project: data.user.project,
            lifetime: data.runtimeLifetime,
            logoutPending: !!data.logout,
          } as const;
        if (
          data.authenticated === true &&
          data.user?.role === 'owner' &&
          typeof data.user.id === 'string'
        )
          return {
            kind: 'ready',
            id: data.user.id,
            devSkipLogin: data.devSkipLogin === true,
          } as const;
        throw Error('認証状態を確認できません。');
      })
      .then((state) => {
        if (active) {
          if (state.kind === 'runtime') {
            if (!state.logoutPending)
              setRuntimeLifetime(state.lifetime, { id: state.id, project: state.project });
            setLoginMode('runtime');
          }
          setAuth(state);
        }
      })
      .catch(() => {
        if (active)
          setAuth({
            kind: 'error',
            message: '認証状態を確認できません。サーバーを確認してください。',
          });
      });
    return () => {
      active = false;
    };
  }, [retry]);
  useEffect(() => {
    const expired = () => {
      setRuntimeLifetime(undefined);
      authenticationChanged();
      setLogoutProgress(undefined);
      setAuth({ kind: 'signed-out' });
    };
    window.addEventListener('xtea-auth-required', expired);
    return () => window.removeEventListener('xtea-auth-required', expired);
  }, []);
  async function logout(retryId?: string, releaseBusy = false) {
    if (loggingOut) return;
    unconfirmedLogoutAttempt.current = retryId;
    setLogoutRequestFailed(false);
    const runtime = auth.kind === 'runtime' ? auth : undefined;
    // Stop old runtime work before waiting for logout or a shared-cookie change.
    setRuntimeLifetime(undefined);
    setLoggingOut(true);
    let recoveryUnavailable = false;
    try {
      const response = await trackedFetch('/api/auth/logout', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(runtime ? { 'X-Xtea-Runtime-Lifetime': runtime.lifetime } : {}),
          ...(!runtime && ownerLogoutLifetime
            ? { 'X-Xtea-Owner-Logout-Lifetime': ownerLogoutLifetime }
            : {}),
        },
        body: JSON.stringify(releaseBusy ? { releaseBusy: true } : retryId ? { retryId } : {}),
      });
      const payload =
        response.status === 409 || response.ok
          ? await response
              .clone()
              .json()
              .catch(() => undefined)
          : undefined;
      if (response.status === 409 && payload?.logout) {
        unconfirmedLogoutAttempt.current = undefined;
        setLogoutProgress(payload.logout);
        return;
      }
      if (!response.ok && response.status !== 401) {
        recoveryUnavailable = !!runtime && response.status === 503;
        throw Error('ログアウトを完了できません。');
      }
      if (response.ok && runtime) {
        try {
          const result: unknown = await response.json();
          if (
            result &&
            typeof result === 'object' &&
            'authenticated' in result &&
            result.authenticated === false
          )
            clearDetachedRuntimeStartAfterLogout(runtime.project, runtime.id, runtime.lifetime);
        } catch {
          // An unconfirmed response cannot clear an unknown start.
        }
      }
      authenticationChanged();
      setLogoutProgress(
        payload?.logout?.sessions?.some(
          (item: LogoutProgress['sessions'][number]) =>
            item.closingScriptFailed || item.cleanupFailed,
        )
          ? payload.logout
          : undefined,
      );
      setAuth({ kind: 'signed-out' });
    } catch {
      if (workspaceLogout || (logoutProgress && !logoutProgress.complete)) {
        setLogoutRequestFailed(true);
        return;
      }
      setAuth({
        kind: 'error',
        message: recoveryUnavailable
          ? '復旧データを確認できません。管理者がサーバーを再起動してから、もう一度確認してください。'
          : 'ログアウトを完了できません。サーバーの状態を確認してください。',
      });
    } finally {
      setLoggingOut(false);
    }
  }
  if (auth.kind === 'loading')
    return (
      <main className="auth-layout">
        <Loading />
      </main>
    );
  if (auth.kind === 'error')
    return (
      <main className="auth-layout">
        <section className="auth-panel">
          <Notice>{auth.message}</Notice>
          <button className="button secondary" onClick={() => setRetry((value) => value + 1)}>
            再試行
          </button>
        </section>
      </main>
    );
  if (logoutProgress || (workspaceLogout && (loggingOut || logoutRequestFailed)))
    return (
      <main className="auth-layout">
        <section className="auth-panel" aria-label="ログアウトの確定状況">
          <h1>{logoutProgress?.complete ? 'ログアウトしました' : 'ログアウトの確定状況'}</h1>
          {!logoutProgress?.complete && <p>通常の操作を停止しています。</p>}
          <ul>
            {logoutProgress?.sessions.map((entry, index) => (
              <li key={`${entry.project}:${index}`}>
                {entry.name}：{logoutLabels[entry.status]}
                {entry.closingScriptFailed &&
                  '（終了スクリプト失敗。確定済みの変更は保持されています）'}
                {entry.closingScript === 'not-run' && '（終了スクリプト未実行）'}
                {entry.closingScript === 'ran' && '（終了スクリプト実行済み）'}
                {entry.cleanupFailed && '（後処理に失敗しました）'}
              </li>
            ))}
          </ul>
          {logoutProgress?.sessions.some((entry) => entry.status === 'busy') && (
            <button
              className="button secondary"
              disabled={loggingOut}
              onClick={() => void logout(undefined, true)}
            >
              入力待ちの処理を中止
            </button>
          )}
          {logoutRequestFailed && <Notice>ログアウトの応答を確認できませんでした。</Notice>}
          {logoutProgress?.complete ? (
            <button className="button" onClick={() => setLogoutProgress(undefined)}>
              ログイン画面へ
            </button>
          ) : (
            (logoutProgress || logoutRequestFailed) && (
              <button
                className="button"
                disabled={loggingOut}
                onClick={() =>
                  void logout(
                    logoutRequestFailed ? unconfirmedLogoutAttempt.current : crypto.randomUUID(),
                  )
                }
              >
                確定を再試行
              </button>
            )
          )}
        </section>
      </main>
    );
  if (auth.kind === 'signed-out')
    return loginMode === 'runtime' ? (
      <RuntimeLogin
        project={route.id}
        onBack={() => setLoginMode('owner')}
        onLogin={({ id, project, lifetime, workspaceLogout }) => {
          setWorkspaceLogout(workspaceLogout === true);
          setOwnerLogoutLifetime(undefined);
          setRuntimeLifetime(lifetime, { id, project });
          setAuth({ kind: 'runtime', id, project, lifetime });
        }}
      />
    ) : (
      <OwnerLogin
        onLogin={(id, devSkipLogin, workspaceLogout, lifetime) => {
          setWorkspaceLogout(workspaceLogout);
          setOwnerLogoutLifetime(lifetime);
          setAuth({ kind: 'ready', id, devSkipLogin });
        }}
        onRuntime={() => setLoginMode('runtime')}
      />
    );
  if (auth.kind === 'runtime')
    return (
      <RuntimeExecutionProvider
        lifetime={auth.lifetime}
        identity={{ id: auth.id, project: auth.project }}
      >
        <div className="runtime-user-shell">
          <RuntimeAccount
            identity={auth}
            loggingOut={loggingOut}
            onLogout={() => {
              setLoginMode('runtime');
              void logout();
            }}
            onChanged={() => {
              setRuntimeLifetime(undefined);
              setLoginMode('runtime');
              setAuth({ kind: 'signed-out' });
            }}
          />
          <main id="main" tabIndex={-1} className="runtime-user-main">
            <RuntimeApplicationRunner id={auth.project} />
          </main>
        </div>
      </RuntimeExecutionProvider>
    );
  return (
    <div className="app-shell">
      <a
        href="#main"
        className="skip-link"
        onClick={(event) => {
          event.preventDefault();
          document.getElementById('main')?.focus();
        }}
      >
        本文へ移動
      </a>
      <aside className="sidebar">
        <a className="brand" href="#/">
          <span className="brand-mark">
            <Icon name="grid" size={21} />
          </span>
          <span>
            X-TEA <span className="brand-web">Web</span>
          </span>
        </a>
        <div className="sidebar-caption">WORKSPACE</div>
        <a className="nav-link active" href="#/" aria-current={!route.id ? 'page' : undefined}>
          <Icon name="folder" />
          プロジェクト
        </a>
        <div className="sidebar-note">
          <Icon name="leaf" size={23} />
          <strong>自分の業務を、自分の手で。</strong>
          <p>
            小さくつくって、試しながら。
            <br />
            あなたの仕事に合うしくみへ。
          </p>
        </div>
        <div className="local-status">
          <span className="status-dot" />
          <span>このPCに保存</span>
          <span className="version">0.1</span>
        </div>
      </aside>
      <div className="main-shell">
        {auth.devSkipLogin && (
          <div role="status" className="dev-login-banner">
            開発モード: ログインを省略しています
          </div>
        )}
        <header className="topbar">
          <span>ワークスペース</span>
          <span className="topbar-separator">/</span>
          <span>{route.id ? 'プロジェクト' : 'ホーム'}</span>
          <span className="build-badge">開発プレビュー</span>
          <span className="auth-user">所有者: {auth.id}</span>
          {!auth.devSkipLogin && (
            <button
              className="text-button auth-logout"
              disabled={loggingOut}
              onClick={() => void logout()}
            >
              ログアウト
            </button>
          )}
        </header>
        <main id="main" tabIndex={-1}>
          {!auth.devSkipLogin && <OwnerHostRecovery />}
          {route.id ? (
            <ProjectWorkspace key={route.id} id={route.id} section={route.section} />
          ) : (
            <Projects />
          )}
        </main>
      </div>
    </div>
  );
}

type OwnerHostStatus =
  | { state: 'blocked'; revision: string; message: string }
  | { state: 'unavailable'; message: string }
  | { state: 'ready' };
function OwnerHostRecovery() {
  const [status, setStatus] = useState<OwnerHostStatus>();
  const [refresh, setRefresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const version = useRef(0);
  useEffect(() => {
    let active = true;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const expected = ++version.current;
    // A stale owner-only response must not expire a later runtime login.
    void trackResponse(
      fetch('/api/owner/runtime-host', sameOriginReadInit('/api/owner/runtime-host')),
    )
      .then(async (response) => {
        if (!response.ok) throw Error('状態を確認できません。');
        const value: unknown = await response.json();
        if (!value || typeof value !== 'object' || !('state' in value))
          throw Error('状態を確認できません。');
        if (
          value.state === 'blocked' &&
          'revision' in value &&
          typeof value.revision === 'string' &&
          'message' in value &&
          typeof value.message === 'string'
        ) {
          if (active && expected === version.current)
            setStatus({ state: 'blocked', revision: value.revision, message: value.message });
        } else if (value.state === 'ready') {
          if (active && expected === version.current) setStatus({ state: 'ready' });
        } else if (
          value.state === 'unavailable' &&
          'message' in value &&
          typeof value.message === 'string'
        ) {
          if (active && expected === version.current)
            setStatus({ state: 'unavailable', message: value.message });
        } else throw Error('状態を確認できません。');
      })
      .catch(() => {
        // Retry quietly; never block normal owner work or expire its session.
        if (active && expected === version.current)
          retryTimer = setTimeout(() => {
            if (active && expected === version.current) setRefresh((value) => value + 1);
          }, 1_000);
      });
    return () => {
      active = false;
      clearTimeout(retryTimer);
    };
  }, [refresh]);
  useEffect(() => {
    if (status?.state !== 'blocked') return;
    const timer = setTimeout(() => setRefresh((value) => value + 1), 1_000);
    return () => clearTimeout(timer);
  }, [status]);
  if (status?.state === 'unavailable') return <Notice>{status.message}</Notice>;
  if (status?.state !== 'blocked') return null;
  const attest = async () => {
    if (busy || !window.confirm(status.message)) return;
    version.current++;
    setBusy(true);
    setError('');
    try {
      const response = await trackResponse(
        fetch('/api/owner/runtime-host/attest', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ revision: status.revision, confirm: true }),
        }),
      );
      const result = await response.json();
      if (!response.ok || result.confirmed !== true)
        throw Error(result.error ?? '停止確認を記録できません。');
      // Discard status reads that began while confirmation was in flight.
      version.current++;
      setStatus({ state: 'ready' });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '停止確認を記録できません。');
      setRefresh((value) => value + 1);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Notice>
      <p>{status.message}</p>
      {error && <p>{error}</p>}
      <button className="button secondary" disabled={busy} onClick={() => void attest()}>
        以前のサーバーの停止を確認して続行
      </button>
    </Notice>
  );
}

function OwnerLogin({
  onLogin,
  onRuntime,
}: {
  onLogin: (id: string, devSkipLogin: boolean, workspaceLogout: boolean, lifetime?: string) => void;
  onRuntime: () => void;
}) {
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const response = await trackedFetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, password }),
      });
      const data = await response.json();
      if (
        !response.ok ||
        !data.authenticated ||
        data.user?.role !== 'owner' ||
        typeof data.user.id !== 'string'
      )
        throw Error(data.error ?? 'ログインできません。');
      setPassword('');
      authenticationChanged();
      onLogin(
        data.user.id,
        data.devSkipLogin === true,
        data.workspaceLogout === true,
        data.ownerLogoutLifetime,
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'ログインできません。');
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="auth-layout" id="main">
      <section className="auth-panel" aria-labelledby="owner-login-heading">
        <p className="eyebrow">X-TEA WEB</p>
        <h1 id="owner-login-heading">所有者ログイン</h1>
        <p>このサーバーの所有者IDとパスワードを入力してください。</p>
        {error && <Notice>{error}</Notice>}
        <form className="auth-form" onSubmit={(event) => void submit(event)}>
          <fieldset disabled={busy} className="form-fields">
            <label>
              所有者ID
              <input
                autoComplete="username"
                value={id}
                maxLength={256}
                required
                onChange={(event) => setId(event.target.value)}
              />
            </label>
            <label>
              パスワード
              <input
                type="password"
                autoComplete="current-password"
                value={password}
                maxLength={1024}
                required
                onChange={(event) => setPassword(event.target.value)}
              />
            </label>
            <button className="button primary" type="submit">
              ログイン
            </button>
          </fieldset>
        </form>
        <button className="text-button" type="button" disabled={busy} onClick={onRuntime}>
          利用者としてログイン
        </button>
        <p className="auth-help">
          初回設定・パスワード再設定は、サーバーのPCで{' '}
          <code>node dist/server/index.mjs owner setup</code> または <code>owner recover</code>{' '}
          を実行してください。
        </p>
      </section>
    </main>
  );
}
