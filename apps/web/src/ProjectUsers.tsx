import { useState, type FormEvent } from 'react';
import type { ProjectUser } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage } from './api';
import { Loading, Notice } from './components';

type Draft = Omit<ProjectUser, 'revision' | 'validUntil'> & { validUntil: string };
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

/** Only the owner can provision project users; execution remains closed until grants are enforced. */
export function ProjectUsers({ id }: { id: string }) {
  const [open, setOpen] = useState(false);
  const [users, setUsers] = useState<ProjectUser[]>([]);
  const [draft, setDraft] = useState<Draft>(blank);
  const [revision, setRevision] = useState<number>();
  const [password, setPassword] = useState('');
  const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const path = '/api/projects/' + encodeURIComponent(id) + '/users';
  async function load() {
    const result = await request<{ users: ProjectUser[] }>(path);
    setUsers(result.users);
  }
  async function show() {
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
  function choose(user?: ProjectUser) {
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
      await request(path + '/reset', 'POST', { id: draft.id, revision, password, confirmation });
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
      <p>利用者はログインできますが、機能の実行とデータへのアクセスはまだ利用できません。</p>
      <p>利用者の認証情報はプロジェクトのバックアップには含まれません。</p>
      {!open ? (
        <button className="button secondary" onClick={() => void show()}>
          利用者を管理
        </button>
      ) : (
        <>
          {busy && <Loading />}
          {error && <Notice>{error}</Notice>}
          {notice && <p role="status">{notice}</p>}
          <button type="button" className="text-button" disabled={busy} onClick={() => void show()}>
            一覧を更新
          </button>
          <ul aria-label="利用者一覧">
            {users.map((user) => (
              <li key={user.id}>
                {user.id} — {user.name}（{user.enabled ? '有効' : '無効'}）{' '}
                <button
                  type="button"
                  className="text-button"
                  disabled={busy}
                  onClick={() => choose(user)}
                >
                  編集
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="text-button" disabled={busy} onClick={() => choose()}>
            新しい利用者
          </button>
          <h3>{revision === undefined ? '新規利用者' : '利用者の編集'}</h3>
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
