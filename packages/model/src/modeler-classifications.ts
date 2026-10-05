import { modelDocumentSchema, type ModelDocument } from './application';
import { encodeLegacyEol } from './system-content';
import {
  isNativeXmlText,
  nativeDefinitionsOf,
  newNativeDefinition,
  type NativeDefinition,
} from './native-definitions';
import type { XmlNode } from './legacy';

/** Modeler.java 34785–34945: these are System children, keyed by native ID, not XF execution types. */
export const classificationKinds = ['Department', 'TaskType', 'TableType', 'FunctionType'] as const;
export type ClassificationKind = (typeof classificationKinds)[number];
export const classificationOwners = {
  Department: { node: 'Role', attribute: 'DepartmentID' },
  TaskType: { node: 'Task', attribute: 'TaskTypeID' },
  TableType: { node: 'Table', attribute: 'TableTypeID' },
  FunctionType: { node: 'Function', attribute: 'FunctionTypeID' },
} as const;
export type ClassificationUse = {
  owner: 'native' | 'table' | 'function' | 'source';
  /** Business ID for display only; it is not a unique owner address. */
  id: string;
  name: string;
  /** Provenance node ID, independent of the (possibly duplicated) business ID. */
  sourceId?: string;
};

export type ClassificationTarget =
  | { kind: 'role' | 'task'; id: string }
  | { kind: 'function'; index: number }
  | { kind: 'table'; id: string };

/** Resolve the exact projected definition before opening an inspector. Never navigate by
 * duplicated business ID (the table inspector currently addresses tables by that ID). */
export function classificationTarget(
  document: ModelDocument,
  kind: ClassificationKind,
  use: ClassificationUse,
): ClassificationTarget {
  if (use.owner === 'source') throw new Error('元定義のみの参照元は定義画面で編集できません');
  if (use.owner === 'native' && (kind === 'Department' || kind === 'TaskType')) {
    const entry = nativeOwner(document, kind, use);
    return { kind: kind === 'Department' ? 'role' : 'task', id: entry.id };
  }
  if (use.owner === 'function' && kind === 'FunctionType') {
    const item = projectedOwner(document.functions, use);
    return { kind: 'function', index: document.functions.indexOf(item) };
  }
  if (use.owner === 'table' && kind === 'TableType') {
    const item = projectedOwner(document.tables, use);
    if (document.tables.filter((table) => table.id === item.id).length !== 1)
      throw new Error('同じIDのテーブルが複数あるため、定義画面への移動はできません');
    return { kind: 'table', id: item.id };
  }
  throw new Error('分類の参照元が見つかりません');
}

export function classificationOwnerKey(use: ClassificationUse): string {
  return JSON.stringify([use.owner, use.sourceId ? ['source', use.sourceId] : ['id', use.id]]);
}

/** Resolve an owner by provenance. An old projection without provenance can be used
 * only when its business ID identifies exactly one owner; never silently pick first. */
function projectedOwner<T extends { id: string; sourceNodeId?: string }>(
  items: readonly T[],
  use: ClassificationUse,
): T {
  const candidates = use.sourceId
    ? items.filter((item) => item.sourceNodeId === use.sourceId && item.id === use.id)
    : items.filter((item) => item.id === use.id && !item.sourceNodeId);
  if (
    candidates.length !== 1 ||
    (!use.sourceId && items.some((item) => item.id === use.id && item.sourceNodeId))
  )
    throw new Error('参照元のIDが曖昧です。元定義を再取り込みしてください');
  return candidates[0]!;
}

function nativeOwner(document: ModelDocument, kind: ClassificationKind, use: ClassificationUse) {
  const matches = nativeDefinitionsOf(document).entries.filter(
    (entry) =>
      entry.id === use.id &&
      entry.kind === classificationOwners[kind].node &&
      (!use.sourceId || entry.sourceId === use.sourceId),
  );
  if (matches.length !== 1) throw new Error('分類の参照元が見つかりません');
  return matches[0]!;
}

export function classificationOwnerValue(
  document: ModelDocument,
  kind: ClassificationKind,
  use: ClassificationUse,
): string | undefined {
  const attribute = classificationOwners[kind].attribute;
  if (use.owner === 'native') {
    return (nativeOwner(document, kind, use).attributes as Record<string, string | undefined>)[
      attribute
    ];
  }
  if (use.owner === 'table' && kind === 'TableType')
    return projectedOwner(document.tables, use).attributes[attribute];
  if (use.owner === 'function' && kind === 'FunctionType')
    return projectedOwner(document.functions, use).attributes[attribute];
  return undefined;
}

export function classificationEntries(document: ModelDocument, kind: ClassificationKind) {
  return nativeDefinitionsOf(document)
    .entries.filter(
      (entry): entry is Extract<NativeDefinition, { kind: ClassificationKind }> =>
        entry.kind === kind,
    )
    .sort((a, b) =>
      (a.attributes.SortKey ?? '') < (b.attributes.SortKey ?? '')
        ? -1
        : (a.attributes.SortKey ?? '') > (b.attributes.SortKey ?? '')
          ? 1
          : 0,
    );
}

