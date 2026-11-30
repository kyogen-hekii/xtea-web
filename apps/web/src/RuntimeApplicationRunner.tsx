import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  primaryKey,
  type AppPage,
  type AppRecord,
  type ExecutionState,
  type ModelDocument,
  type ModelFunction,
  type RecordValues,
  type RetainedDownload,
} from '@xtea/model';
import { activityTimeout } from './activity';
import { errorMessage, readResponse } from './api';
import { Loading, Notice } from './components';
import { HostFeedback, useHostFeedbackSession } from './HostFeedback';
import {
  ExecutionOutputContext,
  ExecutionReturnContext,
  ExecutionStartGuardContext,
  useExecutionStartGuard,
  useExecutionRecoveryOwner,
} from './ExecutionReturnContext';
import { RuntimeHelpContext, runtimeKeyDown } from './runtime-controls';
import { RuntimeMenuHelp } from './RuntimeMenuHelp';
import { RuntimeRenderScopeContext, useRuntimeFetch } from './RuntimeRenderScope';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import { ScriptLauncher } from './ScriptLauncher';
import { AggregateEditor } from './AggregateEditor';
import { downloadRuntimeFile } from './runtime-download';
import {
  acknowledgeDetachedRuntimeStart,
  assertRuntimeFetchActive,
  bindRuntimeFetch,
  captureRuntimeAcknowledgement,
  lostRuntime,
  readDetachedRuntimeMarker,
  recoverDetachedRuntimeStart,
  runtimeFetch,
  runtimeLifetimeSignal,
  syncDetachedRuntimeMarker,
  type DetachedRuntimeMarker,
  type RuntimeIdentity,
} from './runtime-fetch';
import { adaptRuntimeView, type AdaptedRuntimeView, type RuntimeView } from './runtime-view';

const detachedNotice = '前の子処理の結果は不明です。保存済みデータを確認してから実行してください。';

type RuntimeProjectView = RuntimeView & {
  execution?: ExecutionState;
  retainedAggregateOpen?: true;
  /** Read-only parent restore hint; not live-child authority. */
  aggregateRestore?: NonNullable<ExecutionState['aggregateOwner']>;
  aggregateRestoreRunId?: string;
};
async function loadRuntimeView(id: string, fetcher: typeof fetch) {
  const result = await readResponse(
    await fetcher(`/api/projects/${encodeURIComponent(id)}/execute/presentation`),
  );
  assertRuntimeFetchActive(fetcher);
  const view = result as RuntimeProjectView;
  if (!view || view.format !== 1 || view.developerLaunch !== false)
    throw Error('利用者向けの実行資料を確認できません。');
  return { view, adapted: adaptRuntimeView(view) };
}

/** Mounted only for a runtime-authenticated shell. This guard survives runner
 * remounts but is aborted when the authenticated lifetime changes. */
export function RuntimeExecutionProvider({
  lifetime,
  identity,
  children,
}: {
  lifetime: string;
  identity?: RuntimeIdentity;
  children: ReactNode;
}) {
  const scope = identity ? JSON.stringify([identity.project, identity.id, lifetime]) : lifetime;
  return (
    <RuntimeExecutionLifetime key={scope} lifetime={lifetime}>
      {children}
    </RuntimeExecutionLifetime>
  );
}
function RuntimeExecutionLifetime({
  lifetime,
  children,
}: {
  lifetime: string;
  children: ReactNode;
}) {
  const signal = useMemo(() => runtimeLifetimeSignal(lifetime), [lifetime]);
  const fetcher = useMemo(() => bindRuntimeFetch(lifetime), [lifetime]);
  const guard = useExecutionStartGuard(true, signal);
  return (
    <ExecutionStartGuardContext.Provider value={{ ...guard, fetch: fetcher }}>
      {children}
    </ExecutionStartGuardContext.Provider>
  );
}

/** A runtime principal never requests owner application/asset APIs or sees a
 * developer-launch fallback. Child metadata is refreshed only from live server
 * frames; ScriptLauncher gates every waiting step on that refresh. */
