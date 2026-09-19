import { useEffect, useState, type FormEvent } from 'react';
import {
  primaryKey,
  autoNumberId,
  fieldChoiceLabel,
  sourceField,
  applyFormPrompt,
  type AppPage,
  type AppRecord,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type ModelReference,
  type RecordValues,
  type ExecutionState,
} from '@xtea/model';
import { api, ApiError, errorMessage, readResponse } from './api';
import { Icon, Loading, Modal, Notice } from './components';
import { HeaderDetailRunner } from './HeaderDetailRunner';
import { MetadataFilters } from './MetadataFilters';
import { PromptButton } from './FunctionPrompt';
import { ScriptLauncher } from './ScriptLauncher';
import { ChoiceSelect, useFieldChoices } from './FieldChoices';

export function ApplicationRunner({
  id,
  activeRevision,
}: {
  id: string;
  activeRevision: number | null;
}) {
  const [active, setActive] = useState<{
    document: ModelDocument;
    revision: number;
    session: { id: string; startedAt: string };
    execution?: ExecutionState;
  }>();
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const [ended, setEnded] = useState(false);
  const [functionId, setFunctionId] = useState('');
  const [parameters, setParameters] = useState<RecordValues>();
  const [history, setHistory] = useState<{ id: string; key?: RecordValues }[]>([]);
  function navigate(next: string, key?: RecordValues) {
    setHistory([...history, { id: functionId, key: parameters }]);
    setFunctionId(next);
    setParameters(key);
  }
  function back() {
    const previous = history.at(-1);
    if (previous) {
      setFunctionId(previous.id);
      setParameters(previous.key);
      setHistory(history.slice(0, -1));
    } else setParameters(undefined);
  }
  const [menuId, setMenuId] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    if (!activeRevision) return;
    if (ended) return;
    let live = true;
    setError('');
    setActive(undefined);
    void api.api.projects[':id'].execute
      .$get({ param: { id } })
      .then(readResponse)
      .then((result) => {
        if (live) {
          setActive(result);
          setFunctionId(result.execution?.functionId ?? result.document.functions[0]?.id ?? '');
        }
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, activeRevision, sessionRefresh, ended]);
  if (!activeRevision)
    return (
      <div className="empty-state">
        <Icon name="monitor" size={36} />
        <h2>設計をアプリとして動かす</h2>
        <p>実行定義にテーブルと機能を作成し、「実行に適用」を選ぶとここから使えます。</p>
        <a className="button primary" href={'#/projects/' + id + '/modeler'}>
          モデルを設計する
        </a>
      </div>
    );
  if (ended)
    return (
      <div className="empty-state">
        <h2>セッションを終了しました</h2>
        <button className="button primary" onClick={() => setEnded(false)}>
          アプリを開く
        </button>
      </div>
    );
  if (error)
    return (
      <>
        <Notice>{error}</Notice>
        <button className="button subtle" onClick={() => setSessionRefresh((value) => value + 1)}>
          起動を再試行
        </button>
      </>
    );
  if (!active) return <Loading />;
  const fn = active.document.functions.find((item) => item.id === functionId);
  const menu = active.document.menus.find((item) => item.id === menuId);
  return (
    <section>
      {active.document.attributes.UserTable && (
        <p className="runtime-scope-note">
          個人用の実行セッションです。元の利用者認証・ユーザー属性はまだ利用できません。
        </p>
      )}
      <div className="studio-toolbar">
        <div>
          <p className="eyebrow">DRIVER</p>
          <h2>{active.document.name}</h2>
        </div>
        <span className="pill neutral">実行版 {active.revision}</span>
        <button
          className="button subtle"
          onClick={() => {
            void api.api.projects[':id'].execute.session
              .$delete({ param: { id }, json: {} })
              .then(readResponse)
              .then(() => {
                setActive(undefined);
                setEnded(true);
                setHistory([]);
                setParameters(undefined);
              })
              .catch((error) => setError(errorMessage(error)));
          }}
        >
          セッションを終了
        </button>
      </div>
      <div className="runner-layout">
        <aside className="function-browser">
          <select
            aria-label="実行メニュー"
            value={menuId}
            onChange={(event) => setMenuId(event.target.value)}
          >
            <option value="">すべての機能</option>
            {active.document.menus.map((menu) => (
              <option key={menu.id} value={menu.id}>
                {menu.name}
              </option>
            ))}
          </select>
          {active.document.functions
            .filter((item) => !menu || menu.functions.includes(item.id))
            .map((item) => (
              <button
                key={item.id}
                className={functionId === item.id ? 'selected' : ''}
                onClick={() => {
                  setFunctionId(item.id);
                  setParameters(undefined);
                  setHistory([]);
                }}
              >
                <strong>{item.name}</strong>
                <span>
                  <code>{item.id}</code>
                  <small>{item.type}</small>
                </span>
              </button>
            ))}
        </aside>
        {fn ? (
          <div className="runner-content">
            {history.length > 0 && (
              <button className="text-button" onClick={back}>
                ← 前の画面に戻る
              </button>
            )}
            {fn.type === 'XF000' || active.execution?.functionId === fn.id ? (
              <ScriptLauncher
                key={fn.id}
                id={id}
                fn={fn}
                document={active.document}
                definitionRevision={active.revision}
                parameters={parameters}
                initialState={active.execution?.functionId === fn.id ? active.execution : undefined}
              />
            ) : ['XF300', 'XF310'].includes(fn.type) ? (
              <HeaderDetailRunner
                key={fn.id + JSON.stringify(parameters)}
                id={id}
                document={active.document}
                fn={fn}
                definitionRevision={active.revision}
                initialKey={parameters}
                onNavigate={navigate}
                onBack={back}
              />
            ) : (
              <FunctionRunner
                key={fn.id + JSON.stringify(parameters)}
                id={id}
                document={active.document}
                fn={fn}
                definitionRevision={active.revision}
                onNavigate={navigate}
                initialKey={parameters}
              />
            )}
          </div>
        ) : (
          <div className="empty-state">
            <h3>機能がありません</h3>
            <p>「画面・ルールを設計」で画面を作成してください。</p>
          </div>
        )}
      </div>
    </section>
  );
}
function FunctionRunner({
  id,
  document,
  fn,
  definitionRevision,
  onNavigate,
  initialKey,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  onNavigate: (id: string, key?: RecordValues) => void;
  initialKey?: RecordValues;
}) {
  const [page, setPage] = useState<AppPage>();
  const [search, setSearch] = useState('');
  const [filterValues, setFilterValues] = useState<RecordValues>({});
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState('');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<
    | {
        fn: ModelFunction;
        key?: RecordValues;
        copy?: boolean;
      }
    | undefined
  >(fn.type === 'XF200' && initialKey ? { fn, key: initialKey } : undefined);
  const [message, setMessage] = useState('');
  const table = document.tables.find((item) => item.id === fn.table);
  const supported = ['XF100', 'XF200'].includes(fn.type);
  useEffect(() => {
    if (!supported) return;
    let live = true;
    setError('');
    setPage(undefined);
    const timer = window.setTimeout(() => {
      void api.api.projects[':id'].execute[':functionId'].records
        .$get({
          param: { id, functionId: fn.id },
          query: {
            search,
            offset: String(offset),
            ...(sort ? { sort } : {}),
            direction,
            filters: JSON.stringify(filterValues),
          },
        })
        .then(readResponse)
        .then((result) => {
          if (live) setPage(result);
        })
        .catch((error) => {
          if (live) setError(errorMessage(error));
        });
    }, 180);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, fn.id, supported, search, offset, sort, direction, refresh, filterValues]);
  if (!supported)
    return (
      <div className="empty-state">
        <h2>{fn.name}</h2>
        <Notice>{fn.type}の実行処理は未実装です。定義と原本は保持しています。</Notice>
      </div>
    );
  if (!table) return <Notice>機能が使用するテーブルが見つかりません。</Notice>;
  const form =
    fn.type === 'XF200'
      ? fn
      : document.functions.find((item) => item.type === 'XF200' && item.table === table.id);
  const columns = (fn.type === 'XF100' ? fn.columns : fn.fields).filter((field) => field.visible);
  const detailId = fn.attributes.DetailFunction ?? '';
  const detailTarget = document.functions.find((item) => item.id === detailId);
  const calls = fn.buttons
    .map((button) => ({ ...button, target: /^CALL\(([^;,()]+)\)$/.exec(button.action)?.[1] }))
    .map((button) => ({
      ...button,
      available: !!button.target && document.functions.some((item) => item.id === button.target),
    }));
  return (
    <div className="function-runtime">
      <div className="section-heading">
        <div>
          <h2>{fn.name}</h2>
          <p className="muted">{fn.description || table.name}</p>
        </div>
        {form && (
          <button className="button primary" onClick={() => setEditing({ fn: form })}>
            <Icon name="plus" />
            新規登録
          </button>
        )}
      </div>
      {message && (
        <p className="success-notice" role="status">
          {message}
        </p>
      )}
      <div className="table-toolbar">
        <label className="search-box">
          <Icon name="search" />
          <input
            aria-label="レコードを検索"
            placeholder="検索…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setOffset(0);
            }}
          />
        </label>
        <button className="button subtle" onClick={() => setRefresh((value) => value + 1)}>
          <Icon name="refresh" />
          再読み込み
        </button>
      </div>
      <MetadataFilters
        id={id}
        document={document}
        table={table}
        fields={fn.filters}
        values={filterValues}
        defaults={page?.filterDefaults}
        choices={page?.fieldChoices}
        onChange={(values) => {
          setFilterValues(values);
          setOffset(0);
        }}
      />
      {calls.length > 0 && (
        <div className="definition-tools">
          {calls.map((button, index) => (
            <button
              key={index}
              className="button secondary small"
              disabled={!button.available}
              title={button.available ? undefined : 'この操作の実行は未対応です: ' + button.action}
              onClick={() => {
                const target = document.functions.find((item) => item.id === button.target)!;
                if (target.type === 'XF200' && target.table === fn.table)
                  setEditing({ fn: target });
                else onNavigate(target.id);
              }}
            >
              {button.caption}
              {!button.available && '（未対応）'}
            </button>
          ))}
        </div>
      )}
      {error ? (
        <Notice>{error}</Notice>
      ) : !page ? (
        <Loading />
      ) : (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  {columns.map((column, index) => (
                    <th key={index}>
                      <button
                        className="text-button"
                        onClick={() => {
                          setSort(column.source);
                          setDirection(
                            sort === column.source && direction === 'asc' ? 'desc' : 'asc',
                          );
                        }}
                      >
                        {column.caption ||
                          sourceField(document, table, column.source)?.field.name ||
                          column.source}
                        {sort === column.source ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                  {(form || detailTarget) && <th>操作</th>}
                </tr>
              </thead>
              <tbody>
                {page.records.map((record) => (
                  <tr key={JSON.stringify(record.key)}>
                    {columns.map((column, index) => (
                      <td key={index}>
                        {fieldChoiceLabel(
                          page.fieldChoices?.[column.source],
                          record.values[column.source] ?? null,
                        ) ?? '—'}
                      </td>
                    ))}
                    {(form || detailTarget) && (
                      <td className="row-actions">
                        {detailTarget && (
                          <button
                            className="text-button"
                            onClick={() => onNavigate(detailTarget.id, record.key)}
                          >
                            詳細を開く
                          </button>
                        )}
                        {form && (
                          <>
                            <button
                              className="text-button"
                              onClick={() => setEditing({ fn: form, key: record.key })}
                            >
                              編集
                            </button>
                            <button
                              className="text-button"
                              onClick={() => setEditing({ fn: form, key: record.key, copy: true })}
                            >
                              複写
                            </button>
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {page.records.length === 0 && <div className="table-empty">データがありません。</div>}
          </div>
          <div className="pagination">
            <span>
              {page.total}件中 {page.total ? page.offset + 1 : 0}–
              {page.offset + page.records.length}件
            </span>
            <button
              className="button secondary small"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              前へ
            </button>
            <button
              className="button secondary small"
              disabled={offset + 50 >= page.total}
              onClick={() => setOffset(offset + 50)}
            >
              次へ
            </button>
          </div>
        </>
      )}
      {editing && (
        <RecordForm
          id={id}
          document={document}
          fn={editing.fn}
          definitionRevision={definitionRevision}
          recordKey={editing.key}
          copy={editing.copy}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            setRefresh((value) => value + 1);
            setMessage('データを保存しました。');
          }}
        />
      )}
    </div>
  );
}
export function RecordForm({
  id,
  document,
  fn,
  definitionRevision,
  recordKey,
  copy,
  initialValues,
  onClose,
  onSaved,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  recordKey?: RecordValues;
  copy?: boolean;
  initialValues?: RecordValues;
  onClose: () => void;
  onSaved: () => void;
}) {
  const table = document.tables.find((item) => item.id === fn.table)!;
  const [record, setRecord] = useState<AppRecord>();
  const [values, setValues] = useState<RecordValues>(initialValues ?? {});
  const [error, setError] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [picker, setPicker] = useState<ModelReference>();
  const choices = useFieldChoices(id, fn.id);
  const route = api.api.projects[':id'].execute[':functionId'];
  const param = { id, functionId: fn.id };
  useEffect(() => {
    if (!recordKey) return;
    let live = true;
    void route.record
      .$post({ param, json: recordKey })
      .then(readResponse)
      .then((record) => {
        if (!live) return;
        setRecord(record);
        setValues(
          Object.fromEntries(
            table.fields.map((field) => [
              field.id,
              copy && primaryKey(table).includes(field.id)
                ? ''
                : (record.values[table.id + '.' + field.id] ?? null),
            ]),
          ),
        );
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, fn.id]);
  async function save(event: FormEvent) {
    event.preventDefault();
    await write(false);
  }
  async function write(remove: boolean) {
    if (remove && !window.confirm('このレコードを削除しますか？')) return;
    setBusy(true);
    setError('');
    setFields({});
    try {
      const json = {
        definitionRevision,
        values: Object.fromEntries(
          Object.entries(values).filter(([key]) => table.fields.some((field) => field.id === key)),
        ),
        ...(record && !copy ? { key: record.key, revision: record.revision } : {}),
      };
      await readResponse(
        await (remove
          ? route.records.$delete({ param, json })
          : record && !copy
            ? route.records.$put({ param, json })
            : route.records.$post({ param, json })),
      );
      onSaved();
    } catch (error) {
      setError(errorMessage(error));
      if (error instanceof ApiError) setFields(error.fields);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={fn.name + (copy ? 'を複写' : recordKey ? 'を編集' : 'を登録')}
      busy={busy}
      onClose={onClose}
    >
      {error && <Notice>{error}</Notice>}
      {choices.error && <Notice>{choices.error}</Notice>}
      {(recordKey && !record) || !choices.value ? (
        !error && !choices.error ? (
          <Loading />
        ) : null
      ) : (
        <form
          onSubmit={(event) => {
            void save(event);
          }}
        >
          <fieldset disabled={busy} className="form-fields">
            {fn.fields
              .filter((item) => item.visible)
              .map((item, index) => {
                const resolved = sourceField(document, table, item.source);
                if (!resolved) return <Notice key={index}>項目がありません: {item.source}</Notice>;
                const field = resolved.field;
                const local =
                  resolved.table.id === table.id && item.source.startsWith(table.id + '.');
                const disabled =
                  ((!record || copy) && !!autoNumberId(field)) ||
                  !local ||
                  field.virtual ||
                  /(?:^|,)NO_EDIT(?:,|$)/.test(item.options) ||
                  (!!record && !copy && primaryKey(table).includes(field.id));
                const reference = table.references.find(
                  (ref) => ref.fields.includes(field.id) || ref.fields.includes(item.source),
                );
                return (
                  <label key={index}>
                    {item.caption || field.name}
                    {!field.nullable && local && !disabled && (
                      <span className="required">必須</span>
                    )}
                    {local && (!record || copy) && autoNumberId(field) && (
                      <span className="muted"> 保存時に採番</span>
                    )}
                    <div className="reference-input">
                      {choices.value?.header[item.source] ? (
                        <ChoiceSelect
                          choices={choices.value.header[item.source]!}
                          aria-label={item.caption || field.name}
                          value={
                            local
                              ? values[field.id]
                              : (values[item.source] ?? record?.values[item.source])
                          }
                          disabled={disabled}
                          required={!field.nullable && local && !disabled}
                          onChange={(value) => setValues({ ...values, [field.id]: value })}
                        />
                      ) : field.type === 'LONG VARCHAR' ||
                        (field.type === 'VARCHAR' && field.size > 150) ? (
                        <textarea
                          placeholder={
                            (!record || copy) && autoNumberId(field) ? '保存時に採番' : undefined
                          }
                          aria-label={item.caption || field.name}
                          rows={3}
                          value={
                            (local
                              ? values[field.id]
                              : (values[item.source] ?? record?.values[item.source])) ?? ''
                          }
                          disabled={disabled}
                          required={!field.nullable && local && !disabled}
                          maxLength={field.size || undefined}
                          onChange={(event) =>
                            setValues({
                              ...values,
                              [field.id]: event.target.value || (field.nullable ? null : ''),
                            })
                          }
                          aria-invalid={!!fields[field.id]}
                        />
                      ) : (
                        <input
                          placeholder={
                            (!record || copy) && autoNumberId(field) ? '保存時に採番' : undefined
                          }
                          aria-label={item.caption || field.name}
                          type={field.type === 'DATE' ? 'date' : 'text'}
                          value={
                            (local
                              ? values[field.id]
                              : (values[item.source] ?? record?.values[item.source])) ?? ''
                          }
                          disabled={disabled}
                          required={!field.nullable && local && !disabled}
                          maxLength={
                            field.size > 0 && ['CHAR', 'VARCHAR'].includes(field.type)
                              ? field.size
                              : undefined
                          }
                          inputMode={
                            ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(
                              field.type,
                            )
                              ? 'decimal'
                              : undefined
                          }
                          onChange={(event) =>
                            setValues({
                              ...values,
                              [field.id]: event.target.value || (field.nullable ? null : ''),
                            })
                          }
                          aria-invalid={!!fields[field.id]}
                        />
                      )}
                      <PromptButton
                        id={id}
                        document={document}
                        options={item.options}
                        caption={item.caption || field.name}
                        disabled={
                          busy || /(?:^|,)(?:NO_EDIT|NON_EDITABLE)(?:,|$)/.test(item.options)
                        }
                        read={(source) => {
                          const resolved = sourceField(document, table, source);
                          return resolved && !resolved.reference
                            ? (values[resolved.field.id] ?? '')
                            : (values[source] ?? record?.values[source]);
                        }}
                        onApply={(mapped) =>
                          setValues(
                            applyFormPrompt(
                              document,
                              table,
                              values,
                              mapped,
                              record && !copy ? primaryKey(table) : [],
                            ),
                          )
                        }
                      />
                      {reference && !disabled && !item.options.includes('PROMPT_CALL(') && (
                        <button
                          type="button"
                          className="button secondary small"
                          onClick={() => setPicker(reference)}
                        >
                          選択
                        </button>
                      )}
                    </div>
                    {fields[field.id] && <small className="field-error">{fields[field.id]}</small>}
                  </label>
                );
              })}
          </fieldset>
          <div className="modal-actions">
            {record && !copy && (
              <button
                className="text-button danger"
                type="button"
                disabled={busy}
                onClick={() => {
                  void write(true);
                }}
              >
                削除
              </button>
            )}
            <button className="button secondary" type="button" disabled={busy} onClick={onClose}>
              キャンセル
            </button>
            <button className="button primary" disabled={busy}>
              {busy ? '保存しています…' : '保存する'}
            </button>
          </div>
        </form>
      )}
      {picker && (
        <ReferencePicker
          id={id}
          functionId={fn.id}
          reference={picker}
          onClose={() => setPicker(undefined)}
          onSelect={(selected, target) => {
            const keys = picker.targetFields.length ? picker.targetFields : primaryKey(target);
            setValues({
              ...values,
              ...Object.fromEntries(
                picker.fields.map((field, index) => [
                  field.includes('.') ? field.slice(field.indexOf('.') + 1) : field,
                  selected.values[keys[index]!] ?? null,
                ]),
              ),
            });
            setPicker(undefined);
          }}
        />
      )}
    </Modal>
  );
}
function ReferencePicker({
  id,
  functionId,
  reference,
  onClose,
  onSelect,
}: {
  id: string;
  functionId: string;
  reference: ModelReference;
  onClose: () => void;
  onSelect: (record: AppRecord, table: ModelTable) => void;
}) {
  const [data, setData] = useState<{ table: ModelTable; records: AppRecord[]; total: number }>();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    void api.api.projects[':id'].execute[':functionId'].references[':referenceId']
      .$get({
        param: { id, functionId, referenceId: reference.id },
        query: { search, offset: String(offset) },
      })
      .then(readResponse)
      .then((result) => {
        if (live) setData(result);
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, functionId, reference.id, search, offset]);
  return (
    <Modal title={(data?.table.name ?? reference.target) + 'を選択'} onClose={onClose}>
      <input
        aria-label="参照先を検索"
        placeholder="検索…"
        value={search}
        onChange={(event) => {
          setSearch(event.target.value);
          setOffset(0);
        }}
      />
      {error && <Notice>{error}</Notice>}
      {data ? (
        <>
          <div className="reference-results">
            {data.records.map((record) => (
              <button
                className="reference-option"
                key={JSON.stringify(record.key)}
                onClick={() => onSelect(record, data.table)}
              >
                {Object.values(record.values)
                  .filter((value) => value !== null)
                  .slice(0, 5)
                  .join(' / ')}
              </button>
            ))}
          </div>
          <div className="pagination">
            <span>{data.total}件</span>
            <button
              className="button secondary small"
              disabled={!offset}
              onClick={() => setOffset(offset - 50)}
            >
              前へ
            </button>
            <button
              className="button secondary small"
              disabled={offset + 50 >= data.total}
              onClick={() => setOffset(offset + 50)}
            >
              次へ
            </button>
          </div>
        </>
      ) : (
        <Loading />
      )}
    </Modal>
  );
}
