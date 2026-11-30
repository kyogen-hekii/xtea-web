import { useState } from 'react';
import {
  assignToSubsystem,
  deleteSubsystem,
  orderedSubsystems,
  saveSubsystem,
  subsystemDiagramDescription,
  editSubsystemDiagramDescription,
  subsystemError,
  subsystemFunctionHierarchy,
  subsystemMetrics,
  subsystemDBTrace,
  type ModelDocument,
  type Subsystem,
  type FunctionBranch,
} from '@xtea/model';

function Branch({ node, groups }: { node: FunctionBranch; groups: ModelDocument['groups'] }) {
  return (
    <li>
      {node.name || node.id || 'IDなし'} ({node.id || 'IDなし'}) ·{' '}
      {node.status
        ? node.status === 'ambiguous'
          ? '参照先が曖昧'
          : '参照先が不明'
        : (groups.find((group) => group.id === node.group)?.name ?? node.group) || '未割当'}
      {node.event && ` · ${node.event}`}
      {node.recursive && ' · 再帰'}
      {node.truncated && ' · 展開上限（続きは元の機能定義を参照）'}
      {node.children.length > 0 && (
        <ul>
          {node.children.map((child, index) => (
            <Branch key={`${child.id}:${index}`} node={child} groups={groups} />
          ))}
        </ul>
      )}
    </li>
  );
}
function DBTrace({
  document,
  id,
  onTable,
  onIO,
}: {
  document: ModelDocument;
  id: string;
  onTable: (id: string) => void;
  onIO: (index: number, io: string) => void;
}) {
  const [tab, setTab] = useState<'owned' | 'foreign'>('owned');
  let trace: ReturnType<typeof subsystemDBTrace>;
  try {
    trace = subsystemDBTrace(document, id);
  } catch (cause) {
    return <p role="alert">{String(cause)}</p>;
  }
  const tabs = { owned: '内部テーブル', foreign: '外部テーブル' } as const;
  return (
    <section aria-label="DB構成">
      <h5>DB構成</h5>
      <div className="modeler-tools">
        {(Object.keys(tabs) as (keyof typeof tabs)[]).map((key) => (
          <button
            className="button secondary small"
            key={key}
            aria-pressed={tab === key}
            onClick={() => setTab(key)}
          >
            {tabs[key]}
          </button>
        ))}
      </div>
      {trace.diagnostics.map((message, i) => (
        <p key={i} role="alert">
          {message}
        </p>
      ))}
      <div style={{ overflowX: 'auto' }}>
        <table aria-label={tabs[tab]}>
          <thead>
            <tr>
              <th>テーブル</th>
              <th>所属</th>
              <th>選択サブシステムの CRUD</th>
              {tab === 'owned' && <th>他サブシステムからの CRUD</th>}
              <th>利用機能 / IO</th>
            </tr>
          </thead>
          <tbody>
            {trace[tab].map((row) => (
              <tr key={row.index}>
                <td>
                  {row.valid ? (
                    <button
                      className="button secondary small"
                      onClick={() => onTable(row.table.id)}
                    >
                      {row.table.name} ({row.table.id})
                    </button>
                  ) : (
                    <span role="alert">{row.table.id || 'IDなし'} · 不明・重複</span>
                  )}
                </td>
                <td>
                  {document.groups.find((group) => group.id === row.group)?.name ??
                    (row.group || '未割当')}
                </td>
                <td>{row.local || '—'}</td>
                {tab === 'owned' && <td>{row.incoming || '—'}</td>}
                <td>
                  {row.uses.map(({ io, owners, operations }) => {
                    const index = owners.length === 1 ? owners[0] : undefined;
                    const flagsValid = (['OpC', 'OpR', 'OpU', 'OpD'] as const).every(
                      (key) => !io.attributes[key] || io.attributes[key] === '+',
                    );
                    return (
                      <div key={io.id}>
                        {row.valid && index !== undefined ? (
                          <button
                            className="button secondary small"
                            onClick={() => onIO(index, io.id)}
                          >
                            {document.functions[index]!.name} / IO {io.attributes.ID}
                          </button>
                        ) : (
                          <span role="alert">IO {io.attributes.ID} · 参照が不明・重複</span>
                        )}
                        {flagsValid ? (
                          ` · ${operations || '—'}`
                        ) : (
                          <span role="alert"> · 未対応のCRUDフラグ</span>
                        )}
                      </div>
                    );
                  })}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!trace[tab].length && <p>テーブルはありません。</p>}
    </section>
  );
}

export function ModelerSubsystems({
  document,
  onChange,
  busy,
  onTable,
  onIO,
}: {
  document: ModelDocument;
  onChange: (document: ModelDocument) => void;
  busy: boolean;
  onTable: (id: string) => void;
  onIO: (index: number, io: string) => void;
}) {
  const [selected, setSelected] = useState<string>();
  const [draft, setDraft] = useState<Subsystem>();
  const [diagramDescription, setDiagramDescription] = useState('');
  const [error, setError] = useState('');
  const [tab, setTab] = useState<'list' | 'hierarchy'>('list');
  const active = document.groups.find((item) => item.id === selected);
  function apply(action: () => ModelDocument) {
    try {
      onChange(action());
      setError('');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
      return false;
    }
  }
  return (
    <section className="modeler-subsystems" aria-label="アプリケーション構成">
      <h3>アプリケーション（サブシステム）</h3>
      <div className="modeler-tools">
        <button className="button secondary small" onClick={() => setTab('list')}>
          サブシステム一覧
        </button>
        <button className="button secondary small" onClick={() => setTab('hierarchy')}>
          機能階層ビュー
        </button>
        <button
          className="button secondary small"
          disabled={busy}
          onClick={() => {
            setDraft({ id: '', name: '', description: '', sortKey: '' });
            setDiagramDescription('');
            setSelected(undefined);
            setError('');
          }}
        >
          サブシステムを追加
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {tab === 'hierarchy' ? (
        <div aria-label="機能階層ビュー">
          <ul>
            {subsystemFunctionHierarchy(document).map((node, index) => (
              <Branch key={`${node.id}:${index}`} node={node} groups={document.groups} />
            ))}
          </ul>
          {!document.functions.length && <p>機能はありません。</p>}
        </div>
      ) : (
        <>
          <div style={{ overflowX: 'auto' }}>
            <table aria-label="サブシステム一覧">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>一覧順</th>
                  <th>名称</th>
                  <th>表</th>
                  <th>機</th>
                  <th>外C</th>
                  <th>外R</th>
                  <th>外U</th>
                  <th>外D</th>
                  <th>外機</th>
                  <th>説明</th>
                </tr>
              </thead>
              <tbody>
                {orderedSubsystems(document).map((group) => {
                  const metric = subsystemMetrics(document, group.id);
                  return (
                    <tr key={group.id}>
                      <td>
                        <button
                          className="button secondary small"
                          onClick={() => {
                            setSelected(group.id);
                            setDraft({ ...group });
                            setDiagramDescription(subsystemDiagramDescription(group));
                            setError('');
                          }}
                        >
                          {group.id}
                        </button>
                      </td>
                      <td>{group.sortKey}</td>
                      <td>{group.name}</td>
                      <td>{metric.tables}</td>
                      <td>{metric.functions}</td>
                      <td>{metric.c}</td>
                      <td>{metric.r}</td>
                      <td>{metric.u}</td>
                      <td>{metric.d}</td>
                      <td>{metric.externalFunctions}</td>
                      <td>{group.description?.split('\n')[0]}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {draft && (
            <section aria-label="サブシステム編集">
              <h4>{selected ? 'サブシステムを編集' : '新しいサブシステム'}</h4>
              <div className="two-inputs">
                <label>
                  ID
                  <input
                    aria-label="サブシステムID"
                    value={draft.id}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, id: e.target.value })}
                  />
                </label>
                <label>
                  名称
                  <input
                    aria-label="サブシステム名"
                    value={draft.name}
                    disabled={busy}
                    onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                  />
                </label>
              </div>
              <label>
                一覧順
                <input
                  aria-label="サブシステム一覧順"
                  value={draft.sortKey ?? ''}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, sortKey: e.target.value })}
                />
              </label>
              <label>
                説明
                <textarea
                  aria-label="サブシステム説明"
                  value={draft.description ?? ''}
                  disabled={busy}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
              </label>
              {document.kind === 'design' && (
                <label>
                  データモデルの説明
                  <textarea
                    disabled={busy}
                    value={diagramDescription}
                    onChange={(e) => setDiagramDescription(e.target.value)}
                  />
                </label>
              )}
              <div className="modeler-tools">
                <button
                  className="button primary small"
                  disabled={busy}
                  onClick={() => {
                    const reason = subsystemError(document, draft, selected);
                    if (reason) {
                      setError(reason);
                      return;
                    }
                    if (
                      apply(() =>
                        saveSubsystem(
                          document,
                          document.kind === 'design' &&
                            diagramDescription !== subsystemDiagramDescription(draft)
                            ? editSubsystemDiagramDescription(draft, diagramDescription)
                            : draft,
                          selected,
                        ),
                      )
                    ) {
                      setSelected(draft.id);
                      setDraft(undefined);
                    }
                  }}
                >
                  サブシステムを確定
                </button>
                <button
                  className="button secondary small"
                  onClick={() => {
                    setDraft(undefined);
                    setError('');
                  }}
                >
                  取消
                </button>
                {active && (
                  <button
                    className="button secondary small"
                    disabled={busy}
                    onClick={() => {
                      if (apply(() => deleteSubsystem(document, active.id))) {
                        setSelected(undefined);
                        setDraft(undefined);
                      }
                    }}
                  >
                    サブシステムを削除
                  </button>
                )}
              </div>
            </section>
          )}
          {active && (
            <section aria-label="サブシステムの子要素">
              <h4>
                {active.name} ({active.id})
              </h4>
              {document.kind === 'design' && (
                <DBTrace
                  key={active.id}
                  document={document}
                  id={active.id}
                  onTable={onTable}
                  onIO={onIO}
                />
              )}
              <h5>機能構成</h5>
              <ul>
                {document.functions
                  .filter((fn) => fn.group === active.id)
                  .map((fn) => (
                    <li key={fn.id}>
                      {fn.name} ({fn.id})
                    </li>
                  ))}
              </ul>
            </section>
          )}
          <div className="two-inputs">
            <label>
              テーブルを割当・移動
              <select
                aria-label="割当テーブル"
                disabled={busy}
                defaultValue=""
                key={`table:${document.id}`}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) {
                    apply(() => assignToSubsystem(document, 'tables', id, selected ?? ''));
                    e.target.value = '';
                  }
                }}
              >
                <option value="">テーブルを選択</option>
                {document.tables.map((table) => (
                  <option key={table.id} value={table.id}>
                    {table.name || table.id} ({table.id})
                  </option>
                ))}
              </select>
            </label>
            <label>
              機能を割当・移動
              <select
                aria-label="割当機能"
                disabled={busy}
                defaultValue=""
                key={`function:${document.id}`}
                onChange={(e) => {
                  const id = e.target.value;
                  if (id) {
                    apply(() => assignToSubsystem(document, 'functions', id, selected ?? ''));
                    e.target.value = '';
                  }
                }}
              >
                <option value="">機能を選択</option>
                {document.functions.map((fn) => (
                  <option key={fn.id} value={fn.id}>
                    {fn.name || fn.id} ({fn.id})
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="muted">
            割当先: {active?.name ?? '未割当'}。一覧からサブシステムを選択して割り当てます。
          </p>
        </>
      )}
    </section>
  );
}
