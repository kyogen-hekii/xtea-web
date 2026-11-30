import type { ModelDocument } from './application';
import type { XmlNode } from './legacy';

const attributesKey = (attrs: Record<string, string> = {}) =>
  JSON.stringify(Object.entries(attrs).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
function rest(attrs: XmlNode['attributes'], ...known: string[]) {
  return Object.fromEntries(Object.entries(attrs).filter(([key]) => !known.includes(key)));
}
function nativeKey(node: XmlNode) {
  const parts = node.children
    .filter((child) => child.name === 'TableKeyField')
    .sort((a, b) => {
      const left = a.attributes.SortKey ?? '',
        right = b.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
  return JSON.stringify([
    node.attributes.ID,
    node.attributes.Type ?? '',
    node.attributes.SortKey,
    attributesKey(rest(node.attributes, 'ID', 'Type', 'SortKey')),
    parts.map(({ attributes: attrs }) => [
      attrs.FieldID ?? '',
      attrs.SortKey,
      attrs.AscDesc,
      attributesKey(rest(attrs, 'FieldID', 'SortKey', 'AscDesc')),
    ]),
  ]);
}
function savedKey(key: ModelDocument['tables'][number]['keys'][number]) {
  return JSON.stringify([
    key.id,
    key.type,
    key.sortKey,
    attributesKey(key.attributes),
    key.fields.map((field, i) => [
      field,
      key.components?.[i]?.sortKey,
      key.components?.[i]?.ascDesc,
      attributesKey(key.components?.[i]?.attributes),
    ]),
  ]);
}
function recover<T extends { sourceNodeId?: string }>(
  items: T[],
  sources: XmlNode[],
  sourceKey: (node: XmlNode) => string,
  itemKey: (item: T) => string,
  eligible: (item: T) => boolean,
) {
  const claimed = new Set(items.map((item) => item.sourceNodeId));
  const sourceIndex = new Map<string, XmlNode[]>();
  for (const source of sources) {
    if (claimed.has(source.id)) continue;
    const key = sourceKey(source);
    sourceIndex.set(key, [...(sourceIndex.get(key) ?? []), source]);
  }
  const counts = new Map<string, number>();
  for (const item of items)
    if (!item.sourceNodeId && eligible(item)) {
      const key = itemKey(item);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  return items.map((item) => {
    if (item.sourceNodeId || !eligible(item)) return item;
    const key = itemKey(item);
    const candidates = sourceIndex.get(key);
    return candidates?.length === 1 && counts.get(key) === 1
      ? { ...item, sourceNodeId: candidates[0]!.id }
      : item;
  });
}

/** Recover a pre-provenance design only where retained values give a one-to-one match.
 * Never guess based on physical order, edited coordinates, or duplicate signatures. */
export function hydrateModelerBookmarkProvenance(document: ModelDocument): ModelDocument {
  if (
    document.kind !== 'design' ||
    document.modelerBookmarkProvenanceVersion === 1 ||
    !document.sourceTree
  )
    return document;
  let root: XmlNode;
  try {
    root = JSON.parse(document.sourceTree) as XmlNode;
  } catch {
    return document;
  }
  if (!Array.isArray(root?.children)) return document;
  const owner = (kind: string, id: string, source?: string) => {
    const matches = root.children.filter(
      (node) => node.name === kind && (source ? node.id === source : node.attributes.ID === id),
    );
    return matches.length === 1 ? matches[0] : undefined;
  };
  return {
    ...document,
    modelerBookmarkProvenanceVersion: 1,
    tables: document.tables.map((table) => {
      if (
        table.templateSourceNodeId ||
        (!table.sourceNodeId && document.tables.filter((item) => item.id === table.id).length !== 1)
      )
        return table;
      const source = owner('Table', table.id, table.sourceNodeId);
      if (!source) return table;
      const keys = source.children.filter((node) => node.name === 'TableKey');
      const counts = new Map<string | undefined, number>();
      for (const { attributes: attrs } of keys)
        counts.set(attrs.ID, (counts.get(attrs.ID) ?? 0) + 1);
      return {
        ...table,
        keys: recover(
          table.keys,
          keys,
          nativeKey,
          savedKey,
          (key) => !key.id || (counts.get(key.id) ?? 0) > 1,
        ),
      };
    }),
    diagrams: document.diagrams.map((diagram) => {
      const groups = document.groups.filter((item) => item.id === diagram.id);
      if (
        groups.length > 1 ||
        document.diagrams.filter((item) => item.id === diagram.id).length !== 1
      )
        return diagram;
      const source = owner('Subsystem', diagram.id, groups[0]?.sourceNodeId);
      if (!source) return diagram;
      return {
        ...diagram,
        nodes: recover(
          diagram.nodes,
          source.children.filter((node) => node.name === 'SubsystemTable'),
          (node) => JSON.stringify([node.attributes.TableID, attributesKey(node.attributes)]),
          (box) => JSON.stringify([box.table, attributesKey(box.attributes)]),
          (box) => box.attributes.TableID === box.table,
        ),
      };
    }),
  };
}
