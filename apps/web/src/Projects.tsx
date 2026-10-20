import { useEffect, useState, type FormEvent } from 'react';
import type { Project, ProjectInput } from '@xtea/model';
import { api, readResponse, errorMessage, ApiError } from './api';
import { Icon, Modal, Notice, Loading } from './components';
import { ImportProject } from './ImportProject';
import { RestoreBackup } from './ProjectBackup';

export function Projects() {
  const [projects, setProjects] = useState<Project[]>([]);
  const [unreadable, setUnreadable] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [dialog, setDialog] = useState(false);
  const [importing, setImporting] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [search, setSearch] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void api.api.projects
      .$get()
      .then(readResponse)
      .then((data) => {
        if (active) {
          setProjects(data.projects);
          setUnreadable(data.unreadable);
        }
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [retry]);
  async function create(input: ProjectInput) {
    const { project } = await readResponse(
      await api.api.projects.$post({ json: { description: '', template: 'blank', ...input } }),
    );
    window.location.hash = '/projects/' + project.id;
  }
  const filtered = projects.filter((project) =>
    (project.name + project.description).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <div className="page home-page">
      <div className="page-heading">
        <div>
          <p className="eyebrow">YOUR WORKSPACE</p>
          <h1>仕事のしくみを、ここから。</h1>
          <p className="subtitle">業務のデータと画面を、ひとつのプロジェクトに。</p>
        </div>
        <div className="heading-actions">
          <button className="button secondary" onClick={() => setRestoring(true)}>
            バックアップから復元
          </button>
          <button className="button secondary" onClick={() => setImporting(true)}>
            <Icon name="folder" />
            旧X-TEAを取り込む
          </button>
          <button className="button primary" onClick={() => setDialog(true)}>
            <Icon name="plus" />
            新規プロジェクト
          </button>
        </div>
      </div>
      {error && (
        <Notice>
          {error}{' '}
          <button className="text-button" onClick={() => setRetry((value) => value + 1)}>
            再読み込み
          </button>
        </Notice>
      )}
      {unreadable.length > 0 && (
        <Notice>
          {unreadable.length}
          件のプロジェクトを読み込めませんでした。保存先の定義ファイルを確認してください。
        </Notice>
      )}
      <section className="starter platform-intro">
        <div className="starter-copy">
          <span className="pill">MODELER / EDITOR / DRIVER</span>
          <h2>
            設計したモデルが、
            <br />
            自分のアプリになる。
          </h2>
          <p>
            データのつながりを描き、画面とルールを定義。
            <br />
            新しく作る業務も、取り込んだ業務も、このワークスペースで。
          </p>
          <button className="button primary" onClick={() => setDialog(true)}>
            モデルづくりを始める
            <Icon name="arrow" />
          </button>
        </div>
        <ol className="platform-steps">
          <li>
            <span>01</span>
            <div>
              <strong>モデルを設計</strong>
              <p>テーブル・項目・キー・関連を図で整理</p>
            </div>
          </li>
          <li>
            <span>02</span>
            <div>
              <strong>画面とルールを定義</strong>
              <p>一覧・入力項目・メニューを組み立てる</p>
            </div>
          </li>
          <li>
            <span>03</span>
            <div>
              <strong>アプリとして使う</strong>
              <p>保存した実行定義から画面を開く</p>
            </div>
          </li>
        </ol>
      </section>
      <section className="projects-section" aria-labelledby="projects-heading">
        <div className="section-heading">
          <h2 id="projects-heading">
            プロジェクト <span className="count">{projects.length}</span>
          </h2>
          <label className="search-box">
            <Icon name="search" />
            <input
              aria-label="プロジェクトを検索"
              placeholder="プロジェクトを検索"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>
        </div>
        {loading ? (
          <Loading />
        ) : filtered.length > 0 ? (
          <div className="project-grid">
            {filtered.map((project) => (
              <a className="project-card" key={project.id} href={'#/projects/' + project.id}>
                <div className="project-card-top">
                  <span className={'project-icon ' + project.template}>
                    <Icon
                      name={
                        project.template === 'legacy'
                          ? 'code'
                          : project.template === 'department'
                            ? 'table'
                            : 'folder'
                      }
                      size={23}
                    />
                  </span>
                  <Icon name="arrow" />
                </div>
                <h3>{project.name}</h3>
                <p>{project.description || '新しい業務のためのワークスペース'}</p>
                <div className="project-card-footer">
                  <span>
                    {project.template === 'legacy'
                      ? '旧X-TEA定義'
                      : project.template === 'department'
                        ? '旧Webプロジェクト'
                        : 'Webプロジェクト'}
                  </span>
                  <time dateTime={project.createdAt}>
                    {new Date(project.createdAt).toLocaleDateString('ja-JP')} 作成
                  </time>
                </div>
              </a>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <span className="empty-icon">
              <Icon name="folder" size={27} />
            </span>
            <h3>
              {search ? '一致するプロジェクトがありません' : '最初のプロジェクトをつくりましょう'}
            </h3>
            <p>
              {search
                ? '名前や説明に含まれる言葉で検索できます。'
                : 'サンプルで試すか、新しく作成して始められます。'}
            </p>
            {!search && (
              <button className="text-button" onClick={() => setDialog(true)}>
                新規プロジェクトを作成 <Icon name="arrow" size={16} />
              </button>
            )}
          </div>
        )}
      </section>
      <p className="page-footnote">
        開発プレビュー：モデルと画面の設計、基本的な一覧・単票の実行に対応しています。旧X-TEAの全機能との互換性は実装中です。
      </p>
      {dialog && <NewProject onClose={() => setDialog(false)} onCreate={create} />}
      {importing && <ImportProject onClose={() => setImporting(false)} />}
      {restoring && <RestoreBackup onClose={() => setRestoring(false)} />}
    </div>
  );
}

function NewProject({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (input: ProjectInput) => Promise<void>;
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFields({});
    try {
      await onCreate({ name, description });
    } catch (error) {
      setError(errorMessage(error));
      if (error instanceof ApiError) setFields(error.fields);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="新規プロジェクト" onClose={onClose} busy={busy}>
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="form-intro">まずは名前を決めましょう。このPCに保存されます。</p>
        {error && <Notice>{error}</Notice>}
        <fieldset disabled={busy} className="form-fields">
          <label>
            プロジェクト名 <span className="required">必須</span>
            <input
              autoFocus
              required
              maxLength={80}
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="例：自分の受注管理"
              aria-invalid={!!fields.name}
              aria-describedby={fields.name ? 'project-name-error' : undefined}
            />
            {fields.name && (
              <small id="project-name-error" className="field-error">
                {fields.name}
              </small>
            )}
          </label>
          <label>
            説明 <span className="optional">任意</span>
            <textarea
              rows={2}
              maxLength={240}
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              placeholder="どんな業務で使うプロジェクトですか？"
            />
          </label>
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button className="button primary" disabled={busy || !name.trim()}>
            {busy ? '作成しています…' : '作成する'}
            <Icon name="arrow" />
          </button>
        </div>
      </form>
    </Modal>
  );
}
