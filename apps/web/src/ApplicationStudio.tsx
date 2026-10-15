import { useEffect, useRef, useState } from 'react';
import {
  applicationSchema,
  definitionHistory,
  identifyDefinitionHistory,
  recordDefinition,
  recordDeletedDefinitionSources,
  mapScanScreenFields,
  identifyScanScreenFields,
  travelDefinition,
  type DefinitionHistory,
  appendMaintenanceChanges,
  newDocument,
  type MaintenanceAction,
  validateApplication,
  type ApplicationState,
  type ApplicationDefinition,
  type ModelDocument,
  type Project,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Icon, Loading, Modal, Notice } from './components';
import { Modeler } from './Modeler';
import { DefinitionEditor } from './DefinitionEditor';
import { ApplicationRunner } from './ApplicationRunner';
import { LegacyWorkspace } from './LegacyWorkspace';
import { EditorPreferencesPanel, RelatedDesignPanel } from './EditorLaunchTools';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import type { ProjectSection } from './ProjectWorkspace';

// Editor ownership metadata is additive bookkeeping, not a user-content change.
// Undo to an older metadata-free savepoint must still be clean.
function contentSnapshot(definition: ApplicationDefinition) {
  return JSON.stringify({
    ...definition,
    documents: definition.documents.map((document) => ({
      ...document,
      functions: mapScanScreenFields(
        document,
        ({ editorIdentity: _identity, ...field }) => field,
      ).functions.map(({ editorIdentity: _identity, ...fn }) => fn),
    })),
  });
}
// Promote at draft ingress, not only in an Editor view: an unedited import can be
// saved too, and must persist the same identities that its bookmarks already use.
// This is bookkeeping only (excluded by contentSnapshot), not a history/journal edit.
function identifyDraftScreenFields(definition: ApplicationDefinition): ApplicationDefinition {
  const documents = definition.documents.map((document) => identifyScanScreenFields(document));
  return documents.some((document, index) => document !== definition.documents[index])
    ? { ...definition, documents }
    : definition;
}
type Change = {
  table: string;
  name: string;
  action: string;
  additions: string[];
  errors: string[];
};
export function ApplicationStudio({
  project,
  section,
}: {
  project: Project;
  section: ProjectSection;
}) {
  const [state, setState] = useState<ApplicationState>();
  const loadedProject = useRef('');
  const [draft, setDraft] = useState<ApplicationDefinition>();
  const [importPending, setImportPending] = useState(false);
  // Ordinary edit operations survive tab switches and rejected saves; only a successful
  // persistence response starts a new native-style maintenance interval.
  const draftRef = useRef<ApplicationDefinition | undefined>(undefined);
  const journal = useRef(new Map<string, MaintenanceAction[]>());
  const histories = useRef(new Map<string, DefinitionHistory>());
  const textTransaction = useRef<string | undefined>(undefined);
  const [documentId, setDocumentId] = useState('');
  const [editorDocumentId, setEditorDocumentId] = useState('');
  const [hasRun, setHasRun] = useState(section === 'run' || section === 'data');
  const [hasEditor, setHasEditor] = useState(section === 'editor' || section === 'designer');
  const [launching, setLaunching] = useState(false);
  const [launchedDocumentId, setLaunchedDocumentId] = useState('');
  // 読込・取込・文書切替など、下書きがユーザー編集以外で置き換えられた回数。
  // 定義編集UIはこの値の変化で、編集中の一時状態を保存済みの値で初期化し直す。
  const [externalRevision, setExternalRevision] = useState(0);
  const noteExternalChange = () => setExternalRevision((revision) => revision + 1);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<Change[]>();
  const route = api.api.projects[':id'].application;
  const param = { id: project.id };
  const mode =
    section === 'designer' || section === 'editor'
      ? 'editor'
      : section === 'data' || section === 'run'
        ? 'run'
        : section === 'definitions'
          ? 'source'
          : section === 'migration'
            ? 'migration'
            : 'modeler';
  useEffect(() => {
    if (mode === 'run') {
      setHasRun(true);
      setLaunching(false);
    }
    if (mode === 'editor') {
      setHasEditor(true);
      if (editorDocumentId) setDocumentId(editorDocumentId);
    }
  }, [mode]);
  useEffect(() => {
    let active = true;
    loadedProject.current = '';
    draftRef.current = undefined;
    histories.current.clear();
    journal.current.clear();
    setState(undefined);
    setDraft(undefined);
    setImportPending(false);
    setBusy(false);
    setError('');
    setMessage('');
    void route
      .$get({ param })
      .then(readResponse)
      .then((data) => {
        if (!active) return;
        loadedProject.current = project.id;
        setState(data);
        const identified = identifyDraftScreenFields(data.definition);
        draftRef.current = identified;
        journal.current.clear();
        histories.current.clear();
        setDraft(identified);
        setDocumentId(data.definition.documents[0]?.id ?? '');
        setEditorDocumentId(
          data.definition.documents.find((doc) => doc.kind === 'runtime')?.id ?? '',
        );
        noteExternalChange();
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [project.id]);
  const dirty =
    !!state &&
    !!draft &&
    (importPending || contentSnapshot(state.definition) !== contentSnapshot(draft));
  useEffect(() => {
    const guard = (event: BeforeUnloadEvent) => {
      if (dirty) event.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    const leave = (event: MouseEvent) => {
      const link = (event.target as Element).closest?.('a[href]');
      if (!dirty || !link) return;
      const href = link.getAttribute('href') ?? '';
      if (href.startsWith('#/projects/' + project.id) || !href.startsWith('#/')) return;
      if (!window.confirm('未保存の設計変更があります。保存せずに移動しますか？'))
        event.preventDefault();
    };
    window.document.addEventListener('click', leave, true);
    return () => {
      window.removeEventListener('beforeunload', guard);
      window.document.removeEventListener('click', leave, true);
    };
  }, [dirty]);
  const selectionId = mode === 'editor' ? editorDocumentId : documentId;
  const document = draft?.documents.find((item) => item.id === selectionId);
  const editorDocument = draft?.documents.find((item) => item.id === editorDocumentId);
  function updateDefinition(next: ApplicationDefinition, replay = false, baseline?: ModelDocument) {
    const previous = draftRef.current;
    if (!previous || busy || loadedProject.current !== project.id) return;
    next = {
      ...next,
      documents: next.documents.map((value) => {
        const before = previous.documents.find((item) => item.id === value.id);
        if (!before || before === value) return value;
        if (!replay) {
          value = recordDeletedDefinitionSources(before, value);
          let history = histories.current.get(value.id) ?? definitionHistory(before);
          if (baseline?.id === value.id) history = identifyDefinitionHistory(history, baseline);
          histories.current.set(
            value.id,
            recordDefinition(history, value, textTransaction.current),
          );
        }
        journal.current.set(
          value.id,
          appendMaintenanceChanges(journal.current.get(value.id) ?? [], before, value),
        );
        return value;
      }),
    };
    draftRef.current = next;
    setDraft(next);
    setMessage('');
  }
  function returnToEditing() {
    setDocumentId(editorDocumentId);
    window.location.hash = '#/projects/' + project.id + '/editor';
  }
  async function save() {
    if (!draft || !state || loadedProject.current !== project.id) return;
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await route.$put({ param, json: { revision: state.revision, definition: draft } }),
      );
      if (loadedProject.current !== project.id) return;
      setState(result);
      // Persistence may hydrate stable native identities/defaults. The saved present must be
      // authoritative so redo back to the savepoint is clean, without discarding earlier undo.
      for (const saved of result.definition.documents) {
        const history = histories.current.get(saved.id);
        if (history)
          histories.current.set(saved.id, {
            ...history,
            present: structuredClone(saved),
            group: undefined,
          });
      }
      draftRef.current = result.definition;
      journal.current.clear();
      setDraft(result.definition);
      setImportPending(false);
      setMessage('設計を保存しました。実行中の定義への反映は「実行に適用」から行えます。');
      return result;
    } catch (error) {
      if (loadedProject.current === project.id) setError(errorMessage(error));
      return undefined;
    } finally {
      if (loadedProject.current === project.id) setBusy(false);
    }
  }
  function update(value: ModelDocument, replay = false, baseline?: ModelDocument) {
    const previous = draftRef.current;
    if (!previous || busy || loadedProject.current !== project.id) return;
    // Replay restores exact document snapshots, but keeps current application mappings.
    updateDefinition(
      {
        ...previous,
        documents: previous.documents.map((item) => (item.id === value.id ? value : item)),
      },
      replay,
      baseline,
    );
  }
  function travel(direction: 'undo' | 'redo') {
    if (busy || !document) return;
    const history = histories.current.get(document.id);
    if (!history) return;
    const next = travelDefinition(history, direction);
    if (next === history) return;
    histories.current.set(document.id, next);
    textTransaction.current = undefined;
    update(next.present, true);
    noteExternalChange();
  }
  function addDocument(kind: ModelDocument['kind']) {
    if (!draft || busy) return;
    const created = newDocument(
      kind,
      crypto.randomUUID(),
      kind === 'design' ? '新しい設計モデル' : '新しい実行定義',
    );
    journal.current.set(created.id, appendMaintenanceChanges([], undefined, created));
    const next = { ...draft, documents: [...draft.documents, created] };
    draftRef.current = next;
    setDraft(next);
    setDocumentId(created.id);
    if (kind === 'runtime' || mode === 'editor') setEditorDocumentId(created.id);
    noteExternalChange();
  }
  async function previewApply() {
    if (!document) return;
    const saved = dirty || !state?.revision ? await save() : state;
    if (!saved) return;
    setBusy(true);
    setError('');
    try {
      setPlan(
        (
          await readResponse(
            await route.plan[':documentId'].$get({ param: { ...param, documentId: document.id } }),
          )
        ).changes,
      );
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function apply() {
    if (!document || !state) return;
    setLaunching(true);
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await route.apply.$post({
          param,
          json: { revision: state.revision, documentId: document.id },
        }),
      );
      // Applying changes the active pointer, not the saved draft or local editor buffers.
      setState({ ...result, definition: state.definition });
      setPlan(undefined);
      setMessage('バックアップを作成して、保存した定義を実行に適用しました。');
      window.location.hash = '#/projects/' + project.id + '/run';
    } catch (error) {
      setLaunching(false);
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  function download() {
    if (!draft) return;
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }),
    );
    const link = window.document.createElement('a');
    link.href = url;
    link.download = 'xtea-definition.json';
    link.click();
    URL.revokeObjectURL(url);
  }
  async function importDefinition(file: File) {
    if (busy) return;
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error('定義ファイルは15MB以内で選んでください。');
      const imported = identifyDraftScreenFields(
        applicationSchema.parse(JSON.parse(await file.text())),
      );
      if (loadedProject.current !== project.id) return;
      if (dirty && !window.confirm('保存していない編集を、ファイルの定義で置き換えますか？'))
        return;
      journal.current.clear();
      histories.current.clear();
      textTransaction.current = undefined;
      for (const doc of imported.documents)
        journal.current.set(
          doc.id,
          appendMaintenanceChanges(
            [],
            state?.definition.documents.find((item) => item.id === doc.id),
            doc,
          ),
        );
      draftRef.current = imported;
      setDraft(imported);
      // Import is an explicit persistence boundary even when the incoming content equals
      // the savepoint; content equality still makes ordinary undo/redo savepoints clean.
      setImportPending(true);
      setDocumentId(imported.documents[0]?.id ?? '');
      setEditorDocumentId(imported.documents.find((doc) => doc.kind === 'runtime')?.id ?? '');
      noteExternalChange();
      setMessage('定義を読み込みました。保存前に内容を確認できます。');
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  useEffect(() => {
    const shortcut = (event: KeyboardEvent) => {
      if (
        (mode !== 'editor' && mode !== 'modeler') ||
        event.defaultPrevented ||
        event.isComposing ||
        (!event.ctrlKey && !event.metaKey) ||
        event.altKey
      )
        return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      // Browser text history remains native, including inherited contenteditable regions.
      if (target.isContentEditable || target.closest('input, textarea, [role="textbox"]')) return;
      if (target !== window.document.body && !target.closest('.application-studio')) return;
      const key = event.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      event.preventDefault();
      travel(key === 'y' || event.shiftKey ? 'redo' : 'undo');
    };
    window.addEventListener('keydown', shortcut);
    return () => window.removeEventListener('keydown', shortcut);
  });
  if (!state || !draft || loadedProject.current !== project.id)
    return error ? <Notice>{error}</Notice> : <Loading />;
  const issues = validateApplication(draft).filter((issue) => issue.document === selectionId);
  const base = '#/projects/' + project.id;
  return (
    <div
      className="application-studio"
      onFocusCapture={(event) => {
        const target = event.target;
        textTransaction.current =
          target instanceof HTMLTextAreaElement ||
          (target instanceof HTMLInputElement &&
            !['checkbox', 'radio', 'button', 'file'].includes(target.type))
            ? crypto.randomUUID()
            : undefined;
      }}
      onBlurCapture={() => {
        textTransaction.current = undefined;
      }}
    >
      <nav className="workspace-modes" aria-label="作業の切り替え">
        {(
          [
            ['modeler', 'modeler', 'モデルを設計'],
            ['editor', 'editor', '画面・ルールを設計'],
            ['run', 'run', 'アプリを実行'],
          ] as const
        ).map(([key, path, label]) => (
          <a key={key} href={base + '/' + path} aria-current={mode === key ? 'page' : undefined}>
            {label}
          </a>
        ))}
        {project.template === 'legacy' && (
          <>
            <a href={base + '/definitions'} aria-current={mode === 'source' ? 'page' : undefined}>
              原本を調べる
            </a>
            <a href={base + '/migration'} aria-current={mode === 'migration' ? 'page' : undefined}>
              移行データ
            </a>
          </>
        )}
      </nav>
      {error && <Notice>{error}</Notice>}
      {message && (
        <p className="success-notice" role="status">
          {message}
        </p>
      )}
      <p className="muted">
        起動は適用済み定義のみです。下書きは自動適用しません。設計・実行間の移動は編集中の入力と実行待ちを保持し、確定・取消しません。実行の取消は実行画面で行ってください。
      </p>
      <EditorPreferencesPanel />
      <RelatedDesignPanel
        definition={draft}
        runtimeDocumentId={
          mode === 'run' ? launchedDocumentId || state.activeDocument || '' : editorDocumentId
        }
        busy={busy}
        onChange={updateDefinition}
        onOpen={(design) => {
          // Re-resolve against the current draft; missing mappings never fall back to names.
          if (!draft.documents.includes(design)) return;
          setDocumentId(design.id);
          window.location.hash = base + '/modeler';
        }}
      />
      <div hidden={mode !== 'modeler' && mode !== 'editor'}>
        <div className="definition-bar">
          <label>
            編集中の定義
            <select
              aria-label="編集中の定義"
              value={selectionId}
              onChange={(event) => {
                setDocumentId(event.target.value);
                if (mode === 'editor') setEditorDocumentId(event.target.value);
                textTransaction.current = undefined;
                noteExternalChange();
              }}
            >
              {draft.documents.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} / {item.kind === 'design' ? '設計モデル' : '実行定義'}
                </option>
              ))}
            </select>
          </label>
          <span className="pill neutral">
            {dirty ? '未保存の変更あり' : '保存版 ' + state.revision}
          </span>
          <div className="heading-actions">
            <button
              className="button secondary"
              aria-keyshortcuts="Control+Z Meta+Z"
              disabled={busy || !histories.current.get(selectionId)?.past.length}
              onClick={() => travel('undo')}
            >
              定義を元に戻す
            </button>
            <button
              className="button secondary"
              aria-keyshortcuts="Control+Y Meta+Shift+Z"
              disabled={busy || !histories.current.get(selectionId)?.future.length}
              onClick={() => travel('redo')}
            >
              定義をやり直す
            </button>
            <button
              className="button secondary"
              disabled={busy || (!dirty && state.revision > 0)}
              onClick={() => {
                void save();
              }}
            >
              設計を保存
            </button>
            <button
              className="button primary"
              disabled={busy || document?.kind !== 'runtime'}
              onClick={() => {
                void previewApply();
              }}
            >
              <Icon name="arrow" />
              実行に適用
            </button>
          </div>
        </div>
        <div className="definition-tools">
          <button className="text-button" onClick={() => addDocument('design')}>
            設計モデルを追加
          </button>
          <button className="text-button" onClick={() => addDocument('runtime')}>
            実行定義を追加
          </button>
          <button className="text-button" onClick={download}>
            定義をエクスポート
          </button>
          <label className="text-button file-label">
            Web定義をインポート
            <input
              type="file"
              accept=".json"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void importDefinition(file);
                event.target.value = '';
              }}
            />
          </label>
        </div>
        <p className="muted">
          履歴は定義ごとに直近100操作まで、この画面を開いている間だけ保持します。保存しても取消可能です。再読込・別プロジェクト・ファイル取込で履歴を初期化します。文字入力中のCtrl/Cmd+Zはブラウザーの操作です。
        </p>
        {issues.length > 0 && (
          <details className="definition-issues">
            <summary>定義の確認事項 {issues.length}件</summary>
            <ul>
              {issues.map((issue, index) => (
                <li key={index}>
                  <code>{issue.target}</code> {issue.message}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
      <div hidden={mode !== 'modeler'}>
        {document && mode === 'modeler' ? (
          <Modeler
            key={`${project.id}:${document.id}`}
            projectId={project.id}
            document={document}
            maintenanceActions={journal.current.get(document.id) ?? []}
            externalRevision={externalRevision}
            onChange={update}
            busy={busy}
          />
        ) : (
          <h2>定義を追加して始めましょう</h2>
        )}
      </div>
      <div hidden={mode !== 'editor'} inert={mode !== 'editor' || busy || !!plan || launching}>
        {hasEditor && editorDocument?.kind === 'runtime' ? (
          <>
            <label>
              Driver起動機能（空欄は通常起動）
              <select
                aria-label="Driver起動機能"
                value={editorDocument.attributes.WebStartFunction ?? ''}
                disabled={busy}
                onChange={(event) =>
                  update({
                    ...editorDocument,
                    attributes: {
                      ...editorDocument.attributes,
                      WebStartFunction: event.target.value,
                    },
                  })
                }
              >
                <option value="">通常起動</option>
                {editorDocument.attributes.WebStartFunction &&
                  !editorDocument.functions.some(
                    (fn) => fn.id === editorDocument.attributes.WebStartFunction,
                  ) && (
                    <option value={editorDocument.attributes.WebStartFunction}>
                      {editorDocument.attributes.WebStartFunction}（定義なし）
                    </option>
                  )}
                {editorDocument.functions.map((fn) => (
                  <option key={fn.id} value={fn.id}>
                    {fn.id} / {fn.name}
                  </option>
                ))}
              </select>
            </label>
            <DefinitionEditor
              key={`${project.id}:${editorDocument.id}`}
              document={editorDocument}
              externalRevision={externalRevision}
              visible={mode === 'editor'}
              maintenanceActions={journal.current.get(editorDocument.id) ?? []}
              busy={busy}
              onChange={(next, baseline) => update(next, false, baseline)}
            />
          </>
        ) : (
          <div className="empty-state">
            <h2>設計モデルを選択しています</h2>
            <p>画面を作るには、上の選択欄で実行定義を選んでください。</p>
            <button className="button secondary" onClick={() => addDocument('runtime')}>
              実行定義を追加
            </button>
          </div>
        )}
      </div>
      <div hidden={mode !== 'run'}>
        {hasRun && (
          <RuntimeNavigationContext.Provider
            value={{ visible: mode === 'run', edit: returnToEditing }}
          >
            <ApplicationRunner
              key={state.activeRevision}
              id={project.id}
              activeRevision={state.activeRevision}
              draftRevision={state.revision}
              dirty={dirty}
              onEdit={returnToEditing}
              onLaunch={setLaunchedDocumentId}
            />
          </RuntimeNavigationContext.Provider>
        )}
      </div>
      {(mode === 'source' || mode === 'migration') && (
        <LegacyWorkspace
          key={mode}
          id={project.id}
          initialSection={mode === 'migration' ? 'data' : 'tables'}
        />
      )}
      {plan && (
        <Modal title="実行への適用内容" busy={busy} onClose={() => setPlan(undefined)}>
          <p>
            現在のデータベースと定義のバックアップを作成してから反映します。既存のデータや列は削除しません。
          </p>
          <div className="apply-changes">
            {plan.map((change) => (
              <div key={change.table}>
                <strong>{change.name}</strong>
                <span>
                  {change.action === 'create'
                    ? 'テーブルを作成'
                    : change.action === 'alter'
                      ? '項目を追加'
                      : '既存データを使用'}
                </span>
                {change.additions.length > 0 && <small>{change.additions.join(', ')}</small>}
                {change.errors.map((error) => (
                  <p className="field-error" key={error}>
                    {error}
                  </p>
                ))}
              </div>
            ))}
          </div>
          {error && <Notice>{error}</Notice>}
          <div className="modal-actions">
            <button className="button secondary" disabled={busy} onClick={() => setPlan(undefined)}>
              閉じる
            </button>
            <button
              className="button primary"
              disabled={busy || plan.some((change) => change.errors.length > 0)}
              onClick={() => {
                void apply();
              }}
            >
              {busy ? '適用しています…' : 'バックアップして適用'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
