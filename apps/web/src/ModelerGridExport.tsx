import { useRef, useState, type ReactNode } from 'react';
import type { ModelDocument, NativeListKind } from '@xtea/model';
import { downloadRuntimeFile } from './runtime-download';
import { errorMessage } from './api';

/** Same server list adapter as Tools → export. Right click or use the explicit menu with a keyboard. */
export function ModelerGridExport({
  projectId,
  document,
  kind,
  index,
  roleId,
  label,
  children,
}: {
  projectId: string;
  document: ModelDocument;
  kind: NativeListKind;
  index?: number;
  roleId?: string;
  label: string;
  children: ReactNode;
}) {
  const menu = useRef<HTMLDetailsElement>(null);
  const action = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (document.kind !== 'design') return children;
  async function exportCsv(encoding: 'utf8' | 'cp932') {
    setBusy(true);
    setError('');
    try {
      await downloadRuntimeFile(
        `/api/projects/${encodeURIComponent(projectId)}/modeler/design-output`,
        {
          document,
          kind,
          index,
          roleId,
          encoding,
          listLayout: 'native',
          format: 'csv',
          folder: '',
        },
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="modeler-grid-export"
      onContextMenu={(event) => {
        if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
          return;
        event.preventDefault();
        if (menu.current) menu.current.open = true;
        action.current?.focus();
      }}
    >
      {children}
      <details ref={menu}>
        <summary>{label}の出力メニュー</summary>
        <button
          ref={action}
          className="button secondary small"
          disabled={busy}
          onClick={() => void exportCsv('utf8')}
        >
          UTF-8 CSVを保存
        </button>{' '}
        <button
          className="button secondary small"
          disabled={busy}
          onClick={() => void exportCsv('cp932')}
        >
          CP932 CSVを保存
        </button>
        {error && <p role="alert">{error}</p>}
      </details>
    </div>
  );
}
