import { modelDocumentSchema, type ModelDocument } from './application';
import { caseInsensitiveSpans, type SearchSpan } from './modeler-search';
import { maintenanceLogsOf } from './model-maintenance';
import { decodeLegacyEol, encodeLegacyEol, systemContentOf } from './system-content';
import { replaceScannedCanvasText } from './modeler-io-canvas';
import { modelerExtensionText } from './modeler-extension-text';
import { saveSubsystem } from './modeler-subsystems';
import { editERSample, erSampleBoxes, sampleFrame } from './modeler-er-samples';
import {
  nativeDefinitionsOf,
  nativeDefinitionScanAttributes,
  isNativeXmlText,
} from './native-definitions';

/** Addresses are ID chains, not positions. Identity and reference fields are never scan-editable. */
export type ScanAddress = { collection: string; ids: string[]; attribute: string; native: string };
export type ScanEntry = { address: ScanAddress; label: string; text: string };
export type ScanHit = ScanEntry & SearchSpan & { matched: string; documentId: string };
export type ScanSelection = { address: ScanAddress; start: number; end: number; matched: string };
export type ScanPreview = {
  documentId: string;
  snapshot: string;
  query: string;
  replacement: string;
  sensitive: boolean;
  changes: { address: ScanAddress; before: string; after: string; occurrences: number }[];
  selected: ScanSelection[];
};

// DialogScan.java jButtonStartScan_actionPerformed: every scanAttribute call, including
// nested types. Native definitions use descriptor-backed canonical attributes.
export const nativeScanAttributes: Record<string, readonly string[]> = {
  System: ['Name', 'Descriptions'],
  Department: ['SortKey', 'Name', 'Descriptions'],
  TaskType: ['SortKey', 'Name', 'Descriptions'],
  TableType: ['SortKey', 'Name', 'Descriptions'],
  DataType: ['SortKey', 'Name', 'Descriptions'],
  FunctionType: ['SortKey', 'Name', 'Descriptions'],
  Terms: ['SortKey', 'Header', 'Descriptions'],
  MaintenanceLog: ['SortKey', 'Headder', 'Descriptions'],
  SubjectArea: ['SortKey', 'Name', 'Descriptions'],
  DataflowNode: ['Name', 'NameExt', 'Descriptions'],
  DataflowLine: ['Name', 'NameExt'],
  Role: ['SortKey', 'Name', 'Descriptions'],
  Task: ['SortKey', 'Name', 'Event', 'Descriptions'],
  TaskAction: ['ExecuteIf', 'Label', 'Descriptions'],
  TaskFunctionIO: ['Operations'],
  Subsystem: ['Name', 'Descriptions', 'DatamodelDescriptions', 'DatamodelDescription'],
  SubsystemTable: ['Instance'],
  Table: ['Name', 'SortKey', 'Alias', 'SynchFile', 'Descriptions'],
  TableField: ['Name', 'Alias', 'Descriptions', 'Default'],
  Relationship: ['ExistWhen1', 'ExistWhen2'],
  Function: ['SortKey', 'Name', 'Summary', 'Parameters', 'Return', 'DocFile', 'Descriptions'],
  FunctionUsedByThis: ['LaunchEvent'],
  IOPanel: ['SortKey', 'Name', 'Descriptions', 'ImageText'],
  IOPanelField: ['Name', 'Label', 'Descriptions'],
  IOWebPage: ['SortKey', 'Name', 'Descriptions', 'FileName'],
  IOWebPageField: ['Name', 'Label', 'Descriptions'],
  IOSpool: ['SortKey', 'Name', 'Descriptions', 'ImageText'],
  IOSpoolField: ['Name', 'Label', 'Descriptions'],
  IOTable: ['SortKey', 'NameExtension', 'Descriptions'],
  IOTableField: ['Descriptions'],
};
/** One catalogue for initial scope and visible controls; web-only projections are not native scan kinds. */
export const modelerScanScopes = [
  ...Object.keys(nativeScanAttributes),
  'NativeExtension',
  'TableKey',
  'TableKeyField',
  'Reference',
  'ERSample',
  'Menu',
  'MenuOption',
  'WebScript',
  'WebDetail',
  'WebGroup',
] as const;

type Node = Record<string, unknown>;
type Menu = ModelDocument['menus'][number];
const addressedMenus = (document: ModelDocument) =>
  unique(
    document.menus.map((item) => ({
      id: item.sourceNodeId ? `source:${item.sourceNodeId}` : item.id,
      item,
    })),
  );
