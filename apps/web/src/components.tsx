import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useId,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { RuntimeNavigationContext } from './RuntimeNavigationContext';
import {
  acceptsRuntimeKey,
  focusable,
  focusIdentity,
  restoreRuntimeFocus,
  useRuntimeFocus,
  runtimeKeyDown,
} from './runtime-controls';

const paths = {
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  plus: 'M12 5v14 M5 12h14',
  arrow: 'M5 12h14 M13 6l6 6-6 6',
  back: 'M19 12H5 M11 6l-6 6 6 6',
  search: 'M21 21l-5-5 M18 10a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  table: 'M3 3h18v18H3z M3 9h18 M9 9v12',
  folder: 'M3 7V4h6l2 3h10v13H3z',
  close: 'M6 6l12 12 M6 18L18 6',
  check: 'M5 12l4 4L19 6',
  refresh: 'M20 7v5h-5 M4 17v-5h5 M6 6a8 8 0 0 1 13 2 M18 18a8 8 0 0 1-13-2',
  leaf: 'M20 3C7 2 2 8 5 15s15 5 15-12z M5 20L15 9',
  code: 'M8 6l-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18',
  users:
    'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M16 3a4 4 0 0 1 0 8 M22 21v-2a4 4 0 0 0-3-3.87 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  edit: 'M16 3l5 5 M3 21l5-1L21 7a2 2 0 0 0-5-5L3 15v6z',
  copy: 'M8 8h13v13H8z M16 8V3H3v13h5',
  clock: 'M12 8v4l3 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  up: 'M6 15l6-6 6 6',
  down: 'M6 9l6 6 6-6',
  monitor: 'M2 3h20v14H2z M12 17v4 M7 21h10',
  phone: 'M7 2h10v20H7z M10 18h4',
};
export function Icon({ name, size = 18 }: { name: keyof typeof paths; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name]} />
    </svg>
  );
}
// React runs descendant layout effects first, including through portals. Opening
// the ancestor chain first keeps a restored child above its parent in the top layer.
type ModalPresentation = { show: () => boolean; pending: Set<() => boolean> };
const ModalParentContext = createContext<ModalPresentation | undefined>(undefined);

function modalContentStore() {
  let snapshot: { id: symbol; content: ReactNode }[] = [];
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
    set(id: symbol, content?: ReactNode) {
      snapshot = snapshot.filter((entry) => entry.id !== id);
      if (content !== undefined) snapshot = [...snapshot, { id, content }];
      for (const listener of listeners) listener();
    },
  };
}
const modalContent = new WeakMap<HTMLDialogElement, ReturnType<typeof modalContentStore>>();
function ModalContent({ store }: { store: ReturnType<typeof modalContentStore> }) {
  return useSyncExternalStore(store.subscribe, store.snapshot).map((entry) => (
    <Fragment key={entry.id.description}>{entry.content}</Fragment>
  ));
}
/** Render foreign-owned views as real Modal descendants, not React portals whose
 * events bypass the dialog. Raw non-runtime dialogs retain ordinary portal use. */
export function ModalPortal({
  target,
  children,
}: {
  target: HTMLDialogElement;
  children: ReactNode;
}) {
  const store = modalContent.get(target);
  const id = useId();
  const token = useMemo(() => Symbol(id), [id]);
  useLayoutEffect(() => {
    if (!store) return;
    return () => store.set(token);
  }, [store, token]);
  useLayoutEffect(() => {
    store?.set(token, children);
  }, [store, token, children]);
  return store ? null : createPortal(children, target);
}
/** A timer may be stopped from the topmost child dialog without dismissing its input. */
export const RuntimeTimerStopContext = createContext<(() => void) | undefined>(undefined);
/** Armed ancestors remain stoppable while a nested console owns the top dialog. */
export const RuntimeAncestorTimerStopContext = createContext<
  { title: string; generation: number; stop: () => void }[]
>([]);

