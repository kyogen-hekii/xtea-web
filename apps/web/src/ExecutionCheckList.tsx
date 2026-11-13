import { useState } from 'react';
import type { CheckListDialog } from '@xtea/model';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';
import { RuntimeHelp } from './runtime-controls';

export function ExecutionCheckList({
  dialog,
  busy,
  error,
  storageKey,
  onReply,
}: {
  dialog: CheckListDialog;
  busy: boolean;
  error: string;
  storageKey?: string;
  onReply: (cancel: boolean, checked: string[]) => void;
}) {
  const [checked, setChecked] = useState<string[]>(() => {
    // A draft belongs to one authenticated run/step, never to its title or application name.
    // Reconcile with server offers even if browser storage is stale or malformed.
    try {
      const draft: unknown = storageKey
        ? JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')
        : null;
      if (Array.isArray(draft) && draft.every((key) => typeof key === 'string'))
        return dialog.rows.filter((row) => draft.includes(row.key)).map((row) => row.key);
    } catch {
      // Storage can be disabled; the authoritative initial selection remains usable.
    }
    return dialog.rows.filter((row) => row.selected).map((row) => row.key);
  });
  function changeChecked(next: string[]) {
    setChecked(next);
    try {
      if (storageKey) sessionStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // Do not block selection when browser storage is unavailable.
    }
  }
  const [search, setSearch] = useState('');
  const visible = dialog.rows.filter((row) =>
    row.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <Modal
      title={dialog.title}
      width={dialog.width}
      busy={busy}
      onClose={() => {
        if (!busy) onReply(true, []);
      }}
    >
      <RuntimeHelp />
      <form
        className="execution-checklist"
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy) onReply(false, checked);
        }}
      >
        <ExecutionMessage dialog={dialog} fallback="error" />
        {error && <Notice>{error}</Notice>}
        <label>
          候補を絞り込む
          <input
            type="search"
            value={search}
            disabled={busy}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <p className="muted" role="status">
          {dialog.rows.length}件中 {checked.length}件を選択
        </p>
        <div className="checklist-rows" role="group" aria-label="選択する項目">
          {visible.map((row) => (
            <label key={row.key}>
              <input
                type="checkbox"
                checked={checked.includes(row.key)}
                disabled={busy}
                onChange={(event) =>
                  changeChecked(
                    event.target.checked
                      ? [...new Set([...checked, row.key])]
                      : checked.filter((key) => key !== row.key),
                  )
                }
              />
              <span>{row.label || '（表示名なし）'}</span>
            </label>
          ))}
          {!visible.length && <p className="muted">該当する候補がありません。</p>}
        </div>
        <div className="checklist-actions">
          <button type="submit" className="button primary" disabled={busy}>
            {busy ? '処理しています…' : '選択を確定'}
          </button>
          <button
            type="button"
            className="button subtle"
            disabled={busy}
            onClick={() => onReply(true, [])}
          >
            キャンセル
          </button>
        </div>
      </form>
    </Modal>
  );
}
