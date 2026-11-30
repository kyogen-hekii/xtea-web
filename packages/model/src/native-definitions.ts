import { z } from 'zod';
import type { XmlNode } from './legacy';

// Modeler 68f1535b: Modeler.java creation/copy readers and writers,
// DialogImportXEAD.java 1203-1415, 2265-2515; DialogScan.java 646-938.
const dictionary = ['ID', 'Name', 'Descriptions', 'SortKey'] as const;
const dictionaryScan = ['SortKey', 'Name', 'Descriptions'] as const;
function descriptor<const A extends readonly string[]>(
  path: string,
  identity: readonly string[],
  attributes: A,
  scan: readonly A[number][],
  children: readonly string[] = [],
  exclude?: { attribute: A[number]; equals: string; scan: readonly A[number][] },
) {
  return { path, identity, attributes, scan, children, exclude };
}
export const nativeDefinitionDescriptors = {
  Department: descriptor('System/Department', ['ID'], dictionary, dictionaryScan),
  TaskType: descriptor('System/TaskType', ['ID'], dictionary, dictionaryScan),
  TableType: descriptor('System/TableType', ['ID'], dictionary, dictionaryScan),
  FunctionType: descriptor('System/FunctionType', ['ID'], dictionary, dictionaryScan),
  SubjectArea: descriptor(
    'System/SubjectArea',
    ['ID'],
    [...dictionary, 'BoundaryPosition', 'BoundarySize', 'BoundarySetting'],
    dictionaryScan,
    ['DataflowNode', 'DataflowLine'],
  ),
  DataflowNode: descriptor(
    'System/SubjectArea/DataflowNode',
    ['ID'],
    [
      'ID',
      'Name',
      'Type',
      'EventPos',
      'RoleID',
      'NameExt',
      'SlideNumber',
      'TaskID',
      'Position',
      'ImageType',
      'Descriptions',
    ],
    ['Name', 'NameExt', 'Descriptions'],
    [],
    { attribute: 'Type', equals: 'Process', scan: ['Name', 'NameExt'] },
  ),
  DataflowLine: descriptor(
    'System/SubjectArea/DataflowLine',
    ['ID'],
    [
      'ID',
      'ImageType',
      'Name',
      'NameExt',
      'NodeID1',
      'NodeID2',
      'ShowArrow1',
      'ShowArrow2',
      'TerminalPosIndex1',
      'TerminalPosIndex2',
      'SlideNumber',
    ],
    ['Name', 'NameExt'],
  ),
  Role: descriptor('System/Role', ['ID'], [...dictionary, 'DepartmentID'], dictionaryScan),
  Task: descriptor(
    'System/Task',
    ['ID'],
    [...dictionary, 'Event', 'RoleID', 'TaskTypeID'],
    ['SortKey', 'Name', 'Event', 'Descriptions'],
    ['TaskAction'],
  ),
  TaskAction: descriptor(
    'System/Task/TaskAction',
    [],
    ['Label', 'IndentLevel', 'SortKey', 'ExecuteIf', 'Descriptions'],
    ['ExecuteIf', 'Label', 'Descriptions'],
    ['TaskFunctionIO'],
  ),
  TaskFunctionIO: descriptor(
    'System/Task/TaskAction/TaskFunctionIO',
    ['FunctionID', 'IOID', 'IOIDSeq'],
    ['FunctionID', 'IOID', 'IOIDSeq', 'Operations', 'SortKey'],
    ['Operations'],
  ),
  FunctionUsedByThis: descriptor(
    'System/Function/FunctionUsedByThis',
    ['FunctionID'],
    ['FunctionID', 'LaunchEvent', 'SortKey'],
    ['LaunchEvent'],
  ),
  IOPanel: descriptor(
    'System/Function/IOPanel',
    ['ID'],
    [
      'ID',
      'FormID',
      'Name',
      'SortKey',
      'Descriptions',
      'ImageText',
      'Background',
      'Size',
      'FontSize',
    ],
    ['SortKey', 'Name', 'Descriptions', 'ImageText'],
    ['IOPanelField', 'IOPanelStyle'],
  ),
  IOPanelStyle: descriptor('System/Function/IOPanel/IOPanelStyle', [], ['Value'], []),
  IOPanelField: descriptor(
    'System/Function/IOPanel/IOPanelField',
    [],
    ['Name', 'Label', 'IOType', 'Descriptions', 'SortKey'],
    ['Name', 'Label', 'Descriptions'],
  ),
  IOWebPage: descriptor(
    'System/Function/IOWebPage',
    ['ID'],
    ['ID', 'Name', 'SortKey', 'Descriptions', 'FileName'],
    ['SortKey', 'Name', 'Descriptions', 'FileName'],
    ['IOWebPageField'],
  ),
  IOWebPageField: descriptor(
    'System/Function/IOWebPage/IOWebPageField',
    [],
    ['Name', 'Label', 'IOType', 'Descriptions', 'SortKey'],
    ['Name', 'Label', 'Descriptions'],
  ),
  IOSpool: descriptor(
    'System/Function/IOSpool',
    ['ID'],
    [
      'ID',
      'FormID',
      'Name',
      'SortKey',
      'Descriptions',
      'ImageText',
      'Background',
      'Size',
      'FontSize',
    ],
    ['SortKey', 'Name', 'Descriptions', 'ImageText'],
    ['IOSpoolField', 'IOSpoolStyle'],
  ),
  IOSpoolStyle: descriptor('System/Function/IOSpool/IOSpoolStyle', [], ['Value'], []),
  IOSpoolField: descriptor(
    'System/Function/IOSpool/IOSpoolField',
    [],
    ['Name', 'Label', 'Descriptions', 'SortKey'],
    ['Name', 'Label', 'Descriptions'],
  ),
  IOTable: descriptor(
    'System/Function/IOTable',
    ['ID'],
    [
      'ID',
      'Position',
      'NameExtension',
      'SortKey',
      'Descriptions',
      'TableID',
      'OpC',
      'OpR',
      'OpU',
      'OpD',
    ],
    ['SortKey', 'NameExtension', 'Descriptions'],
    ['IOTableField'],
  ),
  IOTableField: descriptor(
    'System/Function/IOTable/IOTableField',
    ['FieldID'],
    ['FieldID', 'Descriptions'],
    ['Descriptions'],
  ),
} as const;

