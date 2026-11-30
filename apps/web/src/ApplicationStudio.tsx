import { useEffect, useRef, useState } from 'react';
import { SqlContext } from './SqlCompatibilityContext';
import {
  parseWebDefinition,
  definitionHistory,
  definitionOperationLabel,
  identifyDefinitionHistory,
  recordDefinition,
  recordDeletedDefinitionSources,
  mapScanScreenFields,
  identifyDraftScreenFields,
  travelDefinition,
  type DefinitionHistory,
  appendMaintenanceChanges,
  newDocument,
  type MaintenanceAction,
  validateApplication,
  type ApplicationState,
  type DefinitionIssue,
  type ApplicationDefinition,
  type ModelDocument,
  type Project,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { Icon, Loading, Modal, Notice } from './components';
import { Modeler } from './Modeler';
import { DefinitionEditor } from './DefinitionEditor';
import { DesignRuntimeConversion } from './DesignRuntimeConversion';
import { XeafMerge } from './XeafMerge';
import { EditorSchemaComparison } from './EditorSchemaComparison';
import { SQLTools } from './SQLTools';
import { MaintenanceExchange } from './MaintenanceExchange';
import { TableMaintenance } from './TableMaintenance';
import { ApplicationRunner } from './ApplicationRunner';
import { ApplicationMigrationOptions } from './ApplicationMigrationOptions';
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
type Change = {
  table: string;
  name: string;
  action: string;
  additions: string[];
  differences: string[];
  destructive: boolean;
  errors: string[];
  externalRepairs?: { field: string; size?: number; nullable?: boolean }[];
};
export function ApplicationStudio({
  project,
  section,
  sqlContext,
}: {
  project: Project;
  section: ProjectSection;
  sqlContext?: import('@xtea/model').SqlCompatibilityContext | null;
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
  // Synchronous lock closes same-tick save/import/edit races before busy renders.
  const pendingWrite = useRef(false);
  const projectEpoch = useRef(0);
  const [documentId, setDocumentId] = useState('');
  const [editorDocumentId, setEditorDocumentId] = useState('');
  const [hasRun, setHasRun] = useState(section === 'run' || section === 'data');
  const [hasEditor, setHasEditor] = useState(section === 'editor' || section === 'designer');
  const [launching, setLaunching] = useState(false);
  const [launchedDocumentId, setLaunchedDocumentId] = useState('');
  // 読込・取込・文書切替など、下書きがユーザー編集以外で置き換えられた回数。
  // 定義編集UIはこの値の変化で、編集中の一時状態を保存済みの値で初期化し直す。
  const [externalRevision, setExternalRevision] = useState(0);
  const [historyRevision, setHistoryRevision] = useState(0);
  const noteExternalChange = () => setExternalRevision((revision) => revision + 1);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [copyName, setCopyName] = useState<string>();
  const [copiedProject, setCopiedProject] = useState<Project>();
  const [copyError, setCopyError] = useState('');
  const [plan, setPlan] = useState<{
    revision: number;
    documentId: string;
    planToken: string;
    unsaved?: true;
    changes: Change[];
    definitionChanges: { path: string; before: string; after: string }[];
    blockingIssues: Pick<DefinitionIssue, 'target' | 'message' | 'code'>[];
    issues?: DefinitionIssue[];
  }>();
  const [confirmDestructive, setConfirmDestructive] = useState(false);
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
    projectEpoch.current++;
    pendingWrite.current = false;
    textTransaction.current = undefined;
    draftRef.current = undefined;
    histories.current.clear();
    journal.current.clear();
    setState(undefined);
    setDraft(undefined);
    setImportPending(false);
    setCopyName(undefined);
    setCopiedProject(undefined);
    setPlan(undefined);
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
      if (!dirty || !link || link.getAttribute('target')?.toLowerCase() === '_blank') return;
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
  type DraftUpdate = { replay?: boolean; baseline?: ModelDocument; repairPlan?: typeof plan };
  function updateDefinition(
    next: ApplicationDefinition,
    { replay, baseline, repairPlan }: DraftUpdate = {},
  ) {
    const previous = draftRef.current;
    // Only the repair offered by the current preview may edit through its modal.
    if (
      !previous ||
      busy ||
      pendingWrite.current ||
      (plan && plan !== repairPlan) ||
      loadedProject.current !== project.id
    )
      return;
    next = {
      ...next,
      documents: next.documents.map((value) => {
        const before = previous.documents.find((item) => item.id === value.id);
        if (!before || before === value) return value;
        if (!replay) {
          value = recordDeletedDefinitionSources(before, value);
          let history =
            histories.current.get(value.id) ??
            definitionHistory(before, journal.current.get(value.id));
          if (baseline?.id === value.id) history = identifyDefinitionHistory(history, baseline);
          const recorded = recordDefinition(history, value, textTransaction.current);
          histories.current.set(value.id, recorded);
          journal.current.set(value.id, recorded.journal);
        }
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
    if (!draft || !state || plan || pendingWrite.current || loadedProject.current !== project.id)
      return;
    const epoch = projectEpoch.current;
    const savingMode = mode;
    pendingWrite.current = true;
    textTransaction.current = undefined;
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await route.$put({ param, json: { revision: state.revision, definition: draft } }),
      );
      if (loadedProject.current !== project.id || projectEpoch.current !== epoch) return;
      setState(result);
      // Native Modeler File/Save resets the log (Modeler.java 8500–8507).
      // Editor retains its existing savepoint traversal contract.
      for (const saved of result.definition.documents) {
        if (savingMode === 'modeler') {
          histories.current.delete(saved.id);
          continue;
        }
        const history = histories.current.get(saved.id);
        if (history)
          histories.current.set(saved.id, {
            ...history,
            present: structuredClone(saved),
            group: undefined,
            journal: [],
            pastJournal: history.pastJournal.map(() => []),
            futureJournal: history.futureJournal.map(() => []),
          });
      }
      if (savingMode === 'modeler') setHistoryRevision((revision) => revision + 1);
      draftRef.current = result.definition;
      journal.current.clear();
      setDraft(result.definition);
      setImportPending(false);
      setMessage('設計を保存しました。実行中の定義への反映は「実行に適用」から行えます。');
      return result;
    } catch (error) {
      if (loadedProject.current === project.id && projectEpoch.current === epoch)
        setError(errorMessage(error));
      return undefined;
    } finally {
      if (loadedProject.current === project.id && projectEpoch.current === epoch) {
        pendingWrite.current = false;
        setBusy(false);
      }
    }
  }
  async function saveAs() {
    if (
      !state ||
      document?.kind !== 'design' ||
      !copyName?.trim() ||
      plan ||
      pendingWrite.current ||
      loadedProject.current !== project.id
    )
      return;
    const epoch = projectEpoch.current;
    pendingWrite.current = true;
    setBusy(true);
    setCopyError('');
    setCopiedProject(undefined);
    try {
      const { project: copy } = await readResponse(
        await route['save-as'].$post({
          param,
          json: { revision: state.revision, name: copyName, document },
        }),
      );
      if (projectEpoch.current !== epoch) return;
      setCopiedProject(copy);
      setCopyName(undefined);
    } catch (error) {
      if (projectEpoch.current === epoch) setCopyError(errorMessage(error));
    } finally {
      if (projectEpoch.current === epoch) {
        pendingWrite.current = false;
        setBusy(false);
      }
    }
  }
  function update(value: ModelDocument, options?: DraftUpdate) {
    const previous = draftRef.current;
    if (!previous || busy || loadedProject.current !== project.id) return;
    // Replay restores exact document snapshots, but keeps current application mappings.
    updateDefinition(
      {
        ...previous,
        documents: previous.documents.map((item) => (item.id === value.id ? value : item)),
      },
      options,
    );
  }
  function travel(direction: 'undo' | 'redo') {
    if (busy || pendingWrite.current || plan || !document) return;
    const history = histories.current.get(document.id);
    if (!history) return;
    const next = travelDefinition(history, direction);
    if (next === history) return;
    histories.current.set(document.id, next);
    journal.current.set(document.id, next.journal);
    textTransaction.current = undefined;
    update(next.present, { replay: true });
    noteExternalChange();
  }
  function revertDocument() {
    if (busy || pendingWrite.current || plan || !document || !state) return;
    const saved = state.definition.documents.find((item) => item.id === document.id);
    if (!saved || JSON.stringify(saved) === JSON.stringify(document)) return;
    if (
      !window.confirm(
        '編集中の定義を最後に保存した内容に復帰しますか？この定義の未保存の変更と履歴を破棄します。',
      )
    )
      return;
    // Canonical savepoint only; sourceTree is provenance, not an editable backup.
    update(structuredClone(saved), { replay: true });
    histories.current.delete(saved.id);
    journal.current.delete(saved.id);
    textTransaction.current = undefined;
    noteExternalChange();
    setMessage('この定義を保存版に復帰しました。他の定義と実行データは変更していません。');
  }
  function addDocument(kind: ModelDocument['kind']) {
    if (!draft || busy || plan || pendingWrite.current) return;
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
    if (!document || busy || plan || pendingWrite.current) return;
    const epoch = projectEpoch.current;
    const saved = dirty || !state?.revision ? await save() : state;
    if (!saved || projectEpoch.current !== epoch) return;
    pendingWrite.current = true;
    setBusy(true);
    setError('');
    try {
      setConfirmDestructive(false);
      const inspected = await readResponse(
        await route.plan[':documentId'].$get({ param: { ...param, documentId: document.id } }),
      );
      if (projectEpoch.current !== epoch) return;
      if (inspected.revision !== saved.revision)
        throw new Error(
          '別の画面で保存版が変更されています。再読込して定義と差分を確認してください。',
        );
      setPlan(inspected);
    } catch (error) {
      if (projectEpoch.current === epoch) setError(errorMessage(error));
    } finally {
      if (projectEpoch.current === epoch) {
        pendingWrite.current = false;
        setBusy(false);
      }
    }
  }
  async function inspectUnsaved() {
    if (!editorDocument || !draft || !state || busy || plan || pendingWrite.current) return;
    const epoch = projectEpoch.current;
    pendingWrite.current = true;
    setBusy(true);
    setError('');
    try {
      const inspected = await readResponse(
        await route.plan[':documentId'].$post({
          param: { ...param, documentId: editorDocument.id },
          json: { revision: state.revision, definition: draft },
        }),
      );
      if (projectEpoch.current === epoch)
        setPlan({ ...inspected, unsaved: true, planToken: '', definitionChanges: [] });
    } catch (error) {
      if (projectEpoch.current === epoch) setError(errorMessage(error));
    } finally {
      if (projectEpoch.current === epoch) {
        pendingWrite.current = false;
        setBusy(false);
      }
    }
  }
  async function apply() {
    if (!document || !state || !plan || plan.unsaved || pendingWrite.current) return;
    const epoch = projectEpoch.current;
    pendingWrite.current = true;
    setLaunching(true);
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await route.apply.$post({
          param,
          json: {
            revision: plan.revision,
            documentId: plan.documentId,
            planToken: plan.planToken,
            confirmDestructive,
          },
        }),
      );
      if (projectEpoch.current !== epoch) return;
      // Applying changes the active pointer, not the saved draft or local editor buffers.
      setState({ ...result, definition: state.definition });
      setPlan(undefined);
      setMessage('バックアップを作成して、保存した定義を実行に適用しました。');
      window.location.hash = '#/projects/' + project.id + '/run';
    } catch (error) {
      if (projectEpoch.current === epoch) {
        setLaunching(false);
        setError(errorMessage(error));
      }
    } finally {
      if (projectEpoch.current === epoch) {
        pendingWrite.current = false;
        setBusy(false);
      }
    }
  }
  function download() {
    if (!draft) return;
    const url = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { ...draft, ...(context ? { sqlContextCandidate: context } : {}) },
            null,
            2,
          ),
        ],
        { type: 'application/json' },
      ),
    );
    const link = window.document.createElement('a');
    link.href = url;
    link.download = 'xtea-definition.json';
    link.click();
    URL.revokeObjectURL(url);
  }
  async function downloadLegacy(utf8 = false, active = false) {
    const id = active ? state?.activeDocument : selectionId;
    const revision = active ? state?.activeRevision : state?.revision;
    if (busy || (!active && dirty) || !id || revision == null || pendingWrite.current) return;
    const epoch = projectEpoch.current;
    setBusy(true);
    setError('');
    try {
      const response = await api.api.projects[':id'].application.export[':documentId'].$get({
        param: { id: project.id, documentId: id },
        query: {
          ...(utf8 ? { encoding: 'utf8' } : {}),
          ...(active ? { version: 'active' } : {}),
          revision: String(revision),
        },
      });
      if (!response.ok) {
        await readResponse(response);
        return;
      }
      const blob = await response.blob();
      if (projectEpoch.current !== epoch) return;
      const url = URL.createObjectURL(blob);
      const link = window.document.createElement('a');
      link.href = url;
      link.download = active
        ? `active-${revision}.xeaf`
        : `edited.${document?.kind === 'design' ? 'xead' : 'xeaf'}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      if (projectEpoch.current === epoch) setError(errorMessage(error));
    } finally {
      if (projectEpoch.current === epoch) setBusy(false);
    }
  }
  async function importDefinition(file: File) {
    if (busy || plan || pendingWrite.current) return;
    const epoch = projectEpoch.current;
    pendingWrite.current = true;
    textTransaction.current = undefined;
    setBusy(true);
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error('定義ファイルは15MB以内で選んでください。');
      const imported = parseWebDefinition(await file.text());
      if (loadedProject.current !== project.id || projectEpoch.current !== epoch) return;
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
      if (projectEpoch.current === epoch) setError(errorMessage(error));
    } finally {
      if (projectEpoch.current === epoch) {
        pendingWrite.current = false;
        setBusy(false);
      }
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
      if (
        target.isContentEditable ||
        target.closest(
          'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]',
        )
      )
        return;
      // Dialogs may hold uncommitted previews; never replay behind their focus trap.
      if (target.closest('dialog[open]') || busy || pendingWrite.current || plan) return;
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
  const context = sqlContext === undefined ? (state.sqlContext ?? null) : sqlContext;
  const issues = validateApplication(draft, context).filter(
    (issue) => issue.document === selectionId,
  );
  const base = '#/projects/' + project.id;
  const content = (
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
              disabled={busy || !!plan}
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
              disabled={busy || !!plan || !histories.current.get(selectionId)?.past.length}
              title={definitionOperationLabel(histories.current.get(selectionId), 'undo')}
              aria-describedby="definition-history-operation"
              onClick={() => travel('undo')}
            >
              定義を元に戻す
            </button>
            <button
              className="button secondary"
              aria-keyshortcuts="Control+Y Meta+Shift+Z"
              disabled={busy || !!plan || !histories.current.get(selectionId)?.future.length}
              title={definitionOperationLabel(histories.current.get(selectionId), 'redo')}
              aria-describedby="definition-history-operation"
              onClick={() => travel('redo')}
            >
              定義をやり直す
            </button>
            {mode === 'modeler' && (
              <button
                className="button secondary"
                disabled={
                  busy ||
                  !!plan ||
                  !document ||
                  !state.definition.documents.some(
                    (saved) =>
                      saved.id === document.id &&
                      JSON.stringify(saved) !== JSON.stringify(document),
                  )
                }
                onClick={revertDocument}
              >
                保存版に復帰
              </button>
            )}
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
          <DesignRuntimeConversion
            key={project.id}
            definition={draft}
            selectedDocument={selectionId}
            busy={busy || !!plan}
            onConfirm={(next, runtimeDocument) => {
              if (busy || pendingWrite.current || plan || loadedProject.current !== project.id)
                return;
              updateDefinition(next);
              setDocumentId(runtimeDocument);
              setEditorDocumentId(runtimeDocument);
              noteExternalChange();
              window.location.hash = base + '/editor';
            }}
          />
          <button className="text-button" onClick={() => addDocument('design')}>
            設計モデルを追加
          </button>
          <button className="text-button" onClick={() => addDocument('runtime')}>
            実行定義を追加
          </button>
          {mode === 'modeler' && document?.kind === 'design' && (
            <button
              className="text-button"
              disabled={busy || !!plan}
              onClick={() => {
                setCopyError('');
                setCopyName(`${project.name.slice(0, 74)} コピー`);
              }}
            >
              設計を別名保存
            </button>
          )}
          <button className="text-button" onClick={download}>
            定義をエクスポート
          </button>
          <button
            className="text-button"
            disabled={busy || dirty || !!plan}
            title="編集中の定義の保存版を出力します。先に設計を保存してください。"
            onClick={() => void downloadLegacy()}
          >
            保存版を旧形式でダウンロード
          </button>
          <button
            className="text-button"
            disabled={busy || dirty || !!plan}
            title="元の文字コードで表せない文字がある場合に利用できます。"
            onClick={() => void downloadLegacy(true)}
          >
            旧形式をUTF-8でダウンロード
          </button>
          {state.activeRevision !== null && (
            <button
              className="text-button"
              disabled={busy || !!plan}
              onClick={() => void downloadLegacy(true, true)}
            >
              有効版 {state.activeRevision} のxeafをダウンロード
            </button>
          )}
          {mode === 'editor' && document?.kind === 'runtime' && (
            <>
              <XeafMerge
                key={`merge:${project.id}:${document.id}`}
                project={project.id}
                document={document}
                context={context}
                disabled={busy || !!plan}
                onChange={(next) => {
                  update(next);
                  noteExternalChange();
                }}
              />
              <EditorSchemaComparison
                key={`schema:${project.id}:${document.id}`}
                project={project.id}
                document={document}
                revision={state.revision}
                activeDocument={state.activeDocument}
                onDeactivate={() =>
                  setState(
                    (value) => value && { ...value, activeDocument: null, activeRevision: null },
                  )
                }
                context={context}
                dirty={dirty}
                disabled={busy || !!plan}
                onChange={(next) => {
                  update(next);
                  noteExternalChange();
                }}
              />
            </>
          )}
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
        {copiedProject && (
          <p role="status">
            別名で保存しました。{' '}
            <a href={`#/projects/${copiedProject.id}/modeler`} target="_blank" rel="noreferrer">
              {copiedProject.name} を開く（新しいタブ）
            </a>
          </p>
        )}
        <p className="muted">
          履歴は定義ごとに直近100操作まで、この画面を開いている間だけ保持します。
          {mode === 'modeler'
            ? 'モデルの保存成功・保存版への復帰で履歴を初期化します。復帰は保存済みの定義だけが対象です。'
            : '画面・ルールの保存後も取消可能です。'}
          再読込・別プロジェクト・ファイル取込で履歴を初期化します。定義切替は各定義の履歴を保持します。文字入力中のCtrl/Cmd+Zはブラウザーの操作です。
        </p>
        <p className="muted" id="definition-history-operation">
          元に戻す: {definitionOperationLabel(histories.current.get(selectionId), 'undo') || 'なし'}
          {' / '}やり直す:{' '}
          {definitionOperationLabel(histories.current.get(selectionId), 'redo') || 'なし'}
        </p>
        {document?.kind === 'runtime' && (
          <ApplicationMigrationOptions
            key={document.id}
            document={document}
            disabled={busy || !!plan}
            onChange={update}
          />
        )}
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
            draftRevision={state.revision}
            dirty={dirty}
            externalRevision={externalRevision}
            historyRevision={historyRevision}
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
            <SQLTools
              key={`sql:${project.id}:${editorDocument.id}`}
              project={project.id}
              document={editorDocument}
              disabled={busy || !!plan}
              onChange={update}
            />
            {mode === 'editor' && (
              <MaintenanceExchange
                key={`exchange:${project.id}:${editorDocument.id}`}
                project={project.id}
                definition={editorDocument}
                disabled={busy || !!plan}
              />
            )}
            <TableMaintenance
              key={`maintenance:${project.id}:${editorDocument.id}:${state.activeRevision}`}
              project={project.id}
              disabled={busy || !!plan}
            />
            <button
              className="button secondary"
              disabled={!dirty}
              aria-disabled={busy || !!plan || undefined}
              onClick={() => void inspectUnsaved()}
            >
              未保存の変更をDBと照合
            </button>
            <DefinitionEditor
              key={`${project.id}:${editorDocument.id}`}
              document={editorDocument}
              externalRevision={externalRevision}
              visible={mode === 'editor'}
              maintenanceActions={journal.current.get(editorDocument.id) ?? []}
              busy={busy}
              onChange={(next, baseline) => update(next, { baseline })}
            />
          </>
        ) : (
          <div className="empty-state">
            <h2>設計モデルを選択しています</h2>
            <p>
              設計モデルから続けるには、上の「設計から実行定義へ」で変換してください。既存の実行定義は選択欄から開けます。
            </p>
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
      {copyName !== undefined && (
        <Modal title="設計を別名保存" busy={busy} onClose={() => setCopyName(undefined)}>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void saveAs();
            }}
          >
            <p>
              現在の設計モデルとプロジェクト内の資料を、新しいプロジェクトに保存します。元の設計や業務データは変更しません。
            </p>
            <label>
              別名保存先のプロジェクト名{' '}
              <input
                required
                maxLength={80}
                value={copyName}
                disabled={busy}
                onChange={(event) => setCopyName(event.target.value)}
              />
            </label>
            {copyError && <p role="alert">{copyError}</p>}
            <button className="button primary" disabled={busy || !copyName.trim()} type="submit">
              別名で保存する
            </button>
          </form>
        </Modal>
      )}
      {plan && (
        <Modal
          title={plan.unsaved ? '未保存の変更とDBの照合' : '実行への適用内容'}
          busy={busy}
          onClose={() => setPlan(undefined)}
        >
          {plan.unsaved ? (
            <p tabIndex={-1} data-modal-initial-focus>
              現在のDBでの検査結果です。構造変更 {plan.changes.length} 件、定義診断{' '}
              {plan.blockingIssues.length} 件。設計もDBも保存・適用していません。
            </p>
          ) : plan.blockingIssues.some((issue) => issue.code === 'sql-predicate') ? (
            <p>
              保存版 {plan.revision}{' '}
              の固定検索条件にエラーがあります。DB構造・全値の検査や変更は行っていません。編集に戻って修正してください。
            </p>
          ) : (
            <p>
              保存版 {plan.revision}{' '}
              と現在のDB構造・全値に結び付いた差分です。取消ではDBを変更しません。適用前に復旧用バックアップを作成します。除去・変換前の全値は退避表にも保持します。競合時は閉じて差分を再確認してください。
            </p>
          )}
          {plan.definitionChanges.length > 0 && (
            <details>
              <summary>
                実行定義の変更 {plan.definitionChanges.length}件（ルール・属性を含む）
              </summary>
              {plan.definitionChanges.map((change) => (
                <details key={change.path}>
                  <summary>{change.path}</summary>
                  <p>適用前</p>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {change.before}
                  </pre>
                  <p>保存版</p>
                  <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
                    {change.after}
                  </pre>
                </details>
              ))}
            </details>
          )}
          {plan.blockingIssues.map((issue, index) => (
            <p key={index} className="field-error">
              {issue.target}: {issue.message}
            </p>
          ))}
          {plan.issues
            ?.filter((issue) => issue.code === 'start-script' && issue.severity === 'warning')
            .map((issue, index) => (
              <p key={index}>
                {issue.target}: {issue.message}
              </p>
            ))}
          <div className="apply-changes">
            {plan.changes.map((change, index) => (
              <div key={change.table + ':' + change.action + ':' + index}>
                <strong>{change.name}</strong>
                <span>
                  {change.action === 'create'
                    ? 'テーブルを作成'
                    : change.action === 'alter'
                      ? '定義・構造を変更'
                      : change.action === 'remove'
                        ? '割当を除去・退避'
                        : '既存データを使用'}
                </span>
                <ul>
                  {change.differences.map((difference, index) => (
                    <li key={index}>{difference}</li>
                  ))}
                </ul>
                {change.errors.map((error) => (
                  <p className="field-error" key={error}>
                    {error}
                  </p>
                ))}
                {change.externalRepairs?.map(({ field, size, nullable }) => (
                  <button
                    type="button"
                    className="button secondary"
                    key={field}
                    disabled={busy || dirty || plan.unsaved || document?.id !== plan.documentId}
                    onClick={() => {
                      if (
                        busy ||
                        dirty ||
                        plan.unsaved ||
                        !document ||
                        document.id !== plan.documentId
                      )
                        return;
                      update(
                        {
                          ...document,
                          tables: document.tables.map((table) =>
                            table.id !== change.table
                              ? table
                              : {
                                  ...table,
                                  fields: table.fields.map((item) =>
                                    item.id !== field
                                      ? item
                                      : {
                                          ...item,
                                          ...(size !== undefined && { size }),
                                          ...(nullable !== undefined && { nullable }),
                                        },
                                  ),
                                },
                          ),
                        },
                        { repairPlan: plan },
                      );
                      setPlan(undefined);
                      setConfirmDestructive(false);
                      setMessage(
                        '下書きのみ変更しました。設計を保存し、差分を再確認してください。',
                      );
                    }}
                  >
                    {field}: PostgreSQL実体に下書きを合わせる
                    {size !== undefined ? `（桁数 ${size}）` : ''}
                    {nullable !== undefined ? (nullable ? '（NULL可）' : '（必須）') : ''}
                  </button>
                ))}
              </div>
            ))}
          </div>
          {!plan.unsaved && plan.changes.some((change) => change.destructive) && (
            <label>
              <input
                type="checkbox"
                checked={confirmDestructive}
                onChange={(event) => setConfirmDestructive(event.target.checked)}
              />
              置換・除去と退避内容を確認しました
            </label>
          )}
          {error && <Notice>{error}</Notice>}
          <div className="modal-actions">
            <button className="button secondary" disabled={busy} onClick={() => setPlan(undefined)}>
              閉じる
            </button>
            {!plan.unsaved && (
              <button
                className="button primary"
                disabled={
                  busy ||
                  plan.blockingIssues.length > 0 ||
                  plan.changes.some((change) => change.errors.length > 0) ||
                  (plan.changes.some((change) => change.destructive) && !confirmDestructive)
                }
                onClick={() => {
                  void apply();
                }}
              >
                {busy ? '適用しています…' : 'バックアップして適用'}
              </button>
            )}
          </div>
        </Modal>
      )}
    </div>
  );
  return <SqlContext.Provider value={context}>{content}</SqlContext.Provider>;
}
