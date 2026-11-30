import type { AddRowList } from '@xtea/model';

const mappingKeys = ['WebAddRowListFromFields', 'WebAddRowListToFields'] as const;
const headerKeys = ['WebAddRowListHeaderFields', 'WebAddRowListWithFields'] as const;
const fixedWhere = 'WebAddRowListFixedWhere';
const orderBy = 'WebAddRowListOrderBy';
const table = 'AddRowListTable';
const known = [table, ...mappingKeys, ...headerKeys, fixedWhere, orderBy];

function readPairs(attributes: Record<string, string>, keys: readonly [string, string]) {
  const [from, to] = keys.map((key) =>
    attributes[key] ? attributes[key].split(/[;,]/).map((item) => item.trim()) : [],
  ) as [string[], string[]];
  // An incomplete pair stays in its original position and fails model validation at use.
  return Array.from({ length: Math.max(from.length, to.length) }, (_, index) => ({
    from: from[index] ?? '',
    to: to[index] ?? '',
  }));
}

export function hasRowAdditionAttributes(attributes: Record<string, string>) {
  return known.some((key) => Object.hasOwn(attributes, key));
}

export function rowAdditionAttributes(attributes: Record<string, string>) {
  return {
    table: attributes[table] ?? '',
    mapping: readPairs(attributes, mappingKeys),
    headerMapping: readPairs(attributes, headerKeys),
    fixedWhere: attributes[fixedWhere] ?? '',
    orderBy: attributes[orderBy] ?? '',
    attributes: Object.fromEntries(
      Object.entries(attributes).filter(
        ([key]) => key.startsWith('AddRowList') || key.startsWith('WebAddRowList'),
      ),
    ),
  };
}

/** Serialize the same explicit exchange extension from both XML overlays. Leave
 * unknown attributes on the original Function alone, including on deletion. */
export function writeRowAdditionAttributes(attributes: Record<string, string>, list?: AddRowList) {
  if (list) Object.assign(attributes, list.attributes);
  for (const key of known) delete attributes[key];
  if (!list) return;
  if (list.table) attributes[table] = list.table;
  for (const [pairs, keys] of [
    [list.mapping, mappingKeys],
    [list.headerMapping, headerKeys],
  ] as const) {
    if (!pairs.length) continue;
    attributes[keys[0]] = pairs.map((pair) => pair.from).join(';');
    attributes[keys[1]] = pairs.map((pair) => pair.to).join(';');
  }
  if (list.fixedWhere) attributes[fixedWhere] = list.fixedWhere;
  if (list.orderBy) attributes[orderBy] = list.orderBy;
}
