import { useEffect, useState } from 'react';
import {
  assignFieldDomain,
  deleteDomain,
  domainChangeIssues,
  fieldWriteProblems,
  domainUses,
  previewDomainChange,
  previewBulkDomainAssignment,
  type ModelDocument,
  type ModelDomain,
  type ModelerSearchMatch,
} from '@xtea/model';
import { Modal } from './components';
import { ModelerGridExport } from './ModelerGridExport';

export function ModelerDomains({
  document,
  projectId,
  onChange,
  onClose,
  busy,
  searchTarget,
  onNavigateField,
  createFor,
}: {
  document: ModelDocument;
  projectId: string;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
  busy: boolean;
  searchTarget?: ModelerSearchMatch;
  onNavigateField?: (table: string, field: string) => void;
  createFor?: { table: string; field: string };
}) {
  function newDraft(): ModelDomain {
    let n = 1;
    while (document.domains?.entries.some((entry) => entry.id === 'DOMAIN_' + n)) n++;
    return {
      id: 'DOMAIN_' + n,
      name: '',
      type: 'String',
      size: 100,
      scale: 0,
      sqlExpression: '',
      attributes: {},
    };
  }
  // Opening from a field starts the creation flow directly, unlike dictionary browsing.
  const [draft, setDraft] = useState<ModelDomain | null>(() => (createFor ? newDraft() : null));
  const [mode, setMode] = useState<'create' | 'edit'>('create');
  const [pending, setPending] = useState<ReturnType<typeof previewDomainChange> | null>(null);
  const [error, setError] = useState('');
  const [bulkFrom, setBulkFrom] = useState('');
  const [bulkTo, setBulkTo] = useState('');
  const [selectedUses, setSelectedUses] = useState<string[]>([]);
  const [bulkPending, setBulkPending] = useState<ReturnType<
    typeof previewBulkDomainAssignment
  > | null>(null);
  const key = (table: string, field: string) => JSON.stringify([table, field]);
  const entries = document.domains?.entries ?? [];
  useEffect(() => {
    if (searchTarget?.owner.kind !== 'domain') return;
    const id = searchTarget.owner.id;
    const entry = document.domains?.entries.find((item) => item.id === id);
    if (entry) {
      setMode('edit');
      setDraft({ ...entry });
      setError('');
    }
    // Navigation changes only; editing the draft must not reset it.
  }, [searchTarget, document.id]);
  const priorErrors = new Set(
    domainChangeIssues(document)
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.target + ':' + issue.message),
  );
  // A pending preview belongs to exactly one draft snapshot; never confirm it over a newer PUT response.
  useEffect(() => {
    setPending(null);
    setBulkPending(null);
  }, [document]);
  function preview() {
    if (!draft || busy) return;
    try {
      const result = previewDomainChange(
        document,
        draft,
        mode,
        createFor && mode === 'create' ? createFor : undefined,
      );
      setPending(result);
      setError('');
    } catch (e) {
      setError(String(e));
    }
  }
  return (
    <Modal title="共有データタイプ" onClose={onClose}>
      <div className="system-editor">
        <p className="muted">
          IDで共有します。同じ型の別IDは独立です。SQL表現は保持のみ（DDL生成には未接続）。
        </p>
        <button
          className="button secondary small"
          disabled={busy || !!pending || !!bulkPending}
          onClick={() => {
            setMode('create');
            setError('');
            setDraft(newDraft());
          }}
        >
          データタイプを追加
        </button>
        {!entries.length && (
          <p>データタイプはまだありません。追加してから項目に割り当ててください。</p>
        )}
        <ModelerGridExport
          projectId={projectId}
          document={document}
          kind="domains"
          label="データタイプ一覧"
        >
          <ul>
            {entries.map((entry) => (
              <li key={entry.id}>
                <button
                  className="button secondary small"
                  disabled={busy || !!pending}
                  onClick={() => {
                    setMode('edit');
                    setDraft({ ...entry });
                    setError('');
                  }}
                >
                  {entry.name || entry.id} ({entry.id})
                </button>{' '}
                {domainUses(document, entry.id).length
                  ? domainUses(document, entry.id).map((use) => (
                      <button
                        key={key(use.table, use.field)}
                        className="text-button"
                        disabled={busy || !!pending || !!bulkPending}
                        onClick={() => onNavigateField?.(use.table, use.field)}
                      >
                        {use.table}.{use.field}
                      </button>
                    ))
                  : '未使用'}
                <button
                  className="text-button danger"
                  disabled={busy || !!pending || !!domainUses(document, entry.id).length}
                  onClick={() => onChange(deleteDomain(document, entry.id))}
                >
                  削除
                </button>
              </li>
            ))}
          </ul>
        </ModelerGridExport>
        <section aria-label="データタイプ一括割当">
          <h3>選択項目のデータタイプ一括変更</h3>
          <label>
            移動元{' '}
            <select
              aria-label="移動元データタイプ"
              disabled={busy || !!bulkPending}
              value={bulkFrom}
              onChange={(e) => {
                setBulkFrom(e.target.value);
                setSelectedUses([]);
              }}
            >
              <option value="">選択してください</option>
              {entries.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name || d.id} ({d.id})
                </option>
              ))}
            </select>
          </label>
          <label>
            移動先{' '}
            <select
              aria-label="移動先データタイプ"
              disabled={busy || !!bulkPending}
              value={bulkTo}
              onChange={(e) => setBulkTo(e.target.value)}
            >
              <option value="">選択してください</option>
              {entries.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name || d.id} ({d.id})
                </option>
              ))}
            </select>
          </label>
          {domainUses(document, bulkFrom).map((use) => (
            <label key={key(use.table, use.field)}>
              <input
                type="checkbox"
                disabled={busy || !!bulkPending}
                checked={selectedUses.includes(key(use.table, use.field))}
                onChange={(e) =>
                  setSelectedUses(
                    e.target.checked
                      ? [...selectedUses, key(use.table, use.field)]
                      : selectedUses.filter((s) => s !== key(use.table, use.field)),
                  )
                }
              />
              {use.table}.{use.field}
            </label>
          ))}
          <button
            className="button secondary"
            disabled={busy || !!pending || !!bulkPending || !selectedUses.length || !bulkTo}
            onClick={() => {
              try {
                setBulkPending(
                  previewBulkDomainAssignment(
                    document,
                    bulkFrom,
                    bulkTo,
                    selectedUses.map((s) => {
                      const [table, field] = JSON.parse(s) as [string, string];
                      return { table, field };
                    }),
                  ),
                );
                setError('');
              } catch (e) {
                setError(String(e));
              }
            }}
          >
            一括変更を確認
          </button>
          {bulkPending && (
            <div role="dialog" aria-label="一括変更の確認">
              <p>
                {bulkPending.uses.length} 項目:{' '}
                {bulkPending.uses.map((u) => u.table + '.' + u.field).join(', ')}
              </p>
              {bulkPending.issues.map((issue, i) => (
                <p key={i} role="alert">
                  {issue.target}: {issue.message}
                </p>
              ))}
              <button
                className="button primary"
                disabled={
                  busy ||
                  bulkPending.issues.some(
                    (i) => i.severity === 'error' && !priorErrors.has(i.target + ':' + i.message),
                  )
                }
                onClick={() => {
                  onChange(bulkPending.document);
                  setBulkPending(null);
                  setSelectedUses([]);
                }}
              >
                一括変更を確定
              </button>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => setBulkPending(null)}
              >
                一括変更を取消
              </button>
            </div>
          )}
        </section>
        {draft && (
          <div>
            <h3>{mode === 'edit' ? '編集' : '新規'}</h3>
            <label>
              ID
              <input
                aria-label="データタイプID"
                disabled={busy || !!pending || mode === 'edit'}
                value={draft.id}
                onChange={(e) => setDraft({ ...draft, id: e.target.value })}
              />
            </label>
            <label>
              名称
              <input
                data-modeler-search-key={
                  draft && JSON.stringify({ kind: 'domain', id: draft.id }) + ':name'
                }
                aria-label="データタイプ名"
                disabled={busy || !!pending}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              基本型
              <input
                aria-label="データタイプの型"
                disabled={busy || !!pending}
                value={draft.type}
                onChange={(e) => setDraft({ ...draft, type: e.target.value })}
              />
            </label>
            <label>
              桁
              <input
                aria-label="データタイプの桁"
                disabled={busy || !!pending}
                type="number"
                min="0"
                value={draft.size}
                onChange={(e) => setDraft({ ...draft, size: Number(e.target.value) })}
              />
            </label>
            <label>
              小数
              <input
                aria-label="データタイプの小数"
                disabled={busy || !!pending}
                type="number"
                min="0"
                value={draft.scale}
                onChange={(e) => setDraft({ ...draft, scale: Number(e.target.value) })}
              />
            </label>
            <label>
              SQL表現
              <input
                data-modeler-search-key={
                  draft && JSON.stringify({ kind: 'domain', id: draft.id }) + ':sqlExpression'
                }
                aria-label="データタイプのSQL表現"
                disabled={busy || !!pending}
                value={draft.sqlExpression}
                onChange={(e) => setDraft({ ...draft, sqlExpression: e.target.value })}
              />
            </label>
            <button className="button primary" disabled={busy || !!pending} onClick={preview}>
              影響を確認
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setPending(null);
              }}
            >
              取消
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {pending && (
          <div role="dialog" aria-label="データタイプ変更の確認">
            <h3>変更の影響</h3>
            <p>
              {pending.uses.length} 項目:{' '}
              {pending.uses.map((use) => use.table + '.' + use.field).join(', ') || 'なし'}
            </p>
            <p>関係・参照を再検査: {pending.issues.length} 件</p>
            {pending.issues.map((issue, index) => (
              <p key={index} role="alert">
                {issue.target}: {issue.message}
              </p>
            ))}
            <button
              className="button primary"
              disabled={
                busy ||
                pending.issues.some(
                  (issue) =>
                    issue.severity === 'error' &&
                    !priorErrors.has(issue.target + ':' + issue.message),
                )
              }
              onClick={() => {
                onChange(pending.document);
                setDraft(null);
                setPending(null);
                if (createFor && mode === 'create') onClose();
              }}
            >
              変更を確定
            </button>
            <button className="button secondary" disabled={busy} onClick={() => setPending(null)}>
              変更を取消
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

export function FieldDomainSelector({
  document,
  tableId,
  fieldId,
  busy,
  onChange,
  onCreate,
}: {
  document: ModelDocument;
  tableId: string;
  fieldId: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
  onCreate?: (table: string, field: string) => void;
}) {
  const [error, setError] = useState('');
  const field = document.tables
    .find((table) => table.id === tableId)
    ?.fields.find((item) => item.id === fieldId);
  if (!field || document.kind !== 'design') return null;
  return (
    <div>
      <label>
        共有データタイプ
        <select
          aria-label={fieldId + ' の共有データタイプ'}
          disabled={busy}
          value={field.domainId ?? ''}
          onChange={(event) => {
            try {
              const next = event.target.value
                ? assignFieldDomain(document, tableId, fieldId, event.target.value)
                : {
                    ...document,
                    tables: document.tables.map((table) =>
                      table.id !== tableId
                        ? table
                        : {
                            ...table,
                            fields: table.fields.map((item) =>
                              item.id !== fieldId ? item : { ...item, domainId: undefined },
                            ),
                          },
                    ),
                  };
              const problems = fieldWriteProblems(document, next);
              if (problems.length) throw new Error(problems.join('\n'));
              onChange(next);
              setError('');
            } catch (e) {
              setError(String(e));
            }
          }}
        >
          <option value="">個別指定</option>
          {field.domainId &&
            !document.domains?.entries.some((item) => item.id === field.domainId) && (
              <option value={field.domainId}>不明: {field.domainId}</option>
            )}
          {(document.domains?.entries ?? []).map((item) => (
            <option key={item.id} value={item.id}>
              {item.name || item.id} ({item.id})
            </option>
          ))}
        </select>
      </label>
      {error && <p role="alert">{error}</p>}
      <button
        type="button"
        className="button secondary small"
        disabled={busy}
        onClick={() => onCreate?.(tableId, fieldId)}
      >
        項目からデータタイプを作成
      </button>
    </div>
  );
}