const optionId = (item: NonNullable<Menu['options']>[number]) =>
  item.sourceNodeId ? `source:${item.sourceNodeId}` : item.identity;
const addressedRelations = (document: ModelDocument) =>
  unique(
    document.relationships.map((item) => ({
      id: item.sourceNodeId ? `source:${item.sourceNodeId}` : item.id,
      item,
    })),
  );
const keyId = (item: ModelDocument['tables'][number]['keys'][number]) =>
  item.sourceNodeId ? `source:${item.sourceNodeId}` : item.id;
const instanceId = (item: ModelDocument['diagrams'][number]['nodes'][number]) =>
  item.sourceNodeId ? `source:${item.sourceNodeId}` : item.table;
// Bookmark identity is independent of duplicate/missing business IDs and array order.
const addressedKeys = (items: ModelDocument['tables'][number]['keys']) =>
  unique(
    items.flatMap((item) => {
      const id = keyId(item);
      return id ? [{ id, item }] : [];
    }),
  );
const addressedInstances = (items: ModelDocument['diagrams'][number]['nodes']) =>
  unique(items.map((item) => ({ id: instanceId(item), item })));
const nativeSubsystem = (document: ModelDocument, group: ModelDocument['groups'][number]) =>
  document.kind === 'design' &&
  (!!group.attributes ||
    !!group.sourceNodeId ||
    document.diagrams.some((diagram) => diagram.id === group.id));
type Diagram = ModelDocument['diagrams'][number];
type Box = Diagram['nodes'][number];
function scanDiagramBoxes(document: ModelDocument, diagram: Diagram): Box[] {
  try {
    return erSampleBoxes(document, diagram);
  } catch {
    // No recoverable source addresses; canonical box fields are still editable.
    return diagram.nodes;
  }
}
const addressedSamples = (node: Box) =>
  unique(
    (node.samples ?? []).flatMap((row, index) => {
      const frame = sampleFrame(row.sortKey);
      const id = row.sourceId
        ? `source:${row.sourceId}`
        : frame === undefined
          ? ''
          : `frame:${frame}`;
      return id ? [{ id, row, index }] : [];
    }),
  );
const proseAttrs = (attributes?: Record<string, string>) =>
  Object.fromEntries(
    Object.keys(attributes ?? {})
      .filter((name) =>
        /^(?:(?:[A-Za-z]+)?(?:Description|Descriptions|Remarks|Label|Summary)|Text)$/.test(name),
      )
      .map((name) => [name, `@${name}`]),
  );
const key = (address: ScanAddress) => JSON.stringify(address);
function unique<T extends { id: string }>(values: readonly T[]): T[] {
  const counts = new Map<string, number>();
  for (const value of values) counts.set(value.id, (counts.get(value.id) ?? 0) + 1);
  return values.filter((value) => counts.get(value.id) === 1);
}

/** Stable, unambiguous canonical node identities, including nodes with no scanned text. */
export function scanBookmarkOwners(document: ModelDocument): ScanAddress[] {
  const owners = new Map<string, ScanAddress>();
  const put = (address: ScanAddress) => {
    const id = JSON.stringify([address.collection, address.ids]);
    if (!owners.has(id)) owners.set(id, address);
  };
  for (const entry of scanEntries(document)) put(entry.address);
  try {
    for (const entry of nativeDefinitionsOf(document).entries)
      put({ collection: 'nativeDefinitions', ids: [entry.id], attribute: '', native: entry.kind });
  } catch {
    /* Invalid old provenance has no safe address. */
  }
  for (const diagram of unique(document.diagrams))
    put({ collection: 'diagrams', ids: [diagram.id], attribute: '', native: 'Subsystem' });
  for (const table of unique(document.tables)) {
    for (const { id, item } of addressedKeys(table.keys)) {
      put({ collection: 'keys', ids: [table.id, id], attribute: '', native: 'TableKey' });
      for (const { id: field } of unique(item.fields.map((id) => ({ id }))))
        put({
          collection: 'keyComponents',
          ids: [table.id, id, field],
          attribute: '',
          native: 'TableKeyField',
        });
    }
    for (const reference of unique(table.references))
      put({
        collection: 'references',
        ids: [table.id, reference.id],
        attribute: '',
        native: 'Reference',
      });
  }
  for (const relation of addressedRelations(document))
    put({ collection: 'relationships', ids: [relation.id], attribute: '', native: 'Relationship' });
  for (const { id, item } of addressedMenus(document)) {
    put({ collection: 'menus', ids: [id], attribute: '', native: 'Menu' });
    for (const { id: child } of unique(
      (item.options ?? []).flatMap((option) => {
        const id = optionId(option);
        return id ? [{ id }] : [];
      }),
    ))
      put({ collection: 'menuOptions', ids: [id, child], attribute: '', native: 'MenuOption' });
  }
  return [...owners.values()];
}

