import { useState } from 'react';
import type { HeaderReadDialog, ScriptParameters } from '@xtea/model';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';

/** The native read decision stops only the listing, not the parent function. */
export function ExecutionHeaderRead({
  dialog,
  busy,
  error,
  onReply,
}: {
  dialog: HeaderReadDialog;
  busy: boolean;
  error: string;
  onReply: (cancel: boolean, choice?: number, values?: ScriptParameters) => void;
}) {
  const [restart, setRestart] = useState(false);
  const [nextRow, setNextRow] = useState(String(dialog.nextRow));
  const [countUnit, setCountUnit] = useState(String(dialog.countUnit));
  return (
    <Modal title={dialog.title} busy={busy} onClose={() => onReply(true)}>
      {error && <Notice>{error}</Notice>}
      <ExecutionMessage dialog={dialog} />
      <p role="status">
        {dialog.page.readCount}行読取・{dialog.page.records.length}件選択
      </p>
      <fieldset disabled={busy}>
        <label className="check-label">
          <input
            type="checkbox"
            checked={restart}
            onChange={(event) => setRestart(event.target.checked)}
          />
          指定行から読み直す
        </label>
        <label>
          次の読取行
          <input
            aria-label="次の読取行"
            type="number"
            step="1"
            value={nextRow}
            disabled={!restart}
            onChange={(event) => setNextRow(event.target.value)}
          />
        </label>
        <label>
          追加読取件数
          <input
            aria-label="追加読取件数"
            type="number"
            step="1"
            value={countUnit}
            onChange={(event) => setCountUnit(event.target.value)}
          />
        </label>
        <div className="modal-actions">
          <button className="button secondary" onClick={() => onReply(true)}>
            読取を終了
          </button>
          <button
            className="button secondary"
            onClick={() =>
              onReply(false, 2, {
                nextRow: String(dialog.nextRow),
                countUnit: String(dialog.countUnit),
              })
            }
          >
            残りをすべて読む
          </button>
          <button
            className="button primary"
            onClick={() =>
              onReply(false, restart ? 1 : 0, {
                nextRow: restart ? nextRow : String(dialog.nextRow),
                countUnit,
              })
            }
          >
            追加読取
          </button>
        </div>
      </fieldset>
    </Modal>
  );
}
