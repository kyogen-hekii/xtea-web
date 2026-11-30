import { useState } from 'react';
import {
  assignClassification,
  changeClassification,
  classificationEntries,
  classificationKinds,
  classificationOwners,
  classificationOwnerKey,
  classificationOwnerValue,
  classificationTarget,
  classificationUses,
  deleteClassification,
  decodeLegacyEol,
  moveClassification,
  nativeDefinitionsOf,
  type ClassificationKind,
  type ClassificationUse,
  type ModelDocument,
} from '@xtea/model';
import { Modal } from './components';
import { ModelerGridExport } from './ModelerGridExport';

const outputKinds = {
  Department: 'departments',
  TaskType: 'task-types',
  TableType: 'table-types',
  FunctionType: 'function-types',
} as const;

const labels: Record<ClassificationKind, string> = {
  Department: '部門',
  TaskType: '業務タイプ',
  TableType: 'テーブルタイプ',
  FunctionType: '設計機能タイプ',
};
type Values = { ID: string; Name: string; SortKey: string; Descriptions: string };
const blank = (document: ModelDocument, kind: ClassificationKind): Values => {
  const ids = new Set(classificationEntries(document, kind).map((entry) => entry.attributes.ID));
  let id = 1;
  while (ids.has(String(id))) id++;
  return { ID: String(id), Name: '新しい' + labels[kind], SortKey: '', Descriptions: '' };
};
export function ModelerClassifications({
  document,
  projectId,
  onChange,
  onClose,
  onNavigate,
  busy,
}: {
  document: ModelDocument;
  projectId: string;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
  onNavigate: (target: ReturnType<typeof classificationTarget>) => void;
  busy: boolean;
}) {
  const [kind, setKind] = useState<ClassificationKind>('Department');
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<Values | null>(null);
  const [error, setError] = useState('');
  const [owner, setOwner] = useState<ClassificationUse>();
  const entries = classificationEntries(document, kind);
  const current = entries.find((item) => item.id === selected);
  const uses = current ? classificationUses(document, kind, current.attributes.ID ?? '') : [];
  const nativeOwners = nativeDefinitionsOf(document).entries.filter(
    (item) => item.kind === classificationOwners[kind].node,
  );
  const nativeAttrs = (item: (typeof nativeOwners)[number]) =>
    item.attributes as Record<string, string | undefined>;
  const owners: ClassificationUse[] =
    kind === 'Department' || kind === 'TaskType'
      ? nativeOwners.map((entry) => ({
          owner: 'native',
          id: entry.id,
          name: nativeAttrs(entry).Name || nativeAttrs(entry).ID || entry.kind,
          sourceId: entry.sourceId,
        }))
      : kind === 'TableType'
        ? document.tables.map((table) => ({
            owner: 'table',
            id: table.id,
            name: table.name || table.id,
            sourceId: table.sourceNodeId,
          }))
        : document.functions.map((fn) => ({
            owner: 'function',
            id: fn.id,
            name: fn.name || fn.id,
            sourceId: fn.sourceNodeId,
          }));
  let ownerValue: string | undefined;
  let ambiguousOwner = false;
  if (owner) {
    try {
      ownerValue = classificationOwnerValue(document, kind, owner);
    } catch {
      ambiguousOwner = true;
    }
  }
  function navigateOwner(use: ClassificationUse) {
    if (busy) return;
    try {
      onNavigate(classificationTarget(document, kind, use));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function move(id: string, delta: -1 | 1) {
    if (busy) return;
    try {
      const next = moveClassification(document, kind, id, delta);
      onChange(next);
      if (selected) {
        const sortKey =
          classificationEntries(next, kind).find((entry) => entry.id === selected)?.attributes
            .SortKey ?? '';
        setDraft((previous) => (previous ? { ...previous, SortKey: sortKey } : previous));
      }
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function run(operation: () => ModelDocument) {
    if (busy) return;
    try {
      onChange(operation());
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function choose(id: string) {
    setSelected(id);
    const entry = entries.find((item) => item.id === id);
    setDraft(
      entry
        ? {
            ID: entry.attributes.ID ?? '',
            Name: entry.attributes.Name ?? '',
            SortKey: entry.attributes.SortKey ?? '',
            Descriptions: decodeLegacyEol(entry.attributes.Descriptions ?? ''),
          }
        : null,
    );
    setOwner(undefined);
    setError('');
  }
  return (
    <Modal title="分類辞書" onClose={onClose}>
      <div className="system-editor" aria-label="分類辞書">
        <p className="muted">
          IDは参照キー、名称は表示名です。設計機能タイプは実行用XFタイプとは別です。
        </p>
        <label>
          分類
          <select
            aria-label="分類を選択"
            value={kind}
            disabled={busy}
            onChange={(event) => {
              setKind(event.target.value as ClassificationKind);
              setSelected(undefined);
              setDraft(null);
              setOwner(undefined);
              setError('');
            }}
          >
            {classificationKinds.map((value) => (
              <option key={value} value={value}>
                {labels[value]}
              </option>
            ))}
          </select>
        </label>
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => {
            setSelected(undefined);
            setDraft(blank(document, kind));
            setError('');
          }}
        >
          {' '}
          {labels[kind]}を追加
        </button>
        <ModelerGridExport
          projectId={projectId}
          document={document}
          kind={outputKinds[kind]}
          label={labels[kind] + '一覧'}
        >
          <ul aria-label={labels[kind] + '一覧'}>
            {entries.map((entry, index) => (
              <li key={entry.id}>
                <button className="button secondary small" onClick={() => choose(entry.id)}>
                  {entry.attributes.Name || entry.attributes.ID || '（名称なし）'} (
                  {entry.attributes.ID || 'IDなし'})
                </button>{' '}
                <button
                  aria-label={`${entry.attributes.ID} を上へ`}
                  disabled={busy || !index}
                  onClick={() => move(entry.id, -1)}
                >
                  ↑
                </button>
                <button
                  aria-label={`${entry.attributes.ID} を下へ`}
                  disabled={busy || index === entries.length - 1}
                  onClick={() => move(entry.id, 1)}
                >
                  ↓
                </button>{' '}
                <button
                  className="text-button danger"
                  disabled={
                    busy || !!classificationUses(document, kind, entry.attributes.ID ?? '').length
                  }
                  onClick={() => {
                    run(() => deleteClassification(document, kind, entry.id));
                    if (selected === entry.id) {
                      setSelected(undefined);
                      setDraft(null);
                    }
                  }}
                >
                  削除
                </button>
              </li>
            ))}
          </ul>
        </ModelerGridExport>
        {draft && (
          <section aria-label="分類の編集">
            <h3>{selected ? '分類を変更' : '新規分類'}</h3>
            {(['ID', 'Name', 'SortKey', 'Descriptions'] as const).map((key) => (
              <label key={key}>
                {key}
                {key === 'Descriptions' ? (
                  <textarea
                    aria-label={'分類' + key}
                    value={draft[key]}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  />
                ) : (
                  <input
                    aria-label={'分類' + key}
                    value={draft[key]}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, [key]: e.target.value })}
                  />
                )}
              </label>
            ))}
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                run(() => {
                  const next = changeClassification(document, kind, draft, selected);
                  setSelected(selected ?? next.nativeDefinitions!.entries.at(-1)!.id);
                  return next;
                })
              }
            >
              分類を確定
            </button>
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setDraft(null);
                setSelected(undefined);
              }}
            >
              取消
            </button>
          </section>
        )}
        {current && (
          <section aria-label="分類の使用箇所">
            <h3>使用箇所 ({uses.length})</h3>
            {uses.length === 0 && <p>未使用</p>}
            {uses.map((use, index) => (
              <div key={classificationOwnerKey(use) + (use.sourceId ? '' : ':' + index)}>
                <button
                  className="text-button"
                  onClick={() => {
                    if (use.owner === 'source') setOwner(use);
                    else navigateOwner(use);
                  }}
                >
                  {use.name} (
                  {use.owner === 'source' ? '元定義・読取専用' : classificationOwners[kind].node})
                </button>
              </div>
            ))}
          </section>
        )}
        <section aria-label="分類の割当">
          <h3>定義へ割当・参照</h3>
          <label>
            参照元
            <select
              aria-label="分類の参照元"
              value={owner?.owner === 'source' ? '' : owner ? classificationOwnerKey(owner) : ''}
              onChange={(e) =>
                setOwner(owners.find((item) => classificationOwnerKey(item) === e.target.value))
              }
            >
              <option value="">選択してください</option>
              {owners.map((item, index) => (
                <option
                  key={classificationOwnerKey(item) + (item.sourceId ? '' : ':' + index)}
                  value={classificationOwnerKey(item)}
                  disabled={
                    !item.sourceId &&
                    owners.filter(
                      (candidate) => candidate.owner === item.owner && candidate.id === item.id,
                    ).length > 1
                  }
                >
                  {item.name} ({item.id})
                  {!item.sourceId &&
                  owners.filter(
                    (candidate) => candidate.owner === item.owner && candidate.id === item.id,
                  ).length > 1
                    ? ' — IDが曖昧'
                    : ''}
                </option>
              ))}
            </select>
          </label>
          {owner && owner.owner === 'source' ? (
            <p>元定義の編集は未対応です。参照を保持し、削除・ID変更を保護します。</p>
          ) : (
            owner && (
              <label>
                割当
                <select
                  aria-label="分類の割当先"
                  value={ownerValue ?? ''}
                  disabled={busy || ambiguousOwner}
                  onChange={(e) =>
                    run(() => assignClassification(document, kind, owner, e.target.value))
                  }
                >
                  <option value="">指定なし</option>
                  {ownerValue && !entries.some((item) => item.attributes.ID === ownerValue) && (
                    <option value={ownerValue}>不明: {ownerValue}</option>
                  )}
                  {entries.map((item) => (
                    <option key={item.id} value={item.attributes.ID}>
                      {item.attributes.Name || item.attributes.ID} ({item.attributes.ID})
                    </option>
                  ))}
                </select>
              </label>
            )
          )}
          {ambiguousOwner && (
            <p role="alert">参照元のIDが曖昧です。元定義を再取り込みしてください。</p>
          )}
          {owner && owner.owner !== 'source' && (
            <button
              className="text-button"
              disabled={busy || ambiguousOwner}
              onClick={() => navigateOwner(owner)}
            >
              {classificationOwners[kind].node}定義へ
            </button>
          )}
        </section>
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