// DataType already has a canonical collection. Never introduce a second authority.
export const nativeDataTypeDescriptor = descriptor(
  'System/DataType',
  ['ID'],
  ['ID', 'Name', 'BasicType', 'SortKey', 'Length', 'Decimal', 'SQLExpression', 'Descriptions'],
  ['SortKey', 'Name', 'Descriptions'],
);

export type NativeDefinitionKind = keyof typeof nativeDefinitionDescriptors;
export type NativeDefinition = {
  [K in NativeDefinitionKind]: {
    id: string;
    kind: K;
    parentId: string;
    /** Imported source node identity, independent of business ID and array order. */
    sourceId?: string;
    /** Source node to clone on overlay export (copy, not an owner identity). */
    templateSourceId?: string;
    /** Owner-level migration marker: absent in saves that kept styles only in sourceTree. */
    ioCanvasVersion?: 1;
    /** Web-only provenance for a complete selective-import drawing block. */
    flowMergeBatch?: { id: string; size: number };
    attributes: Partial<
      Record<(typeof nativeDefinitionDescriptors)[K]['attributes'][number], string>
    >;
  };
}[NativeDefinitionKind];

const identity = z.string().min(1).max(256);
/** XML 1.0 Char production; isolated UTF-16 surrogates are not XML characters. */
export function isNativeXmlText(text: string): boolean {
  for (const character of text) {
    const code = character.codePointAt(0)!;
    if (
      !(
        code === 9 ||
        code === 10 ||
        code === 13 ||
        (code >= 0x20 && code <= 0xd7ff) ||
        (code >= 0xe000 && code <= 0xfffd) ||
        (code >= 0x10000 && code <= 0x10ffff)
      )
    )
      return false;
  }
  return true;
}
const entryIdentity = identity.refine(
  (value) =>
    value !== '$system' && !value.startsWith('function:') && !value.startsWith('source-function:'),
  'Reserved native parent identity',
);
const variants = Object.entries(nativeDefinitionDescriptors).map(([kind, spec]) =>
  z
    .object({
      id: entryIdentity,
      kind: z.literal(kind),
      // '$system', a canonical native-definition ID, or a Function anchor.
      parentId: identity,
      sourceId: identity.optional(),
      templateSourceId: identity.optional(),
      ...(kind === 'IOPanel' || kind === 'IOSpool'
        ? { ioCanvasVersion: z.literal(1).optional() }
        : {}),
      ...(kind === 'DataflowNode' || kind === 'DataflowLine'
        ? {
            flowMergeBatch: z
              .object({ id: identity, size: z.number().int().min(1).max(100000) })
              .strict()
              .optional(),
          }
        : {}),
      attributes: z
        .object(
          Object.fromEntries(
            spec.attributes.map((name) => [
              name,
              z.string().max(5_000_000).refine(isNativeXmlText, 'Invalid XML character').optional(),
            ]),
          ),
        )
        .strict(),
    })
    .strict(),
);
export const nativeDefinitionSchema = z.union(variants) as z.ZodType<NativeDefinition>;
export const nativeDefinitionsSchema = z
  .object({
    format: z.literal(1),
    entries: z.array(nativeDefinitionSchema).max(100_000),
  })
  .strict()
  .superRefine(({ entries }, ctx) => {
    const ids = new Set<string>();
    const sources = new Set<string>();
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    entries.forEach((entry, index) => {
      if (
        ['Department', 'TaskType', 'TableType', 'FunctionType'].includes(entry.kind) &&
        !entry.sourceId
      ) {
        const nativeId = (entry.attributes as Record<string, string | undefined>).ID;
        if (nativeId !== undefined && !/^[A-Za-z0-9_-]{1,128}$/.test(nativeId))
          ctx.addIssue({
            code: 'custom',
            path: ['entries', index, 'attributes', 'ID'],
            message: 'Invalid classification ID',
          });
        if (
          nativeId &&
          entries.some(
            (other, i) =>
              i !== index &&
              other.kind === entry.kind &&
              (other.attributes as Record<string, string | undefined>).ID === nativeId,
          )
        )
          ctx.addIssue({
            code: 'custom',
            path: ['entries', index, 'attributes', 'ID'],
            message: 'Duplicate classification ID',
          });
      }
      const error = (message: string) =>
        ctx.addIssue({ code: 'custom', path: ['entries', index], message });
      if (ids.has(entry.id)) error('Duplicate native definition identity');
      ids.add(entry.id);
      if (entry.sourceId && sources.has(entry.sourceId)) error('Duplicate native source identity');
      if (entry.sourceId) sources.add(entry.sourceId);
      const parentKind = nativeDefinitionDescriptors[entry.kind].path.split('/').at(-2)!;
      if (parentKind === 'System') {
        if (entry.parentId !== '$system') error('Expected System parent');
      } else if (parentKind === 'Function') {
        if (
          !entry.parentId.startsWith('source-function:') &&
          !entry.parentId.startsWith('function:')
        )
          error('Expected Function parent');
      } else if (byId.get(entry.parentId)?.kind !== parentKind)
        error('Missing or invalid native parent');
    });
  });
