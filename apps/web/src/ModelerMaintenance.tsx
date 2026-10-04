import { useEffect, useState } from 'react';
import {
  copyMaintenanceLog,
  deleteMaintenanceLog,
  maintenanceOverview,
  maintenanceLogsOf,
  maintenanceLogSchema,
  type ModelerSearchMatch,
  newMaintenanceLog,
  sortMaintenanceLogs,
  updateMaintenanceLog,
  systemContentOf,
  type ModelDocument,
  type MaintenanceAction,
  type MaintenanceLog,
} from '@xtea/model';

/** Native history starts with a snapshot overview, then remains freely editable. */
export function ModelerMaintenance({
  document,
  maintenanceActions,
  busy,
  onChange,
  searchTarget,
}: {
  document: ModelDocument;
  maintenanceActions: readonly MaintenanceAction[];
  busy: boolean;
  onChange: (document: ModelDocument) => void;
  searchTarget?: ModelerSearchMatch;
}) {
  const [selectedId, setSelectedId] = useState<string>();
  const [error, setError] = useState('');
  let logs: MaintenanceLog[] = [];
  let invalid = '';
  try {
    logs = maintenanceLogsOf(document);
    if (
      logs.length > 2000 ||
      logs.some((log) => !maintenanceLogSchema.safeParse(log).success) ||
      new Set(logs.map((log) => log.id)).size !== logs.length
    )
      throw new Error('Invalid maintenance history');
  } catch {
    invalid = '元の保守履歴を読み取れません。履歴を保護するため編集を停止しました。';
  }
  useEffect(() => {
    const owner = searchTarget?.owner;
    if (
      !busy &&
      owner?.kind === 'maintenance' &&
      !invalid &&
      logs.some((log) => log.id === owner.id)
    )
      setSelectedId(owner.id);
  }, [searchTarget, busy, invalid]);
  const selected = logs.find((log) => log.id === selectedId);
  const locked = busy || !!invalid;
  function commit(next: MaintenanceLog[]) {
    if (locked) return;
    onChange({ ...document, maintenanceLogs: next });
    setError('');
  }
  function edit(next: MaintenanceLog) {
    try {
      commit(updateMaintenanceLog(logs, next));
    } catch {
      setError('保守履歴の更新に失敗しました。内容は保持されています。');
    }
  }
  return (
    <section className="system-editor" aria-label="保守履歴">
      <div className="section-heading">
        <h3>保守履歴</h3>
        <button
          className="button secondary small"
          disabled={locked || logs.length >= 2000}
          onClick={() => {
            try {
              const log = newMaintenanceLog(
                logs,
                document.kind === 'runtime'
                  ? (document.attributes.Version ?? systemContentOf(document).version)
                  : systemContentOf(document).version,
                crypto.randomUUID(),
                maintenanceOverview(maintenanceActions),
              );
              commit(sortMaintenanceLogs([...logs, log]));
              setSelectedId(log.id);
            } catch {
              setError('保守履歴を追加できません。既存の履歴は保持されています。');
            }
          }}
        >
          履歴を追加
        </button>
      </div>
      <p className="muted">
        保存以降の追加・変更・削除操作を対象別に初期入力します。詳細や補足は自由に追記できます。履歴のみの変更は概要に含めません。
      </p>
      {(invalid || error) && <p role="alert">{invalid || error}</p>}
      <table aria-label="保守履歴一覧" className="system-terms">
        <thead>
          <tr>
            <th>一覧順（SortKey）</th>
            <th>見出し（Headder）</th>
            <th>説明</th>
          </tr>
        </thead>
        <tbody>
          {logs.map((log) => (
            <tr
              key={log.id}
              className={selectedId === log.id ? 'selected' : ''}
              onClick={() => setSelectedId(log.id)}
            >
              <td>{log.sortKey}</td>
              <td>{log.headder}</td>
              <td>{log.description.split('\n')[0]}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {selected && (
        <div className="system-term-editor">
          <label>
            保守履歴の一覧順
            <input
              aria-label="保守履歴の一覧順"
              data-modeler-search-key={
                JSON.stringify({ kind: 'maintenance', id: selected.id }) + ':sortKey'
              }
              maxLength={2_000_000}
              disabled={locked}
              value={selected.sortKey}
              onChange={(e) => edit({ ...selected, sortKey: e.target.value })}
            />
          </label>
          <label>
            保守履歴の見出し
            <input
              aria-label="保守履歴の見出し"
              data-modeler-search-key={
                JSON.stringify({ kind: 'maintenance', id: selected.id }) + ':headder'
              }
              maxLength={2_000_000}
              disabled={locked}
              value={selected.headder}
              onChange={(e) => edit({ ...selected, headder: e.target.value })}
            />
          </label>
          <label>
            保守履歴の説明
            <textarea
              aria-label="保守履歴の説明"
              data-modeler-search-key={
                JSON.stringify({ kind: 'maintenance', id: selected.id }) + ':description'
              }
              maxLength={2_000_000}
              rows={5}
              disabled={locked}
              value={selected.description}
              onChange={(e) => edit({ ...selected, description: e.target.value })}
            />
          </label>
          <button
            className="button secondary small"
            disabled={locked || logs.length >= 2000}
            onClick={() => {
              try {
                const copy = copyMaintenanceLog(logs, selected.id, crypto.randomUUID());
                commit(sortMaintenanceLogs([...logs, copy]));
                setSelectedId(copy.id);
              } catch {
                setError('複写できません。既存の履歴は保持されています。');
              }
            }}
          >
            履歴を複写
          </button>
          <button
            className="text-button danger"
            disabled={locked}
            onClick={() => {
              try {
                commit(deleteMaintenanceLog(logs, selected.id));
                setSelectedId(undefined);
              } catch {
                setError('削除できません。既存の履歴は保持されています。');
              }
            }}
          >
            履歴を削除
          </button>
        </div>
      )}
    </section>
  );
}
