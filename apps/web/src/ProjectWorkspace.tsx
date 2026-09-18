import { useEffect, useState, type FormEvent } from 'react';
import type { Department, Project, Definition } from '@xtea/model';
import { api, readResponse, errorMessage, ApiError } from './api';
import { Icon, Modal, Notice, Loading } from './components';
import { LegacyApplication } from './LegacyApplication';

export type ProjectSection = 'data' | 'schema' | 'definitions' | 'migration' | 'designer';
export function ProjectWorkspace({ id, section }: { id: string; section: ProjectSection }) {
  const [project, setProject] = useState<Project>();
  const [definition, setDefinition] = useState<Definition>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api.api.projects[':id']
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) {
          setProject(data.project);
          setDefinition(data.definition);
        }
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id]);
  return (
    <div className="page workspace-page">
      <a href="#/" className="back-link">
        <Icon name="back" size={16} />
        プロジェクト一覧
      </a>
      {error ? (
        <Notice>{error}</Notice>
      ) : !project || !definition ? (
        <Loading />
      ) : (
        <>
          <div className="page-heading">
            <div>
              <p className="eyebrow">PROJECT</p>
              <h1>{project.name}</h1>
              <p className="subtitle">
                {project.template === 'legacy' &&
                project.description === '旧X-TEAの定義を取り込んだプロジェクト'
                  ? '業務の操作と画面づくりを、ひとつの場所で。'
                  : project.description || 'ここから、あなたの業務をかたちに。'}
              </p>
            </div>
            <span className="pill neutral">
              {project.template === 'legacy'
                ? '業務ワークスペース'
                : project.template === 'department'
                  ? '部門サンプル'
                  : '新規プロジェクト'}
            </span>
          </div>
          {project.template === 'legacy' ? (
            <LegacyApplication id={id} section={section} />
          ) : project.template === 'department' ? (
            <>
              <nav className="tabs" aria-label="プロジェクトの表示">
                <a href={'#/projects/' + id} aria-current={section === 'data' ? 'page' : undefined}>
                  <Icon name="table" />
                  データを操作
                </a>
                <a
                  href={'#/projects/' + id + '/schema'}
                  aria-current={section === 'schema' ? 'page' : undefined}
                >
                  <Icon name="code" />
                  データ定義を見る
                </a>
              </nav>
              {section === 'data' ? (
                <Departments id={id} />
              ) : (
                <section className="definition-section">
                  <div className="section-heading">
                    <div>
                      <h2>部門のデータ定義</h2>
                      <p className="muted">部門を構成する項目と、入力の条件です。</p>
                    </div>
                    <span className="pill neutral">閲覧のみ</span>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>項目名</th>
                          <th>識別子</th>
                          <th>型・長さ</th>
                          <th>役割</th>
                          <th>入力</th>
                        </tr>
                      </thead>
                      <tbody>
                        {definition.tables[0]?.fields.map((field) => (
                          <tr key={field.id}>
                            <td>
                              <strong>{field.name}</strong>
                            </td>
                            <td>
                              <code>{field.id}</code>
                            </td>
                            <td>文字列 / {field.maxLength}文字</td>
                            <td>
                              {
                                { key: '主キー', reference: '部門への参照', value: '値' }[
                                  field.role
                                ]
                              }
                            </td>
                            <td>{field.required ? '必須' : '任意'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <p className="page-footnote">
                    サンプルの定義は閲覧のみです。項目や画面の定義編集は今後追加します。
                  </p>
                </section>
              )}
              <p className="page-footnote">
                Web版の操作確認用に作成したサンプルです。旧X-TEAのデータ・業務ルールはまだ取り込んでいません。
              </p>
            </>
          ) : (
            <div className="empty-state blank-project">
              <span className="empty-icon">
                <Icon name="check" size={27} />
              </span>
              <h2>プロジェクトを保存しました</h2>
              <p>
                次回もプロジェクト一覧から開けます。
                <br />
                空のプロジェクトへの定義追加は、今後の開発で対応します。
              </p>
              <a className="button secondary" href="#/">
                一覧に戻る
              </a>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function Departments({ id }: { id: string }) {
  const [rows, setRows] = useState<Department[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Department | 'new'>();
  const [deleting, setDeleting] = useState<Department>();
  const [retry, setRetry] = useState(0);
  const route = api.api.projects[':id'].departments;
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    void route
      .$get({ param: { id } })
      .then(readResponse)
      .then((data) => {
        if (active) setRows(data.departments);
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
  }, [id, retry]);
  const filtered = rows.filter((row) =>
    (row.name + row.code + row.notes).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  function changed(message: string) {
    setEditing(undefined);
    setDeleting(undefined);
    setNotice(message);
    setRetry((value) => value + 1);
  }
  return (
    <section className="department-section">
      <div className="section-heading">
        <div>
          <h2>
            部門 <span className="count">{rows.length}</span>
          </h2>
          <p className="muted">部門の情報と、上位部門のつながりを管理します。</p>
        </div>
        <button
          className="button primary"
          onClick={() => {
            setNotice('');
            setEditing('new');
          }}
          disabled={loading}
        >
          <Icon name="plus" />
          部門を追加
        </button>
      </div>
      {notice && (
        <div className="success-notice" role="status">
          <Icon name="check" size={16} />
          {notice}
        </div>
      )}
      {error && <Notice>{error}</Notice>}
      <div className="table-toolbar">
        <label className="search-box">
          <Icon name="search" />
          <input
            aria-label="部門を検索"
            placeholder="部門名・コードで検索"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <button
          className="button subtle"
          disabled={loading}
          onClick={() => setRetry((value) => value + 1)}
        >
          <Icon name="refresh" size={16} />
          再読み込み
        </button>
      </div>
      {loading ? (
        <Loading />
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th className="code-column">コード</th>
                <th>部門名</th>
                <th>上位部門</th>
                <th>メモ</th>
                <th>
                  <span className="sr-only">操作</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((row) => (
                <tr key={row.code}>
                  <td>
                    <code>{row.code}</code>
                  </td>
                  <td>
                    <button className="row-name" onClick={() => setEditing(row)}>
                      {row.name}
                    </button>
                  </td>
                  <td>
                    {row.parentCode ? (
                      <span className="parent-tag">
                        {rows.find((parent) => parent.code === row.parentCode)?.name ??
                          row.parentCode}
                      </span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="notes-cell">{row.notes || '—'}</td>
                  <td className="row-actions">
                    <button
                      className="text-button"
                      onClick={() => setEditing(row)}
                      aria-label={row.name + 'を編集'}
                    >
                      編集
                    </button>
                    <button
                      className="text-button delete-link"
                      onClick={() => setDeleting(row)}
                      aria-label={row.name + 'を削除'}
                    >
                      削除
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length === 0 && (
            <div className="table-empty">
              {search
                ? '検索に一致する部門はありません。'
                : '部門がありません。「部門を追加」から登録できます。'}
            </div>
          )}
          <div className="table-footer">
            {filtered.length}件を表示<span>変更は保存ボタンで確定します</span>
          </div>
        </div>
      )}
      {editing && (
        <DepartmentForm
          id={id}
          original={editing === 'new' ? undefined : editing}
          rows={rows}
          onClose={() => setEditing(undefined)}
          onSaved={() => changed('部門を保存しました。')}
        />
      )}
      {deleting && (
        <DeleteDepartment
          id={id}
          row={deleting}
          onClose={() => setDeleting(undefined)}
          onDeleted={() => changed('部門を削除しました。')}
        />
      )}
    </section>
  );
}

function DepartmentForm({
  id,
  original,
  rows,
  onClose,
  onSaved,
}: {
  id: string;
  original?: Department;
  rows: Department[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const [code, setCode] = useState(original?.code ?? '');
  const [name, setName] = useState(original?.name ?? '');
  const [parentCode, setParentCode] = useState(original?.parentCode ?? '');
  const [notes, setNotes] = useState(original?.notes ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFields({});
    const route = api.api.projects[':id'].departments;
    try {
      const input = { name, parentCode: parentCode || null, notes };
      if (original)
        await readResponse(
          await route[':code'].$put({
            param: { id, code: original.code },
            json: { ...input, revision: original.revision },
          }),
        );
      else await readResponse(await route.$post({ param: { id }, json: { ...input, code } }));
      onSaved();
    } catch (error) {
      setError(errorMessage(error));
      if (error instanceof ApiError) setFields(error.fields);
    } finally {
      setBusy(false);
    }
  }
  const fieldError = (field: string) =>
    fields[field] && (
      <small className="field-error" id={field + '-error'}>
        {fields[field]}
      </small>
    );
  return (
    <Modal title={original ? '部門を編集' : '部門を追加'} onClose={onClose} busy={busy}>
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="form-intro">必要な情報を入力して、保存してください。</p>
        {error && <Notice>{error}</Notice>}
        <fieldset className="form-fields" disabled={busy}>
          <div className="form-row">
            <label>
              部門コード <span className="required">必須</span>
              <input
                autoFocus={!original}
                required
                maxLength={5}
                value={code}
                disabled={!!original}
                onChange={(event) => setCode(event.target.value.toUpperCase())}
                placeholder="例：OPS"
                aria-invalid={!!fields.code}
                aria-describedby="code-hint code-error"
              />
              <small id="code-hint" className="muted">
                英大文字・数字・_・-、5文字以内
              </small>
              {fieldError('code')}
            </label>
            <label>
              部門名 <span className="required">必須</span>
              <input
                autoFocus={!!original}
                required
                maxLength={30}
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="例：業務管理部"
                aria-invalid={!!fields.name}
                aria-describedby={fields.name ? 'name-error' : undefined}
              />
              {fieldError('name')}
            </label>
          </div>
          <label>
            上位部門 <span className="optional">任意</span>
            <select
              value={parentCode}
              onChange={(event) => setParentCode(event.target.value)}
              aria-invalid={!!fields.parentCode}
              aria-describedby={fields.parentCode ? 'parentCode-error' : undefined}
            >
              <option value="">上位部門なし</option>
              {rows
                .filter((row) => row.code !== original?.code)
                .map((row) => (
                  <option value={row.code} key={row.code}>
                    {row.name}（{row.code}）
                  </option>
                ))}
            </select>
            {fieldError('parentCode')}
          </label>
          <label>
            メモ <span className="optional">任意</span>
            <textarea
              rows={3}
              maxLength={300}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              placeholder="担当する業務など"
              aria-invalid={!!fields.notes}
              aria-describedby={fields.notes ? 'notes-error' : undefined}
            />
            {fieldError('notes')}
          </label>
        </fieldset>
        <div className="modal-actions">
          <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button className="button primary" disabled={busy || !code.trim() || !name.trim()}>
            {busy ? '保存しています…' : '保存する'}
            <Icon name="check" />
          </button>
        </div>
      </form>
    </Modal>
  );
}

function DeleteDepartment({
  id,
  row,
  onClose,
  onDeleted,
}: {
  id: string;
  row: Department;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    setBusy(true);
    setError('');
    try {
      await readResponse(
        await api.api.projects[':id'].departments[':code'].$delete({
          param: { id, code: row.code },
          json: { revision: row.revision },
        }),
      );
      onDeleted();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="部門を削除" onClose={onClose} busy={busy}>
      <p className="form-intro">
        <strong>
          {row.name}（{row.code}）
        </strong>
        を削除します。この操作は取り消せません。
      </p>
      {error && <Notice>{error}</Notice>}
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          キャンセル
        </button>
        <button
          className="button danger"
          disabled={busy}
          onClick={() => {
            void remove();
          }}
        >
          {busy ? '削除しています…' : '削除する'}
        </button>
      </div>
    </Modal>
  );
}
