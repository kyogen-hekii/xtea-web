import { useEffect, useState } from 'react';
import { tableIdentity, type ExternalModelInfo, type ModelDocument } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';

type Finding = { table: string; message: string };
export function ModelerExternalMonitor({
  projectId,
  document,
  busy,
  select,
}: {
  projectId: string;
  document: ModelDocument;
  busy: boolean;
  select: (id: string) => void;
}) {
  const [enabled, setEnabled] = useState(false);
  const [report, setReport] = useState<{ key: string; findings: Finding[] }>();
  const tracked = document.tables.flatMap((table) => {
    const reference = table.attributes.SynchFile;
    return reference && table.externalSync
      ? [
          {
            reference,
            id: table.id,
            identity: tableIdentity(table),
            sha: table.externalSync.sha256,
            path: table.externalSync.path,
          },
        ]
      : [];
  });
  const key = JSON.stringify(tracked);
  useEffect(() => {
    const tables = JSON.parse(key) as typeof tracked;
    const references = [...new Set(tables.map((table) => table.reference))];
    if (!enabled || !references.length || references.length > 25) return;
    const controller = new AbortController();
    let checking = false;
    async function check() {
      if (checking) return;
      checking = true;
      const findings: Finding[] = [];
      for (const reference of references) {
        if (controller.signal.aborted) return;
        const affected = tables.filter((table) => table.reference === reference);
        try {
          const query = new URLSearchParams({ reference });
          const info: ExternalModelInfo = await readResponse(
            await trackedFetch(
              `/api/projects/${encodeURIComponent(projectId)}/modeler/external?${query}`,
              { signal: controller.signal },
            ),
          );
          for (const table of affected)
            if (table.sha !== info.sha256 || table.path !== info.path)
              findings.push({
                table: table.id,
                message: '同期元に変更があります。テーブルを開いて確認してください。',
              });
        } catch (err) {
          for (const table of affected)
            findings.push({ table: table.id, message: errorMessage(err) });
        }
      }
      if (!controller.signal.aborted) setReport({ key, findings });
      checking = false;
    }
    void check();
    const timer = window.setInterval(() => void check(), 30_000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [projectId, key, enabled]);
  if (!tracked.length) return null;
  return (
    <details>
      <summary>設計全体の同期元を監視</summary>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => {
            setEnabled(event.target.checked);
            setReport(undefined);
          }}
        />{' '}
        同期済みテーブルの変更を30秒ごとに確認（保存しない）
      </label>
      {enabled &&
        (new Set(tracked.map((table) => table.reference)).size > 25 ? (
          <p role="alert">監視できる参照ファイルは25件までです。</p>
        ) : report?.key !== key ? (
          <p role="status">同期元を確認しています…</p>
        ) : report.findings.length === 0 ? (
          <p role="status">同期元に変更はありません。</p>
        ) : (
          <ul aria-label="変更のある同期元">
            {report.findings.map(({ table, message }, index) => (
              <li key={index}>
                <button
                  type="button"
                  disabled={
                    busy || document.tables.filter((item) => item.id === table).length !== 1
                  }
                  onClick={() => select(table)}
                >
                  {table}
                </button>{' '}
                {message}
              </li>
            ))}
          </ul>
        ))}
    </details>
  );
}