export function RuntimeApplicationRunner({ id }: { id: string }) {
  const provider = useContext(ExecutionStartGuardContext);
  const feedback = useHostFeedbackSession(id, provider?.fetch ?? runtimeFetch);
  return (
    <>
      <HostFeedback id={id} fetcher={provider?.fetch ?? runtimeFetch} session={feedback} />
      <RuntimeOutputLibrary key={id} id={id} fetcher={provider?.fetch ?? runtimeFetch} />
      <RuntimeRunnerContent id={id} onSessionEnd={feedback.retire} />
    </>
  );
}
function RuntimeOutputLibrary({ id, fetcher }: { id: string; fetcher: typeof fetch }) {
  const [files, setFiles] = useState<RetainedDownload[]>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const base = `/api/projects/${encodeURIComponent(id)}/execute/output-library`;
  async function load() {
    setBusy(true);
    setError('');
    setFiles(undefined);
    try {
      setFiles(await readResponse(await fetcher(base)));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="再ダウンロード可能な出力">
      <button
        type="button"
        className="button secondary"
        disabled={busy}
        onClick={() => void load()}
      >
        保持済み出力を取得
      </button>
      {error && <Notice>{error}</Notice>}
      {files &&
        (files.length ? (
          <ul>
            {files.map((file) => (
              <li key={file.output}>
                <button
                  type="button"
                  className="button secondary"
                  onClick={() => {
                    setError('');
                    void downloadRuntimeFile(
                      `${base}/${encodeURIComponent(file.run)}/${encodeURIComponent(file.output)}`,
                      undefined,
                      undefined,
                      fetcher,
                    ).catch((reason) => setError(errorMessage(reason)));
                  }}
                >
                  {file.name}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>保持済み出力はありません。</p>
        ))}
    </section>
  );
}
function RuntimeRunnerContent({ id, onSessionEnd }: { id: string; onSessionEnd: () => boolean }) {
  const [projection, setProjection] = useState<AdaptedRuntimeView>();
  const [loadedProject, setLoadedProject] = useState('');
  const [menuId, setMenuId] = useState('');
  const [functionId, setFunctionId] = useState('');
  const [initial, setInitial] = useState<ExecutionState>();
  const [retainedAggregateOpen, setRetainedAggregateOpen] = useState(false);
  const [aggregateOwner, setAggregateOwner] = useState<{
    functionId: string;
    key: RecordValues;
    childId?: string;
  }>();
  const [nonce, setNonce] = useState(0);
  const [live, setLive] = useState(false);
  const [ended, setEnded] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const clearDetachedNotice = useCallback(() => {
    setNotice((current) => (current === detachedNotice ? '' : current));
  }, []);
  const [outputs, setOutputs] = useState<ExecutionState>();
  const [detached, setDetached] = useState<DetachedRuntimeMarker>();
  const [detachedStatus, setDetachedStatus] = useState<'alive' | 'current'>();
  const [detachedError, setDetachedError] = useState('');
  const [syncingDetached, setSyncingDetached] = useState(true);
  const [resolvingDetached, setResolvingDetached] = useState(false);
  const recoveryPending = useRef(false);
  const inheritedStartGuard = useContext(ExecutionStartGuardContext);
  const localStartGuard = useExecutionStartGuard(true);
  const startGuard = inheritedStartGuard ?? localStartGuard;
  const fetcher = startGuard.fetch ?? runtimeFetch;
  const recoveryStart = useExecutionRecoveryOwner(startGuard);
  const endScope = useMemo(() => ({}), [id, fetcher]);
  const activeEndScope = useRef<object | undefined>(endScope);
  useLayoutEffect(() => {
    activeEndScope.current = endScope;
    return () => {
      activeEndScope.current = undefined;
    };
  }, [endScope]);
  const blocked = live || startGuard.phase !== 'idle' || resolvingDetached;
  const identity = useRef<{ id: string; revision: number } | undefined>(undefined);
  const generation = useRef(0);
  const refresh = useCallback(
    async (expected?: { runId: string; stepId?: string }) => {
      const version = ++generation.current;
      const { adapted, view } = await loadRuntimeView(id, fetcher);
      if (version !== generation.current)
        throw Error('実行画面が変更されました。もう一度確認してください。');
      if (
        expected &&
        (view.execution?.id !== expected.runId ||
          (expected.stepId !== undefined && view.execution.pending?.stepId !== expected.stepId))
      )
        throw Error('実行中の画面が変更されました。もう一度確認してください。');
      if (
        !identity.current ||
        adapted.revision !== identity.current.revision ||
        adapted.document.id !== identity.current.id
      )
        throw Error('有効版が変更されています。実行を読み直してください。');
      setProjection(adapted);
      setLive(!!view.execution && ['running', 'waiting'].includes(view.execution.status));
    },
    [id, fetcher],
  );
  useEffect(() => {
    setNotice('');
  }, [id]);
  useEffect(() => {
    if (ended) return;
    let active = true;
    let registryChecked = false;
    const version = ++generation.current;
    setError('');
    setSyncingDetached(true);
    setProjection(undefined);
    identity.current = undefined;
    // A live predecessor can itself prevent presentation from loading.
    let captured: DetachedRuntimeMarker | undefined;
    try {
      const marker = readDetachedRuntimeMarker(id, fetcher);
      captured = marker;
      if (marker) {
        const retirement = startGuard.retirement;
        if (!retirement) throw Error('前の子処理を安全に復元できません。');
        retirement.holdDetached(marker.key, marker.raw);
      }
      setDetached(marker);
      setDetachedStatus(undefined);
      setDetachedError('');
    } catch (cause) {
      setError(errorMessage(cause));
      setSyncingDetached(false);
      return () => {
        active = false;
        generation.current++;
      };
    }
    void syncDetachedRuntimeMarker(id, fetcher, () => active && version === generation.current)
      .then(({ marker, cleared }) => {
        assertRuntimeFetchActive(fetcher);
        if (!active || version !== generation.current) throw Error('実行画面が変更されました。');
        registryChecked = true;
        if (marker) clearDetachedNotice();
        const retirement = startGuard.retirement;
        if ((captured || marker) && !retirement) throw Error('前の子処理を安全に復元できません。');
        if (captured && (!marker || marker.key !== captured.key || marker.raw !== captured.raw))
          retirement!.resolveDetached(captured.key, captured.raw);
        if (marker) retirement!.holdDetached(marker.key, marker.raw);
        setDetached(marker);
        if (cleared) setNotice(detachedNotice);
        setSyncingDetached(false);
        return loadRuntimeView(id, fetcher);
      })
      .then(async ({ view, adapted }) => {
        // A terminal parent restore hint proves no live start outcome. It must
        // not clear a separate uncertain-start marker from another invocation.
        const expired = await lostRuntime(id, !!view.execution, fetcher);
        assertRuntimeFetchActive(fetcher);
        if (!active || version !== generation.current) return;
        identity.current = { id: adapted.document.id, revision: adapted.revision };
        setProjection(adapted);
        setLoadedProject(id);
        if (expired)
          setNotice(
            (previous) =>
              previous ||
              '前の処理を復元できません。保存済みデータを確認してから再実行してください。',
          );
        if (expired && startGuard.begin(recoveryStart))
          startGuard.uncertain(
            recoveryStart,
            captureRuntimeAcknowledgement(id, undefined, fetcher),
          );
        const owner = view.execution?.aggregateOwner ?? view.aggregateRestore;
        const root = owner?.functionId ?? view.execution?.functionId;
        if (root && adapted.access.get(root) !== 'direct')
          throw Error('実行中の機能を安全に復元できません。');
        setMenuId(
          root
            ? (adapted.menus.find((menu) =>
                menu.options.some((option) => option.functionId === root),
              )?.id ?? '')
            : (adapted.menus[0]?.id ?? ''),
        );
        setFunctionId(root ?? '');
        setInitial(view.execution);
        setRetainedAggregateOpen(view.retainedAggregateOpen === true);
        setAggregateOwner(
          owner && { ...owner, childId: view.execution?.id ?? view.aggregateRestoreRunId },
        );
        setLive(!!view.execution && ['running', 'waiting'].includes(view.execution.status));
      })
      .catch((cause) => {
        if (active && version === generation.current) {
          if (!registryChecked) clearDetachedNotice();
          setError(errorMessage(cause));
        }
      })
      .finally(() => {
        if (active && version === generation.current) setSyncingDetached(false);
      });
    return () => {
      active = false;
      generation.current++;
    };
  }, [id, reload, ended, fetcher, clearDetachedNotice]);
  const refreshDetached = async () => {
    const synced = await syncDetachedRuntimeMarker(id, fetcher).catch((error) => {
      clearDetachedNotice();
      throw error;
    });
    assertRuntimeFetchActive(fetcher);
    const marker = synced.marker;
    if (marker) clearDetachedNotice();
    const retirement = startGuard.retirement;
    if ((detached || marker) && !retirement) throw Error('前の子処理を安全に確認できません。');
    if (detached && (!marker || marker.key !== detached.key || marker.raw !== detached.raw))
      retirement!.resolveDetached(detached.key, detached.raw);
    if (marker) retirement!.holdDetached(marker.key, marker.raw);
    setDetached(marker);
    setDetachedStatus(undefined);
    if (detached) setError('');
    if (synced.cleared || (detached && !marker)) setNotice(detachedNotice);
    return marker;
  };
  const acknowledgeStart = async () => {
    const owner = startGuard.owner;
    if (!owner || recoveryPending.current) return;
    recoveryPending.current = true;
    setResolvingDetached(true);
    setDetachedError('');
    try {
      const observed = detached ?? readDetachedRuntimeMarker(id, fetcher);
      const marker = await refreshDetached();
      if (marker?.intent) {
        if (marker.intent.attemptId !== observed?.intent?.attemptId)
          throw Error('前の処理が変わりました。「前のセッションを確認」を押してください。');
        await acknowledgeDetachedRuntimeStart(id, fetcher, marker);
      }
      startGuard.acknowledge(owner);
      if (marker || !detached) setNotice('');
    } catch (cause) {
      setDetachedError(errorMessage(cause));
    } finally {
      recoveryPending.current = false;
      setResolvingDetached(false);
    }
  };
  const startAcknowledgement = startGuard.phase === 'uncertain' &&
    (startGuard.owner === recoveryStart || startGuard.detached) && (
      <div role="alert">
        {detachedError && !detached && <p>{detachedError}</p>}
        {startGuard.detached && (
          <p>
            起動の結果を確認できません。保存済みの変更を確認してください。自動的に再実行しません。入力待ちの処理が残っている場合は、画面を再読み込みして復元・終了できます。
          </p>
        )}
        <button
          className="button secondary"
          disabled={resolvingDetached || syncingDetached}
          onClick={() => void acknowledgeStart()}
        >
          保存状況を確認して新規実行を許可
        </button>
      </div>
    );
  const resolveDetached = async (action: 'check' | 'end') => {
    if (!detached || recoveryPending.current) return;
    recoveryPending.current = true;
    setResolvingDetached(true);
    setDetachedError('');
    try {
      // Refresh even a malformed or edited browser cache from the current
      // authenticated principal's registry before checking or ending it.
      const marker = await refreshDetached();
      const retirement = startGuard.retirement;
      if (!retirement) throw Error('前の子処理を安全に確認できません。');
      if (!marker) {
        if (!projection) {
          setError('');
          setReload((value) => value + 1);
        }
        return;
      }
      // A changed row must be inspected explicitly, never ended because an
      // earlier attempt's End button was clicked.
      if (action === 'end' && marker.intent?.attemptId !== detached.intent?.attemptId)
        throw Error('前の処理が変わりました。「前のセッションを確認」を押してください。');
      const result = await recoverDetachedRuntimeStart(id, fetcher, marker, action);
      assertRuntimeFetchActive(fetcher);
      if (result.status === 'ended') {
        retirement.resolveDetached(marker.key, marker.raw);
        setDetached(undefined);
        setDetachedStatus(undefined);
        if (!projection) {
          setError('');
          setReload((value) => value + 1);
        }
      } else setDetachedStatus(result.status);
    } catch (cause) {
      setDetachedError(errorMessage(cause));
    } finally {
      recoveryPending.current = false;
      setResolvingDetached(false);
    }
  };
  const detachedRecovery = detached && (
    <div role="alert" className="notice" data-runtime-detached-recovery>
      <p>前の子処理の起動結果が不明です。保存状況を確認し、前のセッションを確認してください。</p>
      {!detached.intent && (
        <p>
          保存された復旧情報を読み取れません。「前のセッションを確認」を押してサーバーから復元してください。
        </p>
      )}
      {detachedError && <p>{detachedError}</p>}
      {detachedStatus === 'current' && (
        <p>現在のセッションです。ログアウトしてから確認してください。</p>
      )}
      {detachedStatus === 'alive' && (
        <p>前のセッションが実行中です。終了すると、その未保存の処理は破棄されます。</p>
      )}
      <button
        className="button secondary"
        disabled={resolvingDetached || syncingDetached}
        onClick={() => void resolveDetached('check')}
      >
        前のセッションを確認
      </button>
      {detachedStatus === 'alive' && (
        <button
          className="button secondary"
          disabled={resolvingDetached}
          onClick={() => void resolveDetached('end')}
        >
          前のセッションを終了
        </button>
      )}
    </div>
  );
  // The warning describes a confirmed empty registry, not a live or pending
  // recovery check. Other notices (for example a child error) are independent.
  const shownNotice =
    notice === detachedNotice && (detached || syncingDetached || resolvingDetached) ? '' : notice;
  if (ended)
    return (
      <div className="empty-state">
        {detachedRecovery}
        {shownNotice && <Notice>{shownNotice}</Notice>}
        {startAcknowledgement}
        <h2>セッションを終了しました</h2>
        {error && <Notice>{error}</Notice>}
        <button
          className="button primary"
          disabled={startGuard.phase !== 'idle'}
          onClick={() => setEnded(false)}
        >
          アプリを開く
        </button>
      </div>
    );
  if (error && startGuard.phase === 'idle')
    return (
      <>
        {detachedRecovery}
        {shownNotice && <Notice>{shownNotice}</Notice>}
        <Notice>{error}</Notice>
        <button className="button secondary" onClick={() => setReload((value) => value + 1)}>
          起動を再試行
        </button>
      </>
    );
  if (!projection || loadedProject !== id)
    return (
      <>
        {detachedRecovery}
        {shownNotice && <Notice>{shownNotice}</Notice>}
        {error && <Notice>{error}</Notice>}
        {startAcknowledgement}
        <Loading />
      </>
    );
  const menu = projection.menus.find((item) => item.id === menuId);
  const fn = projection.document.functions.find((item) => item.id === functionId);
  const help = menu && { name: menu.name, menuId: menu.id, projectId: id, help: menu.help };
  const exitRuntime = () => {
    // Unmounting registers retirement synchronously. A later selection cannot
    // start until cancellation is confirmed.
    setFunctionId('');
    setInitial(undefined);
    setAggregateOwner(undefined);
    setLive(false);
  };
  const endSession = async () => {
    const sessionEndOwner = {};
    if (live || !startGuard.begin(sessionEndOwner)) return;
    const current = () => activeEndScope.current === endScope;
    try {
      const retirement = startGuard.retirement;
      if (!retirement) throw Error('前の処理を安全に終了できません。');
      // Do not implicitly retry a failed DELETE. Wait for existing attempts to
      // settle before asking the server to end the old session.
      await retirement.settleForSessionEnd();
      assertRuntimeFetchActive(fetcher);
      if (!current()) return;
      const result: unknown = await readResponse(
        await fetcher(`/api/projects/${encodeURIComponent(id)}/execute/session`, {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
      );
      assertRuntimeFetchActive(fetcher);
      if (!current()) return;
      if (!result || typeof result !== 'object' || !('ended' in result) || result.ended !== true)
        throw Error('セッションの終了を確認できませんでした。');
      if (!onSessionEnd()) return;
      // Pick up any cleanup registered while the HTTP response was in flight.
      await retirement.settleForSessionEnd();
      assertRuntimeFetchActive(fetcher);
      if (!current()) return;
      retirement.confirmSessionEnd();
      setError(
        ('closingScriptFailed' in result && result.closingScriptFailed === true) ||
          ('cleanupFailed' in result && result.cleanupFailed === true)
          ? 'セッションは終了しましたが、終了スクリプトまたは後処理に失敗しました。'
          : '',
      );
      setProjection(undefined);
      setEnded(true);
    } catch (cause) {
      if (current()) setError(errorMessage(cause));
    } finally {
      startGuard.complete(sessionEndOwner);
    }
  };
  const content = (
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh, fetch: fetcher }}>
      <RuntimeHelpContext.Provider value={help}>
        <ExecutionReturnContext.Provider
          value={(state) => {
            if (state.status !== 'completed' || state.result?.RETURN_TO !== 'MENU') return false;
            setLive(false);
            setFunctionId('');
            setInitial(undefined);
            setAggregateOwner(undefined);
            return true;
          }}
        >
          <ExecutionOutputContext.Provider value={setOutputs}>
            <section>
              {error && <Notice>{error}</Notice>}
              {shownNotice && <Notice>{shownNotice}</Notice>}
              {startAcknowledgement}
              {detachedRecovery}
              <div className="studio-toolbar">
                <div>
                  <p className="eyebrow">DRIVER</p>
                  <h2>{projection.document.name}</h2>
                </div>
                <span className="pill neutral">実行版 {projection.revision}</span>
                {live && startGuard.phase === 'idle' && (
                  <button className="button secondary" onClick={exitRuntime}>
                    処理を終了して機能を選択
                  </button>
                )}
                <button
                  className="button subtle"
                  disabled={blocked}
                  onClick={() => void endSession()}
                >
                  セッションを終了
                </button>
              </div>
              <details aria-label="定義の事前準備" data-testid="runtime-preload">
                <summary>
                  定義の事前準備:{' '}
                  {projection.preload.skipped
                    ? 'SKIP_PRELOAD'
                    : `${projection.preload.prepared.length}件`}
                </summary>
                <p>参照: {projection.preload.requested.join(';') || 'なし'}</p>
                {projection.preload.prepared.map((item) => (
                  <p key={item.functionId}>
                    {item.functionId}: {item.type} 準備済み
                  </p>
                ))}
                {projection.preload.diagnostics.map((item) => (
                  <p role="alert" key={item.functionId}>
                    {item.functionId}: {item.status}
                  </p>
                ))}
              </details>
              {!!outputs?.outputs?.length && (
                <nav aria-label="出力ファイル" className="toolbar">
                  {outputs.outputs.map((output, index) => {
                    const url = `/api/projects/${encodeURIComponent(id)}/execute/runs/${encodeURIComponent(outputs.id)}/presentation/outputs/${encodeURIComponent(output.id)}`;
                    return (
                      <div
                        key={output.id}
                        role="group"
                        style={{ minWidth: 0, maxWidth: '100%', overflowWrap: 'anywhere' }}
                        aria-label={
                          output.reportFunction
                            ? output.reportFunction.name + ' (' + output.reportFunction.id + ')'
                            : output.name
                        }
                      >
                        {output.reportFunction && (
                          <p className="muted">
                            {output.reportFunction.name} (<code>{output.reportFunction.id}</code>)
                          </p>
                        )}
                        <a
                          className="button secondary"
                          href={url}
                          download
                          onClick={(event) => {
                            event.preventDefault();
                            void downloadRuntimeFile(url, undefined, undefined, fetcher).catch(
                              (cause) => setError(errorMessage(cause)),
                            );
                          }}
                        >
                          {output.mime === 'application/pdf'
                            ? 'PDFをダウンロード' +
                              (outputs.outputs!.length > 1 ? ` (${index + 1})` : '')
                            : 'ファイルをダウンロード: ' + output.name}
                        </a>
                        {(output.warnings ?? []).map((warning, warningIndex) => (
                          <p role="status" key={warningIndex}>
                            {warning}
                          </p>
                        ))}
                      </div>
                    );
                  })}
                </nav>
              )}
              <div className="runner-layout">
                <aside
                  className="function-browser"
                  onKeyDown={(event) => {
                    if (event.key === 'F1') runtimeKeyDown(event, {}, blocked);
                  }}
                >
                  <select
                    aria-label="実行メニュー"
                    value={menuId}
                    disabled={blocked}
                    onChange={(event) => {
                      setMenuId(event.target.value);
                      setFunctionId('');
                      setInitial(undefined);
                      setAggregateOwner(undefined);
                    }}
                  >
                    {!projection.menus.length && (
                      <option value="">利用可能なメニューはありません</option>
                    )}
                    {projection.menus.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.name}
                      </option>
                    ))}
                  </select>
                  {menu?.help && <RuntimeMenuHelp menu={help} />}
                  {menu?.options.map((option, index) => {
                    const item = projection.document.functions.find(
                      (fn) => fn.id === option.functionId,
                    );
                    return (
                      <button
                        key={index}
                        disabled={
                          blocked || !item || projection.access.get(option.functionId) !== 'direct'
                        }
                        className={functionId === option.functionId ? 'selected' : ''}
                        onClick={() => {
                          if (!item || projection.access.get(item.id) !== 'direct') return;
                          setInitial(undefined);
                          setAggregateOwner(undefined);
                          setFunctionId(item.id);
                          // Direct record/header roots first offer a picker;
                          // that preview is not a child-navigation capability.
                          setLive(!['XF200', 'XF300'].includes(item.type));
                          setNonce((value) => value + 1);
                        }}
                      >
                        <strong>{option.optionName || item?.name || option.functionId}</strong>
                        <span>
                          <code>{option.functionId}</code>
                          {item && <small>{item.type}</small>}
                        </span>
                      </button>
                    );
                  })}
                </aside>
                {fn && projection.access.get(fn.id) === 'direct' ? (
                  <div
                    className="runner-content"
                    inert={startGuard.phase === 'uncertain' && startGuard.owner === recoveryStart}
                  >
                    {aggregateOwner?.functionId === fn.id ? (
                      <AggregateEditor
                        id={id}
                        document={projection.document}
                        fn={fn}
                        headerKey={aggregateOwner.key}
                        restoreChildId={aggregateOwner.childId}
                        onChildStarting={clearDetachedNotice}
                        onChildStarted={() => setLive(true)}
                        onChildFinished={(message) => {
                          setLive(false);
                          setInitial(undefined);
                          if (message) setNotice(message);
                        }}
                      />
                    ) : fn.type === 'XF200' && !initial ? (
                      <RuntimeRecordRoot
                        key={`${id}:${fn.id}:${nonce}`}
                        id={id}
                        fn={fn}
                        document={projection.document}
                        revision={projection.revision}
                        disabled={blocked}
                        onStarting={() => setLive(true)}
                        onState={(state) => setLive(['running', 'waiting'].includes(state.status))}
                        onFinished={() => setLive(false)}
                      />
                    ) : fn.type === 'XF300' && !initial ? (
                      <RuntimeHeaderRoot
                        key={`${id}:${fn.id}:${nonce}`}
                        id={id}
                        fn={fn}
                        document={projection.document}
                        revision={projection.revision}
                        disabled={blocked}
                        onStarting={() => setLive(true)}
                        onState={(state) => setLive(['running', 'waiting'].includes(state.status))}
                        onFinished={() => setLive(false)}
                      />
                    ) : (
                      <ScriptLauncher
                        key={`${id}:${fn.id}:${nonce}`}
                        id={id}
                        fn={fn}
                        document={projection.document}
                        definitionRevision={projection.revision}
                        initialState={initial}
                        autoStart={!initial}
                        retainedAggregateOpen={fn.type === 'XF310' && retainedAggregateOpen}
                        autoOpenConsole
                        onStartResolved={(state) =>
                          setLive(['running', 'waiting'].includes(state.status))
                        }
                        onStartFailed={() => setLive(false)}
                        onFinished={() => {
                          setLive(false);
                          setInitial(undefined);
                        }}
                      />
                    )}
                  </div>
                ) : (
                  <div className="empty-state">
                    <h3>
                      {menu?.options.length
                        ? '機能を選択してください'
                        : '利用可能な機能はありません'}
                    </h3>
                  </div>
                )}
              </div>
            </section>
          </ExecutionOutputContext.Provider>
        </ExecutionReturnContext.Provider>
      </RuntimeHelpContext.Provider>
    </RuntimeRenderScopeContext.Provider>
  );
  return (
    <ExecutionStartGuardContext.Provider value={startGuard}>
      <RuntimeNavigationContext.Provider
        value={{
          visible: true,
          exitRuntime: live && startGuard.phase === 'idle' ? exitRuntime : undefined,
        }}
      >
        {content}
      </RuntimeNavigationContext.Provider>
    </ExecutionStartGuardContext.Provider>
  );
}

/** A direct XF300 root needs a header key before its retained invocation. The
 * picker uses only this granted function's scoped direct picker endpoint; all
 * subsequent actions and children remain in the owning ScriptExecution. */
function RuntimeHeaderRoot({
  id,
  fn,
  document,
  revision,
  disabled,
  onStarting,
  onState,
  onFinished,
}: {
  id: string;
  fn: ModelFunction;
  document: ModelDocument;
  revision: number;
  disabled: boolean;
  onStarting: () => void;
  onState: (state: ExecutionState) => void;
  onFinished: () => void;
}) {
  const table = document.tables.find((item) => item.id === fn.table);
  const keys = fn.headerKeys.length ? fn.headerKeys : table ? primaryKey(table) : [];
  const [inputs, setInputs] = useState<RecordValues>({});
  const [selected, setSelected] = useState<RecordValues>();
  const [error, setError] = useState('');
  if (!table || !keys.length) return <Notice>見出しキーを確認できません。</Notice>;
  const select = (key: RecordValues) => {
    setError('');
    onStarting();
    setSelected(key);
  };
  return (
    <div className="function-runtime">
      <h2>{fn.name}</h2>
      {error && <Notice>{error}</Notice>}
      {selected ? (
        <ScriptLauncher
          id={id}
          fn={fn}
          document={document}
          definitionRevision={revision}
          parameters={selected}
          autoStart
          onStartResolved={onState}
          onStartFailed={onFinished}
          onFinished={(state) => {
            if (state.status === 'failed') setError(state.error || '処理を完了できません。');
            setSelected(undefined);
            onFinished();
          }}
        />
      ) : (
        <fieldset disabled={disabled} className="form-fields">
          <form
            className="header-key-form"
            onSubmit={(event) => {
              event.preventDefault();
              select({ ...inputs });
            }}
          >
            {keys.map((key) => (
              <label key={key}>
                {table.fields.find((field) => field.id === key)?.name ?? key}
                <input
                  aria-label={'見出しキー ' + key}
                  value={inputs[key] ?? ''}
                  required
                  onChange={(event) => setInputs({ ...inputs, [key]: event.target.value })}
                />
              </label>
            ))}
            <button className="button primary">見出しを開く</button>
          </form>
          {!disabled && (
            <RuntimeDirectPicker
              id={id}
              fn={fn}
              label="見出しを検索"
              onSelect={(record) =>
                select(
                  Object.fromEntries(
                    keys.map((key) => [
                      key,
                      record.values[fn.table + '.' + key] ?? record.key[key] ?? null,
                    ]),
                  ),
                )
              }
            />
          )}
        </fieldset>
      )}
    </div>
  );
}

/** The picker is a read for a directly granted record root. Selecting a row or
 * ADD starts a retained invocation; children never gain a direct grant here. */
function RuntimeRecordRoot({
  id,
  fn,
  document,
  revision,
  disabled,
  onStarting,
  onState,
  onFinished,
}: {
  id: string;
  fn: ModelFunction;
  document: ModelDocument;
  revision: number;
  disabled: boolean;
  onStarting: () => void;
  onState: (state: ExecutionState) => void;
  onFinished: () => void;
}) {
  const [selected, setSelected] = useState<RecordValues>();
  const [operationError, setOperationError] = useState('');
  const select = (key: RecordValues) => {
    setOperationError('');
    onStarting();
    setSelected(key);
  };
  return (
    <div className="function-runtime">
      <h2>{fn.name}</h2>
      {operationError && <Notice>{operationError}</Notice>}
      {selected ? (
        <ScriptLauncher
          id={id}
          fn={fn}
          document={document}
          definitionRevision={revision}
          parameters={selected}
          autoStart
          onStartResolved={onState}
          onStartFailed={onFinished}
          onFinished={(state) => {
            if (state.status === 'failed')
              setOperationError(state.error || '処理を完了できません。');
            setSelected(undefined);
            onFinished();
          }}
        />
      ) : (
        <fieldset disabled={disabled} className="form-fields">
          <button type="button" className="button primary" onClick={() => select({})}>
            新規登録
          </button>
          {!disabled && (
            <RuntimeDirectPicker
              id={id}
              fn={fn}
              label="レコードを検索"
              onSelect={(record) => select({ ...record.key })}
            />
          )}
        </fieldset>
      )}
    </div>
  );
}

/** Unlike a general records listing, a picker does not dispatch list read rules.
 * It is not mounted while an uncertain start is blocking the shell. */
function RuntimeDirectPicker({
  id,
  fn,
  label,
  onSelect,
}: {
  id: string;
  fn: ModelFunction;
  label: string;
  onSelect: (record: AppRecord) => void;
}) {
  const fetcher = useRuntimeFetch();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [page, setPage] = useState<AppPage>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setPage(undefined);
    setError('');
    const cancel = activityTimeout(() => {
      const query = new URLSearchParams({ search, offset: String(offset) });
      void fetcher(
        `/api/projects/${encodeURIComponent(id)}/execute/${encodeURIComponent(fn.id)}/picker?${query}`,
        { signal: controller.signal },
      )
        .then(readResponse)
        .then((result) => {
          assertRuntimeFetchActive(fetcher);
          if (active) setPage(result as AppPage);
        })
        .catch((cause) => {
          if (active && !controller.signal.aborted) setError(errorMessage(cause));
        });
    }, 180);
    return () => {
      active = false;
      cancel();
      controller.abort();
    };
  }, [id, fn.id, search, offset, fetcher]);
  return (
    <>
      <label>
        {label}
        <input
          aria-label={label}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
            setOffset(0);
          }}
        />
      </label>
      {error && <Notice>{error}</Notice>}
      {!page && !error && <Loading />}
      {page && (
        <>
          <div className="reference-results">
            {page.records.map((record) => (
              <button
                type="button"
                className="reference-option"
                key={JSON.stringify(record.key)}
                onClick={() => onSelect(record)}
              >
                {fn.fields
                  .filter((field) => field.visible)
                  .slice(0, 4)
                  .map((field) => record.values[field.source])
                  .filter(Boolean)
                  .join(' / ') || Object.values(record.key).join(' / ')}
              </button>
            ))}
          </div>
          <div className="pagination">
            <span>{page.total}件</span>
            <button
              type="button"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              前へ
            </button>
            <button
              type="button"
              disabled={offset + page.records.length >= page.total}
              onClick={() => setOffset(offset + 50)}
            >
              次へ
            </button>
          </div>
        </>
      )}
    </>
  );
}