/** Enumerate only canonical values with a verified, reversible path to a draft editor. */
export function scanEntries(document: ModelDocument): ScanEntry[] {
  const entries: ScanEntry[] = [];
  const add = (
    collection: string,
    ids: string[],
    label: string,
    node: Node,
    fields: Record<string, string>,
    native: string,
  ) => {
    for (const [attribute, source] of Object.entries(fields)) {
      const attrs = node.attributes as Record<string, string> | undefined;
      const raw = source.startsWith('@')
        ? (attrs?.[source.slice(1)] ?? (collection === 'nativeDefinitions' ? '' : undefined))
        : node[source];
      if (typeof raw === 'string')
        entries.push({
          address: {
            collection,
            ids,
            attribute: source.startsWith('@') ? source : attribute,
            native,
          },
          label,
          text: source === '@ImageText' ? decodeLegacyEol(raw) : raw,
        });
    }
  };
  add(
    'system',
    [],
    'System',
    { name: document.name, ...systemContentOf(document) },
    {
      name: 'name',
      description: 'description',
      version: 'version',
      refFiles: 'refFiles',
      docFileFormat: 'docFileFormat',
    },
    'System',
  );
  for (const term of unique(systemContentOf(document).terms))
    add(
      'terms',
      [term.id],
      `Terms ${term.header} (${term.id})`,
      term,
      {
        header: 'header',
        description: 'description',
        sortKey: 'sortKey',
        htmlFileName: 'htmlFileName',
      },
      'Terms',
    );
  try {
    for (const log of unique(maintenanceLogsOf(document)))
      add(
        'maintenanceLogs',
        [log.id],
        `MaintenanceLog ${log.headder} (${log.id})`,
        log,
        { headder: 'headder', description: 'description', sortKey: 'sortKey' },
        'MaintenanceLog',
      );
  } catch {
    /* Corrupt retained tree has no safe address. */
  }
  for (const domain of unique(
    (document.domains?.entries ?? []).map((item) => ({
      ...item,
      id: item.sourceId ? `source:${item.sourceId}` : item.id,
    })),
  ))
    add(
      'domains',
      [domain.id],
      `DataType ${domain.name} (${domain.id})`,
      domain,
      {
        name: 'name',
        sqlExpression: 'sqlExpression',
        sortKey: '@SortKey',
        description: '@Descriptions',
      },
      'DataType',
    );
  for (const table of unique(document.tables)) {
    add(
      'tables',
      [table.id],
      `Table ${table.name} (${table.id})`,
      table,
      {
        name: 'name',
        description: 'description',
        sortKey: '@SortKey',
        alias: '@Alias',
        synchFile: '@SynchFile',
      },
      'Table',
    );
    for (const field of unique(table.fields))
      add(
        'fields',
        [table.id, field.id],
        `TableField ${table.id}/${field.id}`,
        field,
        { name: 'name', description: 'description', alias: '@Alias', default: '@Default' },
        'TableField',
      );
    for (const { id, item } of addressedKeys(table.keys)) {
      add(
        'keys',
        [table.id, id],
        `TableKey ${table.id}/${id}`,
        item,
        { sortKey: 'sortKey', ...proseAttrs(item.attributes) },
        'TableKey',
      );
      for (const component of unique(
        (item.components ?? []).map((part) => ({ ...part, id: part.field })),
      ))
        add(
          'keyComponents',
          [table.id, id, component.id],
          `TableKeyField ${table.id}/${id}/${component.id}`,
          component,
          proseAttrs(component.attributes),
          'TableKeyField',
        );
    }
    for (const reference of unique(table.references))
      add(
        'references',
        [table.id, reference.id],
        `Refer ${table.id}/${reference.alias}`,
        reference,
        proseAttrs(reference.attributes),
        'Reference',
      );
    for (const script of unique(table.scripts))
      add(
        'tableScripts',
        [table.id, script.id],
        `Table script ${table.id}/${script.id}`,
        script,
        { name: 'name', event: 'event', phase: 'phase', text: 'text' },
        'WebScript',
      );
  }
  for (const { id, item: relationship } of addressedRelations(document))
    add(
      'relationships',
      [id],
      `Relationship ${relationship.id} (${relationship.from} → ${relationship.to})${relationship.sourceNodeId ? ` · ${relationship.sourceNodeId}` : ''}`,
      relationship,
      { existWhen1: '@ExistWhen1', existWhen2: '@ExistWhen2' },
      'Relationship',
    );
  for (const fn of unique(document.functions)) {
    add(
      'functions',
      [fn.id],
      `Function ${fn.name} (${fn.id})`,
      fn,
      {
        name: 'name',
        description: 'description',
        sortKey: '@SortKey',
        summary: '@Summary',
        parameters: '@Parameters',
        return: '@Return',
        docFile: '@DocFile',
      },
      'Function',
    );
    for (const script of unique(fn.scripts))
      add(
        'functionScripts',
        [fn.id, script.id],
        `Function script ${fn.id}/${script.id}`,
        script,
        { name: 'name', event: 'event', phase: 'phase', text: 'text' },
        'WebScript',
      );
    for (const detail of unique(fn.details)) {
      add(
        'details',
        [fn.id, detail.id],
        `Function detail ${fn.id}/${detail.id}`,
        detail,
        { name: 'name', description: '@Descriptions' },
        'WebDetail',
      );
      for (const script of unique(detail.scripts))
        add(
          'detailScripts',
          [fn.id, detail.id, script.id],
          `Detail script ${fn.id}/${detail.id}/${script.id}`,
          script,
          { name: 'name', event: 'event', phase: 'phase', text: 'text' },
          'WebScript',
        );
    }
  }
  for (const script of unique(document.scripts))
    add(
      'scripts',
      [script.id],
      `Script ${script.id}`,
      script,
      { name: 'name', event: 'event', phase: 'phase', text: 'text' },
      'WebScript',
    );
  for (const diagram of unique(document.diagrams)) {
    if (
      !document.groups.some((group) => group.id === diagram.id && nativeSubsystem(document, group))
    )
      add(
        'diagrams',
        [diagram.id],
        `Subsystem ${diagram.name} (${diagram.id})`,
        diagram,
        {
          name: 'name',
          description: '@Descriptions',
          datamodelDescription: '@DatamodelDescription',
          datamodelDescriptions: '@DatamodelDescriptions',
        },
        'Subsystem',
      );
    for (const { id, item: node } of addressedInstances(scanDiagramBoxes(document, diagram))) {
      add(
        'diagramNodes',
        [diagram.id, id],
        `SubsystemTable ${diagram.id}/${node.table} (${node.instance || id})`,
        node,
        { instance: 'instance' },
        'SubsystemTable',
      );
      for (const { id: sampleId, row } of addressedSamples(node))
        add(
          'erSamples',
          [diagram.id, id, sampleId],
          `ER ${diagram.id}/${node.table} — ${row.sortKey ?? sampleId}`,
          { text: decodeLegacyEol(row.text ?? '') },
          { text: 'text' },
          'ERSample',
        );
    }
  }
  for (const { id, item: menu } of addressedMenus(document)) {
    add(
      'menus',
      [id],
      `Menu ${menu.id}`,
      menu,
      { name: 'name', ...proseAttrs(menu.attributes) },
      'Menu',
    );
    for (const { id: child, item } of unique(
      (menu.options ?? []).flatMap((option) => {
        const id = optionId(option);
        return id ? [{ id, item: option }] : [];
      }),
    ))
      add(
        'menuOptions',
        [id, child],
        `Menu option ${menu.id}/${item.optionName ?? child}`,
        item,
        { optionName: 'optionName', ...proseAttrs(item.attributes) },
        'MenuOption',
      );
  }
  for (const group of unique(document.groups)) {
    const native = nativeSubsystem(document, group);
    const diagram = document.diagrams.find((item) => item.id === group.id);
    add(
      'groups',
      [group.id],
      `${native ? 'Subsystem' : 'WebGroup'} ${group.name} (${group.id})`,
      native
        ? {
            description: '',
            sortKey: '',
            ...group,
            attributes: { ...diagram?.attributes, ...group.attributes },
          }
        : group,
      native
        ? {
            name: 'name',
            description: 'description',
            sortKey: 'sortKey',
            datamodelDescription: '@DatamodelDescription',
            datamodelDescriptions: '@DatamodelDescriptions',
          }
        : { name: 'name' },
      native ? 'Subsystem' : 'WebGroup',
    );
  }
  try {
    for (const entry of nativeDefinitionsOf(document).entries) {
      const attributes: Record<string, string | undefined> = entry.attributes;
      add(
        'nativeDefinitions',
        [entry.id],
        `${entry.kind} ${attributes.Name ?? entry.id}`,
        entry,
        Object.fromEntries(nativeDefinitionScanAttributes(entry).map((name) => [name, `@${name}`])),
        entry.kind,
      );
    }
  } catch {
    /* Invalid old provenance has no safe address. */
  }
  try {
    for (const entry of modelerExtensionText(document))
      entries.push({
        address: {
          collection: 'nativeExtension',
          ids: [entry.sourceId],
          attribute: entry.slot,
          native: 'NativeExtension',
        },
        label: entry.label,
        text: entry.text,
      });
  } catch {
    /* Corrupt retained provenance has no safe address. */
  }
  return entries;
}

