import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { HostFeedbackItem } from '../../../packages/storage/src/host-feedback';
import { currentAuthenticationRevision, holdActivity } from './activity';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import { readResponse, errorMessage } from './api';
import { ModalPortal, Notice } from './components';
import { assertRuntimeFetchActive } from './runtime-fetch';
import { downloadRuntimeFile } from './runtime-download';
import {
  clearHostFeedbackHint,
  hasHostFeedbackHint,
  hostFeedbackScope,
  subscribeHostFeedback,
} from './host-feedback-events';

/** Logical session retirement is separate from login/logout. Abort synchronously
 * at confirmed end, including held bodies, before React commits the next view. */
export function useHostFeedbackSession(id: string, fetcher: typeof fetch) {
  const label = (fetcher as typeof fetch & { runtimeLabel?: string }).runtimeLabel;
  const revision = currentAuthenticationRevision();
  const scope = hostFeedbackScope(id, revision, label);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const scopeIdentity = useMemo(() => ({}), [scope]);
  const activeScope = useRef(scopeIdentity);
  activeScope.current = scopeIdentity;
  const [session, setSession] = useState(() => ({
    generation: 0,
    controller: new AbortController(),
  }));
  const current = useRef(session);
  const retire = useCallback(() => {
    // Completion belongs to the requesting generation, not whichever session
    // happens to be current when a delayed response body finally arrives.
    if (
      !mounted.current ||
      activeScope.current !== scopeIdentity ||
      currentAuthenticationRevision() !== revision ||
      current.current !== session
    )
      return false;
    clearHostFeedbackHint(scope);
    session.controller.abort();
    current.current = {
      generation: session.generation + 1,
      controller: new AbortController(),
    };
    setSession(current.current);
    return true;
  }, [scope, scopeIdentity, revision, session]);
  return { generation: session.generation, signal: session.controller.signal, retire };
}
export function HostFeedback({
  id,
  fetcher,
  session,
}: {
  id: string;
  fetcher: typeof fetch;
  session?: { generation: number; signal: AbortSignal };
}) {
  const revision = currentAuthenticationRevision();
  const label = (fetcher as typeof fetch & { runtimeLabel?: string }).runtimeLabel;
  const scope = hostFeedbackScope(id, revision, label);
  return (
    <FeedbackScope
      key={`${scope}:${session?.generation ?? 0}`}
      id={id}
      revision={revision}
      scope={scope}
      fetcher={fetcher}
      sessionSignal={session?.signal}
    />
  );
}
function validEntries(value: unknown): value is HostFeedbackItem[] {
  return (
    Array.isArray(value) &&
    value.length <= 21 &&
    value.every(
      (entry) =>
        entry &&
        typeof entry.id === 'string' &&
        /^[0-9a-f-]{36}$/i.test(entry.id) &&
        Number.isFinite(entry.expires) &&
        (entry.kind === 'message'
          ? typeof entry.message === 'string'
          : entry.kind === 'url'
            ? typeof entry.url === 'string' && /^https?:\/\//i.test(entry.url)
            : entry.kind === 'file' &&
              typeof entry.name === 'string' &&
              Number.isSafeInteger(entry.size) &&
              entry.size >= 0),
    )
  );
}
/** Native showModal makes the page inert. Keep one owning feedback component,
 * but put its view in the top dialog until that dialog closes. No focus change,
 * acknowledgement or execution ownership is coupled to relocating the view. */
