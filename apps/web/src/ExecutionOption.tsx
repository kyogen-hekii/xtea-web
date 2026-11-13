import { useEffect, useId, useRef, useState } from 'react';
import type { ScriptDialog } from '@xtea/model';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { acceptsRuntimeKey, RuntimeHelp } from './runtime-controls';

export function ExecutionOption({
  dialog,
  busy,
  error,
  onReply,
}: {
  dialog: Extract<ScriptDialog, { kind: 'option' | 'input' }>;
  busy: boolean;
  error: string;
  onReply: (cancel: boolean, choice?: number) => void;
}) {
  const [selected, setSelected] = useState(dialog.options.length ? 0 : -1);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const focusKey = useId();
  // The option, not the shared help/close controls, owns the initial Enter action.
  // An empty JList returns -1 on Enter; the focused cancel control has that result.
  useEffect(() => {
    if (!busy) (buttons.current[selected] ?? cancelButton.current)?.focus({ preventScroll: true });
  }, [busy, selected]);
  return (
    <Modal
      title={dialog.title}
      width={dialog.width}
      focusKey={focusKey}
      busy={busy}
      onClose={() => !busy && onReply(true)}
    >
      <RuntimeHelp />
      <div className="script-dialog">
        <ExecutionMessage dialog={dialog} />
        {error && <Notice>{error}</Notice>}
        <div className="dialog-options" role="group" aria-label="選択肢">
          {dialog.options.map((option, index) => (
            <button
              key={index}
              ref={(element) => {
                buttons.current[index] = element;
              }}
              className="button secondary"
              aria-pressed={selected === index}
              data-runtime-focus-key={`option:${index}`}
              data-modal-initial-focus={selected === index ? '' : undefined}
              tabIndex={selected === index ? 0 : -1}
              disabled={busy}
              onFocus={() => setSelected(index)}
              onClick={() => !busy && onReply(false, index)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  event.stopPropagation();
                  if (
                    acceptsRuntimeKey(event) &&
                    !busy &&
                    !event.ctrlKey &&
                    !event.altKey &&
                    !event.metaKey &&
                    !event.shiftKey
                  )
                    onReply(false, index);
                  return;
                }
                if (
                  !acceptsRuntimeKey(event) ||
                  busy ||
                  event.ctrlKey ||
                  event.altKey ||
                  event.metaKey ||
                  event.shiftKey
                )
                  return;
                let next = index;
                if (event.key === 'ArrowDown')
                  next = Math.min(dialog.options.length - 1, index + 1);
                else if (event.key === 'ArrowUp') next = Math.max(0, index - 1);
                else if (event.key === 'Home') next = 0;
                else if (event.key === 'End') next = dialog.options.length - 1;
                else return; // Native Space also activates the focused button.
                event.preventDefault();
                event.stopPropagation();
                setSelected(next);
                buttons.current[next]?.focus();
              }}
            >
              {option || '（表示名なし）'}
            </button>
          ))}
          {!dialog.options.length && <p className="muted">選択肢がありません。</p>}
        </div>
        <div className="modal-actions">
          <button
            ref={cancelButton}
            data-modal-initial-focus={!dialog.options.length ? '' : undefined}
            className="button subtle"
            disabled={busy}
            onClick={() => onReply(true)}
          >
            キャンセル
          </button>
        </div>
      </div>
    </Modal>
  );
}