/** Each owner is visited once. The source fallback catches definitions not yet projected into the editor. */
export function classificationUses(
  document: ModelDocument,
  kind: ClassificationKind,
  id: string,
): ClassificationUse[] {
  if (!id) return [];
  const { node, attribute } = classificationOwners[kind];
  const uses: ClassificationUse[] = [];
  const covered = new Set<string>();
  for (const entry of nativeDefinitionsOf(document).entries) {
    if (entry.kind !== node) continue;
    if (entry.sourceId) covered.add(entry.sourceId);
    if ((entry.attributes as Record<string, string>)[attribute] === id)
      uses.push({
        owner: 'native',
        id: entry.id,
        name: entry.attributes.Name || entry.attributes.ID || node,
        sourceId: entry.sourceId,
      });
  }
  if (kind === 'TableType' || kind === 'FunctionType') {
    for (const item of kind === 'TableType' ? document.tables : document.functions) {
      const sourceId = item.sourceNodeId;
      if (sourceId) covered.add(sourceId);
      if (item.attributes[attribute] === id)
        uses.push({
          owner: kind === 'TableType' ? 'table' : 'function',
          id: item.id,
          name: item.name || item.id,
          sourceId,
        });
    }
  }
  if (document.sourceTree) {
    const tree = JSON.parse(document.sourceTree) as XmlNode;
    const sourceOwners: XmlNode[] = [];
    const visit = (item: XmlNode) => {
      if (item.name === node) sourceOwners.push(item);
      for (const child of item.children) visit(child);
    };
    visit(tree);
    for (const item of sourceOwners) {
      if (covered.has(item.id) || item.attributes[attribute] !== id) continue;
      // Pre-sourceNodeId saves: infer only if *both* source and canonical business IDs
      // are unique and the canonical owner has no conflicting provenance. Otherwise
      // keep the source owner visible; a rename cannot safely rewrite its reference.
      const canonical =
        kind === 'TableType' ? document.tables : kind === 'FunctionType' ? document.functions : [];
      const matches = canonical.filter((candidate) => candidate.id === item.attributes.ID);
      const safeLegacyMatch =
        (kind === 'TableType' || kind === 'FunctionType') &&
        tree.children.includes(item) &&
        sourceOwners.filter((candidate) => candidate.attributes.ID === item.attributes.ID)
          .length === 1 &&
        matches.length === 1 &&
        !matches[0]!.sourceNodeId;
      if (!safeLegacyMatch)
        uses.push({
          owner: 'source',
          id: item.id,
          name: item.attributes.Name || item.attributes.ID || node,
          sourceId: item.id,
        });
    }
  }
  return uses;
}

function entriesOf(document: ModelDocument) {
  if (document.kind !== 'design') throw new Error('設計モデルでのみ編集できます');
  return nativeDefinitionsOf(document).entries;
}
function validateId(value: string) {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(value))
    throw new Error('ID は1～128文字の英数字・_・-で指定してください');
}
function validateText(attributes: Record<string, string | undefined>) {
  for (const value of Object.values(attributes))
    if (value !== undefined && (!isNativeXmlText(value) || value.length > 5_000_000))
      throw new Error('XMLで使用できない文字または長すぎる値です');
}
/** An edit is one validated document transaction. Legacy duplicate IDs remain readable,
 * but no new collision may be introduced. Native ID edits propagate references; Name is a label. */
