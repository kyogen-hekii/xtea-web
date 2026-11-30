import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { ProjectUser } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage } from './api';
import { Loading, Notice } from './components';

type Draft = Omit<ProjectUser, 'revision' | 'validUntil'> & { validUntil: string };
type LoginPolicy = { enabled: boolean; revision: number };
const blank = (): Draft => ({
  id: '',
  name: '',
  employeeNumber: '',
  email: '',
  validFrom: '',
  validUntil: '',
  enabled: true,
  menuGrant: '',
});
function utc(value: string) {
  return new Date(value + 'Z').toISOString();
}
async function request<T>(path: string, method = 'GET', input?: unknown): Promise<T> {
  const response = await trackedFetch(
    path,
    input === undefined
      ? undefined
      : {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(input),
        },
  );
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? '利用者を保存できません。');
  return data as T;
}

/** Owner-only project-user and login administration. */
export function ProjectUsers({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<ProjectUser[]>([]);
  const [loginPolicy, setLoginPolicy] = useState<LoginPolicy>();
  const [legacyUsers, setLegacyUsers] = useState<Omit<ProjectUser, 'revision'>[]>([]);
  const [legacyReset, setLegacyReset] = useState(false);
  const [charset, setCharset] = useState('');
  const [draft, setDraft] = useState<Draft>(blank);
  const [revision, setRevision] = useState<number>();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const refresh = useRef<HTMLButtonElement>(null);
  const editHeading = useRef<HTMLHeadingElement>(null);
  const focusEditor = useRef(false);
  const path = '/api/projects/' + encodeURIComponent(id) + '/users';
  async function load() {
    setLoginPolicy(await request<LoginPolicy>(path + '/login-policy'));
    const result = await request<{ users: ProjectUser[] }>(path);
    setUsers(result.users);
    const legacy = await request<{ charset: string; accounts: Omit<ProjectUser, 'revision'>[] }>(
      path + '/legacy',
    );
    setLegacyUsers(legacy.accounts);
    setCharset(legacy.charset);
  }
  async function show() {
    if (busy) return;
    setOpen(true);
    setBusy(true);
    setError('');
    try {
      await load();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  async function toggleLogin() {
    if (busy || !loginPolicy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const policy = await request<LoginPolicy>(path + '/login-policy', 'PUT', {
        enabled: !loginPolicy.enabled,
        revision: loginPolicy.revision,
      });
      setLoginPolicy(policy);
      setNotice(
        policy.enabled ? '利用者ログインの停止を解除しました。' : '利用者ログインを停止しました。',
      );
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }
  useLayoutEffect(() => {
    if (open && window.document.activeElement === window.document.body) refresh.current?.focus();
  }, [open]);
  useLayoutEffect(() => {
    if (!focusEditor.current) return;
    focusEditor.current = false;
    editHeading.current?.focus();
  }, [draft]);
  function choose(user?: ProjectUser, moveFocus = false) {
    focusEditor.current = moveFocus;
    setLegacyReset(user?.revision === 0);
    setRevision(user?.revision);
    setPassword('');
    setConfirmation('');
    setError('');
    setNotice('');
    setDraft(
      user
        ? {
            ...user,
            validFrom: user.validFrom.slice(0, -1),
            validUntil: user.validUntil?.slice(0, -1) ?? '',
          }
        : blank(),
    );
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const profile = {
        ...draft,
        validFrom: utc(draft.validFrom),
        validUntil: draft.validUntil ? utc(draft.validUntil) : null,
      };
      await request(
        path,
        revision === undefined ? 'POST' : 'PUT',
        revision === undefined ? { ...profile, password, confirmation } : { ...profile, revision },
      );
      await load();
      choose();
      setNotice('利用者を保存しました。');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPassword('');
      setConfirmation('');
      setBusy(false);
    }
  }
  async function reset(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await request(path + (legacyReset ? '/legacy/reset' : '/reset'), 'POST', {
        id: draft.id,
        ...(legacyReset ? {} : { revision }),
        password,
        confirmation,
      });
      await load();
      choose();
      setNotice('パスワードを再設定しました。');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setPassword('');
      setConfirmation('');
      setBusy(false);
    }
  }
  return (
    <section className="project-users" aria-label="プロジェクト利用者">
      <h2>プロジェクト利用者</h2>
      <p>
        利用者は許可されたメニューを実行できます。旧利用者の属性・権限・有効期間は適用済み利用者テーブルで管理します。
      </p>
      <p>利用者の認証情報はプロジェクトのバックアップには含まれません。</p>
      <p>
        パスワードを忘れた利用者には再設定を行ってください。現在のパスワードは表示・送信されません。
      </p>
      {!open ? (
        <button className="button secondary" onClick={() => void show()}>
          利用者を管理
        </button>
      ) : (
        <>
          {busy && <Loading />}
          {error && <Notice>{error}</Notice>}
          {notice && <p role="status">{notice}</p>}
          <button
            ref={refresh}
            type="button"
            className="text-button"
            aria-disabled={busy || undefined}
            onClick={() => void show()}
          >
            一覧を更新
          </button>
          {loginPolicy && (
            <section aria-label="利用者ログイン制御">
              <p>状態: {loginPolicy.enabled ? '停止なし' : '停止中'}</p>
              <p>
                停止すると、このプロジェクトの利用者セッションと未確定の処理が終了します。所有者と旧定義の
                LOGIN_PERMITTED 設定には影響しません。
              </p>
              <button
                type="button"
                aria-disabled={busy || undefined}
                onClick={() => void toggleLogin()}
              >
                {loginPolicy.enabled ? '利用者ログインを停止' : '利用者ログインの停止を解除'}
              </button>
            </section>
          )}
          <ul aria-label="利用者一覧">
            {users.map((user) => (
              <li key={user.id}>
                {user.id} — {user.name}（{user.enabled ? '有効' : '無効'}）{' '}
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  aria-label={`編集: ${user.id}`}
                  onClick={() => choose(user, true)}
                >
                  編集
                </button>
              </li>
            ))}
          </ul>
          <details>
            <summary>旧利用者のパスワード移行</summary>
            <p>
              原版JVMの文字コードを確認して指定してください。XMLの文字コードやこのPCの設定からは推定しません。不明・非対応の形式は所有者がパスワードを再設定してください。原本は変更しません。有効期間はUTCです。
            </p>
            <label>
              確認済みの旧パスワード文字コード
              <select
                aria-label="確認済みの旧パスワード文字コード"
                value={charset}
                disabled={busy}
                onChange={(event) => setCharset(event.target.value)}
              >
                <option value="">未確認（旧パスワードのログイン不可）</option>
                {['UTF-8', 'US-ASCII', 'ISO-8859-1', 'UTF-16LE', 'UTF-16BE', 'WINDOWS-31J'].map(
                  (value) => (
                    <option key={value}>{value}</option>
                  ),
                )}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || !charset}
              onClick={() => {
                setBusy(true);
                setError('');
                setNotice('');
                void request(path + '/legacy', 'PUT', { charset })
                  .then(
                    () => setNotice('旧文字コードを保存しました。'),
                    (failure) => setError(errorMessage(failure)),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              旧文字コードを保存
            </button>
            <ul aria-label="未移行の旧利用者">
              {legacyUsers.map((user) => (
                <li key={user.id}>
                  {user.id} — {user.name}{' '}
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => choose({ ...user, revision: 0 }, true)}
                  >
                    旧パスワードを再設定: {user.id}
                  </button>
                </li>
              ))}
            </ul>
          </details>
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={() => choose(undefined, true)}
          >
            新しい利用者
          </button>
          <h3 ref={editHeading} tabIndex={-1}>
            {revision === undefined
              ? '新規利用者'
              : legacyReset
                ? '旧利用者のパスワード再設定'
                : '利用者の編集'}
          </h3>
          {!legacyReset && (
            <form aria-label="利用者の設定" onSubmit={(event) => void save(event)}>
              <fieldset className="form-fields" disabled={busy}>
                <label>
                  利用者ID
                  <input
                    required
                    maxLength={256}
                    disabled={revision !== undefined}
                    value={draft.id}
                    onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                  />
                </label>
                <label>
                  氏名
                  <input
                    required
                    maxLength={256}
                    value={draft.name}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
                <label>
                  社員番号
                  <input
                    maxLength={256}
                    value={draft.employeeNumber}
                    onChange={(e) => setDraft({ ...draft, employeeNumber: e.target.value })}
                  />
                </label>
                <label>
                  メールアドレス
                  <input
                    type="email"
                    maxLength={256}
                    value={draft.email}
                    onChange={(e) => setDraft({ ...draft, email: e.target.value })}
                  />
                </label>
                <label>
                  有効開始（UTC）
                  <input
                    type="datetime-local"
                    step="0.001"
                    required
                    value={draft.validFrom}
                    onChange={(e) => setDraft({ ...draft, validFrom: e.target.value })}
                  />
                </label>
                <label>
                  有効終了（UTC、空欄は無期限）
                  <input
                    type="datetime-local"
                    step="0.001"
                    value={draft.validUntil}
                    onChange={(e) => setDraft({ ...draft, validUntil: e.target.value })}
                  />
                </label>
                <label>
                  メニュー権限（ALL またはIDをカンマ区切り）
                  <input
                    maxLength={4096}
                    value={draft.menuGrant}
                    onChange={(e) => setDraft({ ...draft, menuGrant: e.target.value })}
                  />
                </label>
                <label className="project-user-enabled">
                  <input
                    type="checkbox"
                    checked={draft.enabled}
                    onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
                  />
                  有効
                </label>
                {revision === undefined && (
                  <>
                    <label>
                      パスワード
                      <input
                        type="password"
                        autoComplete="new-password"
                        required
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>
                    <label>
                      パスワード（確認）
                      <input
                        type="password"
                        autoComplete="new-password"
                        required
                        value={confirmation}
                        onChange={(e) => setConfirmation(e.target.value)}
                      />
                    </label>
                  </>
                )}
                <button className="button primary" type="submit">
                  {revision === undefined ? '利用者を追加' : '変更を保存'}
                </button>
              </fieldset>
            </form>
          )}
          {revision !== undefined && (
            <form aria-label="パスワード再設定" onSubmit={(event) => void reset(event)}>
              <p>新しいパスワードは5文字以上にしてください。</p>
              <fieldset className="form-fields" disabled={busy}>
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
                <button className="button secondary" type="submit">
                  パスワードを再設定
                </button>
              </fieldset>
            </form>
          )}
        </>
      )}
    </section>
  );
}
