import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ExecutionState, RecordValues } from '@xtea/model';
import { errorMessage, readResponse } from './api';
import { Loading, Notice } from './components';
import {
  ExecutionOutputContext,
  ExecutionReturnContext,
  ExecutionStartGuardContext,
  useExecutionStartGuard,
  useExecutionRecoveryOwner,
} from './ExecutionReturnContext';
import { RuntimeHelpContext } from './runtime-controls';
import { RuntimeMenuHelp } from './RuntimeMenuHelp';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { ScriptLauncher } from './ScriptLauncher';
import { AggregateEditor } from './AggregateEditor';
import { downloadRuntimeFile } from './runtime-download';
import { lostRuntime, runtimeFetch } from './runtime-fetch';
import { adaptRuntimeView, type AdaptedRuntimeView, type RuntimeView } from './runtime-view';

type RuntimeProjectView = RuntimeView & {
  execution?: ExecutionState;
  /** Read-only parent restore hint; not live-child authority. */
  aggregateRestore?: NonNullable<ExecutionState['aggregateOwner']>;
};
async function loadRuntimeView(id: string) {
  const result = await readResponse(
    await runtimeFetch(`/api/projects/${encodeURIComponent(id)}/execute/presentation`),
  );
  const view = result as RuntimeProjectView;
  if (!view || view.format !== 1 || view.developerLaunch !== false)
    throw Error('利用者向けの実行資料を確認できません。');
  return { view, adapted: adaptRuntimeView(view) };
}

/** A runtime principal never requests owner application/asset APIs or sees a
 * developer-launch fallback. Child metadata is refreshed only from live server
 * frames; ScriptLauncher gates every waiting step on that refresh. */
export function RuntimeApplicationRunner({ id }: { id: string }) {
  const [projection, setProjection] = useState<AdaptedRuntimeView>();
  const [loadedProject, setLoadedProject] = useState('');
  const [menuId, setMenuId] = useState('');
  const [functionId, setFunctionId] = useState('');
  const [initial, setInitial] = useState<ExecutionState>();
  const [aggregateOwner, setAggregateOwner] = useState<{ functionId: string; key: RecordValues }>();
  const [nonce, setNonce] = useState(0);
  const [live, setLive] = useState(false);
  const [ended, setEnded] = useState(false);
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [outputs, setOutputs] = useState<ExecutionState>();
  const inheritedStartGuard = useContext(ExecutionStartGuardContext);
  const localStartGuard = useExecutionStartGuard();
  const startGuard = inheritedStartGuard ?? localStartGuard;
  const recoveryStart = useExecutionRecoveryOwner(startGuard);
  const blocked = live || startGuard.phase !== 'idle';
  const identity = useRef<{ id: string; revision: number } | undefined>(undefined);
  const generation = useRef(0);
  const refresh = useCallback(
    async (expected?: { runId: string; stepId?: string }) => {
      const version = ++generation.current;
      const { adapted, view } = await loadRuntimeView(id);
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
    [id],
  );
  useEffect(() => {
    if (ended) return;
    let active = true;
    const version = ++generation.current;
    setError('');
    setProjection(undefined);
    identity.current = undefined;
    void loadRuntimeView(id)
      .then(async ({ view, adapted }) => {
        // A terminal parent restore hint proves no live start outcome. It must
        // not clear a separate uncertain-start marker from another invocation.
        const expired = await lostRuntime(id, !!view.execution);
        if (!active || version !== generation.current) return;
        identity.current = { id: adapted.document.id, revision: adapted.revision };
        setProjection(adapted);
        setLoadedProject(id);
        setNotice(
          expired
            ? '前の処理を復元できません。保存済みデータを確認してから再実行してください。'
            : '',
        );
        if (expired && startGuard.begin(recoveryStart)) startGuard.uncertain(recoveryStart);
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
        setAggregateOwner(owner);
        setLive(!!view.execution && ['running', 'waiting'].includes(view.execution.status));
      })
      .catch((cause) => {
        if (active && version === generation.current) setError(errorMessage(cause));
      });
    return () => {
      active = false;
      generation.current++;
    };
  }, [id, reload, ended]);
  const startAcknowledgement = startGuard.phase === 'uncertain' &&
    (startGuard.owner === recoveryStart || startGuard.detached) && (
      <div role="alert">
        {startGuard.detached && (
          <p>
            起動の結果を確認できません。保存済みの変更を確認してください。自動的に再実行しません。入力待ちの処理が残っている場合は、画面を再読み込みして復元・終了できます。
          </p>
        )}
        <button
          className="button secondary"
          onClick={() => {
            if (startGuard.owner) startGuard.acknowledge(startGuard.owner);
            setNotice('');
          }}
        >
          保存状況を確認して新規実行を許可
        </button>
      </div>
    );
  if (ended)
    return (
      <div className="empty-state">
        {startAcknowledgement}
        <h2>セッションを終了しました</h2>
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
        <Notice>{error}</Notice>
        <button className="button secondary" onClick={() => setReload((value) => value + 1)}>
          起動を再試行
        </button>
      </>
    );
  if (!projection || loadedProject !== id)
    return (
      <>
        {error && <Notice>{error}</Notice>}
        {startAcknowledgement}
        <Loading />
      </>
    );
  const menu = projection.menus.find((item) => item.id === menuId);
  const fn = projection.document.functions.find((item) => item.id === functionId);
  const help = menu && { name: menu.name, menuId: menu.id, projectId: id, help: menu.help };
  const content = (
    <RuntimeRenderScopeContext.Provider value={{ role: 'runtime', refresh }}>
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
              {notice && <Notice>{notice}</Notice>}
              {startAcknowledgement}
              <div className="studio-toolbar">
                <div>
                  <p className="eyebrow">DRIVER</p>
                  <h2>{projection.document.name}</h2>
                </div>
                <span className="pill neutral">実行版 {projection.revision}</span>
                <button
                  className="button subtle"
                  disabled={blocked}
                  onClick={() => {
                    void runtimeFetch(`/api/projects/${encodeURIComponent(id)}/execute/session`, {
                      method: 'DELETE',
                      headers: { 'Content-Type': 'application/json' },
                      body: '{}',
                    })
                      .then(readResponse)
                      .then(() => {
                        setProjection(undefined);
                        setEnded(true);
                      })
                      .catch((cause) => setError(errorMessage(cause)));
                  }}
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
                      <a
                        key={output.id}
                        className="button secondary"
                        href={url}
                        download
                        onClick={(event) => {
                          event.preventDefault();
                          void downloadRuntimeFile(url, undefined).catch((cause) =>
                            setError(errorMessage(cause)),
                          );
                        }}
                      >
                        PDFをダウンロード{outputs.outputs!.length > 1 ? ` (${index + 1})` : ''}
                      </a>
                    );
                  })}
                </nav>
              )}
              <div className="runner-layout">
                <aside className="function-browser">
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
                          setLive(true);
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
                        onChildStarted={() => setLive(true)}
                        onChildFinished={(message) => {
                          setLive(false);
                          setInitial(undefined);
                          if (message) setNotice(message);
                        }}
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
                        autoOpenConsole
                        onStartResolved={(state) =>
                          setLive(['running', 'waiting'].includes(state.status))
                        }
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
      {content}
    </ExecutionStartGuardContext.Provider>
  );
}