export function scanHits(
  document: ModelDocument,
  query: string,
  sensitive = false,
  scope?: readonly string[],
): ScanHit[] {
  if (!query) return [];
  return scanEntries(document)
    .filter((entry) => !scope || scope.includes(entry.address.native))
    .flatMap((entry) => {
      const spans = sensitive
        ? literalSpans(entry.text, query)
        : caseInsensitiveSpans(entry.text.replaceAll('ς', 'σ'), query.replaceAll('ς', 'σ'));
      return spans.map((span) => ({
        ...entry,
        ...span,
        matched: entry.text.slice(span.start, span.end),
        documentId: document.id,
      }));
    });
}
function literalSpans(text: string, query: string): SearchSpan[] {
  const spans: SearchSpan[] = [];
  for (let pos = 0; (pos = text.indexOf(query, pos)) >= 0; pos += query.length)
    spans.push({ start: pos, end: pos + query.length });
  return spans;
}
export function resolveScanHit(
  document: ModelDocument,
  query: string,
  hit: ScanHit,
  sensitive = false,
): boolean {
  return (
    document.id === hit.documentId &&
    scanHits(document, query, sensitive).some(
      (current) =>
        key(current.address) === key(hit.address) &&
        current.start === hit.start &&
        current.end === hit.end &&
        current.matched === hit.matched,
    )
  );
}