function useFeedbackDialog(enabled: boolean) {
  const [target, setTarget] = useState<HTMLDialogElement | null>(null);
  const current = useRef<HTMLDialogElement | null>(null);
  const pending = useRef<(() => void) | undefined>(undefined);
  useLayoutEffect(() => {
    pending.current?.();
    pending.current = undefined;
  }, [target]);
  useLayoutEffect(() => {
    if (!enabled) {
      current.current = null;
      setTarget(null);
      return;
    }
    const sync = () => {
      const next =
        [
          ...document.querySelectorAll<HTMLDialogElement>(
            'dialog[open]:not([inert]):not([hidden])',
          ),
        ].at(-1) ?? null;
      if (next === current.current) return;
      pending.current?.();
      pending.current = holdActivity();
      current.current = next;
      setTarget(next);
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'inert', 'hidden'],
    });
    sync();
    return () => {
      observer.disconnect();
      pending.current?.();
      pending.current = undefined;
    };
  }, [enabled]);
  return target;
}
function FeedbackScope({
  id,
  revision,
  scope,
  fetcher,
  sessionSignal,
}: {
  id: string;
  revision: number;
  scope: string;
  fetcher: typeof fetch;
  sessionSignal?: AbortSignal;
}) {
  const [entries, setEntries] = useState<HostFeedbackItem[]>([]);
  const navigation = useContext(RuntimeNavigationContext);
  const visible = (navigation?.visible ?? true) && !navigation?.suspended;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const generation = useRef(0);
  const mounted = useRef(true);
  const controller = useMemo(() => new AbortController(), []);
  const signal = useMemo(
    () => (sessionSignal ? AbortSignal.any([controller.signal, sessionSignal]) : controller.signal),
    [controller, sessionSignal],
  );
  const guarded = useMemo(() => {
    const assert = () => {
      assertRuntimeFetchActive(fetcher);
      if (!mounted.current || signal.aborted || currentAuthenticationRevision() !== revision)
        throw new DOMException('認証セッションが変更されました。', 'AbortError');
    };
    const request: typeof fetch = async (input, init) => {
      assert();
      const response = await fetcher(input, {
        ...init,
        signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal,
      });
      assert();
      return response;
    };
    return Object.assign(request, {
      assertRuntimeActive: assert,
      runtimeSignal: signal,
    });
  }, [fetcher, revision, signal]);
  const base = `/api/projects/${encodeURIComponent(id)}/execute/host-feedback`;
  const refresh = useCallback(async () => {
    const version = ++generation.current;
    setBusy(true);
    try {
      const data = (await readResponse(
        await guarded(base, { signal: AbortSignal.timeout(10000) }),
      )) as { entries?: unknown };
      guarded.assertRuntimeActive();
      if (version !== generation.current) return;
      if (!validEntries(data.entries)) throw Error('外部処理の通知を確認できません。');
      setEntries(data.entries);
      setError('');
      if (!data.entries.length) clearHostFeedbackHint(scope);
    } catch (error) {
      if (
        !signal.aborted &&
        currentAuthenticationRevision() === revision &&
        version === generation.current
      )
        setError(errorMessage(error));
    } finally {
      if (!signal.aborted && version === generation.current) setBusy(false);
    }
  }, [guarded, base, signal, revision, scope]);
  useEffect(() => {
    mounted.current = true;
    const unsubscribe = subscribeHostFeedback(scope, () => void refresh());
    if (hasHostFeedbackHint(scope)) void refresh();
    return () => {
      unsubscribe();
      mounted.current = false;
      generation.current++;
      // StrictMode immediately replays setup. Fence now, but abort only when
      // no successor has taken over this same mounted scope.
      queueMicrotask(() => {
        if (!mounted.current) controller.abort();
      });
    };
  }, [scope, refresh, controller]);
  async function acknowledge(token: string) {
    setBusy(true);
    setError('');
    try {
      const data = (await readResponse(
        await guarded(`${base}/${token}/ack`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }),
      )) as { acknowledged?: boolean };
      guarded.assertRuntimeActive();
      if (data.acknowledged !== true) throw Error('通知の確認結果を確認できません。');
      await refresh();
    } catch (error) {
      if (!signal.aborted && currentAuthenticationRevision() === revision)
        setError(errorMessage(error));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  async function download(token: string) {
    setBusy(true);
    setError('');
    try {
      await downloadRuntimeFile(`${base}/${token}/download`, undefined, signal, guarded);
    } catch (error) {
      if (!signal.aborted && currentAuthenticationRevision() === revision)
        setError(errorMessage(error));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  const dialog = useFeedbackDialog(visible && (!!entries.length || !!error));
  if (!visible || (!entries.length && !error)) return null;
  const panel = (
    <section
      aria-label="外部処理の通知とファイル"
      className="host-feedback-panel"
      style={{ overflowWrap: 'anywhere' }}
    >
      <h3>外部処理の通知とファイル</h3>
      <p>
        通知・ファイルは10分間有効です。閲覧や編集はこのブラウザで行い、サーバーに自動で書き戻しません。処理は再実行しません。
      </p>
      {error && <Notice>{error}</Notice>}
      <ul>
        {entries.map((entry) => (
          <li key={entry.id}>
            {entry.kind === 'message' ? (
              <p role="status">{entry.message}</p>
            ) : entry.kind === 'url' ? (
              <a href={entry.url} target="_blank" rel="noopener noreferrer">
                {entry.url}
              </a>
            ) : (
              <button type="button" disabled={busy} onClick={() => void download(entry.id)}>
                外部ファイルをダウンロード: {entry.name}
              </button>
            )}
            <button type="button" disabled={busy} onClick={() => void acknowledge(entry.id)}>
              この通知を確認済みにする
            </button>
          </li>
        ))}
      </ul>
      <button type="button" disabled={busy} onClick={() => void refresh()}>
        外部処理の通知を再読込
      </button>
    </section>
  );
  return dialog ? <ModalPortal target={dialog}>{panel}</ModalPortal> : panel;
}
