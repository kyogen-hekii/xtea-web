import { useEffect, useState, type FormEvent } from 'react';
import { authenticationChanged, trackedFetch } from './activity';
import { Icon, Loading, Notice } from './components';
import { Projects } from './Projects';
import { ProjectWorkspace, type ProjectSection } from './ProjectWorkspace';
import { RuntimeAccount, RuntimeLogin } from './RuntimeAuth';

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
type AuthState =
  | { kind: 'loading' }
  | { kind: 'signed-out' }
  | { kind: 'ready'; id: string; devSkipLogin: boolean }
  | { kind: 'runtime'; id: string; project: string }
  | { kind: 'error'; message: string };

export function App() {
  const route = useRoute();
  const [auth, setAuth] = useState<AuthState>({ kind: 'loading' });
  const [retry, setRetry] = useState(0);
  const [loginMode, setLoginMode] = useState<'owner' | 'runtime'>('owner');
  const [loggingOut, setLoggingOut] = useState(false);
  useEffect(() => {
    let active = true;
    setAuth({ kind: 'loading' });
    void trackedFetch('/api/auth/session')
      .then(async (response) => {
        if (!response.ok) throw Error('認証状態を確認できません。');
        const data = await response.json();
        if (data.authenticated === false) return { kind: 'signed-out' } as const;
        if (
          data.authenticated === true &&
          data.user?.role === 'runtime' &&
          typeof data.user.id === 'string' &&
          typeof data.user.project === 'string'
        )
          return { kind: 'runtime', id: data.user.id, project: data.user.project } as const;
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
          if (state.kind === 'runtime') setLoginMode('runtime');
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
      authenticationChanged();
      setAuth({ kind: 'signed-out' });
    };
    window.addEventListener('xtea-auth-required', expired);
    return () => window.removeEventListener('xtea-auth-required', expired);
  }, []);
  async function logout() {
    setLoggingOut(true);
    try {
      const response = await trackedFetch('/api/auth/logout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      if (!response.ok && response.status !== 401) throw Error('ログアウトを完了できません。');
      authenticationChanged();
      setAuth({ kind: 'signed-out' });
    } catch {
      setAuth({
        kind: 'error',
        message: 'ログアウトを完了できません。サーバーの状態を確認してください。',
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
  if (auth.kind === 'signed-out')
    return loginMode === 'runtime' ? (
      <RuntimeLogin
        project={route.id}
        onBack={() => setLoginMode('owner')}
        onLogin={({ id, project }) => setAuth({ kind: 'runtime', id, project })}
      />
    ) : (
      <OwnerLogin
        onLogin={(id, devSkipLogin) => setAuth({ kind: 'ready', id, devSkipLogin })}
        onRuntime={() => setLoginMode('runtime')}
      />
    );
  if (auth.kind === 'runtime')
    return (
      <RuntimeAccount
        identity={auth}
        onLogout={() => {
          setLoginMode('runtime');
          void logout();
        }}
        onChanged={() => {
          setLoginMode('runtime');
          setAuth({ kind: 'signed-out' });
        }}
      />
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

function OwnerLogin({
  onLogin,
  onRuntime,
}: {
  onLogin: (id: string, devSkipLogin: boolean) => void;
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
      onLogin(data.user.id, data.devSkipLogin === true);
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
