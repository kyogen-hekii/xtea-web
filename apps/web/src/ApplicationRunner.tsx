import { useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import {
  launchFunction,
  menuEntries,
  listChildMessage,
  sourceField,
  xf100ListsOnOpen,
  type AppPage,
  type ModelDocument,
  type ModelFunction,
  type RecordValues,
  type ExecutionState,
  type MenuPreparation,
} from '@xtea/model';
import { activityTimeout } from './activity';
import {
  api,
  directListRequest,
  errorMessage,
  ListClosedError,
  readResponse,
  useWorkspaceReadRecovery,
} from './api';
import { Icon, Loading, Notice } from './components';
import { OrdinaryAggregateLauncher } from './OrdinaryAggregateLauncher';
import { AggregateEditor } from './AggregateEditor';
import { OrdinaryHeaderLauncher } from './OrdinaryHeaderLauncher';
import { MetadataFilters } from './MetadataFilters';
import { ScreenTable } from './ScreenLayout';
import { ScriptLauncher } from './ScriptLauncher';
import { RecordForm } from './RecordForm';
import { useFieldChoices } from './FieldChoices';
import { FieldDisplay, FieldPresentation, fieldColor } from './FieldPresentation';
import { ExecutionReturnContext, ExecutionOutputContext } from './ExecutionReturnContext';
import { RuntimeHelpContext, runtimeKeyDown } from './runtime-controls';
import { RuntimeMenuHelp } from './RuntimeMenuHelp';
import { lostRuntime } from './runtime-fetch';
import { downloadRuntimeFile } from './runtime-download';
import { HostFeedback, useHostFeedbackSession } from './HostFeedback';
import { runtimeFetch } from './runtime-fetch';

export function ApplicationRunner(
  props: Omit<Parameters<typeof ApplicationRunnerContent>[0], 'onSessionEnd'>,
) {
  const feedback = useHostFeedbackSession(props.id, runtimeFetch);
  return (
    <>
      <HostFeedback id={props.id} fetcher={runtimeFetch} session={feedback} />
      <ApplicationRunnerContent {...props} onSessionEnd={feedback.retire} />
    </>
  );
}
function ApplicationRunnerContent({
  id,
  activeRevision,
  draftRevision,
  dirty = false,
  onEdit,
  onLaunch,
  onSessionEnd,
}: {
  id: string;
  onSessionEnd: () => boolean;
  activeRevision: number | null;
  draftRevision?: number;
  dirty?: boolean;
  onEdit?: () => void;
  onLaunch?: (documentId: string) => void;
}) {
  const [active, setActive] = useState<{
    document: ModelDocument;
    revision: number;
    session: { id: string; startedAt: string };
    execution?: ExecutionState;
    preload: MenuPreparation;
  }>();
  const navigation = useContext(RuntimeNavigationContext);
  const [identityCheck, setIdentityCheck] = useState<
    'checking' | 'ready' | 'changed' | 'unavailable'
  >('checking');
  const [checkRevision, setCheckRevision] = useState(0);
  const stale = {
    checking: '有効版を確認しています。',
    ready: '',
    changed: '有効版が変更されています。古い画面では操作できません。実行を読み直してください。',
    unavailable: '有効版を確認できません。入力を保持したまま再確認してください。',
  }[identityCheck];
  const [sessionRefresh, setSessionRefresh] = useState(0);
  const [ended, setEnded] = useState(false);
  const [ending, setEnding] = useState(false);
  const endAttempt = useRef<object | undefined>(undefined);
  useLayoutEffect(() => {
    endAttempt.current = undefined;
    setEnding(false);
    return () => {
      endAttempt.current = undefined;
    };
  }, [id, onSessionEnd]);
  const [functionId, setFunctionId] = useState('');
  const [chosenFunction, setChosenFunction] = useState(false);
  // A configured FUNCTION invocation is distinct from selecting an ordinary menu entry.
  const [startupFunctionId, setStartupFunctionId] = useState('');
  const [parameters, setParameters] = useState<RecordValues>();
  const [history, setHistory] = useState<{ id: string; key?: RecordValues }[]>([]);
  function consumeRecovery() {
    // The launch-time snapshot belongs to this mounted invocation, not a later
    // selection of the same function. Existing launcher cleanup owns cancellation.
    setActive((current) => (current?.execution ? { ...current, execution: undefined } : current));
  }
  function navigate(next: string, key?: RecordValues) {
    consumeRecovery();
    setStartupFunctionId('');
    setHistory([...history, { id: functionId, key: parameters }]);
    setFunctionId(next);
    setChosenFunction(true);
    setParameters(key);
  }
  function back() {
    consumeRecovery();
    setStartupFunctionId('');
    const previous = history.at(-1);
    if (previous) {
      setFunctionId(previous.id);
      setParameters(previous.key);
      setHistory(history.slice(0, -1));
    } else setParameters(undefined);
  }
  const [menuId, setMenuId] = useState('');
  const [error, setError] = useState('');
  const [menuMessage, setMenuMessage] = useState('');
  const [recoveryWarning, setRecoveryWarning] = useState('');
  const [outputRun, setOutputRun] = useState<ExecutionState>();
  async function endSession() {
    // Reserve before dispatch or any await, even for two clicks in one render.
    if (endAttempt.current) return;
    const attempt = {};
    endAttempt.current = attempt;
    setEnding(true);
    try {
      const result = await readResponse(
        await api.api.projects[':id'].execute.session.$delete({ param: { id }, json: {} }),
      );
      if (endAttempt.current !== attempt) return;
      if (result.ended !== true) throw Error('セッションの終了を確認できませんでした。');
      if (!onSessionEnd()) return;
      setActive(undefined);
      setError(
        ('closingScriptFailed' in result && result.closingScriptFailed === true) ||
          ('cleanupFailed' in result && result.cleanupFailed === true)
          ? 'セッションは終了しましたが、終了スクリプトまたは後処理に失敗しました。'
          : '',
      );
      setEnded(true);
      setHistory([]);
      setParameters(undefined);
    } catch (error) {
      if (endAttempt.current === attempt) setError(errorMessage(error));
    } finally {
      if (endAttempt.current === attempt) {
        endAttempt.current = undefined;
        setEnding(false);
      }
    }
  }
  useEffect(() => {
    if (!activeRevision) return;
    if (ended) return;
    let live = true;
    setError('');
    setActive(undefined);
    void api.api.projects[':id'].execute
      .$get({ param: { id } })
      .then(readResponse)
      .then(async (result) => {
        if (live) {
          const launch = launchFunction(result.document);
          if (launch.error) {
            setError(launch.error);
            return;
          }
          const expired = await lostRuntime(id, !!result.execution);
          if (!live) return;
          if (expired)
            setRecoveryWarning(
              '前の処理は終了または期限切れです。サーバー再起動後は入力を復元できません。保存済みデータを確認してから再実行してください。',
            );
          setActive(result);
          onLaunch?.(result.document.id);
          setFunctionId(
            result.execution?.aggregateOwner?.functionId ??
              result.execution?.functionId ??
              (launch.id || result.document.functions[0]?.id) ??
              '',
          );
          setChosenFunction(!expired && !!launch.id && !result.execution);
          setStartupFunctionId(result.execution || expired ? '' : launch.id);
        }
      })
      .catch((error) => {
        if (live) setError(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [id, activeRevision, sessionRefresh, ended]);
  useEffect(() => {
    if (!active) return;
    if (navigation?.visible === false) {
      setIdentityCheck('checking');
      return;
    }
    let live = true;
    setIdentityCheck('checking');
    void api.api.projects[':id'].application
      .$get({ param: { id } })
      .then(readResponse)
      .then((state) => {
        if (live)
          setIdentityCheck(
            state.activeRevision !== active.revision || state.activeDocument !== active.document.id
              ? 'changed'
              : 'ready',
          );
      })
      .catch(() => {
        if (live) setIdentityCheck('unavailable');
      });
    return () => {
      live = false;
    };
  }, [id, active, navigation?.visible, checkRevision]);
  if (!activeRevision)
    return (
      <div className="empty-state">
        <Icon name="monitor" size={36} />
        <h2>有効な実行定義がありません</h2>
        <p>
          実行定義にテーブルと機能を作成し、「実行に適用」を選ぶとここから使えます。下書きは自動適用しません。
        </p>
        {onEdit && (
          <button className="button secondary" onClick={onEdit}>
            編集へ戻る
          </button>
        )}
        <a className="button primary" href={'#/projects/' + id + '/modeler'}>
          モデルを設計する
        </a>
      </div>
    );
  if (ended)
    return (
      <div className="empty-state">
        <h2>セッションを終了しました</h2>
        {error && <Notice>{error}</Notice>}
        <button className="button primary" onClick={() => setEnded(false)}>
          アプリを開く
        </button>
      </div>
    );
  if (error)
    return (
      <>
        <Notice>{error}</Notice>
        {onEdit && (
          <button className="button secondary" onClick={onEdit}>
            編集へ戻る
          </button>
        )}
        <button className="button subtle" onClick={() => setSessionRefresh((value) => value + 1)}>
          起動を再試行
        </button>
      </>
    );
  if (!active) return <Loading />;
  const fn = active.document.functions.find((item) => item.id === functionId);
  const menu = active.document.menus.find((item) => item.id === menuId);
  const content = (
    <ExecutionReturnContext.Provider
      value={(state) => {
        if (state.status !== 'completed' || state.result?.RETURN_TO !== 'MENU') return false;
        setFunctionId('');
        setParameters(undefined);
        setHistory([]);
        setActive((current) => (current ? { ...current, execution: undefined } : current));
        setMenuMessage(listChildMessage(state.result));
        return true;
      }}
    >
      <section>
        {recoveryWarning && <Notice>{recoveryWarning}</Notice>}
        {stale && (
          <div role="alert">
            <p>{stale}</p>
            {identityCheck === 'changed' ? (
              <button
                className="button secondary"
                onClick={() => {
                  setIdentityCheck('checking');
                  setSessionRefresh((value) => value + 1);
                }}
              >
                実行を読み直す
              </button>
            ) : (
              <button
                className="button secondary"
                disabled={identityCheck === 'checking'}
                onClick={() => {
                  // Recheck only metadata: never remount/recover the retained invocation or reset its inputs.
                  setIdentityCheck('checking');
                  setCheckRevision((value) => value + 1);
                }}
              >
                有効版を再確認
              </button>
            )}
            {onEdit && (
              <button className="button secondary" onClick={onEdit}>
                編集へ戻る
              </button>
            )}
          </div>
        )}
        <div inert={!!stale}>
          {active.document.attributes.UserTable && (
            <p className="runtime-scope-note">
              個人用の実行セッションです。元の利用者認証・ユーザー属性はまだ利用できません。
            </p>
          )}
          <div className="studio-toolbar">
            <div>
              <p className="eyebrow">DRIVER</p>
              <h2>{active.document.name}</h2>
            </div>
            <span className="pill neutral">実行版 {active.revision}</span>
            <p data-testid="launch-identity">
              実行文書: <code>{active.document.id}</code> / {active.document.name} / 有効版{' '}
              {active.revision}
            </p>
            {(dirty || draftRevision !== active.revision) && (
              <p role="status">
                下書き（保存版 {draftRevision ?? '不明'}
                {dirty ? '・未保存変更あり' : ''}）とは異なります。下書きは実行していません。
              </p>
            )}
            {onEdit && (
              <button className="button secondary" onClick={onEdit}>
                入力を保持して編集へ
              </button>
            )}
            <button className="button subtle" disabled={ending} onClick={() => void endSession()}>
              セッションを終了
            </button>
          </div>
        </div>
        <details aria-label="定義の事前準備" data-testid="runtime-preload">
          <summary>
            定義の事前準備:{' '}
            {active.preload.skipped ? 'SKIP_PRELOAD' : `${active.preload.prepared.length}件`}
          </summary>
          <p>
            事前準備では業務処理を実行しません。準備失敗は通常の起動を妨げません。所有者は開発用にすべてのメニュー・機能を利用できます。
          </p>
          <p>参照: {active.preload.requested.join(';') || 'なし'}</p>
          {active.preload.prepared.map((item) => (
            <p key={item.functionId}>
              {item.functionId}: {item.type} 準備済み
            </p>
          ))}
          {active.preload.diagnostics.map((item) => (
            <p role="alert" key={item.functionId}>
              {item.functionId}: {item.status} — {item.message}
            </p>
          ))}
        </details>
        {!!outputRun?.outputs?.length && (
          <nav aria-label="出力ファイル" className="toolbar">
            {outputRun.outputs.map((output, index) => (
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
                  href={
                    '/api/projects/' +
                    encodeURIComponent(id) +
                    '/execute/runs/' +
                    outputRun.id +
                    '/outputs/' +
                    output.id
                  }
                  download
                  onClick={(event) => {
                    event.preventDefault();
                    void downloadRuntimeFile(
                      '/api/projects/' +
                        encodeURIComponent(id) +
                        '/execute/runs/' +
                        outputRun.id +
                        '/outputs/' +
                        output.id,
                      undefined,
                    ).catch((error) => setError(errorMessage(error)));
                  }}
                >
                  {output.mime === 'application/pdf'
                    ? 'PDFをダウンロード' + (outputRun.outputs!.length > 1 ? ` (${index + 1})` : '')
                    : 'ファイルをダウンロード: ' + output.name}
                </a>
                {(output.warnings ?? []).map((warning, warningIndex) => (
                  <p role="status" key={warningIndex}>
                    {warning}
                  </p>
                ))}
              </div>
            ))}
            <small className="muted">出力は10分間有効です。</small>
          </nav>
        )}
        <div className="runner-layout" inert={!!stale}>
          <aside
            className="function-browser"
            onKeyDown={(event) => {
              if (event.key === 'F1') runtimeKeyDown(event, {}, !!stale || ending);
            }}
          >
            <select
              aria-label="実行メニュー"
              value={menuId}
              onChange={(event) => setMenuId(event.target.value)}
            >
              <option value="">すべての機能</option>
              {active.document.menus.map((menu) => (
                <option key={menu.id} value={menu.id}>
                  {menu.name}
                </option>
              ))}
            </select>
            {menu?.helpUrl && (
              <RuntimeMenuHelp menu={{ name: menu.name, url: menu.helpUrl, projectId: id }} />
            )}
            {(menu
              ? menuEntries(menu).map((entry) => ({
                  entry,
                  item: active.document.functions.find((fn) => fn.id === entry.functionId),
                }))
              : active.document.functions.map((item) => ({
                  entry: { functionId: item.id },
                  item,
                }))
            ).map(({ entry, item }, index) => (
              <button
                key={index}
                disabled={!item}
                title={!item ? `機能定義なし: ${entry.functionId}` : undefined}
                className={functionId === entry.functionId ? 'selected' : ''}
                onClick={() => {
                  if (!item) return;
                  consumeRecovery();
                  setStartupFunctionId('');
                  setFunctionId(item.id);
                  setChosenFunction(true);
                  setParameters(undefined);
                  setHistory([]);
                  setMenuMessage('');
                }}
              >
                <strong>
                  {item
                    ? ('optionName' in entry && entry.optionName) || item.name
                    : `${entry.functionId}（機能定義なし）`}
                </strong>
                <span>
                  <code>{entry.functionId}</code>
                  {item && <small>{item.type}</small>}
                </span>
              </button>
            ))}
          </aside>
          {fn ? (
            <div className="runner-content">
              {history.length > 0 && (
                <button className="text-button" onClick={back}>
                  ← 前の画面に戻る
                </button>
              )}
              {active.execution?.aggregateOwner?.functionId === fn.id ? (
                <AggregateEditor
                  id={id}
                  document={active.document}
                  fn={fn}
                  headerKey={active.execution.aggregateOwner.key}
                  restoreChildId={active.execution.id}
                />
              ) : startupFunctionId === fn.id ||
                fn.type === 'XF000' ||
                fn.type === 'XF100' ||
                fn.type === 'XF110' ||
                fn.type === 'XF290' ||
                fn.type === 'XF390' ||
                (fn.type !== 'XF310' && active.execution?.functionId === fn.id) ? (
                <ScriptLauncher
                  key={fn.id + ':' + (recoveryWarning && !chosenFunction ? 'recovery' : 'open')}
                  id={id}
                  fn={fn}
                  document={active.document}
                  definitionRevision={active.revision}
                  parameters={parameters}
                  // A configured timer must not bypass the uncertain-start warning.
                  autoOpenConsole={!recoveryWarning || chosenFunction}
                  autoStart={
                    (startupFunctionId === fn.id || ['XF100', 'XF110'].includes(fn.type)) &&
                    chosenFunction &&
                    active.execution?.functionId !== fn.id
                  }
                  initialState={
                    active.execution?.functionId === fn.id &&
                    ['running', 'waiting'].includes(active.execution.status)
                      ? active.execution
                      : undefined
                  }
                />
              ) : fn.type === 'XF300' ? (
                <OrdinaryHeaderLauncher
                  key={fn.id + JSON.stringify(parameters)}
                  id={id}
                  document={active.document}
                  fn={fn}
                  definitionRevision={active.revision}
                  initialKey={parameters}
                />
              ) : fn.type === 'XF310' ? (
                <OrdinaryAggregateLauncher
                  key={fn.id + JSON.stringify(parameters)}
                  id={id}
                  document={active.document}
                  fn={fn}
                  definitionRevision={active.revision}
                  initialKey={parameters}
                  initialState={
                    active.execution?.functionId === fn.id &&
                    ['running', 'waiting'].includes(active.execution.status)
                      ? active.execution
                      : undefined
                  }
                />
              ) : (
                <FunctionRunner
                  key={fn.id + JSON.stringify(parameters)}
                  id={id}
                  document={active.document}
                  fn={fn}
                  definitionRevision={active.revision}
                  onNavigate={navigate}
                  initialKey={parameters}
                />
              )}
            </div>
          ) : (
            <div className="empty-state">
              {menuMessage && <p role="status">{menuMessage}</p>}
              <h3>
                {active.document.functions.length ? '機能を選択してください' : '機能がありません'}
              </h3>
              <p>
                {active.document.functions.length
                  ? 'メニューから実行する機能を選べます。'
                  : '「画面・ルールを設計」で画面を作成してください。'}
              </p>
            </div>
          )}
        </div>
      </section>
    </ExecutionReturnContext.Provider>
  );
  return (
    <RuntimeHelpContext.Provider
      value={menu ? { name: menu.name, url: menu.helpUrl ?? '', projectId: id } : undefined}
    >
      <RuntimeNavigationContext.Provider
        value={{ ...navigation, visible: navigation?.visible ?? true, suspended: !!stale }}
      >
        <ExecutionOutputContext.Provider value={setOutputRun}>
          {content}
        </ExecutionOutputContext.Provider>
      </RuntimeNavigationContext.Provider>
    </RuntimeHelpContext.Provider>
  );
}
export function FunctionRunner({
  id,
  document,
  fn,
  definitionRevision,
  onNavigate,
  initialKey,
}: {
  id: string;
  document: ModelDocument;
  fn: ModelFunction;
  definitionRevision: number;
  onNavigate: (id: string, key?: RecordValues) => void;
  initialKey?: RecordValues;
}) {
  const readStateId = useId();
  const [page, setPage] = useState<AppPage>();
  const [search, setSearch] = useState('');
  const [filterValues, setFilterValues] = useState<RecordValues>({});
  const [remember, setRemember] = useState(false);
  const [offset, setOffset] = useState(0);
  const [sort, setSort] = useState('');
  const [direction, setDirection] = useState<'asc' | 'desc'>('asc');
  const [refresh, setRefresh] = useState(0);
  const [readToken, setReadToken] = useState(() => crypto.randomUUID());
  const [declinedMore, setDeclinedMore] = useState(false);
  const moreButton = useRef<HTMLButtonElement>(null);
  const delivery = useRef(0);
  const continuation = useRef<number | undefined>(undefined);
  const [continuing, setContinuing] = useState(false);
  const workspaceRead = useWorkspaceReadRecovery();
  const listBusy = continuing || workspaceRead.retrying;
  const beginContinuation = () => {
    if (listBusy || continuation.current !== undefined) return;
    const generation = delivery.current;
    continuation.current = generation;
    setContinuing(true);
    return generation;
  };
  const endContinuation = (generation: number) => {
    if (continuation.current !== generation) return;
    continuation.current = undefined;
    setContinuing(false);
  };
  const listError = (cause: unknown, generation: number) => {
    if (generation !== delivery.current) return;
    if (cause instanceof ListClosedError) {
      delivery.current++;
      setPage(undefined);
    }
    setError(errorMessage(cause));
  };
  const [searched, setSearched] = useState(fn.type !== 'XF100' || xf100ListsOnOpen(fn));
  const [error, setError] = useState('');
  const [editing, setEditing] = useState<
    | {
        fn: ModelFunction;
        key?: RecordValues;
        copy?: boolean;
        inspect?: boolean;
      }
    | undefined
  >(fn.type === 'XF200' && initialKey ? { fn, key: initialKey } : undefined);
  const [message, setMessage] = useState('');
  const table = document.tables.find((item) => item.id === fn.table);
  const supported = ['XF100', 'XF200'].includes(fn.type);
  const prepared = useFieldChoices(id, fn.id, 0, fn.type === 'XF100' && !searched);
  useEffect(() => {
    if (!supported || editing || !searched) return;
    let live = true;
    setError('');
    setPage(undefined);
    setDeclinedMore(false);
    const generation = ++delivery.current;
    continuation.current = undefined;
    setContinuing(false);
    const cancel = activityTimeout(() => {
      const request = {
        param: { id, functionId: fn.id },
        query: {
          search,
          refresh: readToken,
          offset: String(offset),
          ...(sort ? { sort } : {}),
          direction,
          filters: JSON.stringify(filterValues),
          remember: remember ? ('true' as const) : ('false' as const),
        },
      };
      const active = () => live && generation === delivery.current;
      if (fn.type === 'XF200') {
        void api.api.projects[':id'].execute[':functionId'].picker
          .$get(request)
          .then(readResponse)
          .then((result) => {
            if (active()) setPage(result);
          })
          .catch((error) => {
            if (active()) listError(error, generation);
          });
      } else {
        void workspaceRead.run(
          directListRequest(request),
          (result) => {
            setError('');
            setPage(result);
          },
          (cause) => listError(cause, generation),
          active,
        );
      }
    }, 180);
    return () => {
      live = false;
      delivery.current++;
      cancel();
    };
  }, [
    id,
    fn.id,
    supported,
    search,
    offset,
    sort,
    direction,
    refresh,
    readToken,
    filterValues,
    remember,
    editing,
    searched,
  ]);
  if (!supported)
    return (
      <div className="empty-state">
        <h2>{fn.name}</h2>
        <Notice>{fn.type}の実行処理は未実装です。定義と原本は保持しています。</Notice>
      </div>
    );
  if (!table) return <Notice>機能が使用するテーブルが見つかりません。</Notice>;
  const form =
    fn.type === 'XF200'
      ? fn
      : document.functions.find((item) => item.type === 'XF200' && item.table === table.id);
  const columns = (fn.type === 'XF100' ? fn.columns : fn.fields).filter((field) => field.visible);
  const detailId = fn.attributes.DetailFunction ?? '';
  const detailTarget =
    fn.type === 'XF200' ? undefined : document.functions.find((item) => item.id === detailId);
  const calls = fn.buttons
    .map((button) => ({ ...button, target: /^CALL\(([^;,()]+)\)$/.exec(button.action)?.[1] }))
    .map((button) => ({
      ...button,
      available: !!button.target && document.functions.some((item) => item.id === button.target),
    }));
  return (
    <div className="function-runtime">
      <div className="section-heading">
        <div>
          <h2>{fn.name}</h2>
          <p className="muted">{fn.description || table.name}</p>
        </div>
        {form && (
          <button className="button primary" onClick={() => setEditing({ fn: form })}>
            <Icon name="plus" />
            新規登録
          </button>
        )}
      </div>
      {message && (
        <p className="success-notice" role="status">
          {message}
        </p>
      )}
      <div className="table-toolbar">
        <label className="search-box">
          <Icon name="search" />
          <input
            aria-label="レコードを検索"
            placeholder="検索…"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setRemember(true);
              setReadToken(crypto.randomUUID());
              setOffset(0);
            }}
          />
        </label>
        <button
          className="button subtle"
          onClick={() => {
            setFilterValues((values) => ({
              ...prepared.value?.filterMetadata?.filterDefaults,
              ...page?.filterDefaults,
              ...values,
            }));
            setSearched(true);
            setRemember(true);
            setReadToken(crypto.randomUUID());
            setOffset(0);
            setRefresh((value) => value + 1);
          }}
        >
          <Icon name="refresh" />
          {searched ? '再読み込み' : '検索'}
        </button>
        {fn.type === 'XF100' && sort && (
          <button
            type="button"
            className="button subtle"
            disabled={listBusy}
            onClick={() => {
              setSort('');
              setDirection('asc');
              setReadToken(crypto.randomUUID());
              setOffset(0);
            }}
          >
            定義順に戻す
          </button>
        )}
      </div>
      <MetadataFilters
        id={id}
        document={document}
        table={table}
        callerFunctionId={fn.id}
        fields={fn.filters}
        values={filterValues}
        defaults={page?.filterDefaults ?? prepared.value?.filterMetadata?.filterDefaults}
        choices={page?.fieldChoices ?? prepared.value?.filterMetadata?.fieldChoices}
        promptLists={page?.filterPromptLists ?? prepared.value?.filterMetadata?.filterPromptLists}
        onChange={(values) => {
          setFilterValues(values);
          setRemember(true);
          setReadToken(crypto.randomUUID());
          setOffset(0);
        }}
      />
      {prepared.error && <Notice>{prepared.error}</Notice>}
      {prepared.value?.filterMetadata?.diagnostic && !page && (
        <Notice>{prepared.value.filterMetadata.diagnostic}</Notice>
      )}
      {fn.type === 'XF200' && fn.buttons.length > 0 && (
        <p className="muted">定義されたボタンは、レコードの照会・編集・登録画面で操作できます。</p>
      )}
      {fn.type !== 'XF200' && calls.length > 0 && (
        <div className="definition-tools">
          {calls.map((button, index) => (
            <button
              key={index}
              className="button secondary small"
              disabled={!button.available}
              title={button.available ? undefined : 'この操作の実行は未対応です: ' + button.action}
              onClick={() => {
                const target = document.functions.find((item) => item.id === button.target)!;
                if (target.type === 'XF200' && target.table === fn.table)
                  setEditing({ fn: target });
                else onNavigate(target.id);
              }}
            >
              {button.caption}
              {!button.available && '（未対応）'}
            </button>
          ))}
        </div>
      )}
      {workspaceRead.button}
      {error ? (
        <Notice>{error}</Notice>
      ) : !searched ? (
        <p role="status">検索を押すまで一覧は読み込みません。</p>
      ) : !page ? (
        <Loading />
      ) : (
        <>
          <ScreenTable
            document={document}
            table={table.id}
            columns={columns}
            trailing={form || detailTarget ? 1 : 0}
            className="table-wrap"
          >
            <table aria-describedby={page.pagedRead ? readStateId : undefined}>
              <thead>
                <tr>
                  {columns.map((column, index) => (
                    <th
                      key={index}
                      aria-sort={
                        sort === column.source
                          ? direction === 'asc'
                            ? 'ascending'
                            : 'descending'
                          : undefined
                      }
                    >
                      <button
                        className="text-button"
                        onClick={() => {
                          setSort(column.source);
                          setReadToken(crypto.randomUUID());
                          setOffset(0);
                          setDirection(
                            sort === column.source && direction === 'asc' ? 'desc' : 'asc',
                          );
                        }}
                      >
                        {column.caption ||
                          sourceField(document, table, column.source)?.field.name ||
                          column.source}
                        {sort === column.source ? (direction === 'asc' ? ' ↑' : ' ↓') : ''}
                      </button>
                    </th>
                  ))}
                  {(form || detailTarget) && <th>操作</th>}
                </tr>
              </thead>
              <tbody>
                {page.records.map((record) => (
                  <tr key={JSON.stringify(record.key)}>
                    {columns.map((column, index) => (
                      <td
                        key={index}
                        style={{ color: fieldColor(record.fieldStates?.[column.source]?.color) }}
                      >
                        <FieldDisplay
                          field={sourceField(document, table, column.source)?.field}
                          value={
                            record.displayValues?.[column.source] ??
                            record.values[column.source] ??
                            null
                          }
                          choices={page.fieldChoices?.[column.source]}
                          dateFormat={document.attributes.DateFormat}
                        />
                        <FieldPresentation record={record} source={column.source} />
                      </td>
                    ))}
                    {(form || detailTarget) && (
                      <td className="row-actions">
                        {detailTarget && (
                          <button
                            className="text-button"
                            disabled={continuing}
                            onClick={() => onNavigate(detailTarget.id, record.key)}
                          >
                            詳細を開く
                          </button>
                        )}
                        {form && (
                          <>
                            <button
                              className="text-button"
                              disabled={continuing}
                              onClick={() =>
                                setEditing({ fn: form, key: record.key, inspect: true })
                              }
                            >
                              照会
                            </button>
                            <button
                              className="text-button"
                              disabled={continuing}
                              onClick={() => setEditing({ fn: form, key: record.key })}
                            >
                              編集
                            </button>
                            <button
                              className="text-button"
                              disabled={continuing}
                              onClick={() => setEditing({ fn: form, key: record.key, copy: true })}
                            >
                              複写
                            </button>
                          </>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
            {page.records.length === 0 && <div className="table-empty">データがありません。</div>}
          </ScreenTable>
          {page.pagedRead && (
            <p id={readStateId} className="runtime-list-read-state">
              読込済み {page.loadedCount}件（走査 {page.readCount}
              行）。選択は表示中、出力は読込済みの行が対象です。
              {page.hasMore ? ' 未読の行があります。' : ' 読取完了。'}
              {' 初回検索時の対象を読みます。追加行・順序変更は再検索で反映します。'}
              {!!page.missingCount &&
                ` 読取時にキーが見つからなかった${page.missingCount}件を除外しました（削除・キー変更など）。`}
            </p>
          )}
          {page.pagedRead && page.hasMore && (
            <button
              type="button"
              className="button secondary"
              disabled={continuing}
              onClick={async () => {
                const generation = beginContinuation();
                if (generation === undefined) return;
                try {
                  await workspaceRead.run(
                    directListRequest({
                      param: { id, functionId: fn.id },
                      query: {
                        search,
                        refresh: readToken,
                        remember: remember ? 'true' : 'false',
                        offset: String(page.readCount ?? 0),
                        sort,
                        direction,
                        filters: JSON.stringify(filterValues),
                        more: 'true',
                        readAll: 'true',
                      },
                    }),
                    (next) => {
                      setError('');
                      // Offset changes run the cached-page effect.
                      if (next.offset === offset) setPage(next);
                      else setOffset(next.offset);
                    },
                    (cause) => listError(cause, generation),
                    () => generation === delivery.current,
                  );
                } catch (error) {
                  listError(error, generation);
                } finally {
                  endContinuation(generation);
                }
              }}
            >
              全件を読む
            </button>
          )}
          {page.hasMore && !declinedMore && (
            <button
              ref={moreButton}
              type="button"
              className="button secondary"
              disabled={continuing}
              onClick={async () => {
                if (continuation.current !== undefined) return;
                if (!page.pagedRead && !window.confirm('続きを読む（現在の行を保持）しますか？')) {
                  setDeclinedMore(true);
                  return;
                }
                const generation = beginContinuation();
                if (generation === undefined) return;
                try {
                  await workspaceRead.run(
                    directListRequest({
                      param: { id, functionId: fn.id },
                      query: {
                        search,
                        refresh: readToken,
                        remember: remember ? 'true' : 'false',
                        offset: String(page.readCount ?? 0),
                        sort,
                        direction,
                        filters: JSON.stringify(filterValues),
                        more: 'true',
                      },
                    }),
                    (next) => {
                      setError('');
                      if (next.pagedRead) {
                        if (next.offset === offset) setPage(next);
                        else setOffset(next.offset);
                      } else
                        setPage({
                          ...next,
                          records: [...page.records, ...next.records],
                          offset: 0,
                          readCount: (page.readCount ?? 0) + (next.readCount ?? 0),
                        });
                    },
                    (cause) => listError(cause, generation),
                    () => generation === delivery.current,
                  );
                } catch (error) {
                  listError(error, generation);
                } finally {
                  endContinuation(generation);
                }
              }}
            >
              続きを読む
            </button>
          )}
          <div className="pagination">
            <span>
              {page.pagedRead && page.hasMore ? '元データ候補 ' : ''}
              {page.total}件中 {page.total ? page.offset + 1 : 0}–
              {page.offset + page.records.length}件
            </span>
            <button
              className="button secondary small"
              disabled={offset === 0}
              onClick={() => setOffset(Math.max(0, offset - 50))}
            >
              前へ
            </button>
            <button
              className="button secondary small"
              disabled={
                page.pagedRead
                  ? !page.hasMore && offset + 50 >= (page.loadedCount ?? 0)
                  : page.hasMore !== undefined || offset + 50 >= page.total
              }
              onClick={() => {
                if (page.pagedRead && page.hasMore && offset + 50 >= (page.loadedCount ?? 0))
                  moreButton.current?.click();
                else setOffset(offset + 50);
              }}
            >
              次へ
            </button>
          </div>
        </>
      )}
      {editing && (
        <RecordForm
          id={id}
          document={document}
          fn={editing.fn}
          definitionRevision={definitionRevision}
          recordKey={editing.key}
          copy={editing.copy}
          inspect={editing.inspect}
          onClose={() => setEditing(undefined)}
          onSaved={() => {
            setEditing(undefined);
            setOffset(0);
            setReadToken(crypto.randomUUID());
            setRefresh((value) => value + 1);
            setMessage('データを保存しました。');
          }}
        />
      )}
    </div>
  );
}
