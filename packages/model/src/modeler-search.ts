import type { ModelDocument } from './application';
import { systemContentOf } from './system-content';
import { maintenanceLogsOf, maintenanceLogSchema } from './model-maintenance';

/** Search addresses use projected owner IDs, never array offsets or display names. */
export type ModelerSearchOwner =
  | { kind: 'system' }
  | { kind: 'term'; id: string }
  | { kind: 'maintenance'; id: string }
  | { kind: 'domain'; id: string }
  | { kind: 'table'; id: string }
  | { kind: 'field'; tableId: string; id: string };
export type ModelerSearchText = {
  owner: ModelerSearchOwner;
  attribute: string;
  text: string;
  label: string;
};
export type ModelerSearchMatch = Omit<ModelerSearchText, 'text'> & {
  documentId: string;
  start: number;
  end: number;
  matched: string;
  snippet: string;
};
export const modelerSearchScope =
  '現在の定義の編集可能な本文のみ: システム名・説明・版・参照元・資料Path、用語とルール、保守履歴の見出し・説明・一覧順、共有データタイプ名・SQL表現、テーブル名・説明、項目名。';
export const modelerSearchLimits =
  '対象外: 未投影の旧XML、未知属性、キー・関係・図・業務フロー、機能/画面/スクリプト、項目説明、他の定義・データ。置換は未対応。しおりはテーブルのみ対応。';

/** One source of truth for both indexing and resolving a clicked result against the live draft. */
export function modelerSearchTexts(document: ModelDocument): ModelerSearchText[] {
  const texts: ModelerSearchText[] = [];
  const add = (owner: ModelerSearchOwner, label: string, attribute: string, text: string) =>
    texts.push({ owner, label, attribute, text });
  const system = systemContentOf(document);
  add({ kind: 'system' }, 'システム', 'name', document.name);
  for (const attribute of ['description', 'version', 'refFiles', 'docFileFormat'] as const)
    add({ kind: 'system' }, 'システム', attribute, system[attribute]);
  // Ambiguous IDs cannot be used as navigation addresses, even when the original XML had them.
  const unique = <T extends { id: string }>(values: readonly T[]) => {
    const counts = new Map<string, number>();
    for (const value of values) counts.set(value.id, (counts.get(value.id) ?? 0) + 1);
    return values.filter((value) => counts.get(value.id) === 1);
  };
  for (const term of unique(system.terms))
    for (const attribute of ['header', 'description', 'htmlFileName', 'sortKey'] as const)
      add(
        { kind: 'term', id: term.id },
        `用語 ${term.header || term.id} (${term.id})`,
        attribute,
        term[attribute],
      );
  // Use the same projection/backfill as the editor; malformed history fails closed.
  // Native attributes.ID is not an address (imported records may share it).
  try {
    const logs = maintenanceLogsOf(document);
    if (logs.length <= 2000 && logs.every((log) => maintenanceLogSchema.safeParse(log).success)) {
      for (const log of unique(logs))
        for (const attribute of ['headder', 'description', 'sortKey'] as const)
          add(
            { kind: 'maintenance', id: log.id },
            `保守履歴 ${log.headder || log.id} (${log.attributes.ID ?? log.id})`,
            attribute,
            log[attribute],
          );
    }
  } catch {
    // An unreadable legacy tree must not leak source text or break other search results.
  }
  for (const domain of unique(document.domains?.entries ?? []))
    for (const attribute of ['name', 'sqlExpression'] as const)
      add(
        { kind: 'domain', id: domain.id },
        `共有データタイプ ${domain.name || domain.id} (${domain.id})`,
        attribute,
        domain[attribute],
      );
  for (const table of unique(document.tables)) {
    for (const attribute of ['name', 'description'] as const)
      add(
        { kind: 'table', id: table.id },
        `テーブル ${table.name || table.id} (${table.id})`,
        attribute,
        table[attribute],
      );
    for (const field of unique(table.fields))
      add(
        { kind: 'field', tableId: table.id, id: field.id },
        `項目 ${table.name || table.id} (${table.id}) / ${field.name || field.id} (${field.id})`,
        'name',
        field.name,
      );
  }
  return texts;
}

export type SearchSpan = { start: number; end: number };

/**
 * Lowercasing can expand one UTF-16 code unit (İ → i + combining dot). Keep a
 * source span for every folded UTF-16 unit; never use a folded index to slice
 * the original text or set an editor selection. Fold one Unicode scalar at a
 * time on both sides so locale/context handling is deterministic and symmetric.
 */
export function caseInsensitiveSpans(text: string, query: string): SearchSpan[] {
  if (!query) return [];
  const fold = (value: string) =>
    Array.from(value, (scalar) => scalar.toLocaleLowerCase()).join('');
  const needle = fold(query);
  if (!needle) return [];
  let folded = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let offset = 0;
  for (const scalar of text) {
    const transformed = scalar.toLocaleLowerCase();
    for (let index = 0; index < transformed.length; index++) {
      starts.push(offset);
      ends.push(offset + scalar.length);
    }
    folded += transformed;
    offset += scalar.length;
  }
  const spans: SearchSpan[] = [];
  let from = 0;
  while (from < folded.length) {
    const index = folded.indexOf(needle, from);
    if (index < 0) break;
    const start = starts[index]!;
    const end = ends[index + needle.length - 1]!;
    // Distinct folded hits in one expanded scalar can name the same original
    // range. Present that original range only once.
    if (spans.at(-1)?.start !== start || spans.at(-1)?.end !== end) spans.push({ start, end });
    from = index + Math.max(1, needle.length);
  }
  return spans;
}

export function modelerSearch(document: ModelDocument, query: string): ModelerSearchMatch[] {
  if (!query) return [];
  const matches: ModelerSearchMatch[] = [];
  for (const { text, ...entry } of modelerSearchTexts(document)) {
    for (const { start, end } of caseInsensitiveSpans(text, query)) {
      matches.push({
        ...entry,
        documentId: document.id,
        start,
        end,
        matched: text.slice(start, end),
        snippet: text
          .slice(Math.max(0, start - 28), Math.min(text.length, end + 28))
          .replace(/\r?\n/g, ' ↵ '),
      });
    }
  }
  return matches;
}

/** Reject outdated offsets, deleted IDs and matches moved by reorder/project switch. */
export function resolveModelerSearchMatch(
  document: ModelDocument,
  query: string,
  match: ModelerSearchMatch,
): boolean {
  return (
    document.id === match.documentId &&
    modelerSearch(document, query).some(
      (current) =>
        current.start === match.start &&
        current.end === match.end &&
        current.matched === match.matched &&
        current.attribute === match.attribute &&
        JSON.stringify(current.owner) === JSON.stringify(match.owner),
    )
  );
}