export function changeClassification(
  document: ModelDocument,
  kind: ClassificationKind,
  values: { ID: string; Name: string; SortKey: string; Descriptions: string },
  entryId?: string,
): ModelDocument {
  const entries = entriesOf(document);
  validateId(values.ID);
  // Modeler.java 27728–27910 stores dictionary textarea line breaks as #EOL#.
  // Keep the native token in the canonical definition, not a literal XML newline.
  const nativeValues = { ...values, Descriptions: encodeLegacyEol(values.Descriptions) };
  validateText(nativeValues);
  const old = entryId
    ? entries.find((entry) => entry.id === entryId && entry.kind === kind)
    : undefined;
  if (entryId && !old) throw new Error('分類が見つかりません');
  const oldId = (old?.attributes as Record<string, string> | undefined)?.ID;
  const duplicates = entries.filter(
    (entry) =>
      entry.kind === kind &&
      entry.id !== entryId &&
      (entry.attributes as Record<string, string>).ID === values.ID,
  );
  if (duplicates.length && oldId !== values.ID)
    throw new Error('同じIDの分類が既にあります: ' + values.ID);
  if (
    oldId &&
    oldId !== values.ID &&
    entries.some(
      (entry) =>
        entry.kind === kind &&
        entry.id !== entryId &&
        (entry.attributes as Record<string, string>).ID === oldId,
    )
  )
    throw new Error('参照先が曖昧な重複IDは変更できません');
  const uses = oldId && oldId !== values.ID ? classificationUses(document, kind, oldId) : [];
  if (uses.some((use) => use.owner === 'source'))
    throw new Error('未投影の参照元があるためIDを変更できません');
  // Resolve all owners before building the next document; business IDs are not unique.
  const tablesToChange = new Set(
    uses.filter((use) => use.owner === 'table').map((use) => projectedOwner(document.tables, use)),
  );
  const functionsToChange = new Set(
    uses
      .filter((use) => use.owner === 'function')
      .map((use) => projectedOwner(document.functions, use)),
  );
  const attribute = classificationOwners[kind].attribute;
  const updated = old
    ? ({ ...old, attributes: { ...old.attributes, ...nativeValues } } as NativeDefinition)
    : newNativeDefinition(kind, '$system', nativeValues);
  const next: ModelDocument = {
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: old
        ? entries.map((entry) => (entry.id === old.id ? updated : entry))
        : [...entries, updated],
    },
    tables:
      kind === 'TableType' && uses.length
        ? document.tables.map((table) =>
            tablesToChange.has(table)
              ? { ...table, attributes: { ...table.attributes, [attribute]: values.ID } }
              : table,
          )
        : document.tables,
    functions:
      kind === 'FunctionType' && uses.length
        ? document.functions.map((fn) =>
            functionsToChange.has(fn)
              ? { ...fn, attributes: { ...fn.attributes, [attribute]: values.ID } }
              : fn,
          )
        : document.functions,
  };
  if (uses.length)
    next.nativeDefinitions!.entries = next.nativeDefinitions!.entries.map((entry) =>
      uses.some((use) => use.owner === 'native' && use.id === entry.id)
        ? ({
            ...entry,
            attributes: { ...entry.attributes, [attribute]: values.ID },
          } as NativeDefinition)
        : entry,
    );
  return modelDocumentSchema.parse(next);
}

export function deleteClassification(
  document: ModelDocument,
  kind: ClassificationKind,
  entryId: string,
): ModelDocument {
  const entries = entriesOf(document);
  const entry = entries.find((item) => item.id === entryId && item.kind === kind);
  if (!entry) throw new Error('分類が見つかりません');
  if (
    classificationUses(document, kind, (entry.attributes as Record<string, string>).ID ?? '').length
  )
    throw new Error('使用中の分類は削除できません');
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: { format: 1, entries: entries.filter((item) => item.id !== entryId) },
  });
}

export function moveClassification(
  document: ModelDocument,
  kind: ClassificationKind,
  entryId: string,
  delta: -1 | 1,
): ModelDocument {
  const entries = [...entriesOf(document)];
  const siblings = classificationEntries(document, kind);
  const index = siblings.findIndex((item) => item.id === entryId);
  if (index < 0 || index + delta < 0 || index + delta >= siblings.length) return document;
  [siblings[index], siblings[index + delta]] = [siblings[index + delta]!, siblings[index]!];
  // Modeler sorts by SortKey, with physical order breaking ties. Normalize both
  // when moving explicitly so a native reload displays exactly the moved order.
  const slots = entries
    .map((entry, position) => (entry.kind === kind ? position : -1))
    .filter((position) => position >= 0);
  slots.forEach((position, i) => {
    const entry = siblings[i]!;
    entries[position] = {
      ...entry,
      attributes: { ...entry.attributes, SortKey: String((i + 1) * 10).padStart(8, '0') },
    } as NativeDefinition;
  });
  return modelDocumentSchema.parse({ ...document, nativeDefinitions: { format: 1, entries } });
}

export function assignClassification(
  document: ModelDocument,
  kind: ClassificationKind,
  owner: ClassificationUse,
  id: string,
): ModelDocument {
  if (
    id &&
    !classificationEntries(document, kind).some(
      (entry) => (entry.attributes as Record<string, string>).ID === id,
    )
  )
    throw new Error('分類が見つかりません');
  if (owner.owner === 'source') throw new Error('未投影の定義は編集できません');
  const entries = entriesOf(document);
  const native = owner.owner === 'native' ? nativeOwner(document, kind, owner) : undefined;
  const table =
    owner.owner === 'table' && kind === 'TableType'
      ? projectedOwner(document.tables, owner)
      : undefined;
  const fn =
    owner.owner === 'function' && kind === 'FunctionType'
      ? projectedOwner(document.functions, owner)
      : undefined;
  if (!native && !table && !fn) throw new Error('分類の参照元が見つかりません');
  const attribute = classificationOwners[kind].attribute;
  const patch = <T extends { attributes: Record<string, string> }>(item: T): T => ({
    ...item,
    attributes: { ...item.attributes, [attribute]: id },
  });
  return modelDocumentSchema.parse({
    ...document,
    nativeDefinitions: {
      format: 1,
      entries: entries.map((entry) => (native === entry ? patch(entry) : entry)),
    },
    tables: document.tables.map((item) => (table === item ? patch(item) : item)),
    functions: document.functions.map((item) => (fn === item ? patch(item) : item)),
  });
}
