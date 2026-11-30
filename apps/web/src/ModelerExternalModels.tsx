import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  previewExternalTable,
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
    void inspect(projectId, reference, tableId, request.signal)
      .then((result: ExternalTableSource) => {
        if (!request.signal.aborted) setSource(result);
      })
      .catch((err) => {
        if (!request.signal.aborted) setError(errorMessage(err));
      })
      .finally(() => {
        if (!request.signal.aborted) setPending(false);
      });
    return () => request.abort();
  }, [projectId, reference, tableId, refresh]);
  let diagnostic = error;
  let preview: ReturnType<typeof previewExternalTable> | undefined;
  if (source && !dismissed) {
    try {
      preview = previewExternalTable(document, identity, source);
    } catch (err) {
      diagnostic = errorMessage(err);
    }
  }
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
        now.onChange(previewExternalTable(now.document, identity, fresh).document);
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
      {diagnostic && <p role="alert">{diagnostic}</p>}
      {pending && <small>参照先を確認しています…</small>}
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
          <p>
            前回同期した項目・キーのうち、使用中または編集済みのものは削除できません。同期先の名前、所属、関連・参照・スクリプトは保持します。自動確認では下書きを変更しません。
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
