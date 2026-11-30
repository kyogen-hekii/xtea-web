import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  previewExternalTable,
  ExternalSyncConflict,
  type ExternalSyncChoice,
  externalModelReferences,
  type ExternalUsageReport,
  tableIdentity,
  type ExternalModelInfo,
  type ExternalTableSource,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';

async function inspect(project: string, reference: string, table?: string, signal?: AbortSignal) {
  const query = new URLSearchParams({ reference });
  if (table) query.set('table', table);
  return readResponse(
    await trackedFetch(`/api/projects/${encodeURIComponent(project)}/modeler/external?${query}`, {
      signal,
    }),
  );
}
function Reference({ projectId, reference }: { projectId: string; reference: string }) {
  const [info, setInfo] = useState<ExternalModelInfo>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [changed, setChanged] = useState(false);
  return (
    <li>
      <button
        type="button"
        className="text-button"
        disabled={pending}
        onClick={async () => {
          setError('');
          setPending(true);
          try {
            const next: ExternalModelInfo = await inspect(projectId, reference);
            setChanged(!!info && info.sha256 !== next.sha256);
            setInfo(next);
          } catch (err) {
            setError(errorMessage(err));
          } finally {
            setPending(false);
          }
        }}
      >
        参照元を確認: {reference}
      </button>
      {error ? (
        <small role="status">{error}</small>
      ) : (
        info && (
          <small role="status">
            {info.name} ({info.tableCount} テーブル、{info.sha256.slice(0, 12)})
            {changed ? ' — 変更あり' : ''}
          </small>
        )
      )}
    </li>
  );
}
export function ModelerExternalModels({
  projectId,
  references,
}: {
  projectId: string;
  references: string;
}) {
  const items = externalModelReferences(references);
  return (
    items.length > 0 && (
      <details>
        <summary>参照元モデルを確認</summary>
        <ul>
          {items.map((reference, index) => (
            <Reference key={reference + index} projectId={projectId} reference={reference} />
          ))}
        </ul>
      </details>
    )
  );
}
const linkageLabels = {
  linked: '同期元まで確認済み',
  unverified: '同じIDの候補（同期元を確認できません）',
  different: '別の同期元（対象外）',
  ambiguous: 'テーブルIDが重複（対象外）',
} as const;
export function ModelerExternalTableUses({
  projectId,
  documentId,
  tableId,
}: {
  projectId: string;
  documentId: string;
  tableId: string;
}) {
  const [result, setResult] = useState<ExternalUsageReport>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function readUses() {
    setPending(true);
    setError('');
    setResult(undefined);
    try {
      const query = new URLSearchParams({ document: documentId, table: tableId });
      setResult(
        await readResponse(
          await trackedFetch(
            `/api/projects/${encodeURIComponent(projectId)}/modeler/external-uses?${query}`,
          ),
        ),
      );
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPending(false);
    }
  }
  return (
    <details>
      <summary>外部モデルの利用機能</summary>
      <button
        type="button"
        className="button secondary"
        disabled={pending}
        onClick={() => void readUses()}
      >
        保存版の参照元をたどる
      </button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <p>
            保存版 {result.revision}
            {result.models.length ? '' : ' — 参照元モデルなし'}
          </p>
          <ul>
            {result.models.map(({ path, name, linkage, uses }) => (
              <li key={path}>
                <strong>{name}</strong> ({path}) — {linkageLabels[linkage]}
                {uses.length > 0 && (
                  <ul>
                    {uses.map((use, i) => (
                      <li key={i}>
                        {use.functionId} — {use.functionName} / 入出力 {use.ioId || 'IDなし'} /{' '}
                        {use.crud || 'CRUD未指定'}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {result.diagnostics.length > 0 && (
            <ul aria-label="外部モデルの診断">
              {result.diagnostics.map((text, i) => (
                <li key={i}>{text}</li>
              ))}
            </ul>
          )}
        </>
      )}
    </details>
  );
}

export function ModelerTableSync({
  projectId,
  document,
  table,
  busy,
  onChange,
}: {
  projectId: string;
  document: ModelDocument;
  table: ModelTable;
  busy?: boolean;
  onChange: (document: ModelDocument) => void;
}) {
  const [source, setSource] = useState<ExternalTableSource>();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [decisions, setDecisions] = useState<{
    document: ModelDocument;
    source: ExternalTableSource;
    values: Map<string, ExternalSyncChoice>;
  }>();
  const attempted = useRef<ExternalTableSource>(undefined);
  const confirmation = useRef<AbortController | undefined>(undefined);
  const latest = useRef({ document, busy, onChange });
  useLayoutEffect(() => {
    latest.current = { document, busy, onChange };
  }, [document, busy, onChange]);
  useEffect(() => () => confirmation.current?.abort(), []);
  const identity = tableIdentity(table);
  const reference = table.attributes.SynchFile ?? '';
  const tableId = table.id;
  useEffect(() => {
    const request = new AbortController();
    let inspecting = false;
    async function check() {
      if (inspecting || confirmation.current) return;
      inspecting = true;
      try {
        const result: ExternalTableSource = await inspect(
          projectId,
          reference,
          tableId,
          request.signal,
        );
        if (request.signal.aborted) return;
        setError('');
        setSource((previous) =>
          previous?.path === result.path && previous.sha256 === result.sha256 ? previous : result,
        );
      } catch (err) {
        if (!request.signal.aborted) {
          setSource(undefined);
          setError(errorMessage(err));
        }
      } finally {
        inspecting = false;
        if (!request.signal.aborted) setPending(false);
      }
    }
    void check();
    const timer = automatic ? window.setInterval(() => void check(), 30_000) : undefined;
    return () => {
      request.abort();
      window.clearInterval(timer);
    };
  }, [projectId, reference, tableId, refresh, automatic]);
  let diagnostic = error;
  let conflict: ExternalSyncConflict | undefined;
  let preview: ReturnType<typeof previewExternalTable> | undefined;
  const choices =
    decisions?.document === document && decisions.source === source ? decisions.values : undefined;
  if (source && !dismissed) {
    try {
      preview = previewExternalTable(document, identity, source, choices);
    } catch (err) {
      if (err instanceof ExternalSyncConflict) conflict = err;
      else diagnostic = errorMessage(err);
    }
  }
  const applyable = !!preview && (preview.changedSource || preview.needsBaseline);
  useEffect(() => {
    if (
      automatic &&
      !error &&
      !busy &&
      !pending &&
      !confirming &&
      source &&
      applyable &&
      !choices?.size &&
      attempted.current !== source
    ) {
      attempted.current = source;
      void confirm();
    }
  });
  async function confirm() {
    if (busy || pending || confirmation.current || !source) return;
    const request = new AbortController();
    confirmation.current = request;
    setConfirming(true);
    setError('');
    try {
      const fresh: ExternalTableSource = await inspect(
        projectId,
        reference,
        tableId,
        request.signal,
      );
      if (request.signal.aborted) return;
      const now = latest.current;
      if (fresh.sha256 !== source.sha256 || fresh.path !== source.path) {
        setSource(fresh);
        setError('確認中に参照先ファイルが変わりました。新しい差分を確認してください。');
      } else if (now.document !== document || now.busy) {
        setError('確認中に下書きが変わりました。最新の差分を確認してください。');
      } else {
        now.onChange(previewExternalTable(now.document, identity, fresh, choices).document);
      }
    } catch (err) {
      if (!request.signal.aborted) {
        setError(errorMessage(err));
        setSource(undefined);
      }
    } finally {
      if (confirmation.current === request) confirmation.current = undefined;
      if (!request.signal.aborted) setConfirming(false);
    }
  }
  return (
    <div>
      <button
        type="button"
        className="button secondary"
        disabled={busy || pending || confirming}
        onClick={() => {
          setPending(true);
          setSource(undefined);
          setError('');
          setDismissed(false);
          setRefresh((value) => value + 1);
        }}
      >
        外部テーブルの同期を確認
      </button>
      <label>
        <input
          type="checkbox"
          checked={automatic}
          onChange={(event) => setAutomatic(event.target.checked)}
        />{' '}
        表示中のテーブルを30秒ごとに確認し、競合のない同期を下書きに反映
      </label>
      {diagnostic && <p role="alert">{diagnostic}</p>}
      {pending && <small>参照先を確認しています…</small>}
      {conflict && source && !pending && (
        <fieldset disabled={busy || confirming}>
          <legend>同期の競合</legend>
          <p role="status">{conflict.message}</p>
          <details>
            <summary>同期先（現在）</summary>
            <pre>{JSON.stringify(conflict.local, null, 2)}</pre>
          </details>
          <details>
            <summary>同期元（適用後）</summary>
            <pre>
              {conflict.upstream === null ? '削除' : JSON.stringify(conflict.upstream, null, 2)}
            </pre>
          </details>
          {(['local', 'upstream'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className="button secondary"
              onClick={() =>
                setDecisions({
                  document,
                  source,
                  values: new Map([...(choices ?? []), [conflict.key, value]]),
                })
              }
            >
              {value === 'local' ? '同期先を保持' : '同期元を使用'}
            </button>
          ))}
        </fieldset>
      )}
      {!!choices?.size && (
        <button
          type="button"
          className="button secondary"
          disabled={confirming}
          onClick={() => setDecisions(undefined)}
        >
          競合の選択をリセット
        </button>
      )}
      {preview && !pending && (
        <div>
          <p role="status">
            {preview.changedSource
              ? '参照先ファイル: 新規または変更あり'
              : '参照先ファイル: 変更なし'}
          </p>
          <p>
            追加項目: {preview.addedFields.join('、') || 'なし'} / 更新項目:{' '}
            {preview.updatedFields.join('、') || 'なし'} / 保持するローカル項目:{' '}
            {preview.retainedFields.join('、') || 'なし'} / 追加キー:{' '}
            {preview.addedKeys.join('、') || 'なし'} / 更新キー:{' '}
            {preview.updatedKeys.join('、') || 'なし'} / 削除キー:{' '}
            {preview.deletedKeys.join('、') || 'なし'} / 削除項目:{' '}
            {preview.deletedFields.join('、') || 'なし'}
          </p>
          {preview.renamedPrimary && (
            <p>
              同期元の一次識別子ID: {preview.renamedPrimary.before} → {preview.renamedPrimary.after}
              （同期先のID {preview.renamedPrimary.local} は保持）
            </p>
          )}
          <p>
            使用中の項目・キーは削除できません。自動反映は下書きのみを更新し、保存操作は必要です。同期先の名前、所属、関連・参照・スクリプトは保持します。
          </p>
          <button
            type="button"
            className="button primary"
            disabled={
              busy ||
              confirming ||
              (!preview.changedSource &&
                !preview.needsBaseline &&
                !preview.addedFields.length &&
                !preview.updatedFields.length &&
                !preview.deletedFields.length &&
                !preview.addedKeys.length &&
                !preview.updatedKeys.length &&
                !preview.deletedKeys.length)
            }
            onClick={() => void confirm()}
          >
            同期結果を下書きに反映
          </button>{' '}
          <button
            type="button"
            className="button secondary"
            disabled={confirming}
            onClick={() => {
              setDismissed(true);
              setError('');
            }}
          >
            同期を見送る
          </button>
        </div>
      )}
    </div>
  );
}
