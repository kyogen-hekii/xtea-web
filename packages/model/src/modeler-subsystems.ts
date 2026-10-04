import { isNativeXmlText, nativeDefinitionsOf } from './native-definitions';
import { decodeLegacyEol } from './system-content';
import type { ModelDocument, XmlNode } from './index';

export type Subsystem = ModelDocument['groups'][number];
export type SubsystemMetrics = {
  tables: number;
  functions: number;
  c: number;
  r: number;
  u: number;
  d: number;
  externalFunctions: number;
};
const idPattern = /^[A-Za-z0-9_-]{1,128}$/;
/** Java String.compareTo on SortKey, stable when the keys are equal; does not reorder stored arrays. */
export function orderedSubsystems(document: ModelDocument): Subsystem[] {
  return [...document.groups].sort((a, b) => {
    const left = a.sortKey ?? a.attributes?.SortKey ?? '';
    const right = b.sortKey ?? b.attributes?.SortKey ?? '';
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

/** Lazily project pre-M06 saved groups. Historical revisions and source provenance stay untouched. */
export function hydrateSubsystemDocument(document: ModelDocument): ModelDocument {
  if (document.kind !== 'design' || !document.sourceTree || !document.groups.length)
    return document;
  const root = JSON.parse(document.sourceTree) as XmlNode;
  const sources = root.children.filter((node) => node.name === 'Subsystem');
  let changed = false;
  const groups = document.groups.map((group) => {
    const candidates = sources.filter((node) =>
      group.sourceNodeId ? node.id === group.sourceNodeId : node.attributes.ID === group.id,
    );
    // Duplicate IDs in historical models cannot be guessed from a business ID. Leave them
    // unresolved; editing/deletion/export must refuse unsafe source selection.
    if (candidates.length !== 1) return group;
    const node = candidates[0]!;
    const next: Subsystem = {
      ...group,
      sourceNodeId: group.sourceNodeId ?? node.id,
      sortKey: group.sortKey ?? node.attributes.SortKey ?? '',
      description: group.description ?? decodeLegacyEol(node.attributes.Descriptions ?? ''),
      attributes: group.attributes ?? { ...node.attributes },
    };
    if (
      Object.keys(next).some(
        (key) => (group as Record<string, unknown>)[key] !== (next as Record<string, unknown>)[key],
      )
    )
      changed = true;
    return next;
  });
  return changed ? { ...document, groups } : document;
}

function uniqueSource(document: ModelDocument, group: Subsystem): XmlNode | undefined {
  if (!document.sourceTree) return undefined;
  const root = JSON.parse(document.sourceTree) as XmlNode;
  const candidates = root.children.filter(
    (node) =>
      node.name === 'Subsystem' &&
      (group.sourceNodeId ? node.id === group.sourceNodeId : node.attributes.ID === group.id),
  );
  if (candidates.length > 1) throw new Error('元定義のサブシステムIDが重複しています。');
  if (group.sourceNodeId && candidates.length !== 1)
    throw new Error('元定義のサブシステムが見つかりません。');
  return candidates[0];
}
function validText(value: string) {
  return value.length <= 20000 && isNativeXmlText(value);
}
export function subsystemError(
  document: ModelDocument,
  group: Subsystem,
  originalId?: string,
): string | undefined {
  if (!idPattern.test(group.id)) return 'ID は半角英数字・_・- の1～128文字で入力してください。';
  if (document.groups.some((other) => other.id === group.id && other.id !== originalId))
    return '同じIDのサブシステムがあります。';
  if (!group.name.trim() || group.name.length > 240 || !validText(group.name))
    return '名称を入力してください（240文字以内）。';
  if (
    !validText(group.description ?? '') ||
    (group.sortKey ?? '').length > 64 ||
    !isNativeXmlText(group.sortKey ?? '')
  )
    return '説明または一覧順に無効な文字があります。';
  if (document.diagrams.some((diagram) => diagram.id === group.id && diagram.id !== originalId))
    return '同じIDの図があります。';
  return undefined;
}
export function saveSubsystem(
  document: ModelDocument,
  group: Subsystem,
  originalId?: string,
): ModelDocument {
  document = hydrateSubsystemDocument(document);
  const error = subsystemError(document, group, originalId);
  if (error) throw new Error(error);
  if (originalId && !document.groups.some((item) => item.id === originalId))
    throw new Error('サブシステムが見つかりません。');
  const previous = document.groups.find((item) => item.id === originalId);
  if (previous) uniqueSource(document, previous);
  // The draft may be from a pre-M06 save; omitted fields are not an instruction to erase XML.
  group = previous
    ? {
        ...previous,
        ...group,
        description: group.description ?? previous.description,
        sortKey: group.sortKey ?? previous.sortKey,
        attributes: { ...previous.attributes, ...group.attributes },
      }
    : group;
  const attributes = {
    ...previous?.attributes,
    ...group.attributes,
    ID: group.id,
    Name: group.name,
    SortKey: group.sortKey ?? '',
    Descriptions: (group.description ?? '').replaceAll('\n', '#EOL#'),
  };
  const next = { ...group, attributes, sourceNodeId: previous?.sourceNodeId };
  return {
    ...document,
    groups: originalId
      ? document.groups.map((item) => (item.id === originalId ? next : item))
      : [...document.groups, next],
    diagrams: [
      ...document.diagrams.map((item) =>
        item.id === originalId
          ? {
              ...item,
              id: group.id,
              name: group.name,
              attributes: {
                ...item.attributes,
                ID: group.id,
                Name: group.name,
                SortKey: group.sortKey ?? '',
                Descriptions: attributes.Descriptions,
              },
            }
          : item,
      ),
      ...(!originalId || !document.diagrams.some((item) => item.id === originalId)
        ? [{ id: group.id, name: group.name, attributes, nodes: [], relations: [] }]
        : []),
    ],
    tables: document.tables.map((item) =>
      item.group === originalId
        ? { ...item, group: group.id, attributes: { ...item.attributes, SubsystemID: group.id } }
        : item,
    ),
    functions: document.functions.map((item) =>
      item.group === originalId
        ? { ...item, group: group.id, attributes: { ...item.attributes, SubsystemID: group.id } }
        : item,
    ),
  };
}
export function deleteSubsystem(document: ModelDocument, id: string): ModelDocument {
  document = hydrateSubsystemDocument(document);
  const group = document.groups.find((item) => item.id === id);
  if (!group) throw new Error('サブシステムが見つかりません。');
  if (
    document.tables.some((item) => item.group === id) ||
    document.functions.some((item) => item.group === id)
  )
    throw new Error('テーブルまたは機能を含むサブシステムは削除できません。');
  const diagram = document.diagrams.find((item) => item.id === id);
  if (diagram && (diagram.nodes.length || diagram.relations.length))
    throw new Error('図に参照が残っているサブシステムは削除できません。');
  const source = uniqueSource(document, group);
  if (
    source?.children.some(
      (item) => !['SubsystemTable', 'SubsystemRelationship'].includes(item.name),
    )
  )
    throw new Error('未知の子要素があるサブシステムは削除できません。');
  return {
    ...document,
    groups: document.groups.filter((item) => item !== group),
    diagrams: document.diagrams.filter((item) => item.id !== id),
  };
}
export function assignToSubsystem(
  document: ModelDocument,
  kind: 'tables' | 'functions',
  id: string,
  destination: string,
): ModelDocument {
  if (destination && !document.groups.some((item) => item.id === destination))
    throw new Error('割当先が見つかりません。');
  const matches = document[kind].filter((item) => item.id === id);
  if (matches.length !== 1) throw new Error('対象のIDが存在しないか重複しています。');
  const owner = matches[0]!;
  if (owner.group === destination) return document;
  const tables =
    kind === 'tables'
      ? document.tables.map((item) =>
          item === owner
            ? {
                ...item,
                group: destination,
                attributes: { ...item.attributes, SubsystemID: destination },
              }
            : item,
        )
      : document.tables;
  const functions =
    kind === 'functions'
      ? document.functions.map((item) =>
          item === owner
            ? {
                ...item,
                group: destination,
                attributes: { ...item.attributes, SubsystemID: destination },
              }
            : item,
        )
      : document.functions;
  const ioTableIds =
    kind === 'functions'
      ? nativeDefinitionsOf(document)
          .entries.filter(
            (entry): entry is Extract<typeof entry, { kind: 'IOTable' }> =>
              entry.kind === 'IOTable',
          )
          .filter(
            (entry) =>
              entry.parentId === `function:${id}` ||
              entry.parentId === `source-function:${owner.sourceNodeId}`,
          )
          .map((entry) => entry.attributes.TableID)
          .filter((value): value is string => !!value)
      : [];
  const ids = [...new Set(kind === 'tables' ? [id] : ioTableIds)].filter((table) =>
    document.tables.some((item) => item.id === table),
  );
  const diagrams = document.diagrams.map((diagram) => {
    if (diagram.id !== destination) return diagram;
    const added = ids.filter((table) => !diagram.nodes.some((node) => node.table === table));
    const nodes = [
      ...diagram.nodes,
      ...added.map((table) => ({
        table,
        x: 50,
        y: 50,
        visible: true,
        instance: '',
        attributes: {
          TableID: table,
          BoxPosition: '50,50',
          ExtDivLoc: '600',
          IntDivLoc: '300',
          ShowOnModel: 'true',
          ShowInstance: 'false',
          Instance: '',
        },
      })),
    ];
    // createSubsystemAttributesForTable checks each relationship incident to the added table.
    // Existing explicit native diagrams must receive a SubsystemRelationship or it stays hidden.
    const visible = new Set(nodes.map((node) => node.table));
    const relations = [...diagram.relations];
    for (const relation of document.relationships) {
      if (!ids.includes(relation.from) && !ids.includes(relation.to)) continue;
      if (!visible.has(relation.from) || !visible.has(relation.to)) continue;
      if (relations.some((item) => item.relationship === relation.id)) continue;
      relations.push({
        relationship: relation.id,
        visible: true,
        sourceIndex: -1,
        targetIndex: -1,
        attributes: { RelationshipID: relation.id, TerminalIndex1: '-1', TerminalIndex2: '-1' },
      });
    }
    return { ...diagram, nodes, relations };
  });
  return { ...document, tables, functions, diagrams };
}
function links(document: ModelDocument) {
  const entries = nativeDefinitionsOf(document).entries;
  const bySource = new Map(
    document.functions
      .filter((fn) => fn.sourceNodeId)
      .map((fn) => [`source-function:${fn.sourceNodeId}`, fn]),
  );
  const byId = new Map(document.functions.map((fn) => [`function:${fn.id}`, fn]));
  const owner = (parent: string) => bySource.get(parent) ?? byId.get(parent);
  const functions = new Map(document.functions.map((fn) => [fn.id, fn]));
  return {
    calls: entries
      .filter((entry) => entry.kind === 'FunctionUsedByThis')
      .flatMap((entry) => {
        const from = owner(entry.parentId),
          to = functions.get(entry.attributes.FunctionID ?? '');
        return from && to
          ? [
              {
                from: from.id,
                to: to.id,
                event: entry.attributes.LaunchEvent ?? '',
                order: entry.attributes.SortKey ?? '',
              },
            ]
          : [];
      }),
    io: entries
      .filter((entry) => entry.kind === 'IOTable')
      .flatMap((entry) => {
        const fn = owner(entry.parentId);
        return fn
          ? [
              {
                group: fn.group,
                table: entry.attributes.TableID ?? '',
                attributes: entry.attributes,
              },
            ]
          : [];
      }),
  };
}
export function subsystemMetrics(document: ModelDocument, groupId: string): SubsystemMetrics {
  const tables = document.tables.filter((item) => item.group === groupId);
  const functions = document.functions.filter((item) => item.group === groupId);
  const { calls, io } = links(document);
  const external = new Set(
    document.diagrams.find((item) => item.id === groupId)?.nodes.map((item) => item.table) ?? [],
  );
  const counts = {
    c: new Set<string>(),
    r: new Set<string>(),
    u: new Set<string>(),
    d: new Set<string>(),
  };
  for (const table of document.tables) {
    if (table.group === groupId || !external.has(table.id)) continue;
    for (const item of io.filter((entry) => entry.group === groupId && entry.table === table.id)) {
      for (const operation of ['C', 'R', 'U', 'D'] as const)
        if (item.attributes[`Op${operation}`] === '+')
          counts[operation.toLowerCase() as keyof typeof counts].add(table.id);
    }
  }
  const foreign = new Set(
    calls
      .filter(
        (call) =>
          functions.some((fn) => fn.id === call.from) &&
          document.functions.some((fn) => fn.id === call.to && fn.group !== groupId),
      )
      .map((call) => call.to),
  );
  return {
    tables: tables.length,
    functions: functions.length,
    c: counts.c.size,
    r: counts.r.size,
    u: counts.u.size,
    d: counts.d.size,
    externalFunctions: foreign.size,
  };
}
export type FunctionBranch = {
  id: string;
  name: string;
  group: string;
  event: string;
  recursive: boolean;
  truncated?: boolean;
  children: FunctionBranch[];
};
export function subsystemFunctionHierarchy(document: ModelDocument): FunctionBranch[] {
  const { calls } = links(document);
  const functions = new Map(document.functions.map((fn) => [fn.id, fn]));
  const outgoing = new Map<string, typeof calls>();
  for (const call of calls) outgoing.set(call.from, [...(outgoing.get(call.from) ?? []), call]);
  for (const list of outgoing.values())
    list.sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0));
  const reached = new Set<string>();
  // Native paths may repeat at shared targets. Bound expansion of pathological dense graphs;
  // do not conflate a clipped path with a recursive edge.
  let budget = 10000;
  const branch = (id: string, event: string, path: Set<string>): FunctionBranch => {
    const fn = functions.get(id)!;
    const recursive = path.has(id);
    const truncated = !recursive && (budget-- <= 0 || path.size >= 128);
    if (!recursive) reached.add(id);
    return {
      id,
      name: fn.name,
      group: fn.group,
      event,
      recursive,
      truncated,
      children:
        recursive || truncated
          ? []
          : (outgoing.get(id) ?? []).map((call) =>
              branch(call.to, call.event, new Set([...path, id])),
            ),
    };
  };
  const roots = [...functions.keys()]
    .filter((id) => !calls.some((call) => call.to === id))
    .sort((a, b) => {
      const left = functions.get(a)!.attributes.SortKey ?? '';
      const right = functions.get(b)!.attributes.SortKey ?? '';
      return left < right ? -1 : left > right ? 1 : 0;
    });
  const result = roots.map((id) => branch(id, '', new Set()));
  // Cycles have no native root. Surface every otherwise unreachable component.
  for (const id of functions.keys()) if (!reached.has(id)) result.push(branch(id, '', new Set()));
  return result;
}
