import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type RefObject,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { safeMenuHelpUrl } from '@xtea/model';

export const RuntimeHelpContext = createContext<{ name: string; url: string } | undefined>(
  undefined,
);

// Memory belongs to a mounted launcher, not to a project name or a browser-global dialog pool.
const RuntimeFocus = createContext<Map<string, string> | undefined>(undefined);
export function RuntimeFocusProvider({ children }: { children: ReactNode }) {
  const memory = useRef(new Map<string, string>());
  return <RuntimeFocus.Provider value={memory.current}>{children}</RuntimeFocus.Provider>;
}
export function useRuntimeFocus() {
  return useContext(RuntimeFocus);
}
const controls = 'input,select,textarea,button,a[href],[tabindex]';
export function focusIdentity(element: HTMLElement) {
  return JSON.stringify([
    element.tagName,
    element.getAttribute('aria-label'),
    element.getAttribute('data-function-button'),
    element.getAttribute('data-runtime-focus-key'),
    element.getAttribute('role'),
    element.getAttribute('id'),
    element.closest('section[aria-label]')?.getAttribute('aria-label'),
    element instanceof HTMLButtonElement ? element.textContent : null,
  ]);
}
export function focusable(root: HTMLElement) {
  return [...root.querySelectorAll<HTMLElement>(controls)].filter(
    (element) =>
      !element.matches(':disabled') &&
      !element.closest('[hidden]') &&
      element.getClientRects().length > 0,
  );
}

/** Inline retained screens share launcher-local focus memory with modal screens. */
export function useRuntimeScreenFocus(
  root: RefObject<HTMLElement | null>,
  screen: string,
  busy: boolean,
  version?: string,
) {
  const memory = useRuntimeFocus();
  const previous = useRef<{ busy: boolean; version?: string }>({ busy: true });
  useLayoutEffect(() => {
    const reset = previous.current.busy || previous.current.version !== version;
    previous.current = { busy, version };
    if (busy || !reset || !root.current) return;
    const elements = focusable(root.current);
    const target =
      elements.find((element) => element.getAttribute('aria-invalid') === 'true') ??
      elements.find((element) => focusIdentity(element) === memory?.get(screen)) ??
      elements.find((element) => element.matches('input,select,textarea')) ??
      elements.find((element) => element.matches('button,a[href]')) ??
      elements[0] ??
      root.current;
    target.focus({ preventScroll: true });
  }, [root, screen, busy, version, memory]);
  return (event: { target: EventTarget }) => {
    if (!busy && event.target instanceof HTMLElement && root.current?.contains(event.target))
      memory?.set(screen, focusIdentity(event.target));
  };
}

export function acceptsRuntimeKey(event: KeyboardEvent<HTMLElement>) {
  if (event.repeat || event.nativeEvent.isComposing || event.keyCode === 229) return false;
  const dialogs = [...window.document.querySelectorAll('dialog[open]')];
  const active = dialogs.at(-1);
  return (
    !active || active === event.currentTarget.closest('dialog') || active === event.currentTarget
  );
}

/** All shortcuts click the very same enabled DOM control as pointer activation.
 * No document listener: a background screen cannot consume the active dialog's keys. */
export function runtimeKeyDown(
  event: KeyboardEvent<HTMLElement>,
  keys: Record<string, string> = {},
  busy = false,
) {
  if (!acceptsRuntimeKey(event) || busy || event.defaultPrevented) return;
  if (event.altKey || event.metaKey) return;
  const root = event.currentTarget;
  if (event.ctrlKey) {
    if (!event.shiftKey && event.key.toLowerCase() === 't') {
      const tab = root.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]:not(:disabled)',
      );
      if (tab) {
        event.preventDefault();
        event.stopPropagation();
        tab.focus();
      }
    }
    return;
  }
  if (event.shiftKey) {
    if (event.key === 'Enter' && event.target instanceof HTMLElement) {
      const prompt = event.target
        .closest('label,.reference-input,[data-prompt-field]')
        ?.querySelector<HTMLButtonElement>('[data-prompt-button]');
      if (prompt && !prompt.matches(':disabled')) {
        event.preventDefault();
        event.stopPropagation();
        prompt.click();
      }
    }
    return;
  }
  if (event.key === 'F1') {
    event.preventDefault();
    event.stopPropagation();
    const help = (root.closest('dialog') ?? root).querySelector<HTMLElement>('[data-runtime-help]');
    if (help instanceof HTMLAnchorElement) help.click();
    else help?.focus();
    return;
  }
  const id = keys[event.key];
  if (id !== undefined) {
    event.preventDefault();
    event.stopPropagation();
    const button = [...root.querySelectorAll<HTMLButtonElement>('[data-function-button]')].find(
      (button) => button.dataset.functionButton === id,
    );
    if (button && !button.matches(':disabled')) button.click();
  }
}

/** XF100.processRow toggles checkbox rows on Enter; Space and button activation stay native. */
export function runtimeRowKeyDown(event: KeyboardEvent<HTMLElement>) {
  if (!acceptsRuntimeKey(event) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
    return;
  if (
    event.key === 'Enter' &&
    event.target instanceof HTMLInputElement &&
    event.target.type === 'checkbox' &&
    event.target.hasAttribute('data-row-control') &&
    !event.target.matches(':disabled')
  ) {
    event.preventDefault();
    event.target.click();
    return;
  }
  if (!['ArrowUp', 'ArrowDown'].includes(event.key) || !(event.target instanceof HTMLElement))
    return;
  // Never replace caret/selection arrows inside editable cells.
  if (!event.target.hasAttribute('data-row-control')) return;
  const row = event.target.closest('tr');
  if (!row) return;
  const rows = [...event.currentTarget.querySelectorAll('tbody tr')];
  const next = rows[rows.indexOf(row) + (event.key === 'ArrowUp' ? -1 : 1)];
  const target = next?.querySelector<HTMLElement>('[data-row-control]:not(:disabled)');
  const firstFilter = event.currentTarget
    .closest('dialog')
    ?.querySelector<HTMLElement>(
      'input:not([data-row-control]):not(:disabled),select:not(:disabled),[data-runtime-search]:not(:disabled)',
    );
  const destination =
    target ?? (event.key === 'ArrowUp' && rows.indexOf(row) === 0 ? firstFilter : undefined);
  if (destination) {
    event.preventDefault();
    destination.focus();
  }
}

export function runtimeTabKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (!acceptsRuntimeKey(event) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey)
    return;
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const tabs = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)'),
  ];
  const index = tabs.indexOf(event.target as HTMLButtonElement);
  if (index < 0) return;
  const next =
    event.key === 'Home'
      ? tabs[0]
      : event.key === 'End'
        ? tabs.at(-1)
        : tabs[(index + (event.key === 'ArrowLeft' ? -1 : 1) + tabs.length) % tabs.length];
  if (next) {
    event.preventDefault();
    next.focus();
    next.click();
  }
}

export function RuntimeHelp() {
  const menu = useContext(RuntimeHelpContext);
  const url = menu && safeMenuHelpUrl(menu.url);
  return url ? (
    <a data-runtime-help href={url} target="_blank" rel="noopener noreferrer">
      F1 {menu!.name} のヘルプ
    </a>
  ) : (
    <p className="muted" data-runtime-help tabIndex={-1}>
      F1 ヘルプ:{' '}
      {menu?.url
        ? 'S26/I07: ローカル・相対資料の認可付きcontent resolverは未実装です。'
        : '選択中のメニューにヘルプURLがありません。'}
    </p>
  );
}
