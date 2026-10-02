import { menuEntries } from './menu';
import { promptCall } from './prompt';
import { headerCallTarget, headerRowMode } from './header-controls';
import type { ModelDocument, ModelButton, ScreenField } from './application';

export type DiagnosticLocation =
  | { kind: 'menu'; id: string }
  | { kind: 'function'; id: string }
  | { kind: 'table'; id: string };
export type DefinitionDiagnostic = {
  kind: 'missing' | 'malformed' | 'advisory' | 'limited';
  location: DiagnosticLocation;
  /** Human-readable path inside the owner, stable across array reorder where IDs exist. */
  path: string;
  message: string;
};

/** Read-only, declared-reference scan. No sourceTree or script evaluation. */
export function definitionDiagnostics(document: ModelDocument): DefinitionDiagnostic[] {
  const results: DefinitionDiagnostic[] = [];
  const known = new Set(document.functions.map((fn) => fn.id));
  const referenced = new Set<string>();
  const add = (
    kind: DefinitionDiagnostic['kind'],
    location: DiagnosticLocation,
    path: string,
    message: string,
  ) => results.push({ kind, location, path, message });
  const reference = (target: string, location: DiagnosticLocation, path: string) => {
    if (!target) return;
    if (known.has(target)) referenced.add(target);
    else add('missing', location, path, `呼び出し先の機能がありません: ${target}`);
  };
  const buttons = (items: ModelButton[], location: DiagnosticLocation, path: string) => {
    items.forEach((button, index) => {
      const action = button.action;
      if (!action.includes('CALL(')) return;
      const at = `${path}.buttons[${index + 1}]`;
      // The Web runner accepts the exact CALL(ID) form. The native driver also accepts
      // CALL(ID,parameters); headerCallTarget shares its first-ID interpretation.
      const match = /^CALL\(([^()]*)\)$/.exec(action);
      if (!match || !match[1] || !match[1].split(',')[0]) {
        add('malformed', location, at, `CALL の形式を確認してください: ${action}`);
        return;
      }
      const target = headerCallTarget(match[1], {}, false).functionId;
      if (!target || /[;\s]/.test(target)) {
        add('malformed', location, at, `CALL の呼び出し先を確認してください: ${action}`);
        return;
      }
      reference(target, location, at);
      if (match[1].includes(','))
        add('limited', location, at, `CALL の追加パラメータ・実行可否は未検査です: ${action}`);
    });
  };
  const fields = (items: ScreenField[], location: DiagnosticLocation, path: string) => {
    items.forEach((field, index) => {
      if (!field.options.includes('PROMPT_CALL')) return;
      const at = `${path}[${index + 1}] (${field.source})`;
      try {
        const call = promptCall(field.options);
        if (call) reference(call.functionId, location, at);
      } catch {
        add('malformed', location, at, `PROMPT_CALL の形式を確認してください: ${field.options}`);
      }
    });
  };
  for (const menu of document.menus) {
    const location = { kind: 'menu', id: menu.id } as const;
    menuEntries(menu).forEach((entry, index) =>
      reference(entry.functionId, location, `options[${index + 1}]`),
    );
  }
  for (const fn of document.functions) {
    const location = { kind: 'function', id: fn.id } as const;
    for (const key of ['DetailFunction', 'HeaderFunction', 'FunctionAfterInsert'] as const)
      reference(fn.attributes[key] ?? '', location, key);
    // Preserved structured source attributes not projected into the editor remain visible.
    for (const key of ['BatchRecordFunction'] as const)
      if (fn.attributes[key])
        add('limited', location, key, `保持された参照は未検査です: ${key} = ${fn.attributes[key]}`);
    buttons(fn.buttons, location, 'function');
    for (const [key, items] of Object.entries({
      columns: fn.columns,
      fields: fn.fields,
      filters: fn.filters,
    }))
      fields(items, location, key);
    for (const detail of fn.details) {
      const at = `details[${detail.id}]`;
      const target = detail.attributes.DetailFunction ?? '';
      if (headerRowMode(detail) === 'call')
        reference(headerCallTarget(target, {}, false).functionId, location, `${at}.DetailFunction`);
      buttons(detail.buttons, location, at);
      fields(detail.columns, location, `${at}.columns`);
      fields(detail.filters, location, `${at}.filters`);
    }
  }
  for (const table of document.tables)
    if (table.scripts.length)
      add(
        'limited',
        { kind: 'table', id: table.id },
        'scripts',
        `テーブルのスクリプト ${table.scripts.length} 件の呼び出しは未解析です。`,
      );
  // Direct references, not graph reachability: a cycle or self-call counts as referenced,
  // but never makes unrelated functions reachable from a menu.
  for (const fn of document.functions)
    if (!referenced.has(fn.id))
      add(
        'advisory',
        { kind: 'function', id: fn.id },
        'function',
        `宣言された参照が見つかりません: ${fn.id}（参考情報。削除可能という意味ではありません）`,
      );
  add(
    'limited',
    { kind: 'table', id: document.tables[0]?.id ?? '' },
    'scope',
    '検査範囲: 宣言済みのメニュー・機能属性・ボタン CALL・明細タブ・PROMPT_CALL のみ。スクリプト内の動的呼び出し、保持された原本 sourceTree、未投影の属性、到達可能性と実行結果は未解析です。',
  );
  return results;
}
