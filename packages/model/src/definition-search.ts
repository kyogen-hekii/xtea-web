import type { ModelDocument, ModelScript } from './application';
import { functionFixedWhere } from './application';
import { caseInsensitiveSpans } from './modeler-search';

// Shared canonical address/replace API for definition scanners. Native Modeler
// definitions keep their own kinds; they are never relabelled as runtime Detail.
export {
  scanEntries as nativeDefinitionScanEntries,
  scanHits as definitionScanHits,
  editScanText as editDefinitionScanText,
  previewScanReplacement as previewDefinitionScanReplacement,
  applyScanReplacement as applyDefinitionScanReplacement,
} from './modeler-whole-scan';

/** Only controls reachable in the current Web editors are indexed. IDs are addresses, not text. */
export type DefinitionSearchOwner =
  | { kind: 'function'; id: string }
  | { kind: 'detail'; functionId: string; id: string }
  | { kind: 'menu'; id: string }
  | { kind: 'system'; id: string }
  | { kind: 'subsystem'; id: string }
  | {
      kind: 'script';
      parent: 'function' | 'detail' | 'table';
      parentId: string;
      functionId?: string;
      id: string;
    };
export type DefinitionSearchText = {
  owner: DefinitionSearchOwner;
  attribute: string;
  text: string;
  label: string;
  /** Position within its ID namespace. Reject old results after reorder. */
  order: string;
};
export type DefinitionSearchMatch = Omit<DefinitionSearchText, 'text'> & {
  documentId: string;
  start: number;
  end: number;
  matched: string;
  snippet: string;
  /** Full value guards against stale clicks even when the matched substring has not changed. */
  snapshot: string;
};
export const definitionSearchScope =
  '現在の実行定義の編集可能な本文: システム名・説明、サブシステム名・説明、メニュー名・ヘルプURL、機能名・固定検索条件・入力時の案内、明細名・並び順・固定検索条件、機能/明細のルール名・イベント・実行段階・スクリプト。';
export const definitionSearchLimits =
  '対象外: ID・選択欄・一覧項目/ボタン・メニューのオプション名/先読み設定、設定値・パスワード・ログイン/共通スクリプト、未投影の旧XML/未知属性、他の定義。名前の置換はシステム・サブシステム・機能・メニューのみ別操作で対応（説明などは未対応）。';

function unique<T extends { id: string }>(items: readonly T[]): T[] {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.id, (counts.get(item.id) ?? 0) + 1);
  return items.filter((item) => counts.get(item.id) === 1);
}

