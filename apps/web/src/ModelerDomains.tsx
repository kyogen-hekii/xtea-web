import { useEffect, useState } from 'react';
import {
  assignFieldDomain,
  deleteDomain,
  domainUses,
  previewDomainChange,
  type ModelDocument,
  type ModelDomain,
  type ModelerSearchMatch,
  validateApplication,
} from '@xtea/model';
import { Modal } from './components';

export function ModelerDomains({
  document,
  onChange,
  onClose,
  busy,
  searchTarget,
}: {
  document: ModelDocument;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
  busy: boolean;
  searchTarget?: ModelerSearchMatch;
}) {
  const [draft, setDraft] = useState<ModelDomain | null>(null);
  const [mode, setMode] = useState<'create' | 'edit'>('create');
  const [pending, setPending] = useState<ReturnType<typeof previewDomainChange> | null>(null);
  const [error, setError] = useState('');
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
    validateApplication({ formatVersion: 2, documents: [document], mappings: [] })
      .filter((issue) => issue.severity === 'error')
      .map((issue) => issue.target + ':' + issue.message),
  );
  // A pending preview belongs to exactly one draft snapshot; never confirm it over a newer PUT response.
  useEffect(() => setPending(null), [document]);
  function preview() {
    if (!draft || busy) return;
    try {
      const result = previewDomainChange(document, draft, mode);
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
          disabled={busy || !!pending}
          onClick={() => {
            let n = 1;
            while (entries.some((entry) => entry.id === 'DOMAIN_' + n)) n++;
            setMode('create');
            setError('');
            setDraft({
              id: 'DOMAIN_' + n,
              name: '',
              type: 'String',
              size: 100,
              scale: 0,
              sqlExpression: '',
              attributes: {},
            });
          }}
        >
          データタイプを追加
        </button>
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
              {domainUses(document, entry.id)
                .map((use) => use.table + '.' + use.field)
                .join(', ') || '未使用'}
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
}: {
  document: ModelDocument;
  tableId: string;
  fieldId: string;
  busy: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const field = document.tables
    .find((table) => table.id === tableId)
    ?.fields.find((item) => item.id === fieldId);
  if (!field || document.kind !== 'design') return null;
  return (
    <label>
      共有データタイプ
      <select
        aria-label={fieldId + ' の共有データタイプ'}
        disabled={busy}
        value={field.domainId ?? ''}
        onChange={(event) => {
          if (event.target.value)
            onChange(assignFieldDomain(document, tableId, fieldId, event.target.value));
          else
            onChange({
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
            });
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
  );
}
