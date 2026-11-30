import { useLayoutEffect, useRef, useState } from 'react';
import type { ActivityOutcome, OperationalHistory, OperationalPolicy } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage } from './api';
import { LiveStatus, Notice, ScrollRegion } from './components';
import { downloadRuntimeFile } from './runtime-download';
type LegacyHistory = {
  offset: number;
  cursor?: string;
  document?: string;
  revision?: number;
  definitionSha256?: string;
  tables: {
    role: string;
    table: string;
    columns: string[];
    rows: Record<string, string | null>[];
    more: boolean;
  }[];
};

const outcomes: Record<ActivityOutcome, string> = {
  running: '開始（終了は別記録）',
  completed: '完了',
  cancelled: '取消',
  rejected: '拒否',
  failed: '例外',
  unsupported: '未対応',
  interrupted: 'プロセス中断（確定済みデータを確認）',
};
const settings = [
  { key: 'logDays', label: '履歴の保持日数', min: 1, max: 365 },
  { key: 'segmentKiB', label: 'ログ分割サイズ (KiB)', min: 8, max: 1024 },
  { key: 'outputSeconds', label: '完了した出力の保持秒数', min: 10, max: 600 },
] as const;

export function ProjectOperations({ id }: { id: string }) {
  const path = '/api/projects/' + encodeURIComponent(id) + '/operation-history';
  const [history, setHistory] = useState<OperationalHistory>();
  const [legacy, setLegacy] = useState<LegacyHistory>();
  const [legacyMode, setLegacyMode] = useState<'live' | 'managed'>('live');
  const [archiveTable, setArchiveTable] = useState('');
  const [archive, setArchive] = useState<{
    revision: number;
    name: string;
    functions: { id: string; name: string; type: string; table: string }[];
    tables: {
      id: string;
      name: string;
      fields: { id: string; name: string; type: string; virtual: boolean }[];
    }[];
    functionId: string;
  }>();
  const [focus, setFocus] = useState<string>();
  const [destination, setDestination] = useState<{
    run: string;
    output: string;
    path: string;
    target: 'attachment' | 'workspace';
  }>();
  const filteredButton = useRef<HTMLButtonElement>(null);
  const latestButton = useRef<HTMLButtonElement>(null);
  const olderButton = useRef<HTMLButtonElement>(null);
  const returnSegment = useRef<string | undefined>(undefined);
  const detailsBySegment = useRef(new Map<string, HTMLDetailsElement>());
  useLayoutEffect(() => {
    if (focus) filteredButton.current?.focus();
    else if (returnSegment.current) {
      const detail = detailsBySegment.current.get(returnSegment.current);
      if (detail) {
        detail.open = true;
        detail.querySelector('summary')?.focus();
      } else latestButton.current?.focus();
      returnSegment.current = undefined;
    }
  }, [focus]);
  async function loadArchive(
    document: string,
    revision: number,
    functionId: string,
    managed = false,
  ) {
    if (busy) return;
    setBusy(true);
    setError('');
    setAnnouncement('');
    setArchive(undefined);
    try {
      const response = await trackedFetch(
        `${path}/definition/${revision}?document=${encodeURIComponent(document)}${managed ? '&source=managed' : ''}`,
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '履歴の定義を読み取れませんでした。');
      setArchive({
        revision: data.revision,
        name: data.name,
        functions: data.functions,
        tables: data.tables,
        functionId,
      });
      setArchiveTable(
        data.functions.find((fn: { id: string }) => fn.id === functionId)?.table ?? '',
      );
      setAnnouncement(`${data.name} — 定義版 ${data.revision} を読み込みました。`);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function loadLegacy(
    mode: 'live' | 'migrate' | 'managed' = 'live',
    offset = 0,
    cursor?: string,
  ) {
    if (busy) return;
    setBusy(true);
    setError('');
    setAnnouncement('');
    try {
      const response = await trackedFetch(
        path +
          '/legacy' +
          (mode === 'live' ? '' : '/managed') +
          `?offset=${offset}` +
          (cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''),
        mode === 'migrate'
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            }
          : undefined,
      );
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? '旧制御表を読み取れませんでした。');
      setLegacy(data ?? undefined);
      setLegacyMode(mode === 'live' ? 'live' : 'managed');
      setAnnouncement(
        data
          ? `${mode === 'live' ? '旧制御表の履歴' : `移行済み履歴（定義版 ${data.revision}）`}: ${data.tables.length} 表を表示しています。`
          : '移行済み履歴はありません。',
      );
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const [policy, setPolicy] = useState<OperationalPolicy>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [announcement, setAnnouncement] = useState('');
  const [error, setError] = useState('');
  async function load(before?: string) {
    setBusy(true);
    setError('');
    setAnnouncement('');
    try {
      const response = await trackedFetch(
        path + (before ? '?before=' + encodeURIComponent(before) : ''),
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '履歴を取得できませんでした。');
      const next = result as OperationalHistory;
      setHistory(next);
      setPolicy(next.policy);
      setAnnouncement(
        `${before ? '過去' : '最新'}の実行履歴: ${next.entries.length} 件を表示しています。`,
      );
      if (before && !next.next && window.document.activeElement === olderButton.current)
        latestButton.current?.focus();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function save() {
    if (!policy) return;
    setBusy(true);
    setMessage('');
    setError('');
    setAnnouncement('');
    try {
      const response = await trackedFetch(path + '/retention', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(policy),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '保持設定を保存できませんでした。');
      setPolicy(result.policy);
      setMessage('保持設定を保存しました。');
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  async function saveOutput() {
    if (!destination || busy) return;
    setBusy(true);
    setError('');
    try {
      const response = await trackedFetch(
        `${path}/downloads/${encodeURIComponent(destination.run)}/${encodeURIComponent(destination.output)}/archive`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ destination: destination.path, target: destination.target }),
        },
      );
      const result = await response.json();
      if (!response.ok) throw new Error(result.error ?? '出力を保存できませんでした。');
      setDestination(undefined);
      setAnnouncement(`プロジェクト内に保存しました: ${result.path}`);
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  const archiveFunction = archive?.functions.find((fn) => fn.id === archive.functionId);
  const archiveFields = archive?.tables.find((table) => table.id === archiveTable)?.fields;
  return (
    <section className="project-operations" aria-label="実行履歴と保持設定">
      <h2>実行履歴と保持設定</h2>
      {error && <Notice>{error}</Notice>}
      <LiveStatus message={busy ? '実行履歴と保持設定を処理しています…' : announcement} />
      {archive && (
        <section aria-label="履歴の定義">
          <h3>
            {archive.name} — 定義版 {archive.revision}
          </h3>
          {archiveFunction && (
            <p>
              {archiveFunction.name} ({archiveFunction.id}, {archiveFunction.type}) —{' '}
              {archiveFunction.table}
            </p>
          )}
          <label>
            履歴版の機能{' '}
            <select
              value={archiveFunction?.id ?? ''}
              onChange={(event) => {
                const functionId = event.target.value;
                setArchive({ ...archive, functionId });
                setArchiveTable(archive.functions.find((fn) => fn.id === functionId)?.table ?? '');
              }}
            >
              <option value="">選択してください</option>
              {archive.functions.map((fn) => (
                <option key={fn.id} value={fn.id}>
                  {fn.name} ({fn.id})
                </option>
              ))}
            </select>
          </label>
          <label>
            履歴版のテーブル{' '}
            <select
              value={archiveFields ? archiveTable : ''}
              onChange={(event) => setArchiveTable(event.target.value)}
            >
              <option value="">選択してください</option>
              {archive.tables.map((table) => (
                <option key={table.id} value={table.id}>
                  {table.name} ({table.id})
                </option>
              ))}
            </select>
          </label>
          {archiveFields && (
            <ul aria-label="履歴版の項目">
              {archiveFields.map((field) => (
                <li key={field.id}>
                  {field.name} ({field.id}) — {field.type}
                  {field.virtual ? ' · 仮想' : ''}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="button secondary" onClick={() => setArchive(undefined)}>
            定義の確認を閉じる
          </button>
        </section>
      )}
      <button
        ref={latestButton}
        type="button"
        className="button secondary"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) void load();
        }}
      >
        {history ? '最新の実行履歴を表示' : '実行履歴を表示'}
      </button>
      {history && (
        <>
          <p>プロジェクト: {id}</p>
          {!!history.downloads?.length && (
            <ul aria-label="保持済み出力">
              {history.downloads.map((file) => (
                <li key={file.output}>
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => {
                      setError('');
                      void downloadRuntimeFile(
                        `${path}/downloads/${encodeURIComponent(file.run)}/${encodeURIComponent(file.output)}`,
                        undefined,
                        undefined,
                        trackedFetch,
                      ).catch((reason) => setError(errorMessage(reason)));
                    }}
                  >
                    {file.name}
                  </button>{' '}
                  <button
                    type="button"
                    className="button secondary"
                    disabled={busy}
                    aria-label={`${file.name} をプロジェクトに保存`}
                    onClick={() => {
                      setDestination({
                        run: file.run,
                        output: file.output,
                        path: `outputs/${file.name}`,
                        target: 'attachment',
                      });
                    }}
                  >
                    プロジェクトに保存
                  </button>
                </li>
              ))}
            </ul>
          )}
          {destination && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void saveOutput();
              }}
            >
              <label>
                保存領域{' '}
                <select
                  value={destination.target}
                  disabled={busy}
                  onChange={(event) =>
                    setDestination({
                      ...destination,
                      target: event.target.value === 'workspace' ? 'workspace' : 'attachment',
                    })
                  }
                >
                  <option value="attachment">添付ファイル</option>
                  <option value="workspace">
                    作業領域（プロジェクトのスクリプトから利用可能）
                  </option>
                </select>
              </label>
              <label>
                出力先の相対パス{' '}
                <input
                  required
                  maxLength={1024}
                  disabled={busy}
                  value={destination.path}
                  onChange={(event) => setDestination({ ...destination, path: event.target.value })}
                />
              </label>
              <button className="button secondary" disabled={busy}>
                出力の保存を確定
              </button>{' '}
              <button
                type="button"
                className="button secondary"
                disabled={busy}
                onClick={() => setDestination(undefined)}
              >
                出力の保存を取消
              </button>
            </form>
          )}
          {focus && (
            <button
              ref={filteredButton}
              type="button"
              className="button secondary"
              onClick={() => setFocus(undefined)}
            >
              このページの全履歴を表示
            </button>
          )}
          {!history.entries.length && <p>このページに実行履歴はありません。</p>}
          <ul>
            {history.entries
              .filter(({ record }) => !focus || record.executionId === focus)
              .map(({ segment, record }) => (
                <li key={segment}>
                  <details
                    ref={(element) => {
                      if (element) detailsBySegment.current.set(segment, element);
                      else detailsBySegment.current.delete(segment);
                    }}
                  >
                    <summary>
                      {record.sessionEvent
                        ? `Session ${record.sessionEvent}`
                        : record.functionId || record.phase || '実行'}{' '}
                      — {outcomes[record.outcome]} — {record.endedAt ?? record.startedAt}
                    </summary>
                    <dl>
                      <dt>実行者</dt>
                      <dd>{record.actor}</dd>
                      <dt>セッション</dt>
                      <dd>{record.sessionId}</dd>
                      <dt>実行 ID</dt>
                      <dd>{record.executionId}</dd>
                      <dt>機能 / 定義 / 実行版</dt>
                      <dd>
                        {record.functionId} / {record.documentId} / {record.revision}
                      </dd>
                      {record.documentId && record.revision > 0 && (
                        <dd>
                          <button
                            type="button"
                            className="button secondary"
                            aria-disabled={busy || undefined}
                            onClick={() =>
                              void loadArchive(
                                record.documentId,
                                record.revision,
                                record.functionId,
                              )
                            }
                          >
                            この実行の定義版を確認
                          </button>
                        </dd>
                      )}
                      <dt>呼出 / 親呼出 ID</dt>
                      <dd>
                        {record.frameId ?? '—'} / {record.parentFrameId ?? '—'}
                      </dd>
                      <dt>開始 / 終了</dt>
                      <dd>
                        {record.startedAt} / {record.endedAt ?? '—'}
                      </dd>
                      <dt>結果コード / 確定回数</dt>
                      <dd>
                        {record.returnCode ?? '—'} / {record.commits ?? '—'}
                      </dd>
                    </dl>
                    {record.error && <p>{record.error}</p>}
                    {!focus &&
                      record.executionId &&
                      record.outcome !== 'completed' &&
                      record.outcome !== 'running' && (
                        <button
                          type="button"
                          className="button secondary"
                          onClick={() => {
                            returnSegment.current = segment;
                            setFocus(record.executionId);
                          }}
                        >
                          この実行の呼出経路を表示
                        </button>
                      )}
                    {record.lines && (
                      <ol start={1}>
                        {record.lines.map((line, index) => (
                          <li key={index}>
                            {line.kind === 'status' ? '状態' : '処理'}: {line.text}
                          </li>
                        ))}
                      </ol>
                    )}
                    {!!record.omitted && <p>{record.omitted} 行省略</p>}
                  </details>
                </li>
              ))}
          </ul>
          {history.next && (
            <button
              ref={olderButton}
              type="button"
              className="button secondary"
              aria-disabled={busy || undefined}
              onClick={() => {
                if (!busy) void load(history.next);
              }}
            >
              過去の実行履歴
            </button>
          )}
        </>
      )}
      <button
        type="button"
        className="button secondary"
        aria-disabled={busy || undefined}
        onClick={() => {
          if (!busy) void loadLegacy();
        }}
      >
        旧制御表の履歴を表示
      </button>
      <button
        type="button"
        className="button secondary"
        aria-disabled={busy || undefined}
        onClick={() => void loadLegacy('migrate')}
      >
        旧履歴を管理領域へ移行
      </button>
      <button
        type="button"
        className="button secondary"
        aria-disabled={busy || undefined}
        onClick={() => void loadLegacy('managed')}
      >
        移行済み履歴を表示
      </button>
      {legacyMode === 'managed' &&
        legacy?.definitionSha256 &&
        legacy.document &&
        legacy.revision && (
          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={() => void loadArchive(legacy.document!, legacy.revision!, '', true)}
          >
            移行時の定義版を確認
          </button>
        )}
      {legacyMode === 'managed' && legacy && (
        <a className="button secondary" href={path + '/legacy/managed/download'}>
          移行済み履歴を JSON で保存
        </a>
      )}
      {legacy && !legacy.tables.length && <p>適用済み定義に旧制御表の設定はありません。</p>}
      {legacy && (legacy.offset > 0 || legacy.tables.some((table) => table.more)) && (
        <div aria-label="旧履歴ページ">
          <span>{legacy.offset + 1} 件目から</span>{' '}
          <button
            type="button"
            className="button secondary"
            disabled={busy || legacy.offset === 0}
            onClick={() =>
              void loadLegacy(legacyMode, Math.max(0, legacy.offset - 100), legacy.cursor)
            }
          >
            旧履歴の前の100件
          </button>{' '}
          <button
            type="button"
            className="button secondary"
            disabled={busy || !legacy.tables.some((table) => table.more)}
            onClick={() => void loadLegacy(legacyMode, legacy.offset + 100, legacy.cursor)}
          >
            旧履歴の次の100件
          </button>
        </div>
      )}
      {legacy?.tables.map(({ role, table, columns, rows, more }) => (
        <details key={role}>
          <summary>
            {role}: {table}
          </summary>
          <ScrollRegion label={`${role}: ${table} の履歴をスクロール`}>
            <table aria-label={`${role}: ${table} の履歴`}>
              <thead>
                <tr>
                  {columns.map((column) => (
                    <th scope="col" key={column}>
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={index}>
                    {columns.map((column) => (
                      <td key={column}>{row[column] ?? '—'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollRegion>
          {more && <p>この表には次のページがあります。</p>}
        </details>
      ))}
      {policy && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) void save();
          }}
        >
          <h3>保持設定</h3>
          <p>
            完了済みのダウンロードだけに出力の期限を適用します。ログの期限は起動・終了時に確認します。
            ファイルはプロジェクト内の非公開領域に保持します。旧定義の LoggingSize
            は上限を小さくする場合に適用します。
          </p>
          {settings.map(({ key, label, min, max }) => (
            <label key={key}>
              {label}{' '}
              <input
                type="number"
                min={min}
                max={max}
                step={1}
                required
                disabled={busy}
                value={policy[key] || ''}
                onChange={(event) => setPolicy({ ...policy, [key]: Number(event.target.value) })}
              />
            </label>
          ))}
          <button className="button secondary" aria-disabled={busy || undefined}>
            保持設定を保存
          </button>
          {message && <p role="status">{message}</p>}
        </form>
      )}
    </section>
  );
}