export type NativeDefinitions = z.infer<typeof nativeDefinitionsSchema>;

export function projectNativeDefinitions(tree: XmlNode): NativeDefinitions {
  // Only a native System root has projectable paths. Older drafts may retain
  // an opaque source snapshot instead; leave it intact and project nothing.
  if (tree?.name !== 'System') return { format: 1, entries: [] };
  const entries: NativeDefinition[] = [];
  const walk = (node: XmlNode, path: string, parentId: string) => {
    const spec = nativeDefinitionDescriptors[node.name as NativeDefinitionKind];
    let nextParent = parentId;
    if (spec && spec.path === path) {
      nextParent = `native:${node.id}`;
      entries.push(
        nativeDefinitionSchema.parse({
          id: nextParent,
          kind: node.name,
          parentId,
          sourceId: node.id,
          ...(node.name === 'IOPanel' || node.name === 'IOSpool' ? { ioCanvasVersion: 1 } : {}),
          attributes: Object.fromEntries(
            spec.attributes
              .filter((key) => Object.hasOwn(node.attributes, key))
              .map((key) => [key, node.attributes[key]]),
          ),
        }),
      );
    } else if (path === 'System/Function') nextParent = `source-function:${node.id}`;
    for (const child of node.children) walk(child, `${path}/${child.name}`, nextParent);
  };
  walk(tree, tree.name, '$system');
  return nativeDefinitionsSchema.parse({ format: 1, entries });
}

