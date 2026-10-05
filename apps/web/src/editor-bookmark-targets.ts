import { menuOptionIdentity, type ModelButton, type ModelDocument } from '@xtea/model';

export type EditorBookmarkNode = { owner: string; value: unknown; label: string };
/** Number is optional in canonical definitions. An unnumbered button can still be addressed
 * by its unique action, or by stable, source-retained metadata when actions repeat. Caption
 * and slot/order never form an identity: edits/reorder must not jump to a different button. */
export function bookmarkButtonIdentity(
  buttons: readonly ModelButton[],
  button: ModelButton,
): string | undefined {
  if (button.number && buttons.filter((b) => b.number === button.number).length === 1)
    return `number:${button.number}`;
  const metadata = (value: ModelButton) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(value.attributes ?? {})
          .filter(([key]) => !['Caption', 'Action', 'Number', 'Order', 'Position'].includes(key))
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
  // Never choose between metadata and action depending on the sibling set: deleting a
  // sibling would silently change the owner's address and clear a valid bookmark.
  if (metadata(button) !== '{}' && button.action) {
    const identity = `${metadata(button)}:${button.action}`;
    if (buttons.filter((b) => !b.number && `${metadata(b)}:${b.action}` === identity).length === 1)
      return `metadata-action:${identity}`;
    return undefined;
  }
  if (metadata(button) !== '{}') {
    if (buttons.filter((b) => !b.number && metadata(b) === metadata(button)).length === 1)
      return `metadata:${metadata(button)}`;
    return undefined;
  }
  if (button.action && buttons.filter((b) => !b.number && b.action === button.action).length === 1)
    return `action:${button.action}`;
  return undefined;
}
/** Only native addresses that survive reorder/rename may become bookmarks. Ambiguous addresses fail closed. */
export function editorBookmarkNodes(doc: ModelDocument): EditorBookmarkNode[] {
  const nodes: EditorBookmarkNode[] = [];
  const add = (owner: string, value: unknown, label: string) => nodes.push({ owner, value, label });
  const unique = <T>(items: readonly T[], key: (item: T) => string) =>
    items.filter(
      (item) =>
        !!key(item) && items.filter((candidate) => key(candidate) === key(item)).length === 1,
    );
  const scripts = (items: typeof doc.scripts, parent: string) =>
    unique(items, (s) => s.id).forEach((s) => add(`${parent}/script:${s.id}`, s, 'ルール'));
  const screens = (
    value: {
      columns: { source: string }[];
      filters: { source: string }[];
      buttons: ModelButton[];
      fields?: { source: string }[];
    },
    parent: string,
  ) => {
    for (const kind of ['columns', 'fields', 'filters'] as const) {
      const entries = kind === 'fields' ? (value.fields ?? []) : value[kind];
      for (const row of unique(entries, (item) => item.source))
        add(`${parent}/${kind}:${row.source}`, row, '画面項目');
    }
    for (const button of value.buttons) {
      const identity = bookmarkButtonIdentity(value.buttons, button);
      if (identity) add(`${parent}/button:${identity}`, button, 'ボタン');
    }
  };
  add('system', { name: doc.name, attributes: doc.attributes, scripts: doc.scripts }, 'システム');
  scripts(doc.scripts, 'system');
  for (const group of unique(doc.groups, (g) => g.id))
    add(`group:${group.id}`, group, 'サブシステム');
  for (const menu of unique(doc.menus, (m) => m.id)) {
    const parent = `menu:${menu.id}`;
    add(parent, menu, 'メニュー');
    // Source/Web identity addresses duplicates and blanks; keep the old unique FunctionID
    // address as a compatibility alias after promoting a legacy option on edit. Never guess
    // a duplicate target.
    for (const option of menu.options ?? []) {
      const identity = menuOptionIdentity(option);
      if (identity && menu.options!.filter((o) => menuOptionIdentity(o) === identity).length === 1)
        add(`${parent}/option:${identity}`, option, 'メニュー項目');
      if (
        option.functionId &&
        menu.options!.filter((o) => o.functionId === option.functionId).length === 1
      )
        add(`${parent}/option:${option.functionId}`, option, 'メニュー項目');
    }
  }
  for (const table of unique(doc.tables, (t) => t.id)) {
    const parent = `table:${table.id}`;
    add(parent, table, 'テーブル');
    for (const field of unique(table.fields, (f) => f.id))
      add(`${parent}/field:${field.id}`, field, '項目');
    const keyId = (k: (typeof table.keys)[number]) => k.id ?? `${k.type}:${k.fields.join(';')}`;
    for (const key of unique(table.keys, keyId)) add(`${parent}/key:${keyId(key)}`, key, 'キー');
    for (const ref of unique(table.references, (r) => r.id))
      add(`${parent}/join:${ref.id}`, ref, '結合');
    scripts(table.scripts, parent);
  }
  for (const fn of unique(doc.functions, (f) => f.id)) {
    const parent = `function:${fn.id}`;
    add(parent, fn, '機能');
    screens(fn, parent);
    scripts(fn.scripts, parent);
    for (const detail of unique(fn.details, (d) => d.id)) {
      const child = `${parent}/detail:${detail.id}`;
      add(child, detail, '明細');
      screens(detail, child);
      scripts(detail.scripts, child);
    }
  }
  return nodes;
}
export function resolveEditorBookmarkNode(
  doc: ModelDocument,
  owner: string,
): EditorBookmarkNode | undefined {
  const node = editorBookmarkNodes(doc).find((node) => node.owner === owner);
  if (node) return node;
  // Migrate pre-identity unique FunctionID bookmarks without adding duplicate new targets.
  const match = /^menu:([^/]+)\/option:([^/]+)$/.exec(owner);
  if (!match || match[2]!.startsWith('source:') || match[2]!.startsWith('web:')) return undefined;
  const menus = doc.menus.filter((menu) => menu.id === match[1]);
  if (menus.length !== 1) return undefined;
  const options = menus[0]!.options?.filter((option) => option.functionId === match[2]);
  return options?.length === 1 ? { owner, value: options[0], label: 'メニュー項目' } : undefined;
}
