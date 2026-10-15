import type { ModelDocument } from './application';
import { systemContentOf } from './system-content';
import { editorSystemOf } from './editor-system';
import { nativeDefinitionsOf } from './native-definitions';

/** Native undo manager records Add/Modify/Remove per target and deduplicates identical
 * target+action text, NOT final values (Modeler.java 29670–29727, 29810–29872).
 * This journal records ordinary editor transitions; document history restores its cursor
 * on Undo/Redo, while an ordinary reverse edit is still a Modify. History itself is excluded.
 */
export type MaintenanceAction = { target: string; label: string; action: '追加' | '変更' | '削除' };
type Target = { label: string; value: string };
function targets(doc: ModelDocument): Map<string, Target> {
  const result = new Map<string, Target>();
  const add = (kind: string, path: string | string[], name: string, value: unknown) => {
    const components = typeof path === 'string' ? [path] : path;
    result.set(JSON.stringify([kind, ...components]), {
      label: `${kind}「${name || components.join(' / ')}」`,
      value: JSON.stringify(value),
    });
  };
  const system = systemContentOf(doc);
  const { terms, ...systemFields } = system;
  add('システム', 'system', doc.name, {
    name: doc.name,
    ...systemFields,
    // Runtime System@Remarks/settings are distinct from Modeler's System@Descriptions.
    // Compare values only; the journal's public labels never contain credentials.
    ...(doc.kind === 'runtime' ? { attributes: doc.attributes } : {}),
  });
  if (doc.kind === 'runtime') {
    // SubDB/PrintFont live beside System in the original XML; editing a child
    // must yield its own history entry, not only a System-wide change.
    let children: ReturnType<typeof editorSystemOf> | undefined;
    try {
      children = editorSystemOf(doc);
    } catch {
      /* Invalid old source is diagnosed elsewhere. */
    }
    for (const child of children?.subDBs ?? [])
      add('サブDB', child.id, child.attributes.ID ?? child.id, child.attributes);
    for (const child of children?.printFonts ?? [])
      add('印刷フォント', child.id, child.attributes.FontName ?? child.id, child.attributes);
  }
  // Roles/tasks/actions, classifications, protocol and design I/O share the validated
  // native-definition projection. Source provenance is never read as a second draft.
  try {
    for (const entry of nativeDefinitionsOf(doc).entries) {
      const attrs = entry.attributes as Record<string, string | undefined>;
      add(entry.kind, entry.id, attrs.Name ?? attrs.Label ?? attrs.ID ?? entry.id, entry);
    }
  } catch {
    /* Invalid old provenance is diagnosed elsewhere, not a reason to lose edit history. */
  }
  for (const term of terms) add('用語', term.id, term.header, term);
  for (const domain of doc.domains?.entries ?? [])
    add('共有データタイプ', domain.id, domain.name, domain);
  for (const group of doc.groups) add('アプリケーション', group.id, group.name, group);
  for (const diagram of doc.diagrams) {
    const { nodes, ...own } = diagram;
    add('図', diagram.id, diagram.name, own);
    for (const node of nodes) add('図のテーブル', [diagram.id, node.table], node.table, node);
  }
  for (const table of doc.tables) {
    const { fields, keys, references, scripts, ...own } = table;
    add('テーブル', table.id, table.name, own);
    for (const [index, field] of fields.entries())
      // Web fields without a native order attribute still have an editable array position.
      add('項目', [table.id, field.id], `${table.name} / ${field.name}`, { field, index });
    for (const [index, key] of keys.entries())
      add(
        'キー',
        [table.id, key.id === undefined ? 'index' : 'id', key.id ?? String(index)],
        `${table.name} / ${key.type} ${key.id ?? index + 1}`,
        { key, index },
      );
    for (const ref of references)
      add('参照', [table.id, ref.id], `${table.name} / ${ref.target}`, ref);
    for (const script of scripts)
      add('テーブルのルール', [table.id, script.id], `${table.name} / ${script.name}`, script);
  }
  for (const relation of doc.relationships)
    add('関係', relation.id, `${relation.from} → ${relation.to}`, relation);
  for (const fn of doc.functions) {
    const { details, scripts, ...own } = fn;
    add('機能', fn.id, fn.name, own);
    for (const detail of details)
      add('明細', [fn.id, detail.id], `${fn.name} / ${detail.name}`, detail);
    for (const script of scripts)
      add('機能のルール', [fn.id, script.id], `${fn.name} / ${script.name}`, script);
  }
  for (const menu of doc.menus) add('メニュー', menu.id, menu.name, menu);
  for (const script of doc.scripts) add('システムのルール', script.id, script.name, script);
  return result;
}
/** One ordinary editor operation; a no-op yields no entries. A removed node uses its old label. */
export function maintenanceChanges(
  before: ModelDocument | undefined,
  after: ModelDocument,
): MaintenanceAction[] {
  const previous = before ? targets(before) : new Map<string, Target>();
  const current = targets(after);
  const changes: MaintenanceAction[] = [];
  for (const [key, target] of current) {
    const old = previous.get(key);
    if (!old || old.value !== target.value)
      changes.push({ target: key, label: target.label, action: old ? '変更' : '追加' });
  }
  for (const [key, target] of previous)
    if (!current.has(key)) changes.push({ target: key, label: target.label, action: '削除' });
  return changes;
}
/** Deduplicate only identical target+action entries, in operation order. */
export function appendMaintenanceChanges(
  journal: readonly MaintenanceAction[],
  before: ModelDocument | undefined,
  after: ModelDocument,
): MaintenanceAction[] {
  // Native summaries resolve a logged node's current name. Refresh every action for
  // surviving targets (including children after a parent rename); retain the last
  // available label for removed targets, without changing an already saved history.
  const previous = before ? targets(before) : new Map<string, Target>();
  const current = targets(after);
  const next = journal.map((entry) => ({
    ...entry,
    label: current.get(entry.target)?.label ?? previous.get(entry.target)?.label ?? entry.label,
  }));
  for (const change of maintenanceChanges(before, after)) {
    if (!next.some((entry) => entry.target === change.target && entry.action === change.action))
      next.push(change);
  }
  return next;
}
export function maintenanceOverview(journal: readonly MaintenanceAction[]): string {
  return journal.map(({ label, action }) => `${label}：${action}`).join('\n');
}

/** Native withUnderbarAndTime: local YYYYMMDD_HHMMSS, lexically sortable. */
export function maintenanceTimestamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
