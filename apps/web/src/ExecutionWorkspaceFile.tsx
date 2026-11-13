import { useState } from 'react';
import { workspaceFileExtension, type WorkspaceFileDialog } from '@xtea/model';
import { Modal, Notice } from './components';
import { ExecutionMessage } from './ExecutionMessage';

/** Chooses an existing project file, never a browser filename masquerading as a host path. */
export function ExecutionWorkspaceFile({
  dialog,
  busy,
  error,
  onReply,
}: {
  dialog: WorkspaceFileDialog;
  busy: boolean;
  error: string;
  onReply: (cancel: boolean, path?: string) => void;
}) {
  const [path, setPath] = useState(dialog.initial);
  const files = dialog.files.filter(
    (file) =>
      !dialog.extensions.length ||
      dialog.extensions.includes(workspaceFileExtension(file.path) ?? ''),
  );
  return (
    <Modal title={dialog.title} busy={busy} onClose={() => !busy && onReply(true)}>
      <div className="script-dialog">
        <ExecutionMessage dialog={dialog} />
        <p>
          開始フォルダー: {dialog.directory || '（プロジェクト直下）'} / 拡張子:{' '}
          {dialog.extensions.join(', ') || 'すべて'}
        </p>
        {error && <Notice>{error}</Notice>}
        <label>
          ファイルのパス
          <input
            data-modal-initial-focus=""
            value={path}
            disabled={busy}
            onChange={(event) => setPath(event.target.value)}
          />
        </label>
        <div role="group" aria-label="作業領域のファイル">
          {files.map((file) => (
            <button
              className="button secondary"
              key={file.path}
              disabled={busy}
              aria-pressed={path === file.path || path === 'xtea://project/' + file.path}
              onClick={() => setPath('xtea://project/' + file.path)}
            >
              {file.path} ({file.size} bytes)
            </button>
          ))}
          {!files.length && <p>該当するファイルはありません。</p>}
        </div>
        <button
          className="button primary"
          disabled={busy || !path}
          onClick={() => onReply(false, path)}
        >
          選択
        </button>
        <button className="button secondary" disabled={busy} onClick={() => onReply(true)}>
          キャンセル
        </button>
      </div>
    </Modal>
  );
}
