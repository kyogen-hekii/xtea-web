import {
  menuOptionIdentity,
  scanChildIdentity,
  scanButtonIdentity,
  type ModelButton,
  type ModelDocument,
  type ScreenField,
} from '@xtea/model';

export type EditorBookmarkNode = { owner: string; value: unknown; label: string };
/** Number is optional in canonical definitions. An unnumbered button can still be addressed
 * by its unique action, or by stable, source-retained metadata when actions repeat. Caption
 * and slot/order never form an identity: edits/reorder must not jump to a different button. */
export const bookmarkButtonIdentity = scanButtonIdentity;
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
      columns: ScreenField[];
      filters: ScreenField[];
      buttons: ModelButton[];
      fields?: ScreenField[];
      batchFields?: ScreenField[];
    },
    parent: string,
  ) => {
    for (const kind of ['columns', 'fields', 'filters', 'batchFields'] as const) {
      const entries = value[kind] ?? [];
      for (const row of entries) {
        const identity = scanChildIdentity(entries, row, (item) => item.source);
        if (identity) add(`${parent}/${kind}:${identity}`, row, '画面項目');
      }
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
    for (const [kind, items] of [
      ['tab', fn.tabs ?? []],
      ['phrase', fn.phrases ?? []],
    ] as const) {
      for (const row of items) {
        const identity = scanChildIdentity<{ id: string; sourceNodeId?: string }>(
          items,
          row,
          (item) => item.id,
        );
        if (identity) add(`${parent}/${kind}:${identity}`, row, kind === 'tab' ? 'タブ' : '句');
      }
    }
    if (fn.addRowList) {
      add(`${parent}/addRowList`, fn.addRowList, '行追加候補');
      screens(fn.addRowList, `${parent}/addRowList`);
    }
    for (const detail of unique(fn.details, (d) => d.id)) {
      const child = `${parent}/detail:${detail.id}`;
      add(child, detail, '明細');
      screens(detail, child);
      scripts(detail.scripts, child);
    }
  }
  // Malformed imported IDs can themselves contain address separators/prefixes.
  // Never let a generated address collision choose the first of two current nodes.
  return nodes.filter((node) => nodes.filter((other) => other.owner === node.owner).length === 1);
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
