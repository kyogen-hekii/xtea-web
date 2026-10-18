import { useEffect, useRef, useState, type ReactNode } from 'react';
import './runtime-output.css';
import { acceptsRuntimeKey } from './runtime-controls';

/** Native XF100/XF300 expose configured OUTPUT in their table popup as well as function keys. */
export function RuntimeOutputMenu({
  actions,
  busy,
  onOutput,
  children,
}: {
  actions: { id: string; caption: string; enabled: boolean; reason?: string }[];
  busy: boolean;
  onOutput: (source: string) => void;
  children: ReactNode;
}) {
  const [point, setPoint] = useState<{ x: number; y: number }>();
  const menu = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  function close() {
    setPoint(undefined);
    previous.current?.focus({ preventScroll: true });
  }
  useEffect(() => {
    if (!point) return;
    (
      menu.current?.querySelector<HTMLButtonElement>('button:not(:disabled)') ?? menu.current
    )?.focus();
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setPoint(undefined);
    };
    const dismiss = () => setPoint(undefined);
    window.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
    };
  }, [point]);
  useEffect(() => {
    if (busy) setPoint(undefined);
  }, [busy]);
  return (
    <div
      onKeyDown={(event) => {
        if (
          busy ||
          !actions.length ||
          !acceptsRuntimeKey(event) ||
          event.defaultPrevented ||
          event.ctrlKey ||
          event.altKey ||
          event.metaKey ||
          !(event.target instanceof Element) ||
          !event.target.closest('table') ||
          !(
            (!event.shiftKey && event.key === 'ContextMenu') ||
            (event.shiftKey && event.key === 'F10')
          )
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        previous.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        const rect = event.target.getBoundingClientRect();
        setPoint({
          x: Math.max(8, Math.min(rect.left, innerWidth - 248)),
          y: Math.max(8, Math.min(rect.bottom, innerHeight - 120)),
        });
      }}
      onContextMenu={(event) => {
        if (
          busy ||
          !actions.length ||
          !(event.target instanceof Element) ||
          !event.target.closest('table')
        )
          return;
        event.preventDefault();
        event.stopPropagation();
        previous.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setPoint({
          x: Math.max(8, Math.min(event.clientX, innerWidth - 248)),
          y: Math.max(8, Math.min(event.clientY, innerHeight - 120)),
        });
      }}
    >
      {children}
      {point && (
        <div
          ref={menu}
          tabIndex={-1}
          role="menu"
          aria-label="出力メニュー"
          className="runtime-output-menu"
          style={{ left: point.x, top: point.y }}
          onKeyDown={(event) => {
            if (
              busy ||
              !acceptsRuntimeKey(event) ||
              event.defaultPrevented ||
              event.ctrlKey ||
              event.altKey ||
              event.metaKey
            )
              return;
            if (!event.shiftKey && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              close();
            }
            if (!event.shiftKey && ['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault();
              event.stopPropagation();
              const buttons = [
                ...menu.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'),
              ];
              const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
              buttons[
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? buttons.length - 1
                    : (index + (event.key === 'ArrowUp' ? -1 : 1) + buttons.length) % buttons.length
              ]?.focus();
            }
            if (event.key === 'Tab') setPoint(undefined);
          }}
        >
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              role="menuitem"
              disabled={busy || !action.enabled}
              title={action.reason}
              onClick={() => {
                close();
                onOutput(action.id);
              }}
            >
              {action.caption}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
