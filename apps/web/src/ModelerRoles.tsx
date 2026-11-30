import { useEffect, useState } from 'react';
import { ModelerGridExport } from './ModelerGridExport';
import {
  changeRoleTask,
  classificationEntries,
  deleteRoleTask,
  decodeLegacyEol,
  moveRoleTask,
  nativeDefinitionsOf,
  roleTaskEntries,
  type ModelDocument,
  type RoleTaskKind,
  type RoleTaskValues,
  type NativeDefinition,
} from '@xtea/model';
import { Modal } from './components';
import { ModelerProtocol, type ProtocolClipboard } from './ModelerProtocol';

export function ModelerRoles({
  document,
  projectId,
  onChange,
  onClose,
  busy,
  initialSelection,
  initialActionId,
  onNavigateFunction,
}: {
  document: ModelDocument;
  projectId: string;
  onChange: (next: ModelDocument) => void;
  onClose: () => void;
  busy: boolean;
  initialSelection?: { kind: RoleTaskKind; id: string };
  initialActionId?: string;
  onNavigateFunction: (index: number, ioId?: string) => void;
}) {
  const [roleId, setRoleId] = useState<string>();
  const [selected, setSelected] = useState<{ kind: RoleTaskKind; id?: string }>();
  const [draft, setDraft] = useState<RoleTaskValues>();
  const [error, setError] = useState('');
  const [protocolClipboard, setProtocolClipboard] = useState<ProtocolClipboard>();
  const roles = roleTaskEntries(document, 'Role');
  const tasks = roleId ? roleTaskEntries(document, 'Task', roleId) : [];
  const all = nativeDefinitionsOf(document).entries;
  const owner = (
    entry: NativeDefinition,
  ): entry is Extract<NativeDefinition, { kind: RoleTaskKind }> =>
    entry.kind === 'Role' || entry.kind === 'Task';
  const role = roles.find((entry) => entry.id === roleId);
  const orphanTasks = all.filter(
    (entry): entry is Extract<NativeDefinition, { kind: 'Task' }> =>
      entry.kind === 'Task' &&
      (!entry.attributes.RoleID ||
        roles.filter((item) => item.attributes.ID === entry.attributes.RoleID).length !== 1),
  );
  function choose(kind: RoleTaskKind, id?: string) {
    const entry = all.find(
      (item): item is Extract<NativeDefinition, { kind: RoleTaskKind }> =>
        owner(item) && item.id === id && item.kind === kind,
    );
    const ids = new Set(
      all
        .filter(owner)
        .filter((item) => item.kind === kind)
        .map((item) => item.attributes.ID),
    );
    let n = 1;
    while (ids.has(String(n))) n++;
    setSelected({ kind, id });
    setDraft({
      ID: entry?.attributes.ID ?? String(n),
      Name: entry?.attributes.Name ?? '',
      SortKey: entry?.attributes.SortKey ?? '',
      Descriptions: decodeLegacyEol(entry?.attributes.Descriptions ?? ''),
      ...(kind === 'Role'
        ? {
            DepartmentID:
              entry?.kind === 'Role'
                ? entry.attributes.DepartmentID
                : (classificationEntries(document, 'Department')[0]?.attributes.ID ?? ''),
          }
        : {
            Event: entry?.kind === 'Task' ? entry.attributes.Event : '',
            TaskTypeID:
              entry?.kind === 'Task'
                ? entry.attributes.TaskTypeID
                : (classificationEntries(document, 'TaskType')[0]?.attributes.ID ?? ''),
          }),
    });
    setError('');
  }
  // Navigation opens a fresh inspector. Resolve the task's parent by its native
  // reference; an orphan/ambiguous parent is still available below for editing.
  useEffect(() => {
    if (!initialSelection) return;
    const target = all.find(
      (item) => item.id === initialSelection.id && item.kind === initialSelection.kind,
    );
    if (!target) return;
    if (target.kind === 'Task') {
      const parents = roles.filter((item) => item.attributes.ID === target.attributes.RoleID);
      if (parents.length === 1) setRoleId(parents[0]!.id);
    } else setRoleId(target.id);
    choose(initialSelection.kind, target.id);
    // This effect initializes the newly mounted modal, not a live selection sync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  function run(operation: () => ModelDocument) {
    if (busy) return;
    try {
      onChange(operation());
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }
  function move(kind: RoleTaskKind, id: string, delta: -1 | 1, parentId?: string) {
    run(() => {
      const next = moveRoleTask(document, kind, id, delta, parentId);
      // Moving any sibling renumbers the entire list. Update the selected draft too,
      // even when a different sibling was moved, so Confirm cannot undo the order.
      if (selected?.kind === kind && selected.id) {
        const sortKey = next.nativeDefinitions?.entries.find(
          (entry) => entry.id === selected.id,
        )?.attributes;
        if (sortKey && 'SortKey' in sortKey)
          setDraft((previous) =>
            previous ? { ...previous, SortKey: sortKey.SortKey ?? '' } : previous,
          );
      }
      return next;
    });
  }
  const classification = selected?.kind === 'Role' ? 'Department' : 'TaskType';
  const association = selected?.kind === 'Role' ? 'DepartmentID' : 'TaskTypeID';
  const choices = classificationEntries(document, classification);
  const currentAssociation = draft?.[association] ?? '';
  return (
    <Modal title="職種別担当業務" onClose={onClose}>
      <div className="system-editor" aria-label="職種別担当業務">
        <p className="muted">
          職種には部門、担当業務には開始イベントと業務タイプを関連付けます。イベント内の &lt;EOL&gt;
          は改行指定としてそのまま保存します。
        </p>
        <button className="button secondary" disabled={busy} onClick={() => choose('Role')}>
          職種を追加
        </button>
        <ul aria-label="職種一覧">
          {roles.map((item, index) => (
            <li key={item.id}>
              <button
                className="button secondary small"
                onClick={() => {
                  setRoleId(item.id);
                  choose('Role', item.id);
                }}
              >
                {item.attributes.Name || item.attributes.ID || '名称なし'} (
                {item.attributes.ID || 'IDなし'})
              </button>{' '}
              <button
                aria-label={`${item.attributes.ID} 職種を上へ`}
                disabled={busy || index === 0}
                onClick={() => move('Role', item.id, -1)}
              >
                ↑
              </button>
              <button
                aria-label={`${item.attributes.ID} 職種を下へ`}
                disabled={busy || index === roles.length - 1}
                onClick={() => move('Role', item.id, 1)}
              >
                ↓
              </button>{' '}
              <button
                className="text-button danger"
                disabled={busy}
                onClick={() =>
                  run(() => {
                    const next = deleteRoleTask(document, 'Role', item.id);
                    if (roleId === item.id) {
                      setRoleId(undefined);
                      setSelected(undefined);
                      setDraft(undefined);
                    }
                    return next;
                  })
                }
              >
                職種を削除
              </button>
            </li>
          ))}
        </ul>
        {role && (
          <section aria-label="担当業務一覧">
            <h3>{role.attributes.Name || role.attributes.ID} の担当業務</h3>
            <button className="button secondary" disabled={busy} onClick={() => choose('Task')}>
              担当業務を追加
            </button>
            <ModelerGridExport
              projectId={projectId}
              document={document}
              kind="tasks"
              roleId={role.attributes.ID ?? ''}
              label="この職種の担当業務一覧"
            >
              <ul aria-label="担当業務一覧">
                {tasks.map((item, index) => (
                  <li key={item.id}>
                    <button
                      className="button secondary small"
                      onClick={() => choose('Task', item.id)}
                    >
                      {item.attributes.Name || item.attributes.ID || '名称なし'} (
                      {item.attributes.ID || 'IDなし'})
                    </button>{' '}
                    <button
                      aria-label={`${item.attributes.ID} 業務を上へ`}
                      disabled={busy || index === 0}
                      onClick={() => move('Task', item.id, -1, role.id)}
                    >
                      ↑
                    </button>
                    <button
                      aria-label={`${item.attributes.ID} 業務を下へ`}
                      disabled={busy || index === tasks.length - 1}
                      onClick={() => move('Task', item.id, 1, role.id)}
                    >
                      ↓
                    </button>{' '}
                    <button
                      className="text-button danger"
                      disabled={busy}
                      onClick={() =>
                        run(() => {
                          const next = deleteRoleTask(document, 'Task', item.id);
                          if (selected?.id === item.id) {
                            setSelected(undefined);
                            setDraft(undefined);
                          }
                          return next;
                        })
                      }
                    >
                      担当業務を削除
                    </button>
                  </li>
                ))}
              </ul>
            </ModelerGridExport>
          </section>
        )}
        {orphanTasks.length > 0 && (
          <section aria-label="職種参照が不明・曖昧な担当業務">
            <p role="status">参照先の職種が不明または曖昧な担当業務。元定義を保持しています。</p>
            <ul aria-label="職種参照が不明・曖昧な担当業務一覧">
              {orphanTasks.map((item) => (
                <li key={item.id}>
                  <button
                    className="button secondary small"
                    onClick={() => {
                      setRoleId(undefined);
                      choose('Task', item.id);
                    }}
                  >
                    {item.attributes.Name || item.attributes.ID || '名称なし'} (
                    {item.attributes.ID || 'IDなし'}) — 職種 {item.attributes.RoleID || 'IDなし'}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        {selected?.kind === 'Task' && orphanTasks.some((task) => task.id === selected.id) && (
          <p role="status">
            所属職種が解決できないため担当業務の属性編集はできません。プロトコルはこの担当業務だけ編集できます。
          </p>
        )}
        {draft && selected && !orphanTasks.some((task) => task.id === selected.id) && (
          <section
            aria-label="職種・担当業務の編集"
            key={`${selected.kind}:${selected.id ?? 'new'}`}
          >
            <h3>{selected.kind === 'Role' ? '職種' : '担当業務'}の編集</h3>
            {(['Name', 'ID', 'SortKey'] as const).map((key) => (
              <label key={key}>
                {key}
                <input
                  aria-label={`職種業務${key}`}
                  disabled={busy}
                  value={draft[key]}
                  onChange={(event) => setDraft({ ...draft, [key]: event.target.value })}
                />
              </label>
            ))}
            {selected.kind === 'Task' && (
              <label>
                イベント（開始条件）
                <textarea
                  aria-label="業務イベント"
                  disabled={busy}
                  value={draft.Event ?? ''}
                  onChange={(event) => setDraft({ ...draft, Event: event.target.value })}
                />
              </label>
            )}
            <label>
              {selected.kind === 'Role' ? '部門' : '業務タイプ'}
              <select
                aria-label="職種業務の関連先"
                disabled={busy}
                value={currentAssociation}
                onChange={(event) => setDraft({ ...draft, [association]: event.target.value })}
              >
                <option value="">指定なし</option>
                {currentAssociation &&
                  !choices.some((entry) => entry.attributes.ID === currentAssociation) && (
                    <option value={currentAssociation}>不明: {currentAssociation}</option>
                  )}
                {choices.map((entry) => (
                  <option key={entry.id} value={entry.attributes.ID}>
                    {entry.attributes.Name || entry.attributes.ID} ({entry.attributes.ID})
                  </option>
                ))}
              </select>
            </label>
            <label>
              説明
              <textarea
                aria-label="職種業務の説明"
                disabled={busy}
                value={draft.Descriptions}
                onChange={(event) => setDraft({ ...draft, Descriptions: event.target.value })}
              />
            </label>
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                run(() => {
                  const next = changeRoleTask(document, selected.kind, draft, roleId, selected.id);
                  const id =
                    selected.id ??
                    next.nativeDefinitions!.entries.find(
                      (entry) =>
                        entry.kind === selected.kind && !all.some((old) => old.id === entry.id),
                    )!.id;
                  setSelected({ kind: selected.kind, id });
                  if (selected.kind === 'Role') setRoleId(id);
                  return next;
                })
              }
            >
              職種業務を確定
            </button>{' '}
            <button
              className="button secondary"
              disabled={busy}
              onClick={() => {
                setSelected(undefined);
                setDraft(undefined);
                setError('');
              }}
            >
              取消
            </button>
          </section>
        )}
        {selected?.kind === 'Task' &&
          selected.id &&
          (tasks.some((task) => task.id === selected.id) ||
            orphanTasks.some((task) => task.id === selected.id)) && (
            <ModelerProtocol
              document={document}
              projectId={projectId}
              taskId={selected.id}
              busy={busy}
              onChange={onChange}
              clipboard={protocolClipboard}
              onClipboard={setProtocolClipboard}
              initialActionId={initialActionId}
              onNavigateFunction={onNavigateFunction}
            />
          )}
        {error && <p role="alert">{error}</p>}
      </div>
    </Modal>
  );
}
