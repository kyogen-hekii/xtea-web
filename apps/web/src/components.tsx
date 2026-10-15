import { useLayoutEffect, useRef, useId, type ReactNode } from 'react';
import {
  acceptsRuntimeKey,
  focusable,
  focusIdentity,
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
export function Modal({
  title,
  onClose,
  onEscape,
  busy = false,
  focusResetKey,
  focusKey,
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
  focusResetKey?: string;
  focusKey?: string;
  buttonKeys?: Record<string, string>;
  /** Optional requested dialog width, clamped for usable controls and small viewports. */
  width?: number;
  height?: number;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const memory = useRuntimeFocus();
  const screen = focusKey ?? title;
  const ready = useRef(false);
  const previousBusy = useRef(true);
  const previousFocusKey = useRef(focusResetKey);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    const opener = window.document.activeElement;
    dialog.showModal();
    ready.current = true;
    return () => {
      ready.current = false;
      dialog.close();
      if (opener instanceof HTMLElement && opener.isConnected && !opener.matches(':disabled'))
        opener.focus({ preventScroll: true });
    };
  }, []);
  // Opening/restoring focus is part of making the controls ready. A passive
  // effect can run after the user focuses an enabled field and redirect input.
  useLayoutEffect(() => {
    if (busy) {
      previousBusy.current = true;
      return;
    }
    const reset = previousFocusKey.current !== focusResetKey;
    previousFocusKey.current = focusResetKey;
    if (!previousBusy.current && !reset) return;
    previousBusy.current = false;
    const dialog = ref.current!;
    const elements = focusable(dialog);
    const remembered = reset ? undefined : memory?.get(screen);
    const target =
      elements.find((element) => element.getAttribute('aria-invalid') === 'true') ??
      elements.find((element) => focusIdentity(element) === remembered) ??
      elements.find((element) => element.matches('input,select,textarea')) ??
      elements.find((element) => !element.closest('.modal-heading'));
    target?.focus({ preventScroll: true });
  }, [busy, memory, screen, focusResetKey]);
  return (
    <dialog
      ref={ref}
      className="modal"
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
      onFocusCapture={(event) => {
        if (ready.current && !busy && event.target instanceof HTMLElement)
          memory?.set(screen, focusIdentity(event.target));
      }}
      onKeyDown={(event) => {
        runtimeKeyDown(event, buttonKeys, busy);
        if (event.key !== 'Escape') return;
        // Native dialog cancel does not expose modifiers, repeat or composition.
        event.preventDefault();
        if (
          acceptsRuntimeKey(event) &&
          !busy &&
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
        event.preventDefault();
        if (!busy) (onEscape ?? onClose)();
      }}
    >
      <div className="modal-heading">
        <h2 id={titleId}>{title}</h2>
        <button className="icon-button" aria-label="閉じる" disabled={busy} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Notice({ children }: { children: ReactNode }) {
  return (
    <div className="notice" role="alert">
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
