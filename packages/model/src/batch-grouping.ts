import {
  autoNumberId,
  optionTokens,
  primaryKey,
  sourceField,
  type AppRecord,
  type AppFieldState,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ScreenField,
} from './application';
import type { XmlNode } from './legacy';

const list = (value = '') =>
  value
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

/** Canonical values win, including an authored empty list. Old saved imports remain runnable. */
export function batchFields(document: ModelDocument, fn: ModelFunction): ScreenField[] {
  if (fn.batchFields !== undefined) return fn.batchFields;
  if (!document.sourceTree) return [];
  let root: XmlNode;
  try {
    root = JSON.parse(document.sourceTree) as XmlNode;
  } catch {
    return [];
  }
  const owners: XmlNode[] = [];
  const walk = (node: XmlNode) => {
    if (!node || !node.attributes || !Array.isArray(node.children)) return;
    if (
      node.name === 'Function' &&
      (fn.sourceNodeId ? node.id === fn.sourceNodeId : node.attributes.ID === fn.id)
    )
      owners.push(node);
    node.children.forEach(walk);
  };
  walk(root);
  if (owners.length !== 1) return [];
  return owners[0]!.children
    .filter((node) => node.name === 'BatchField')
    .sort((a, b) => {
      const left = a.attributes.Order ?? '';
      const right = b.attributes.Order ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    })
    .map((node) => ({
      sourceNodeId: node.id,
      source: node.attributes.DataSource ?? '',
      caption: /CAPTION\(([^)]*)\)/.exec(node.attributes.FieldOptions ?? '')?.[1] ?? '',
      options: node.attributes.FieldOptions ?? '',
      visible: !optionTokens(node.attributes.FieldOptions ?? '').includes('HIDDEN'),
      attributes: { ...node.attributes },
    }));
}

export function batchFieldEditable(
  document: ModelDocument,
  fn: ModelFunction,
  field: ScreenField,
): boolean {
  const table = document.tables.find((table) => table.id === fn.attributes.BatchTable);
  if (!table) return false;
  const resolved = sourceField(document, table, field.source);
  return (
    !!resolved &&
    (!resolved.reference ||
      optionTokens(field.options).some(
        (option) => option === 'PROMPT_LIST' || option.startsWith('PROMPT_CALL('),
      )) &&
    !resolved.field.virtual &&
    !autoNumberId(resolved.field) &&
    (resolved.reference || !list(fn.attributes.BatchKeyFields).includes(resolved.field.id)) &&
    field.visible &&
    !optionTokens(field.options).some((option) =>
      ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(option),
    )
  );
}

/** Group keys and generated-key detail links are distinct: links come from detail Refer. */
export function batchConfiguration(document: ModelDocument, fn: ModelFunction) {
  if (fn.type !== 'XF110' || !fn.attributes.BatchTable) return undefined;
  const table = document.tables.find((table) => table.id === fn.attributes.BatchTable);
  const detail = document.tables.find((table) => table.id === fn.table);
  if (!table || !detail) throw new Error('バッチ／明細テーブルがありません。');
  const keys = list(fn.attributes.BatchKeyFields);
  const sources = list(fn.attributes.BatchWithKeyFields).map((source) =>
    source.includes('.') ? source : detail.id + '.' + source,
  );
  if (
    keys.length !== sources.length ||
    new Set(keys).size !== keys.length ||
    new Set(sources).size !== sources.length
  )
    throw new Error('バッチのグループキーの対応を確認してください。');
  keys.forEach((id, index) => {
    const field = table.fields.find((field) => field.id === id);
    const from = sourceField(document, detail, sources[index]!);
    if (!field || field.virtual || !from) throw new Error('バッチのグループ項目がありません。');
    if (autoNumberId(field)) throw new Error('採番項目をグループキーには指定できません。');
  });
  const fields = batchFields(document, fn);
  const seen = new Set<string>();
  for (const field of fields) {
    if (!sourceField(document, table, field.source) || seen.has(field.source))
      throw new Error('バッチ項目の参照／重複を確認してください: ' + field.source);
    seen.add(field.source);
  }
  const links = detail.references
    .filter((reference) => reference.target === table.id)
    .flatMap((reference) => {
      const targets = reference.targetFields.length ? reference.targetFields : primaryKey(table);
      if (reference.fields.length !== targets.length || !targets.length)
        throw new Error('バッチへの参照キーの対応を確認してください。');
      return reference.fields.map((source, index) => {
        const local = source.includes('.') ? source : detail.id + '.' + source;
        if (
          !local.startsWith(detail.id + '.') ||
          !sourceField(document, detail, local) ||
          !table.fields.some((field) => field.id === targets[index] && !field.virtual)
        )
          throw new Error('バッチへの明細キーの対応を確認してください。');
        if (primaryKey(detail).includes(local.slice(detail.id.length + 1)))
          throw new Error('バッチへの明細キーは登録済み主キーに指定できません。');
        return { source: local, key: targets[index]! };
      });
    });
  if (new Set(links.map((link) => link.source)).size !== links.length)
    throw new Error('バッチへの明細キーが重複しています。');
  const followUp = fn.attributes.BatchRecordFunction ?? '';
  if (followUp && !document.functions.some((target) => target.id === followUp))
    throw new Error('バッチレコードの呼出先がありません。');
  return { table, detail, keys, sources, fields, links, followUp };
}

/** Native RowNumber.compareTo and isBatchKeyBreak compare strings, not numeric magnitudes.
 * Stable sorting retains detail order inside equal/composite groups (SubList:5685). */
export function batchGroups<T extends Pick<AppRecord, 'values'>>(
  rows: T[],
  sources: string[],
): T[][] {
  const text = (row: T, source: string) => row.values[source] ?? '';
  const compare = (a: T, b: T) => {
    for (const source of sources) {
      const left = text(a, source),
        right = text(b, source);
      if (left !== right) return left < right ? -1 : 1;
    }
    return 0;
  };
  const ordered = sources.length ? [...rows].sort(compare) : [...rows];
  const groups: T[][] = [];
  for (const row of ordered) {
    const group = groups.at(-1);
    if (!group || compare(group[0]!, row)) groups.push([row]);
    else group.push(row);
  }
  return groups;
}

export type BatchInput = {
  values: RecordValues;
  editable: Record<string, boolean>;
  captions: Record<string, string>;
  fieldStates?: Record<string, AppFieldState>;
  lists?: Record<string, { label: string; key: RecordValues }[]>;
  followUp?: { caption: string; selected: boolean };
};
export type BatchConfiguration = NonNullable<ReturnType<typeof batchConfiguration>>;
export type BatchTable = ModelTable;
