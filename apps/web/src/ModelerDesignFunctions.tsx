import { useState } from 'react';
import {
  classificationEntries,
  copyDesignFunction,
  deleteDesignFunction,
  designDocumentEntries,
  functionDocumentReferences,
  systemContentOf,
  designFunctionValues,
  saveDesignFunction,
  procedureIOs,
  procedureIOName,
  moveProcedureIO,
  type DesignFunctionValues,
  type ModelDocument,
} from '@xtea/model';
import { Modal } from './components';
import { ModelerFunctionLinks } from './ModelerFunctionLinks';
import { ModelerIOCanvas } from './ModelerIOCanvas';
import { ModelerTableIO } from './ModelerTableIO';
import { ModelerWebPageIO } from './ModelerWebPageIO';
import { ModelerGridExport } from './ModelerGridExport';
import { ModelerResourceLink } from './ModelerResourceLink';
import { ModelerIOPresentation } from './ModelerIOPresentation';
import { ModelerIOPrint } from './ModelerPrintScenes';

const empty = (): DesignFunctionValues => ({
  ID: '',
  Name: '',
  FunctionTypeID: '',
  Descriptions: '',
  DocFile: '',
});
export function ModelerDesignFunctions({
  document,
  projectId,
  onChange,
  onClose,
  busy,
  initialIndex,
  initialIOId,
  initialField,
  onNavigateTask,
  onNavigateTable,
}: {
  document: ModelDocument;
  projectId: string;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
  busy: boolean;
  initialIndex?: number;
  initialIOId?: string;
  initialField?: string;
  onNavigateTask?: (taskId: string, actionId?: string) => void;
  onNavigateTable?: (tableId: string, fieldId?: string) => void;
}) {
  const [selected, select] = useState<number | undefined>(initialIndex);
  const [draft, setDraft] = useState<DesignFunctionValues | undefined>(() =>
    initialIndex === undefined
      ? undefined
      : designFunctionValues(document.functions[initialIndex]!),
  );
  const [error, setError] = useState('');
  const [copyId, setCopyId] = useState('');
  const [ioId, setIOId] = useState(initialIOId ?? '');
  const current = selected === undefined ? undefined : document.functions[selected];
  const types = classificationEntries(document, 'FunctionType');
  const known = types.some((entry) => entry.attributes.ID === draft?.FunctionTypeID);
  function run(action: () => ModelDocument, clear = false) {
    if (busy) return;
    try {
      onChange(action());
      setError('');
      if (clear) {
        setDraft(undefined);
        select(undefined);
        setCopyId('');
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function choose(index: number) {
    select(index);
    setDraft(designFunctionValues(document.functions[index]!));
    setError('');
    setCopyId('');
    setIOId('');
  }
  const documents = draft ? designDocumentEntries(draft.DocFile) : [];
  const candidates = current
    ? functionDocumentReferences(systemContentOf(document).docFileFormat, current.id, current.name)
    : [];
  return (
    <Modal title="設計機能" onClose={onClose}>
      <div className="system-editor" aria-label="設計機能インスペクター">
        <p className="muted">
          設計機能の分類は Driver の実行タイプとは別です。設計機能は実行定義ではありません。
        </p>
        <ModelerGridExport
          projectId={projectId}
          document={document}
          kind="functions"
          label="機能一覧"
        >
          <label>
            機能一覧{' '}
            <select
              aria-label="設計機能を選択"
              value={selected ?? ''}
              disabled={busy}
              onChange={(event) =>
                event.target.value
                  ? choose(Number(event.target.value))
                  : (select(undefined), setDraft(undefined))
              }
            >
              <option value="">機能を選択</option>
              {document.functions.map((fn, index) => (
                <option key={fn.sourceNodeId ?? `web:${index}`} value={index}>
                  {fn.id} — {fn.name} {fn.group ? `(${fn.group})` : ''}
                </option>
              ))}
            </select>
          </label>
        </ModelerGridExport>
        <button
          className="button secondary"
          disabled={busy}
          onClick={() => {
            select(undefined);
            setDraft(empty());
            setError('');
          }}
        >
          機能を追加
        </button>
        {draft && (
          <div className="system-editor">
            <label>
              ID{' '}
              <input
                aria-label="設計機能 ID"
                value={draft.ID}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, ID: e.target.value })}
              />
            </label>
            <label>
              機能名{' '}
              <input
                aria-label="設計機能名"
                value={draft.Name}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, Name: e.target.value })}
              />
            </label>
            <label>
              機能タイプ{' '}
              <select
                aria-label="設計機能タイプ"
                value={draft.FunctionTypeID}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, FunctionTypeID: e.target.value })}
              >
                <option value="">未分類</option>
                {draft.FunctionTypeID && !known && (
                  <option value={draft.FunctionTypeID}>未定義: {draft.FunctionTypeID}</option>
                )}
                {types.map((entry) => (
                  <option key={entry.id} value={entry.attributes.ID}>
                    {entry.attributes.Name || entry.attributes.ID} ({entry.attributes.ID})
                  </option>
                ))}
              </select>
            </label>
            <label>
              説明{' '}
              <textarea
                aria-label="設計機能の説明"
                value={draft.Descriptions}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, Descriptions: e.target.value })}
              />
            </label>
            <label>
              外部資料（パス / URL）{' '}
              <input
                aria-label="設計機能の外部資料"
                value={draft.DocFile}
                disabled={busy}
                onChange={(e) => setDraft({ ...draft, DocFile: e.target.value })}
              />
            </label>
            {documents.map((entry, index) =>
              entry.url ? (
                <a key={index} href={entry.url} target="_blank" rel="noopener noreferrer">
                  {documents.length === 1
                    ? '資料を開く'
                    : `資料を開く ${index + 1}/${documents.length}`}
                </a>
              ) : (
                <ModelerResourceLink
                  key={entry.path + index}
                  projectId={projectId}
                  reference={entry.path}
                />
              ),
            )}
            {candidates.length > 0 && (
              <details>
                <summary>システムの外部資料Path様式から探す</summary>
                {candidates.map((path, index) => (
                  <ModelerResourceLink key={path + index} projectId={projectId} reference={path} />
                ))}
              </details>
            )}
            <div className="studio-toolbar">
              <button
                className="button primary"
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  try {
                    const next = saveDesignFunction(document, draft, selected);
                    if (selected === undefined) select(document.functions.length);
                    onChange(next);
                    setError('');
                  } catch (e) {
                    setError(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                保存
              </button>
              <button
                className="button secondary"
                disabled={busy}
                onClick={() => {
                  setDraft(undefined);
                  select(undefined);
                  setError('');
                }}
              >
                キャンセル
              </button>
              {current && (
                <button
                  className="button secondary"
                  disabled={busy}
                  onClick={() => run(() => deleteDesignFunction(document, selected!), true)}
                >
                  削除
                </button>
              )}
            </div>
            {current && (
              <label>
                コピー先ID{' '}
                <input
                  aria-label="設計機能のコピー先 ID"
                  value={copyId}
                  disabled={busy}
                  onChange={(e) => setCopyId(e.target.value)}
                />
              </label>
            )}
            {current && (
              <button
                className="button secondary"
                disabled={busy || !copyId}
                onClick={() => run(() => copyDesignFunction(document, selected!, copyId), true)}
              >
                コピー
              </button>
            )}
          </div>
        )}
        {current && selected !== undefined && document.kind === 'design' && (
          <section aria-label="機能の入出力一覧">
            <h3>入出力一覧</h3>
            <ModelerGridExport
              projectId={projectId}
              document={document}
              kind="function-io"
              index={selected}
              label="入出力一覧"
            >
              <select
                aria-label="入出力を選択"
                value={ioId}
                onChange={(event) => setIOId(event.target.value)}
              >
                <option value="">入出力を選択</option>
                {procedureIOs(document, selected).map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entry.kind} {procedureIOName(entry)} ({entry.attributes.ID})
                  </option>
                ))}
              </select>
            </ModelerGridExport>
            {ioId &&
              (() => {
                const io = procedureIOs(document, selected).find((entry) => entry.id === ioId);
                if (!io) return <p role="status">入出力が見つかりません</p>;
                return (
                  <div aria-label="選択した入出力の詳細">
                    <p>
                      {io.kind} · ID: {io.attributes.ID} · SortKey:{' '}
                      {io.attributes.SortKey || 'なし'}
                    </p>
                    <div className="modeler-tools" aria-label="入出力の順序">
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={busy}
                        onClick={() => run(() => moveProcedureIO(document, selected, io.id, -1))}
                      >
                        入出力を前へ
                      </button>
                      <button
                        type="button"
                        className="button secondary small"
                        disabled={busy}
                        onClick={() => run(() => moveProcedureIO(document, selected, io.id, 1))}
                      >
                        入出力を後へ
                      </button>
                      <small>
                        一覧順を交換します。FormID がない画像のファイル名候補も変わります。
                      </small>
                    </div>
                    <ModelerIOPresentation
                      key={io.id}
                      fn={current}
                      io={io}
                      document={document}
                      projectId={projectId}
                      design
                      print={(image) => (
                        <ModelerIOPrint document={document} io={io} image={image} />
                      )}
                    />
                  </div>
                );
              })()}
          </section>
        )}
        {current && selected !== undefined && document.kind === 'design' && (
          <ModelerIOCanvas
            key={`io-canvas:${current.sourceNodeId ?? selected}`}
            document={document}
            index={selected}
            busy={busy}
            initialIO={initialIOId}
            onChange={onChange}
          />
        )}
        {current && selected !== undefined && (
          <ModelerTableIO
            key={`table-io:${current.sourceNodeId ?? selected}`}
            initialIO={selected === initialIndex ? initialIOId : undefined}
            initialField={selected === initialIndex ? initialField : undefined}
            document={document}
            index={selected}
            busy={busy}
            onChange={onChange}
            navigateTable={(id, field) => onNavigateTable?.(id, field)}
          />
        )}
        {current && selected !== undefined && (
          <ModelerWebPageIO
            key={current.sourceNodeId ?? `web:${selected}`}
            document={document}
            index={selected}
            projectId={projectId}
            busy={busy}
            onChange={onChange}
          />
        )}
        {current && selected !== undefined && (
          <ModelerFunctionLinks
            key={current.sourceNodeId ?? `web:${selected}`}
            document={document}
            index={selected}
            busy={busy}
            onChange={onChange}
            navigate={choose}
            navigateTask={(id, actionId) => onNavigateTask?.(id, actionId)}
          />
        )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