export function definitionSearchTexts(
  document: ModelDocument,
  area: 'editor' | 'tables' = 'editor',
): DefinitionSearchText[] {
  if (document.kind !== 'runtime') return [];
  const entries: DefinitionSearchText[] = [];
  const add = (
    owner: DefinitionSearchOwner,
    label: string,
    attribute: string,
    text: string,
    order: string,
  ) => entries.push({ owner, label, attribute, text, order });
  const scripts = (
    values: ModelScript[],
    parent: 'function' | 'detail' | 'table',
    parentId: string,
    label: string,
    order: string,
    functionId?: string,
  ) => {
    for (const script of unique(values)) {
      const owner: DefinitionSearchOwner = {
        kind: 'script',
        parent,
        parentId,
        ...(functionId ? { functionId } : {}),
        id: script.id,
      };
      const scriptOrder = `${order}/${values.indexOf(script)}`;
      for (const attribute of ['name', 'event', 'phase', 'text'] as const)
        add(
          owner,
          `${label} / ルール ${script.name || script.id} (${script.id})`,
          attribute,
          script[attribute],
          scriptOrder,
        );
    }
  };
  if (area === 'tables') {
    for (const table of unique(document.tables))
      scripts(
        table.scripts,
        'table',
        table.id,
        `テーブル ${table.name} (${table.id})`,
        `${document.tables.indexOf(table)}`,
      );
    return entries;
  }
  add({ kind: 'system', id: document.id }, 'システム', 'name', document.name, 'system');
  add(
    { kind: 'system', id: document.id },
    'システム',
    'Remarks',
    (document.attributes.Remarks ?? '').replaceAll('#EOL#', '\n'),
    'system',
  );
  for (const group of unique(document.groups)) {
    const order = `${document.groups.indexOf(group)}`;
    add({ kind: 'subsystem', id: group.id }, `サブシステム ${group.id}`, 'name', group.name, order);
    const diagram = document.diagrams.find((item) => item.id === group.id);
    if (diagram)
      add(
        { kind: 'subsystem', id: group.id },
        `サブシステム ${group.id}`,
        'Remarks',
        (diagram.attributes.Remarks ?? '').replaceAll('#EOL#', '\n'),
        order,
      );
  }
  for (const menu of unique(document.menus)) {
    const order = `${document.menus.indexOf(menu)}`;
    const owner: DefinitionSearchOwner = { kind: 'menu', id: menu.id };
    const label = `メニュー ${menu.name} (${menu.id})`;
    add(owner, label, 'name', menu.name, order);
    add(owner, label, 'helpUrl', menu.helpUrl ?? '', order);
  }
  for (const fn of unique(document.functions)) {
    const order = `${document.functions.indexOf(fn)}`;
    const label = `機能 ${fn.name} (${fn.id})`;
    const owner: DefinitionSearchOwner = { kind: 'function', id: fn.id };
    add(owner, label, 'name', fn.name, order);
    add(owner, label, 'FixedWhere', functionFixedWhere(fn), order);
    if (fn.type === 'XF200') add(owner, label, 'InitialMsg', fn.attributes.InitialMsg ?? '', order);
    scripts(fn.scripts, 'function', fn.id, label, order);
    if (
      !['XF300', 'XF310'].includes(fn.type) ||
      !document.tables.some((table) => table.id === fn.table)
    )
      continue;
    for (const detail of unique(fn.details)) {
      const detailOrder = `${order}/${fn.details.indexOf(detail)}`;
      const detailLabel = `${label} / 明細 ${detail.name} (${detail.id})`;
      const detailOwner: DefinitionSearchOwner = {
        kind: 'detail',
        functionId: fn.id,
        id: detail.id,
      };
      add(detailOwner, detailLabel, 'name', detail.name, detailOrder);
      add(detailOwner, detailLabel, 'OrderBy', detail.attributes.OrderBy ?? '', detailOrder);
      add(detailOwner, detailLabel, 'FixedWhere', detail.attributes.FixedWhere ?? '', detailOrder);
      scripts(detail.scripts, 'detail', detail.id, detailLabel, detailOrder, fn.id);
    }
  }
  return entries;
}

export function definitionSearch(
  document: ModelDocument,
  query: string,
  area: 'editor' | 'tables' = 'editor',
): DefinitionSearchMatch[] {
  if (!query) return [];
  return definitionSearchTexts(document, area).flatMap(({ text, ...entry }) =>
    caseInsensitiveSpans(text, query).map(({ start, end }) => ({
      ...entry,
      documentId: document.id,
      start,
      end,
      matched: text.slice(start, end),
      snapshot: text,
      snippet: text
        .slice(Math.max(0, start - 28), Math.min(text.length, end + 28))
        .replace(/\r?\n/g, ' ↵ '),
    })),
  );
}

/** Revalidate the address, full value, offset and live query before touching the DOM. */
export function resolveDefinitionSearchMatch(
  document: ModelDocument,
  query: string,
  match: DefinitionSearchMatch,
  area: 'editor' | 'tables' = 'editor',
): boolean {
  return (
    document.id === match.documentId &&
    definitionSearch(document, query, area).some(
      (current) =>
        JSON.stringify(current.owner) === JSON.stringify(match.owner) &&
        current.attribute === match.attribute &&
        current.order === match.order &&
        current.start === match.start &&
        current.end === match.end &&
        current.snapshot === match.snapshot &&
        current.matched === match.matched,
    )
  );
}

export function definitionSearchKey(owner: DefinitionSearchOwner, attribute: string): string {
  return JSON.stringify(owner) + ':' + attribute;
}