function nodeFor(document: ModelDocument, address: ScanAddress): Node | undefined {
  const [a, b, c] = address.ids;
  const one = <T extends { id: string }>(items: readonly T[], id: string | undefined) =>
    items.filter((item) => item.id === id).length === 1
      ? items.find((item) => item.id === id)
      : undefined;
  const table = one(document.tables, a);
  const fn = one(document.functions, a);
  const detail = fn && one(fn.details, b);
  const diagram = one(document.diagrams, a);
  switch (address.collection) {
    case 'nativeDefinitions':
      // The edit draft already contains the migrated projection. Looking it up through
      // nativeDefinitionsOf again could return a detached entry from a backfill.
      return one(document.nativeDefinitions?.entries ?? [], a) as Node | undefined;
    case 'system':
      return document as Node;
    case 'terms':
      return one(systemContentOf(document).terms, a) as Node | undefined;
    case 'maintenanceLogs':
      try {
        return one(maintenanceLogsOf(document), a) as Node | undefined;
      } catch {
        return;
      }
    case 'domains': {
      const domains = (document.domains?.entries ?? []).filter(
        (item) => (item.sourceId ? `source:${item.sourceId}` : item.id) === a,
      );
      return domains.length === 1 ? (domains[0] as Node) : undefined;
    }
    case 'tables':
      return table as Node | undefined;
    case 'fields':
      return table && (one(table.fields, b) as Node | undefined);
    case 'tableScripts':
      return table && (one(table.scripts, b) as Node | undefined);
    case 'relationships':
      return one(addressedRelations(document), a)?.item as Node | undefined;
    case 'functions':
      return fn as Node | undefined;
    case 'functionScripts':
      return fn && (one(fn.scripts, b) as Node | undefined);
    case 'details':
      return detail as Node | undefined;
    case 'detailScripts':
      return detail && (one(detail.scripts, c) as Node | undefined);
    case 'scripts':
      return one(document.scripts, a) as Node | undefined;
    case 'diagrams':
      return diagram as Node | undefined;
    case 'diagramNodes':
      return diagram && (one(addressedInstances(diagram.nodes), b)?.item as Node | undefined);
    case 'groups':
      return one(document.groups, a) as Node | undefined;
    case 'keys':
      return table && (one(addressedKeys(table.keys), b)?.item as Node | undefined);
    case 'keyComponents': {
      const parts = (table && one(addressedKeys(table.keys), b)?.item.components) ?? [];
      return parts.filter((part) => part.field === c).length === 1
        ? (parts.find((part) => part.field === c) as Node)
        : undefined;
    }
    case 'references':
      return table && (one(table.references, b) as Node | undefined);
    case 'menus':
      return one(addressedMenus(document), a)?.item as Node | undefined;
    case 'menuOptions': {
      const options = one(addressedMenus(document), a)?.item.options ?? [];
      const matches = options.filter((option) => optionId(option) === b);
      return matches.length === 1 ? (matches[0] as Node) : undefined;
    }
  }
}
/** Only addresses currently enumerated by the canonical scan can be edited. */
export function editScanText(
  document: ModelDocument,
  address: ScanAddress,
  value: string,
): ModelDocument | null {
  return editText(document, address, value);
}
function editText(
  document: ModelDocument,
  address: ScanAddress,
  value: string,
  edits?: (SearchSpan & { text: string })[],
): ModelDocument | null {
  if (!isNativeXmlText(value)) return null;
  const entry = scanEntries(document).find((item) => key(item.address) === key(address));
  if (!entry) return null;
  if (entry.text === value) return document;
  if (address.collection === 'nativeExtension') {
    const sourceId = address.ids[0]!;
    const slot = address.attribute;
    const next = {
      ...document,
      modelerExtensionText: [
        ...(document.modelerExtensionText ?? []).filter(
          (patch) => patch.sourceId !== sourceId || patch.slot !== slot,
        ),
        { sourceId, slot, text: value },
      ],
    };
    return modelDocumentSchema.safeParse(next).success ? next : null;
  }
  if (address.collection === 'groups' && address.native === 'Subsystem') {
    const group = document.groups.find((item) => item.id === address.ids[0])!;
    const attr = address.attribute.slice(1);
    try {
      const saved = saveSubsystem(
        document,
        address.attribute.startsWith('@')
          ? { ...group, attributes: { ...group.attributes, [attr]: value } }
          : { ...group, [address.attribute]: value },
        group.id,
      );
      const next = address.attribute.startsWith('@')
        ? {
            ...saved,
            diagrams: saved.diagrams.map((item) =>
              item.id === group.id
                ? { ...item, attributes: { ...item.attributes, [attr]: value } }
                : item,
            ),
          }
        : saved;
      return modelDocumentSchema.safeParse(next).success ? next : null;
    } catch {
      return null;
    }
  }
  if (address.collection === 'nativeDefinitions' && address.attribute === '@ImageText') {
    try {
      return replaceScannedCanvasText(document, address.ids[0]!, value, edits);
    } catch {
      return null;
    }
  }
  if (address.collection === 'erSamples') {
    try {
      const [diagramId, boxId, id] = address.ids;
      const diagram = document.diagrams.find((item) => item.id === diagramId)!;
      const box = addressedInstances(erSampleBoxes(document, diagram)).find(
        (item) => item.id === boxId,
      )!.item;
      const sample = addressedSamples(box).find((item) => item.id === id)!;
      if (sample.row.sortKey === undefined) return null;
      return editERSample(document, diagram.id, box.table, sample.index, {
        sortKey: sample.row.sortKey,
        text: value,
      });
    } catch {
      return null;
    }
  }
  let next = structuredClone(document);
  if (address.collection === 'diagramNodes') {
    next = {
      ...next,
      diagrams: next.diagrams.map((diagram) =>
        diagram.id === address.ids[0]
          ? { ...diagram, nodes: scanDiagramBoxes(next, diagram) }
          : diagram,
      ),
    };
  }
  if (address.collection === 'nativeDefinitions')
    next.nativeDefinitions = nativeDefinitionsOf(next);
  let node = nodeFor(next, address);
  if (!node) return null;
  if (address.collection === 'system' && address.attribute !== 'name')
    node = next.system ?? (next.system = systemContentOf(next));
  if (address.collection === 'terms' && !next.system) {
    next.system = systemContentOf(next);
    node = nodeFor(next, address);
  }
  if (address.collection === 'maintenanceLogs' && !next.maintenanceLogs) {
    next.maintenanceLogs = maintenanceLogsOf(next);
    node = nodeFor(next, address);
  }
  if (!node) return null;
  if (address.attribute === 'name' && (!value.trim() || value.length > 240)) return null;
  if (address.attribute.startsWith('@')) {
    const attr = address.attribute.slice(1);
    const attributes = node.attributes as Record<string, string> | undefined;
    if (!attributes) return null;
    attributes[attr] = value;
  } else {
    node[address.attribute] = value;
    // The design writer distinguishes an omitted native description from an explicit edit.
    if (
      address.collection === 'functions' &&
      address.attribute === 'description' &&
      next.kind === 'design'
    )
      (node.attributes as Record<string, string>).Descriptions = encodeLegacyEol(value);
  }
  return modelDocumentSchema.safeParse(next).success ? next : null;
}
export function previewScanReplacement(
  document: ModelDocument,
  query: string,
  replacement: string,
  selected: readonly ScanSelection[],
  sensitive = false,
): ScanPreview | null {
  if (!query || !selected.length) return null;
  const hits = scanHits(document, query, sensitive);
  const grouped = new Map<string, { address: ScanAddress; before: string; spans: SearchSpan[] }>();
  const seen = new Set<string>();
  for (const selection of selected) {
    const identity = key(selection.address) + ':' + selection.start + ':' + selection.end;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const hit = hits.find(
      (row) =>
        key(row.address) === key(selection.address) &&
        row.start === selection.start &&
        row.end === selection.end &&
        row.matched === selection.matched,
    );
    if (!hit) return null;
    const group = grouped.get(key(hit.address)) ?? {
      address: hit.address,
      before: hit.text,
      spans: [],
    };
    group.spans.push({ start: hit.start, end: hit.end });
    grouped.set(key(hit.address), group);
  }
  let next = document;
  const changes: ScanPreview['changes'] = [];
  for (const group of grouped.values()) {
    const spans = group.spans.sort((a, b) => a.start - b.start || a.end - b.end);
    let after = '',
      from = 0;
    for (const span of spans) {
      if (span.start < from) return null;
      after += group.before.slice(from, span.start) + replacement;
      from = span.end;
    }
    after += group.before.slice(from);
    const updated = editText(
      next,
      group.address,
      after,
      spans.map((span) => ({ ...span, text: replacement })),
    );
    if (!updated) return null;
    next = updated;
    changes.push({
      address: group.address,
      before: group.before,
      after,
      occurrences: spans.length,
    });
  }
  return {
    documentId: document.id,
    snapshot: JSON.stringify(document),
    query,
    replacement,
    sensitive,
    changes,
    selected: [...selected],
  };
}
export function applyScanReplacement(
  document: ModelDocument,
  preview: ScanPreview,
  query: string,
  replacement: string,
  sensitive = false,
): ModelDocument | null {
  if (
    document.id !== preview.documentId ||
    JSON.stringify(document) !== preview.snapshot ||
    query !== preview.query ||
    replacement !== preview.replacement ||
    sensitive !== preview.sensitive ||
    !preview.changes.length
  )
    return null;
  const verified = previewScanReplacement(
    document,
    query,
    replacement,
    preview.selected,
    sensitive,
  );
  if (!verified || JSON.stringify(verified.changes) !== JSON.stringify(preview.changes))
    return null;
  let next = document;
  for (const change of preview.changes) {
    const current = scanEntries(next).find((entry) => key(entry.address) === key(change.address));
    if (!current || current.text !== change.before) return null;
    const spans = preview.selected.filter((row) => key(row.address) === key(change.address));
    const edits = [
      ...new Map(
        spans.map(({ start, end }) => [`${start}:${end}`, { start, end, text: replacement }]),
      ).values(),
    ].sort((a, b) => a.start - b.start || a.end - b.end);
    const updated = editText(next, change.address, change.after, edits);
    if (!updated) return null;
    next = updated;
  }
  return next;
}
