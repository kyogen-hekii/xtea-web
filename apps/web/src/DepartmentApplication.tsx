import { useEffect, useState, type FormEvent } from 'react';
import type {
  RuntimeDefinition,
  RuntimeWorkspace,
  RuntimeRecord,
  RuntimeList,
  RuntimeDetail,
} from '@xtea/model';
import { api, ApiError, errorMessage, readResponse } from './api';
import { Icon, Loading, Modal, Notice } from './components';
import { RuntimeTable } from './RuntimeTable';

const endpoint = api.api.projects[':id'].runtime;
type Action =
  | { type: 'detail'; key: string }
  | { type: 'edit' | 'copy' | 'delete'; record: RuntimeRecord }
  | { type: 'create' };
export function DepartmentApplication({
  id,
  workspace,
  onChanged,
}: {
  id: string;
  workspace: RuntimeWorkspace;
  onChanged: () => void;
}) {
  const definition = workspace.definition!;
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState(definition.sort);
  const [result, setResult] = useState<RuntimeList>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [action, setAction] = useState<Action>();
  const [catalogSearch, setCatalogSearch] = useState('');
  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const timer = setTimeout(() => {
      void endpoint.departments
        .$get({
          param: { id },
          query: { search, offset: String(offset), sort: sort.source, direction: sort.direction },
        })
        .then(readResponse)
        .then((data) => {
          if (active) {
            setResult(data);
            setLoading(false);
          }
        })
        .catch((error) => {
          if (active) {
            setError(errorMessage(error));
            setLoading(false);
          }
        });
    }, 180);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, search, offset, sort, refresh]);
  function changed(message: string) {
    setNotice(message);
    setAction(undefined);
    setSearch('');
    setOffset(0);
    setRefresh((value) => value + 1);
    onChanged();
  }
  return (
    <section className="business-workspace">
      <div className="business-summary">
        <div>
          <span className="stat-icon">
            <Icon name="grid" />
          </span>
          <span>
            登録されている部門
            <strong>
              {workspace.stats.departments}
              <small>部門</small>
            </strong>
          </span>
        </div>
        <div>
          <span className="stat-icon">
            <Icon name="users" />
          </span>
          <span>
            参照できる従業員
            <strong>
              {workspace.stats.employees}
              <small>人</small>
            </strong>
          </span>
        </div>
        <div className="summary-status">
          <span className="status-dot" />
          <span>
            このPCに保存<strong>変更は自動で記録</strong>
          </span>
        </div>
      </div>
      <div className="business-heading">
        <div>
          <span className="eyebrow">ORGANIZATION</span>
          <h2>{definition.title}</h2>
          <p>部門の情報と管理者をまとめて管理します。</p>
        </div>
        <button className="button primary" onClick={() => setAction({ type: 'create' })}>
          <Icon name="plus" />
          部門を追加
        </button>
      </div>
      {notice && (
        <div className="success-notice" role="status">
          <Icon name="check" />
          {notice}
          <button className="icon-button" aria-label="通知を閉じる" onClick={() => setNotice('')}>
            <Icon name="close" size={14} />
          </button>
        </div>
      )}
      {error && (
        <Notice>
          {error}
          <button className="button secondary" onClick={() => setRefresh((value) => value + 1)}>
            再読み込み
          </button>
        </Notice>
      )}
      <div className="business-list">
        <div className="business-toolbar">
          <label className="search-box">
            <Icon name="search" size={17} />
            <input
              aria-label="部門名で検索"
              placeholder="部門名で検索…"
              value={search}
              maxLength={100}
              onChange={(event) => {
                setSearch(event.target.value);
                setOffset(0);
              }}
            />
          </label>
          <span className="muted">{result ? result.total + ' 件' : ''}</span>
          <button
            className="icon-button"
            aria-label="一覧を再読み込み"
            onClick={() => {
              setRefresh((value) => value + 1);
              onChanged();
            }}
          >
            <Icon name="refresh" size={17} />
          </button>
        </div>
        {loading ? (
          <Loading />
        ) : (
          result && (
            <>
              <RuntimeTable
                columns={definition.columns}
                records={result.records}
                sort={sort}
                onSort={(source) => {
                  setSort({
                    source,
                    direction: source === sort.source && sort.direction === 'asc' ? 'desc' : 'asc',
                  });
                  setOffset(0);
                }}
                onOpen={(key) => setAction({ type: 'detail', key })}
              />
              {result.records.length === 0 && (
                <div className="business-empty">
                  <Icon name="search" size={26} />
                  <h3>{search ? '一致する部門がありません' : '最初の部門を登録しましょう'}</h3>
                  <p>
                    {search
                      ? '検索する名前を変えてみてください。'
                      : '部門名と管理者を選ぶだけで登録できます。'}
                  </p>
                  {search && (
                    <button className="button secondary" onClick={() => setSearch('')}>
                      検索を解除
                    </button>
                  )}
                </div>
              )}
              <div className="records-pagination">
                <span>
                  {result.total
                    ? `${offset + 1}–${Math.min(offset + result.limit, result.total)} / ${result.total} 件`
                    : '0 件'}
                </span>
                <div>
                  <button
                    className="button secondary"
                    disabled={offset === 0}
                    onClick={() => setOffset(Math.max(0, offset - result.limit))}
                  >
                    前へ
                  </button>
                  <button
                    className="button secondary"
                    disabled={offset + result.limit >= result.total}
                    onClick={() => setOffset(offset + result.limit)}
                  >
                    次へ
                  </button>
                </div>
              </div>
            </>
          )
        )}
      </div>
      <div className="business-bottom">
        <section className="activity-panel">
          <div className="section-heading">
            <h3>最近の変更</h3>
            <Icon name="clock" size={17} />
          </div>
          {workspace.activities.length ? (
            <ul>
              {workspace.activities.map((activity) => (
                <li key={activity.id}>
                  <span className={'activity-mark ' + activity.operation}>
                    <Icon
                      name={
                        activity.operation === 'create'
                          ? 'plus'
                          : activity.operation === 'delete'
                            ? 'close'
                            : 'check'
                      }
                      size={13}
                    />
                  </span>
                  <div>
                    <strong>{activity.name}</strong>
                    <p>
                      {activity.key} ·{' '}
                      {
                        {
                          create: '追加しました',
                          update: '更新しました',
                          delete: '削除しました',
                          design: '画面を更新しました',
                        }[activity.operation]
                      }
                    </p>
                  </div>
                  <time dateTime={activity.at}>
                    {new Date(activity.at).toLocaleString('ja-JP', {
                      month: 'numeric',
                      day: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </time>
                </li>
              ))}
            </ul>
          ) : (
            <p className="activity-empty">追加・編集した内容がここに表示されます。</p>
          )}
        </section>
        <aside className="business-guide">
          <Icon name="leaf" size={25} />
          <h3>仕組みも、少しずつ自分のものに。</h3>
          <p>
            この一覧や入力項目は、取り込んだ定義から作られています。使いながら、仕事に合う画面へ整えていけます。
          </p>
          <a href={`#/projects/${id}/definitions`}>
            もとの定義を見る
            <Icon name="arrow" size={15} />
          </a>
        </aside>
      </div>
      <details className="function-catalog">
        <summary>
          取り込んだ機能と対応状況{' '}
          <span>
            {workspace.functions.filter((fn) => fn.available).length} / {workspace.functions.length}{' '}
            機能に対応
          </span>
        </summary>
        <p>現在は部門一覧・編集に対応しています。ほかの機能は定義を保持し、順次実装します。</p>
        <label className="search-box">
          <Icon name="search" size={16} />
          <input
            value={catalogSearch}
            onChange={(event) => setCatalogSearch(event.target.value)}
            placeholder="機能名・識別子で検索"
            aria-label="取り込み機能を検索"
          />
        </label>
        <ul>
          {workspace.functions
            .filter((fn) =>
              (fn.name + fn.id).toLocaleLowerCase().includes(catalogSearch.toLocaleLowerCase()),
            )
            .slice(0, 30)
            .map((fn) => (
              <li key={fn.id}>
                <span>
                  <strong>{fn.name}</strong>
                  <small>
                    {fn.id} · {fn.type}
                  </small>
                </span>
                <span className={fn.available ? 'pill' : 'pill neutral'}>
                  {fn.available ? '利用できます' : '定義を保存済み'}
                </span>
              </li>
            ))}
        </ul>
        <p className="muted">検索結果の先頭30件を表示しています。</p>
      </details>
      {action?.type === 'detail' && (
        <DepartmentDetail
          key={action.key}
          id={id}
          definition={definition}
          code={action.key}
          onClose={() => setAction(undefined)}
          onAction={setAction}
        />
      )}
      {(action?.type === 'create' || action?.type === 'edit' || action?.type === 'copy') && (
        <DepartmentForm
          key={action.type}
          id={id}
          definition={definition}
          record={'record' in action ? action.record : undefined}
          mode={action.type}
          onClose={() => setAction(undefined)}
          onSaved={() => changed('部門を保存しました。')}
        />
      )}
      {action?.type === 'delete' && (
        <DeleteDepartment
          id={id}
          record={action.record}
          onClose={() => setAction({ type: 'detail', key: action.record.key })}
          onDeleted={() => changed('部門を削除しました。')}
        />
      )}
    </section>
  );
}

function DepartmentDetail({
  id,
  definition,
  code,
  onClose,
  onAction,
}: {
  id: string;
  definition: RuntimeDefinition;
  code: string;
  onClose: () => void;
  onAction: (action: Action) => void;
}) {
  const [detail, setDetail] = useState<RuntimeDetail>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void endpoint.departments[':code']
      .$get({ param: { id, code } })
      .then(readResponse)
      .then((data) => {
        if (active) setDetail(data);
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [id, code]);
  const yearMonth = (value: string) =>
    value === '999912' ? '期限なし' : value.slice(0, 4) + '/' + value.slice(4);
  return (
    <Modal title="部門の詳細" onClose={onClose}>
      {error ? (
        <Notice>{error}</Notice>
      ) : !detail ? (
        <Loading />
      ) : (
        <>
          <div className="detail-identity">
            <span className="feature-icon">
              <Icon name="grid" size={24} />
            </span>
            <div>
              <span className="record-code">{detail.record.key}</span>
              <h3>{detail.record.values['AT010.TXBUMON']}</h3>
            </div>
          </div>
          <dl className="business-detail-fields">
            {definition.fields
              .filter((field) => !field.primaryKey && field.id !== 'TXBUMON')
              .map((field) => (
                <div key={field.id}>
                  <dt>{field.label}</dt>
                  <dd>
                    {field.control === 'reference' ? (
                      <>
                        {detail.record.values['AT020.TXKANJI'] || '参照先なし'}
                        <small>{detail.record.values[field.source]}</small>
                      </>
                    ) : (
                      detail.record.values[field.source] || '—'
                    )}
                  </dd>
                </div>
              ))}
          </dl>
          <div className="detail-actions">
            <button
              className="button primary"
              onClick={() => onAction({ type: 'edit', record: detail.record })}
            >
              <Icon name="edit" />
              編集する
            </button>
            <button
              className="button secondary"
              onClick={() => onAction({ type: 'copy', record: detail.record })}
            >
              <Icon name="copy" />
              複製して追加
            </button>
            <button
              className="button danger-text"
              onClick={() => onAction({ type: 'delete', record: detail.record })}
            >
              削除
            </button>
          </div>
          <div className="related-information">
            <h3>関連する情報</h3>
            <p className="muted">所属と部門階層の登録履歴です。</p>
            {[
              { title: '上位部門', rows: detail.parents, count: detail.references.hierarchy },
              { title: '下位部門', rows: detail.children, count: detail.references.children },
            ].map((group) => (
              <section key={group.title}>
                <h4>
                  {group.title}
                  <span>{group.count}件</span>
                </h4>
                {group.rows.length ? (
                  group.rows.map((row, index) => (
                    <div className="related-row" key={index}>
                      <button
                        className="text-link"
                        onClick={() => onAction({ type: 'detail', key: row.code })}
                      >
                        {row.name || row.code}
                      </button>
                      <span>
                        {yearMonth(row.from)} → {yearMonth(row.until)}
                      </span>
                    </div>
                  ))
                ) : (
                  <p>登録されていません。</p>
                )}
                {group.count > 100 && <p>先頭100件を表示しています。</p>}
              </section>
            ))}
            <section>
              <h4>
                所属履歴<span>{detail.references.memberships}件</span>
              </h4>
              {detail.memberships.length ? (
                detail.memberships.map((row, index) => (
                  <div className="related-row" key={index}>
                    <span>
                      {row.name || row.employee}
                      <small>{row.employee}</small>
                    </span>
                    <span>{yearMonth(row.from)}から</span>
                  </div>
                ))
              ) : (
                <p>登録されていません。</p>
              )}
              {detail.references.memberships > 100 && <p>先頭100件を表示しています。</p>}
            </section>
          </div>
        </>
      )}
    </Modal>
  );
}

function DepartmentForm({
  id,
  definition,
  record,
  mode,
  onClose,
  onSaved,
}: {
  id: string;
  definition: RuntimeDefinition;
  record?: RuntimeRecord;
  mode: 'create' | 'edit' | 'copy';
  onClose: () => void;
  onSaved: () => void;
}) {
  const initial = (row?: RuntimeRecord): Record<string, string | null> =>
    Object.fromEntries(
      definition.fields.map((field) => [
        field.id,
        mode === 'copy' && field.primaryKey ? '' : (row?.values[field.source] ?? ''),
      ]),
    );
  const [values, setValues] = useState<Record<string, string | null>>(() => {
    const draft = initial(record);
    if (record)
      for (const field of definition.fields)
        if (!field.required && record.values[field.source] === null) draft[field.id] = null;
    return draft;
  });
  const [revision, setRevision] = useState(record?.revision ?? '');
  const [managerName, setManagerName] = useState(record?.values['AT020.TXKANJI'] ?? '');
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    setFields({});
    try {
      if (mode === 'edit')
        await readResponse(
          await endpoint.departments[':code'].$put({
            param: { id, code: record!.key },
            json: { values, revision },
          }),
        );
      else
        await readResponse(await endpoint.departments.$post({ param: { id }, json: { values } }));
      onSaved();
    } catch (error) {
      setError(errorMessage(error));
      if (error instanceof ApiError) setFields(error.fields);
    } finally {
      setBusy(false);
    }
  }
  async function reload() {
    setBusy(true);
    try {
      const latest = await readResponse(
        await endpoint.departments[':code'].$get({ param: { id, code: record!.key } }),
      );
      setValues(
        Object.fromEntries(
          definition.fields.map((field) => [field.id, latest.record.values[field.source] ?? null]),
        ),
      );
      setRevision(latest.record.revision);
      setManagerName(latest.record.values['AT020.TXKANJI'] ?? '');
      setError('');
      setFields({});
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={
        mode === 'edit' ? '部門を編集' : mode === 'copy' ? '複製して新しい部門を追加' : '部門を追加'
      }
      onClose={onClose}
      busy={busy}
    >
      <form
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        <p className="form-intro">
          {mode === 'edit'
            ? '内容を変更して保存してください。部門コードは変更できません。'
            : '部門の名前と、その管理者を登録します。'}
        </p>
        {error && (
          <Notice>
            {error}
            {error.includes('別の画面') && (
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  void reload();
                }}
              >
                入力を破棄して最新を読み直す
              </button>
            )}
          </Notice>
        )}
        <fieldset className="form-fields" disabled={busy}>
          {definition.fields.map((field) => (
            <div className="runtime-form-field" key={field.id}>
              <label htmlFor={'runtime-' + field.id}>
                {field.label}
                {field.required && <span className="required">必須</span>}
              </label>
              {field.control === 'reference' ? (
                <>
                  <button
                    type="button"
                    id={'runtime-' + field.id}
                    className="reference-picker"
                    aria-label="管理者を選ぶ"
                    aria-expanded={choosing}
                    onClick={() => setChoosing(!choosing)}
                  >
                    <span>
                      {values[field.id] ? (
                        <>
                          <strong>{managerName || values[field.id]}</strong>
                          <small>{values[field.id]}</small>
                        </>
                      ) : (
                        '従業員から選択してください'
                      )}
                    </span>
                    <Icon name="search" />
                  </button>
                  {choosing && (
                    <EmployeePicker
                      id={id}
                      onSelect={(employee) => {
                        setValues({ ...values, [field.id]: employee.key });
                        setManagerName(employee.name);
                        setChoosing(false);
                      }}
                    />
                  )}
                </>
              ) : field.control === 'textarea' ? (
                <textarea
                  id={'runtime-' + field.id}
                  value={values[field.id] ?? ''}
                  maxLength={field.maxLength}
                  rows={3}
                  required={field.required}
                  aria-invalid={!!fields[field.id]}
                  aria-describedby={fields[field.id] ? 'error-' + field.id : undefined}
                  onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                />
              ) : (
                <input
                  id={'runtime-' + field.id}
                  value={values[field.id] ?? ''}
                  maxLength={field.maxLength}
                  required={field.required}
                  disabled={busy || (mode === 'edit' && field.primaryKey)}
                  aria-invalid={!!fields[field.id]}
                  aria-describedby={fields[field.id] ? 'error-' + field.id : undefined}
                  autoFocus={field.primaryKey && mode !== 'edit'}
                  onChange={(event) => setValues({ ...values, [field.id]: event.target.value })}
                />
              )}
              {fields[field.id] && (
                <p className="field-error" id={'error-' + field.id}>
                  {fields[field.id]}
                </p>
              )}
              {field.primaryKey && mode !== 'edit' && (
                <p className="field-hint">{field.maxLength}文字まで。登録後は変更できません。</p>
              )}
            </div>
          ))}
        </fieldset>
        <div className="modal-actions">
          <button type="button" className="button secondary" disabled={busy} onClick={onClose}>
            キャンセル
          </button>
          <button className="button primary" disabled={busy}>
            <Icon name="check" />
            {busy ? '保存しています…' : '保存する'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function EmployeePicker({
  id,
  onSelect,
}: {
  id: string;
  onSelect: (employee: { key: string; name: string }) => void;
}) {
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<{
    employees: { key: string; name: string }[];
    total: number;
    limit: number;
  }>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setError('');
    const timer = setTimeout(() => {
      void endpoint.employees
        .$get({ param: { id }, query: { search, offset: String(offset) } })
        .then(readResponse)
        .then((data) => {
          if (active) setResult(data);
        })
        .catch((error) => {
          if (active) setError(errorMessage(error));
        });
    }, 150);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [id, search, offset]);
  return (
    <div className="employee-picker">
      <label className="search-box">
        <Icon name="search" size={16} />
        <input
          aria-label="従業員を検索"
          autoFocus
          value={search}
          maxLength={100}
          placeholder="名前・従業員番号で検索"
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
        />
      </label>
      {error ? (
        <Notice>{error}</Notice>
      ) : !result ? (
        <Loading />
      ) : (
        <>
          <div className="employee-options">
            {result.employees.map((employee) => (
              <button key={employee.key} type="button" onClick={() => onSelect(employee)}>
                <span className="employee-avatar" aria-hidden="true">
                  {employee.name.slice(0, 1)}
                </span>
                <span>
                  <strong>{employee.name}</strong>
                  <small>{employee.key}</small>
                </span>
                <Icon name="plus" size={15} />
              </button>
            ))}
            {result.total === 0 && <p className="entity-empty">一致する従業員がいません。</p>}
          </div>
          <div className="employee-pages">
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              前へ
            </button>
            <small>{result.total}人</small>
            <button
              type="button"
              disabled={offset + 50 >= result.total}
              onClick={() => setOffset(offset + 50)}
            >
              次へ
            </button>
          </div>
        </>
      )}
    </div>
  );
}

function DeleteDepartment({
  id,
  record,
  onClose,
  onDeleted,
}: {
  id: string;
  record: RuntimeRecord;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function remove() {
    setBusy(true);
    try {
      await readResponse(
        await endpoint.departments[':code'].$delete({
          param: { id, code: record.key },
          json: { revision: record.revision },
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
        <strong>{record.values['AT010.TXBUMON']}</strong>（{record.key}
        ）を削除します。所属や部門階層で参照されている部門は削除できません。
      </p>
      {error && <Notice>{error}</Notice>}
      <div className="modal-actions">
        <button className="button secondary" disabled={busy} onClick={onClose}>
          戻る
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
