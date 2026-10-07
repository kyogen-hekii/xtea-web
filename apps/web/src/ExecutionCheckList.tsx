import { useState } from 'react';
import type { CheckListDialog } from '@xtea/model';
import { Modal, Notice } from './components';
import { RuntimeHelp } from './runtime-controls';

export function ExecutionCheckList({
  dialog,
  busy,
  error,
  onReply,
}: {
  dialog: CheckListDialog;
  busy: boolean;
  error: string;
  onReply: (cancel: boolean, checked: string[]) => void;
}) {
  const [checked, setChecked] = useState(() =>
    dialog.rows.filter((row) => row.selected).map((row) => row.key),
  );
  const [search, setSearch] = useState('');
  const visible = dialog.rows.filter((row) =>
    row.label.toLocaleLowerCase().includes(search.toLocaleLowerCase()),
  );
  return (
    <Modal
      title={dialog.title}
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
                  setChecked((previous) =>
                    event.target.checked
                      ? [...previous, row.key]
                      : previous.filter((key) => key !== row.key),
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
