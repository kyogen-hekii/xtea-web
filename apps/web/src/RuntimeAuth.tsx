import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { authenticationChanged, trackedFetch } from './activity';
import { LiveStatus, Notice } from './components';
import { validRuntimeLifetime } from './runtime-fetch';

type RuntimeIdentity = { id: string; project: string; lifetime: string };
export function RuntimeLogin({
  project,
  onLogin,
  onBack,
}: {
  project?: string;
  onLogin: (identity: RuntimeIdentity & { workspaceLogout?: boolean }) => void;
  onBack: () => void;
}) {
  const [projectId, setProjectId] = useState(project ?? '');
  const [id, setId] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const passwordField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => heading.current?.focus(), []);
  useLayoutEffect(() => {
    if (error && !busy && window.document.activeElement === window.document.body)
      passwordField.current?.focus();
  }, [busy, error]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await trackedFetch('/api/auth/runtime/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project: projectId, id, password }),
      });
      const data = await response.json();
      if (
        !response.ok ||
        data.authenticated !== true ||
        data.user?.role !== 'runtime' ||
        typeof data.user.id !== 'string' ||
        typeof data.user.project !== 'string' ||
        !validRuntimeLifetime(data.runtimeLifetime)
      )
        throw Error(data.error ?? 'ログインできません。');
      authenticationChanged();
      onLogin({
        id: data.user.id,
        project: data.user.project,
        lifetime: data.runtimeLifetime,
        workspaceLogout: data.workspaceLogout === true,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'ログインできません。');
    } finally {
      setPassword('');
      setBusy(false);
    }
  }
  return (
    <main className="auth-layout" id="main">
      <section className="auth-panel" aria-labelledby="runtime-login-heading">
        <p className="eyebrow">X-TEA WEB</p>
        <h1 ref={heading} tabIndex={-1} id="runtime-login-heading">
          利用者ログイン
        </h1>
        <p>管理者から共有されたプロジェクトIDと利用者の認証情報を入力してください。</p>
        <LiveStatus message={busy ? 'ログインしています…' : ''} />
        {error && <Notice id="runtime-login-error">{error}</Notice>}
        <form onSubmit={(event) => void submit(event)}>
          <fieldset className="form-fields" disabled={busy}>
            <label>
              プロジェクトID
              <input required value={projectId} onChange={(e) => setProjectId(e.target.value)} />
            </label>
            <label>
              利用者ID
              <input
                autoComplete="username"
                required
                maxLength={256}
                value={id}
                onChange={(e) => setId(e.target.value)}
              />
            </label>
            <label>
              パスワード
              <input
                type="password"
                ref={passwordField}
                autoComplete="current-password"
                aria-describedby={error ? 'runtime-login-error' : undefined}
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </label>
            <button className="button primary" type="submit">
              ログイン
            </button>
          </fieldset>
        </form>
        <p>パスワードを忘れた場合は、プロジェクトの所有者に再設定を依頼してください。</p>
        <button className="text-button" disabled={busy} onClick={onBack}>
          所有者ログインに戻る
        </button>
      </section>
    </main>
  );
}

export function RuntimeAccount({
  identity,
  loggingOut = false,
  onLogout,
  onChanged,
}: {
  identity: RuntimeIdentity;
  loggingOut?: boolean;
  onLogout: () => void;
  onChanged: () => void;
}) {
  const [currentPassword, setCurrent] = useState('');
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const heading = useRef<HTMLHeadingElement>(null);
  const currentField = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (window.document.activeElement === window.document.body) heading.current?.focus();
  }, []);
  useLayoutEffect(() => {
    if (error && !busy && window.document.activeElement === window.document.body)
      currentField.current?.focus();
  }, [busy, error]);
  async function change(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || loggingOut) return;
    setBusy(true);
    setError('');
    try {
      const response = await trackedFetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, password, confirmation }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error ?? 'パスワードを変更できません。');
      authenticationChanged();
      onChanged();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'パスワードを変更できません。');
    } finally {
      setCurrent('');
      setPassword('');
      setConfirmation('');
      setBusy(false);
    }
  }
  return (
    <header className="runtime-account" aria-labelledby="runtime-account-heading">
      <div>
        <p className="eyebrow">X-TEA WEB</p>
        <h1 ref={heading} tabIndex={-1} id="runtime-account-heading">
          利用者: {identity.id}
        </h1>
        <p>プロジェクトID: {identity.project}</p>
      </div>
      <details className="runtime-account-settings">
        <summary>アカウント設定</summary>
        <section className="auth-panel">
          <p>新しいパスワードは5文字以上にしてください。変更後はログインし直してください。</p>
          <LiveStatus message={busy ? 'パスワードを変更しています…' : ''} />
          {error && <Notice id="runtime-password-error">{error}</Notice>}
          <form aria-label="パスワード変更" onSubmit={(event) => void change(event)}>
            <fieldset className="form-fields" disabled={busy || loggingOut}>
              <label>
                現在のパスワード
                <input
                  type="password"
                  ref={currentField}
                  autoComplete="current-password"
                  aria-describedby={error ? 'runtime-password-error' : undefined}
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrent(e.target.value)}
                />
              </label>
              <label>
                新しいパスワード
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </label>
              <label>
                新しいパスワード（確認）
                <input
                  type="password"
                  autoComplete="new-password"
                  required
                  value={confirmation}
                  onChange={(e) => setConfirmation(e.target.value)}
                />
              </label>
              <button className="button primary" type="submit">
                パスワードを変更
              </button>
            </fieldset>
          </form>
        </section>
      </details>
      <button className="text-button" disabled={busy || loggingOut} onClick={onLogout}>
        ログアウト
      </button>
    </header>
  );
}