export function Modal({
  title,
  onClose,
  onEscape,
  busy = false,
  dismissible = true,
  focusResetKey,
  focusKey,
  fullScreen = false,
  onScreenKeyDown,
  width,
  height,
  buttonKeys = {},
  children,
}: {
  title: string;
  onClose: () => void;
  /** Optional keyboard/native-cancel route; heading close clicks still use onClose. */
  onEscape?: () => void;
  busy?: boolean;
  /** Recovery failures must be retried before server-owned controls can be dismissed. */
  dismissible?: boolean;
  focusResetKey?: string;
  focusKey?: string;
  buttonKeys?: Record<string, string>;
  fullScreen?: boolean;
  onScreenKeyDown?: (event: React.KeyboardEvent<HTMLDialogElement>) => void;
  /** Optional requested dialog width, clamped for usable controls and small viewports. */
  width?: number;
  height?: number;
  children: ReactNode;
}) {
  const navigation = useContext(RuntimeNavigationContext);
  const stopTimer = useContext(RuntimeTimerStopContext);
  const ancestorTimers = useContext(RuntimeAncestorTimerStopContext);
  // showModal escapes ancestor inertness. Close its top-layer presentation while
  // identity checks are pending/failed, but retain all child input/component state.
  const visible = (navigation?.visible ?? true) && !navigation?.suspended;
  const ref = useRef<HTMLDialogElement>(null);
  const content = useMemo(modalContentStore, []);
  const attach = useCallback(
    (dialog: HTMLDialogElement | null) => {
      if (ref.current) modalContent.delete(ref.current);
      ref.current = dialog;
      if (dialog) modalContent.set(dialog, content);
    },
    [content],
  );
  const parent = useContext(ModalParentContext);
  const opener = useRef<Element | null>(null);
  const presented = useRef(false);
  const pending = useRef(new Set<() => boolean>());
  const show = useCallback((): boolean => {
    const dialog = ref.current;
    if (!visible || !dialog) return false;
    if (parent && !parent.show()) {
      // On simultaneous mount the ancestor's host ref is not attached yet.
      // Its layout effect will open this child after opening its own dialog.
      parent.pending.add(show);
      return false;
    }
    if (!dialog.open) {
      // Suspension is not a new invocation. Keep the original opener so cancelling
      // a restored confirmation returns to its input, not the Editor navigation link.
      if (!presented.current) {
        opener.current = window.document.activeElement;
        presented.current = true;
      }
      dialog.showModal();
    }
    const children = [...pending.current];
    pending.current.clear();
    for (const child of children) child();
    return true;
  }, [visible, parent]);
  const presentation = useMemo(() => ({ show, pending: pending.current }), [show]);
  const titleId = useId();
  const memory = useRuntimeFocus();
  const screen = focusKey ?? title;
  // A request may remount after a child, so mount alone is not a reset. Remember
  // focus for this screen AND reset/request identity: a fresh input step must
  // not adopt a previous step's Cancel button merely because its title matches.
  // Unversioned modal/inline screens retain their existing shared memory key.
  const memoryKey = focusResetKey === undefined ? screen : JSON.stringify([screen, focusResetKey]);
  const ready = useRef(false);
  const previousBusy = useRef(true);
  const previousFocusKey = useRef(focusResetKey);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    show();
    ready.current = visible;
    return () => {
      ready.current = false;
      parent?.pending.delete(show);
      dialog.close();
      const target = opener.current;
      if (
        visible &&
        target instanceof HTMLElement &&
        target.isConnected &&
        !target.matches(':disabled')
      )
        target.focus({ preventScroll: true });
    };
  }, [visible, show, parent]);
  // Opening/restoring focus is part of making the controls ready. A passive
  // effect can run after the user focuses an enabled field and redirect input.
  useLayoutEffect(() => {
    if (busy || !visible) {
      previousBusy.current = true;
      return;
    }
    const reset = previousFocusKey.current !== focusResetKey;
    previousFocusKey.current = focusResetKey;
    if (!previousBusy.current && !reset) return;
    previousBusy.current = false;
    const dialog = ref.current!;
    // Descendant/portal dialogs own focus once presented; a later ancestor layout
    // effect must not redirect it to a background input or heading action.
    if (!dialog.open || [...window.document.querySelectorAll('dialog[open]')].at(-1) !== dialog)
      return;
    const elements = focusable(dialog).filter((element) => element.closest('dialog') === dialog);
    const remembered = reset ? undefined : memory?.get(memoryKey);
    const active = window.document.activeElement;
    // Opt-in controls that stay enabled in the DOM may keep actual focus across
    // an asynchronous update (for example, a disclosure whose label changes).
    const target =
      elements.find((element) => element.getAttribute('aria-invalid') === 'true') ??
      (!reset
        ? elements.find(
            (element) => element === active && element.hasAttribute('data-modal-keep-focus'),
          )
        : undefined) ??
      elements.find((element) => focusIdentity(element) === remembered) ??
      elements.find((element) => element.hasAttribute('data-modal-initial-focus')) ??
      elements.find((element) => element.matches('input,select,textarea')) ??
      elements.find((element) => !element.closest('.modal-heading'));
    restoreRuntimeFocus(target);
  }, [busy, memory, memoryKey, focusResetKey, visible]);
  return (
    <dialog
      ref={attach}
      className={fullScreen ? 'modal modal-fullscreen' : 'modal'}
      inert={!visible}
      style={{
        width:
          width === undefined
            ? undefined
            : `min(max(220px, ${Math.max(0, width)}px), calc(100% - 32px))`,
        height:
          height === undefined
            ? undefined
            : `min(max(160px, ${Math.max(0, height)}px), calc(100% - 32px))`,
      }}
      aria-labelledby={titleId}
      aria-busy={busy}
      onKeyDownCapture={(event) => {
        // Native implicit form submission/button activation must obey the same
        // composition/repeat guards as explicit runtime shortcuts.
        if (
          event.key === 'Enter' &&
          event.target instanceof HTMLElement &&
          event.target.closest('dialog') === event.currentTarget &&
          event.target.matches('input,button') &&
          ((busy && !event.target.hasAttribute('data-timer-stop')) || !acceptsRuntimeKey(event))
        )
          event.preventDefault();
      }}
      onFocusCapture={(event) => {
        if (ready.current && !busy && event.target instanceof HTMLElement)
          memory?.set(memoryKey, focusIdentity(event.target));
      }}
      onKeyDown={(event) => {
        if (!visible || event.defaultPrevented) return;
        if (!busy) onScreenKeyDown?.(event);
        if (event.defaultPrevented) return;
        runtimeKeyDown(event, buttonKeys, busy);
        if (event.key !== 'Escape') return;
        // Native dialog cancel does not expose modifiers, repeat or composition.
        event.preventDefault();
        if (
          acceptsRuntimeKey(event) &&
          !busy &&
          dismissible &&
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          !event.shiftKey
        ) {
          event.stopPropagation();
          (onEscape ?? onClose)();
        }
      }}
      onCancel={(event) => {
        // React cancel can bubble from a nested native dialog. Only its owner may close.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        event.stopPropagation();
        if (visible && !busy && dismissible) (onEscape ?? onClose)();
      }}
    >
      <div className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        {stopTimer && (
          <button type="button" className="text-button" data-timer-stop onClick={stopTimer}>
            タイマー停止
          </button>
        )}
        {ancestorTimers.map((timer) => (
          <button
            type="button"
            className="text-button"
            data-timer-stop
            key={timer.generation}
            onClick={timer.stop}
          >
            親の予約を停止: {timer.title}
          </button>
        ))}
        {navigation?.edit && (
          <button className="text-button" onClick={navigation.edit}>
            入力を保持して編集へ
          </button>
        )}
        {navigation?.exitRuntime && (
          <button className="text-button" disabled={busy} onClick={navigation.exitRuntime}>
            処理を終了して機能を選択
          </button>
        )}
        <button
          className="icon-button"
          aria-label="閉じる"
          disabled={busy || !dismissible}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <ModalParentContext.Provider value={presentation}>
        {children}
        <ModalContent store={content} />
      </ModalParentContext.Provider>
      {busy && <p role="status">処理しています…</p>}
    </dialog>
  );
}
/** A separate keyboard stop for content that intentionally scrolls locally. */
export function ScrollRegion({
  label,
  children,
  className = '',
}: {
  label: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div role="region" aria-label={label} tabIndex={0} className={`scroll-region ${className}`}>
      {children}
    </div>
  );
}

/** Keep the live node mounted before the first asynchronous update. */
export function LiveStatus({ message }: { message: string }) {
  return (
    <p aria-live="polite" aria-atomic="true" className={message ? undefined : 'sr-only'}>
      {message}
    </p>
  );
}

export function Notice({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <div className="notice" role="alert" id={id}>
      {children}
    </div>
  );
}
export function Loading() {
  return (
    <p className="loading" role="status">
      読み込んでいます…
    </p>
  );
}