/** Explicit migration for persisted designs predating the projection. Source remains immutable. */
export function nativeDefinitionsOf(document: {
  nativeDefinitions?: NativeDefinitions;
  sourceTree: string;
  kind: string;
}): NativeDefinitions {
  if (document.nativeDefinitions) {
    nativeDefinitionsSchema.parse(document.nativeDefinitions);
    const backfilled = backfillBoundarySetting(document.nativeDefinitions, document.sourceTree);
    const { entries } = backfilled;
    if (
      document.kind !== 'design' ||
      !document.sourceTree ||
      !entries.some(
        (entry) =>
          (entry.kind === 'IOPanel' || entry.kind === 'IOSpool') &&
          !entry.ioCanvasVersion &&
          (entry.sourceId || entry.templateSourceId),
      )
    )
      return backfilled;
    const original = projectNativeDefinitions(JSON.parse(document.sourceTree) as XmlNode).entries;
    const bySource = new Map(original.map((entry) => [entry.sourceId, entry]));
    const groupByParent = (definitions: NativeDefinition[]) => {
      const groups = new Map<string, NativeDefinition[]>();
      for (const child of definitions) {
        const siblings = groups.get(child.parentId) ?? [];
        siblings.push(child);
        groups.set(child.parentId, siblings);
      }
      return groups;
    };
    const fromParent = groupByParent(original);
    const toParent = groupByParent(entries);
    const before = new Map<string, NativeDefinition[]>();
    const after = new Map<string, NativeDefinition[]>();
    const next = entries.map((entry): NativeDefinition => {
      if ((entry.kind !== 'IOPanel' && entry.kind !== 'IOSpool') || entry.ioCanvasVersion)
        return entry;
      const source = bySource.get(entry.sourceId ?? entry.templateSourceId);
      if (!source || (source.kind !== 'IOPanel' && source.kind !== 'IOSpool')) return entry;
      const siblings = fromParent.get(source.id) ?? [];
      const children = toParent.get(entry.id) ?? [];
      const currentChildren = new Map(
        children.map((child) => [child.sourceId ?? child.templateSourceId, child]),
      );
      let nextChild: NativeDefinition | undefined;
      for (let i = siblings.length - 1; i >= 0; i--) {
        const style = siblings[i]!;
        const existing = currentChildren.get(style.sourceId);
        if (existing) {
          nextChild = existing;
          continue;
        }
        if (style.kind !== 'IOPanelStyle' && style.kind !== 'IOSpoolStyle') continue;
        const destination = nextChild ? before : after;
        const anchor = nextChild?.id ?? children.at(-1)?.id ?? entry.id;
        const migrated = entry.sourceId
          ? { ...style, parentId: entry.id }
          : {
              ...style,
              id: `io-style:${i}:${entry.id}`,
              parentId: entry.id,
              sourceId: undefined,
              templateSourceId: style.sourceId,
            };
        const group = destination.get(anchor) ?? [];
        group.push(migrated);
        destination.set(anchor, group);
      }
      const formId = source.attributes.FormID;
      return {
        ...entry,
        ioCanvasVersion: 1,
        attributes: { ...(formId !== undefined ? { FormID: formId } : {}), ...entry.attributes },
      };
    });
    return nativeDefinitionsSchema.parse({
      format: 1,
      entries: next.flatMap((entry) => [
        ...(before.get(entry.id)?.reverse() ?? []),
        entry,
        ...(after.get(entry.id)?.reverse() ?? []),
      ]),
    });
  }
  if (document.kind !== 'design' || !document.sourceTree) return { format: 1, entries: [] };
  return projectNativeDefinitions(JSON.parse(document.sourceTree) as XmlNode);
}

