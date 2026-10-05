import { useEffect, useRef, useState } from 'react';
import {
  applicationSchema,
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
import type { ProjectSection } from './ProjectWorkspace';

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
  const [draft, setDraft] = useState<ApplicationDefinition>();
  // Ordinary edit operations survive tab switches and rejected saves; only a successful
  // persistence response starts a new native-style maintenance interval.
  const draftRef = useRef<ApplicationDefinition | undefined>(undefined);
  const journal = useRef(new Map<string, MaintenanceAction[]>());
  const [documentId, setDocumentId] = useState('');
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
    let active = true;
    void route
      .$get({ param })
      .then(readResponse)
      .then((data) => {
        if (!active) return;
        setState(data);
        draftRef.current = data.definition;
        journal.current.clear();
        setDraft(data.definition);
        setDocumentId(data.definition.documents[0]?.id ?? '');
        noteExternalChange();
      })
      .catch((error) => {
        if (active) setError(errorMessage(error));
      });
    return () => {
      active = false;
    };
  }, [project.id]);
  const dirty = !!state && !!draft && state.definition !== draft;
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
  const document = draft?.documents.find((item) => item.id === documentId);
  async function save() {
    if (!draft || !state) return;
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await route.$put({ param, json: { revision: state.revision, definition: draft } }),
      );
      setState(result);
      draftRef.current = result.definition;
      journal.current.clear();
      setDraft(result.definition);
      setMessage('設計を保存しました。実行中の定義への反映は「実行に適用」から行えます。');
      return result;
    } catch (error) {
      setError(errorMessage(error));
      return undefined;
    } finally {
      setBusy(false);
    }
  }
  function update(value: ModelDocument) {
    const previous = draftRef.current;
    if (!previous || busy) return;
    journal.current.set(
      value.id,
      appendMaintenanceChanges(
        journal.current.get(value.id) ?? [],
        previous.documents.find((item) => item.id === value.id),
        value,
      ),
    );
    const next = {
      ...previous,
      documents: previous.documents.map((item) => (item.id === value.id ? value : item)),
    };
    draftRef.current = next;
    setDraft(next);
    setMessage('');
  }
  function addDocument(kind: ModelDocument['kind']) {
    if (!draft) return;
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
    setBusy(true);
    setError('');
    try {
      const result = await readResponse(
        await route.apply.$post({
          param,
          json: { revision: state.revision, documentId: document.id },
        }),
      );
      setState(result);
      setPlan(undefined);
      setMessage('バックアップを作成して、保存した定義を実行に適用しました。');
      window.location.hash = '#/projects/' + project.id + '/run';
    } catch (error) {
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
    try {
      if (file.size > 15 * 1024 * 1024) throw new Error('定義ファイルは15MB以内で選んでください。');
      const imported = applicationSchema.parse(JSON.parse(await file.text()));
      if (dirty && !window.confirm('保存していない編集を、ファイルの定義で置き換えますか？'))
        return;
      journal.current.clear();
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
      setDocumentId(imported.documents[0]?.id ?? '');
      noteExternalChange();
      setMessage('定義を読み込みました。保存前に内容を確認できます。');
    } catch (error) {
      setError(errorMessage(error));
    }
  }
  if (!state || !draft) return error ? <Notice>{error}</Notice> : <Loading />;
  const issues = validateApplication(draft).filter((issue) => issue.document === documentId);
  const base = '#/projects/' + project.id;
  return (
    <div className="application-studio">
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
      {(mode === 'modeler' || mode === 'editor') && (
        <>
          <div className="definition-bar">
            <label>
              編集中の定義
              <select
                aria-label="編集中の定義"
                value={documentId}
                onChange={(event) => {
                  setDocumentId(event.target.value);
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
          {document ? (
            mode === 'modeler' ? (
              <Modeler
                key={`${project.id}:${document.id}`}
                projectId={project.id}
                document={document}
                maintenanceActions={journal.current.get(document.id) ?? []}
                externalRevision={externalRevision}
                onChange={update}
                busy={busy}
              />
            ) : document.kind === 'runtime' ? (
              <DefinitionEditor
                key={`${project.id}:${document.id}`}
                document={document}
                externalRevision={externalRevision}
                maintenanceActions={journal.current.get(document.id) ?? []}
                busy={busy}
                onChange={update}
              />
            ) : (
              <div className="empty-state">
                <h2>設計モデルを選択しています</h2>
                <p>画面を作るには、上の選択欄で実行定義を選んでください。</p>
                <button className="button secondary" onClick={() => addDocument('runtime')}>
                  実行定義を追加
                </button>
              </div>
            )
          ) : (
            <div className="empty-state">
              <h2>定義を追加して始めましょう</h2>
            </div>
          )}
        </>
      )}
      {mode === 'run' && (
        <ApplicationRunner
          key={state.activeRevision}
          id={project.id}
          activeRevision={state.activeRevision}
        />
      )}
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