/**
 * Early format-1 projections left BoundarySetting in the source. Backfill it
 * before canonical editing or overlay export; an explicit value always wins.
 */
function backfillBoundarySetting(
  definitions: NativeDefinitions,
  sourceTree: string,
): NativeDefinitions {
  const needsBoundarySetting = definitions.entries.some(
    (entry) =>
      entry.kind === 'SubjectArea' &&
      entry.attributes.BoundarySetting === undefined &&
      (entry.sourceId || entry.templateSourceId),
  );
  if (!sourceTree || !needsBoundarySetting) return definitions;
  const tree = JSON.parse(sourceTree) as XmlNode;
  const settings = new Map(
    tree.children
      .filter((node) => node.name === 'SubjectArea')
      .map((node) => [node.id, node.attributes.BoundarySetting]),
  );
  return {
    ...definitions,
    entries: definitions.entries.map((entry) => {
      if (entry.kind !== 'SubjectArea' || entry.attributes.BoundarySetting !== undefined)
        return entry;
      const setting = settings.get(entry.sourceId ?? entry.templateSourceId ?? '');
      return setting === undefined
        ? entry
        : { ...entry, attributes: { ...entry.attributes, BoundarySetting: setting } };
    }),
  };
}

export function newNativeDefinition<K extends NativeDefinitionKind>(
  kind: K,
  parentId: string,
  attributes: Extract<NativeDefinition, { kind: K }>['attributes'] = {},
  id = crypto.randomUUID(),
): Extract<NativeDefinition, { kind: K }> {
  return nativeDefinitionSchema.parse({ id, kind, parentId, attributes }) as Extract<
    NativeDefinition,
    { kind: K }
  >;
}

/** Projection deliberately excludes unknown XML. Inspect both immutable source and copy
 * template before treating a descriptor-backed definition as disposable/empty. Missing or
 * ambiguous provenance fails closed, rather than turning uninspectable metadata into absence. */
export function nativeDefinitionHasUnmanagedMetadata(
  document: { sourceTree: string },
  entry: NativeDefinition,
): boolean {
  const spec = nativeDefinitionDescriptors[entry.kind];
  const knownAttributes: readonly string[] = spec.attributes;
  if (Object.keys(entry.attributes).some((name) => !knownAttributes.includes(name))) return true;
  const identities = [
    ...new Set([entry.sourceId, entry.templateSourceId].filter((id): id is string => !!id)),
  ];
  if (!identities.length) return false;
  try {
    const root = JSON.parse(document.sourceTree) as XmlNode;
    const nodes: XmlNode[] = [];
    const visit = (node: XmlNode, depth: number) => {
      if (depth > 64) throw new Error('Invalid source depth');
      if (identities.includes(node.id)) nodes.push(node);
      for (const child of node.children) visit(child, depth + 1);
    };
    visit(root, 0);
    return identities.some((id) => {
      const matches = nodes.filter((node) => node.id === id);
      if (matches.length !== 1 || matches[0]!.name !== entry.kind) return true;
      const node = matches[0]!;
      return (
        Object.keys(node.attributes).some((name) => !knownAttributes.includes(name)) ||
        node.children.some((child) => !(spec.children as readonly string[]).includes(child.name)) ||
        !!node.text.trim() ||
        !!node.content?.some((part) => typeof part !== 'string' && !('nodeId' in part))
      );
    });
  } catch {
    return true;
  }
}

export function nativeDefinitionScanAttributes(entry: NativeDefinition): readonly string[] {
  const spec = nativeDefinitionDescriptors[entry.kind];
  const attrs: Record<string, string | undefined> = entry.attributes;
  return spec.scan.filter(
    (name) =>
      !(
        spec.exclude &&
        attrs[spec.exclude.attribute] === spec.exclude.equals &&
        (spec.exclude.scan as readonly string[]).includes(name)
      ),
  );
}
