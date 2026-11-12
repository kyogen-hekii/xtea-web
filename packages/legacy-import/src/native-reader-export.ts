import { createHash } from 'node:crypto';
import {
  nativeDefinitionDescriptors,
  modelRelationDiagnostics,
  sourceField,
  systemFields,
  type ModelDocument,
  type XmlNode,
} from '@xtea/model';

// Both distribution Skeleton files declare 1.2; Driver DialogAbout.java:48.
// Modeler.java:6159 and Editor.java:2649 parse this before constructing any owners.
const formatVersion = '1.2';
const ioKinds = new Set(['IOPanel', 'IOSpool', 'IOWebPage', 'IOTable']);
const paths = new Set([
  ...[
    'Department',
    'TaskType',
    'TableType',
    'FunctionType',
    'DataType',
    'Terms',
    'MaintenanceLog',
    'SubjectArea',
    'Role',
    'Task',
    'Subsystem',
    'Table',
    'Function',
    'Relationship',
  ].map((kind) => `System/${kind}`),
  'System/SubjectArea/DataflowNode',
  'System/SubjectArea/DataflowLine',
  'System/Table/TableField',
  'System/Table/TableKey',
  ...[...ioKinds].map((kind) => `System/Function/${kind}`),
]);
const designReaderPaths = new Set([
  ...paths,
  ...Object.values(nativeDefinitionDescriptors).map((descriptor) => descriptor.path),
  'System/Subsystem/SubsystemTable',
  'System/Subsystem/SubsystemTable/Instance',
  'System/Subsystem/SubsystemRelationship',
  'System/Table/TableKey/TableKeyField',
  'System/Function/IOPanel/IOPanelStyle',
  'System/Function/IOSpool/IOSpoolStyle',
]);
const runtimeReaderPaths = new Set([
  ...['Subsystem', 'Table', 'Function', 'Menu', 'SubDB', 'PrintFont', 'MaintenanceLog'].map(
    (kind) => `System/${kind}`,
  ),
  'System/Menu/Option',
  ...['Field', 'Key', 'Refer', 'Script'].map((kind) => `System/Table/${kind}`),
  ...[
    'Field',
    'Column',
    'Filter',
    'BatchField',
    'Button',
    'Script',
    'Tab',
    'Phrase',
    'HeaderPhrase',
    'Detail',
  ].map((kind) => `System/Function/${kind}`),
  'System/Function/Tab/TabField',
  ...['Column', 'Filter', 'Button', 'Script'].map((kind) => `System/Function/Detail/${kind}`),
]);
function validateReaderScopes(all: Owner[], allowed: Set<string>, runtime: boolean) {
  const known = new Set([...allowed].map((path) => path.split('/').at(-1)));
  const global = new Set(
    runtime
      ? ['Subsystem', 'Table', 'Function', 'Menu', 'SubDB', 'PrintFont', 'MaintenanceLog']
      : [
          ...[...paths]
            .filter((path) => path.split('/').length === 2)
            .map((path) => path.split('/').at(-1)),
          // These nested kinds also have document-wide counters/indexes. Keys and
          // Function IO do not: Modeler.java:6341/20527 and 6392/8985 use owners.
          'TableField',
          'DataflowNode',
          'DataflowLine',
        ],
  );
  const localReaders: Record<string, string[]> = runtime
    ? {
        Option: ['Menu'],
        Field: ['Table', 'Function'],
        Key: ['Table'],
        Refer: ['Table'],
        Script: ['Table', 'Function'],
        Column: ['Function'],
        Filter: ['Function'],
        BatchField: ['Function'],
        Button: ['Function'],
        Tab: ['Function'],
        TabField: ['Tab'],
        Phrase: ['Function'],
        HeaderPhrase: ['Function'],
        Detail: ['Function'],
      }
    : {
        TableKey: ['Table'],
        IOPanel: ['Function'],
        IOSpool: ['Function'],
        IOWebPage: ['Function'],
        IOTable: ['Function'],
        TaskAction: ['Task'],
        TaskFunctionIO: ['TaskAction'],
        FunctionUsedByThis: ['Function'],
        SubsystemTable: ['Subsystem'],
        SubsystemRelationship: ['Subsystem'],
        Instance: ['SubsystemTable'],
        TableKeyField: ['TableKey'],
        IOPanelField: ['IOPanel'],
        IOSpoolField: ['IOSpool'],
        IOWebPageField: ['IOWebPage'],
        IOTableField: ['IOTable'],
        IOPanelStyle: ['IOPanel'],
        IOSpoolStyle: ['IOSpool'],
      };
  const consumedOwners = new Set<Owner>();
  for (const entry of all) {
    if (!known.has(entry.node.name)) continue;
    let consumed = global.has(entry.node.name);
    for (let parent = entry.parent; parent; parent = parent.parent)
      if (consumedOwners.has(parent) && localReaders[entry.node.name]?.includes(parent.node.name))
        consumed = true;
    // An opaque out-of-owner TableKey/IO is not an active reader owner for its
    // descendants either. Do not mistake nested extension names for live definitions.
    if (consumed) consumedOwners.add(entry);
    if (consumed && !allowed.has(entry.path))
      throw new Error(
        `Native reader would interpret ${entry.node.name} outside its documented scope: ${entry.path}`,
      );
  }
}
const integer = (value: string | undefined) =>
  value !== undefined &&
  /^[+-]?\d+$/.test(value) &&
  Number.isSafeInteger(Number(value)) &&
  Number(value) >= -2147483648 &&
  Number(value) <= 2147483647;

type Owner = { node: XmlNode; parent?: Owner; path: string };
function owners(root: XmlNode): Owner[] {
  const result: Owner[] = [];
  const walk = (node: XmlNode, parent?: Owner) => {
    const owner: Owner = { node, parent, path: parent ? `${parent.path}/${node.name}` : node.name };
    result.push(owner);
    node.children.forEach((child) => walk(child, owner));
  };
  walk(root);
  return result;
}

/** Whole-file reader contract, separate from feature-scoped XML overlays. Only documented
 * definition paths are rewritten. Imported native IDs are never repaired/renumbered silently.
 * New Web identities map deterministically into Java int IDs; all known references follow. */
export function prepareNativeReaderTree(document: ModelDocument, root: XmlNode): void {
  const version = root.attributes.FormatVersion ?? formatVersion;
  if (
    !/^\d+(?:\.\d+)?$/.test(version.trim()) ||
    !Number.isFinite(Math.fround(Number(version))) ||
    Number(version) <= 0 ||
    Math.fround(Number(version)) > Math.fround(Number(formatVersion))
  )
    throw new Error(
      `System FormatVersion must be a finite supported version (<= ${formatVersion})`,
    );
  root.attributes.FormatVersion = version;
  const all = owners(root);
  const original = document.sourceTree ? owners(JSON.parse(document.sourceTree) as XmlNode) : [];
  const originals = new Map(original.map((entry) => [entry.node.id, entry]));
  // Both editors dereference Subsystem immediately. Do not invent a user's application grouping.
  const subsystems = root.children.filter((node) => node.name === 'Subsystem');
  for (const node of root.children.filter((child) => ['Table', 'Function'].includes(child.name))) {
    const id = node.attributes.SubsystemID;
    if (!id || subsystems.filter((group) => group.attributes.ID === id).length !== 1)
      throw new Error(
        `${node.name} ${node.attributes.ID}: missing or ambiguous Subsystem owner; assign one before export`,
      );
  }
  validateReaderScopes(
    all,
    document.kind === 'runtime' ? runtimeReaderPaths : designReaderPaths,
    document.kind === 'runtime',
  );
  if (document.kind === 'runtime') {
    numericIds(
      all.filter((entry) => entry.path === 'System/MaintenanceLog'),
      originals,
      document.id,
    );
    prepareRuntimeChildren(all);
    validateRuntimeReferences(root);
    return;
  }
  // add/updateModelRelation derive this cache from native endpoint keys/domains.
  // Native Table/TableKey pairs encode it without a separate XML mapping slot.
  // Only a cache that disagrees with the shared derivation is unrepresentable.
  for (const relation of document.relationships.filter((relation) => relation.mapping)) {
    const problems = modelRelationDiagnostics(document, relation);
    if (problems.length)
      throw new Error(
        `Relationship ${relation.id}: inconsistent native mapping: ${problems.join('; ')}`,
      );
  }
  const definitions = all.filter((entry) => paths.has(entry.path));
  for (const entry of definitions)
    if (ioKinds.has(entry.node.name) && entry.node.attributes.ID === '0')
      throw new Error(
        `${entry.path}@ID: 0 is reserved for the Function boundary, not an IO definition`,
      );
  const group = (entry: Owner): string =>
    entry.node.name === 'TableKey'
      ? `TableKey:${entry.parent!.node.id}`
      : ioKinds.has(entry.node.name)
        ? `FunctionIO:${entry.parent!.node.id}`
        : ['DataflowNode', 'DataflowLine'].includes(entry.node.name)
          ? `${entry.node.name}:${entry.parent!.node.id}`
          : entry.node.name;
  const groups = new Map<string, Owner[]>();
  for (const entry of definitions) {
    const key = group(entry);
    const list = groups.get(key) ?? [];
    list.push(entry);
    groups.set(key, list);
  }
  const oldIds = new Map(definitions.map((entry) => [entry.node.id, entry.node.attributes.ID]));
  const autoDomains = new Set(
    root.children
      .filter(
        (node) =>
          node.name === 'DataType' &&
          !originals.has(node.id) &&
          !document.domains?.entries.some((domain) => domain.id === node.attributes.ID),
      )
      .map((node) => node.id),
  );
  const derivedIds = new Set([
    ...autoDomains,
    ...definitions
      .filter((entry) => entry.node.name === 'TableField' && !originals.has(entry.node.id))
      .map((entry) => entry.node.id),
  ]);
  const identity = (entry: Owner): string => {
    if (autoDomains.has(entry.node.id)) {
      const users = definitions
        .filter(
          (owner) =>
            owner.node.name === 'TableField' &&
            owner.node.attributes.DataTypeID === oldIds.get(entry.node.id),
        )
        .map((owner) => owner.node.id)
        .sort();
      return `auto-domain:${users.join('|')}`;
    }
    if (entry.node.name === 'TableKey' && entry.node.attributes.ID)
      return `key:${entry.parent!.node.id}:${entry.node.attributes.ID}`;
    if (entry.node.name === 'TableKey' && !entry.node.attributes.ID)
      return `key:${entry.parent!.node.id}:${entry.node.attributes.Type}:${entry.node.children
        .filter((child) => child.name === 'TableKeyField')
        .map((child) => child.attributes.FieldID)
        .join(';')}`;
    return entry.node.id;
  };
  const mappings = new Map<string, Map<string, string>>();
  for (const [key, entries] of groups) {
    const reserved = original.filter((entry) => paths.has(entry.path) && group(entry) === key);
    numericIds(entries, originals, document.id + ':' + key, reserved, identity, derivedIds);
    const mapping = new Map<string, string>();
    for (const entry of entries) {
      const old = oldIds.get(entry.node.id);
      if (old !== undefined && entry.node.name !== 'TableField') {
        if (mapping.has(old)) throw new Error(`Ambiguous native ${key} ID: ${old}`);
        mapping.set(old, entry.node.attributes.ID!);
      }
      if (!originals.has(entry.node.id)) {
        if (
          entry.node.name === 'TableField' &&
          old &&
          !integer(old) &&
          !entry.node.attributes.Alias
        )
          entry.node.attributes.Alias = old;
        if (
          entry.node.name === 'Function' &&
          old &&
          !Object.hasOwn(entry.node.attributes, 'SortKey')
        )
          entry.node.attributes.SortKey = old;
      }
    }
    mappings.set(key, mapping);
  }
  const rootByOldId = (kind: string, value: string) =>
    definitions.find(
      (entry) => entry.path === `System/${kind}` && oldIds.get(entry.node.id) === value,
    );
  const ref = (entry: Owner, attribute: string, kind: string, required = false, scope?: Owner) => {
    const value = entry.node.attributes[attribute];
    if (!value && !required) return;
    const key =
      kind === 'TableKey'
        ? `TableKey:${scope?.node.id}`
        : kind === 'FunctionIO'
          ? `FunctionIO:${scope?.node.id}`
          : ['DataflowNode', 'DataflowLine'].includes(kind)
            ? `${kind}:${scope?.node.id}`
            : kind;
    const mapped = value === undefined ? undefined : mappings.get(key)?.get(value);
    if (mapped === undefined)
      throw new Error(
        `${entry.path}@${attribute}: missing or ambiguous ${kind} reference ${value ?? ''}`,
      );
    entry.node.attributes[attribute] = mapped;
  };
  const refList = (entry: Owner, attribute: string, kind: string) => {
    const value = entry.node.attributes[attribute];
    if (value === undefined || value === '') return;
    entry.node.attributes[attribute] = value
      .split(';')
      .map((token) => {
        if (!token) return token; // Match native StringTokenizer; do not trim IDs or empty slots.
        const mapped = mappings.get(kind)?.get(token);
        if (mapped === undefined)
          throw new Error(
            `${entry.path}@${attribute}: missing or ambiguous ${kind} reference ${token}`,
          );
        return mapped;
      })
      .join(';');
  };
  const fieldRef = (table: Owner | undefined, value: string, context: string): string => {
    const matches = definitions.filter(
      (owner) =>
        owner.path === 'System/Table/TableField' &&
        owner.parent === table &&
        oldIds.get(owner.node.id) === value,
    );
    if (matches.length !== 1)
      throw new Error(`${context}: missing or ambiguous table-local Field ${value}`);
    return matches[0]!.node.attributes.ID!;
  };
  // Reference targets use the pre-overlay ID maps, never names, array positions or sample values.
  for (const entry of all) {
    const n = entry.node,
      p = entry.path;
    if (p === 'System') {
      ref(entry, 'WebStartFunction', 'Function');
      for (const attribute of [...systemFields.control, 'CurrencyTable', 'CurrencyDetailTable'])
        ref(entry, attribute, 'Table');
    }
    if (p === 'System/Menu') {
      refList(entry, 'FunctionsToBeLoaded', 'Function');
      refList(entry, 'CrossCheckersToBeLoaded', 'Table');
    }
    if (p === 'System/Menu/Option') ref(entry, 'FunctionID', 'Function', true);
    if (p === 'System/Function') {
      // Modeler never reads these runtime extension slots. Translate known
      // targets, but retain unresolved extension text rather than inventing
      // native reader requirements for attributes the original only preserves.
      const extensionField = (table: Owner | undefined, value: string) => {
        const fields = definitions.filter(
          (owner) =>
            owner.path === 'System/Table/TableField' &&
            owner.parent === table &&
            oldIds.get(owner.node.id) === value,
        );
        return fields.length === 1 ? fields[0]!.node.attributes.ID! : value;
      };
      const fn = document.functions.find((fn) => fn.id === oldIds.get(n.id))!;
      const primaryAttribute = n.attributes.PrimaryTable
        ? 'PrimaryTable'
        : n.attributes.HeaderTable
          ? 'HeaderTable'
          : undefined;
      if (primaryAttribute) n.attributes[primaryAttribute] = fn.table;
      if (Object.hasOwn(n.attributes, 'HeaderKeyFields') || fn.headerKeys.length)
        n.attributes.HeaderKeyFields = fn.headerKeys.join(';');
      const mainId =
        (primaryAttribute ? n.attributes[primaryAttribute] : undefined) ||
        n.children.find((child) => child.name === 'IOTable')?.attributes.TableID;
      const main = rootByOldId('Table', mainId ?? '');
      const bindings: Record<string, string[]> = {
        PrimaryTable: ['KeyFields'],
        HeaderTable: ['HeaderKeyFields'],
        DetailTable: ['DetailKeyFields'],
        BatchTable: ['BatchKeyFields'],
        StructureTable: ['StructureUpperKeys', 'StructureChildKeys', 'StructureNodeIconsFieldID'],
      };
      const fieldLists: Record<string, Owner | undefined> = {
        KeyFields: main,
        HeaderKeyFields: main,
        BatchWithKeyFields: main,
      };
      const orderLists: Record<string, Owner | undefined> = {
        OrderBy: main,
        DetailOrderBy: undefined,
        StructureOrderBy: undefined,
      };
      for (const [attribute, fields] of Object.entries(bindings)) {
        const target = rootByOldId('Table', n.attributes[attribute] ?? '');
        if (n.attributes[attribute]) {
          for (const field of fields) fieldLists[field] = target;
          if (attribute === 'DetailTable') orderLists.DetailOrderBy = target;
          if (attribute === 'StructureTable') orderLists.StructureOrderBy = target;
          if (target) ref(entry, attribute, 'Table');
        } else
          for (const field of fields)
            if (!Object.hasOwn(fieldLists, field)) fieldLists[field] = undefined;
      }
      for (const [attribute, table] of Object.entries(fieldLists))
        if (n.attributes[attribute])
          n.attributes[attribute] = n.attributes[attribute]!.split(';')
            .map((id) => extensionField(table, id))
            .join(';');
      for (const [attribute, owner] of Object.entries(orderLists))
        if (n.attributes[attribute]) {
          const table = document.tables.find(
            (table) => table.id === oldIds.get(owner?.node.id ?? ''),
          );
          n.attributes[attribute] = n.attributes[attribute]!.split(';')
            .map((token) => {
              const suffix = /\([AD]\)$/.exec(token)?.[0] ?? '';
              const value = suffix ? token.slice(0, -suffix.length) : token;
              const resolved = table && sourceField(document, table, value);
              if (!resolved) return token;
              const target = rootByOldId('Table', resolved.table.id)!;
              const id = extensionField(target, resolved.field.id);
              return (
                (value.includes('.')
                  ? `${resolved.reference?.alias || target.node.attributes.ID}.${id}`
                  : id) + suffix
              );
            })
            .join(';');
        }
      for (const attribute of [
        'DetailFunction',
        'HeaderFunction',
        'FunctionAfterInsert',
        'BatchRecordFunction',
      ]) {
        const value = n.attributes[attribute];
        if (attribute === 'DetailFunction' && value === 'NONE') continue;
        if (value && mappings.get('Function')?.has(value)) ref(entry, attribute, 'Function');
        // Missing optional calls retain the originals' N/A behavior (R23).
      }
    }
    if (p === 'System/Table/Refer') {
      const target = rootByOldId('Table', n.attributes.ToTable ?? '');
      const table = document.tables.find(
        (table) => table.id === oldIds.get(entry.parent!.node.id),
      )!;
      for (const attribute of ['ToKeyFields', 'Fields'])
        if (n.attributes[attribute])
          n.attributes[attribute] = n.attributes[attribute]!.split(';')
            .map((value) => fieldRef(target, value, `${p}@${attribute}`))
            .join(';');
      if (n.attributes.WithKeyFields)
        n.attributes.WithKeyFields = n.attributes.WithKeyFields.split(';')
          .map((value) => {
            const resolved = sourceField(document, table, value);
            if (!resolved) throw new Error(`${p}@WithKeyFields: missing field ${value}`);
            const owner = rootByOldId('Table', resolved.table.id);
            const field = fieldRef(owner, resolved.field.id, `${p}@WithKeyFields`);
            if (!value.includes('.')) return field;
            const qualifier = resolved.reference?.alias || owner!.node.attributes.ID!;
            return `${qualifier}.${field}`;
          })
          .join(';');
      ref(entry, 'ToTable', 'Table', true);
    }
    if (p === 'System/Table/TableField' && n.attributes.ByteaTypeField)
      n.attributes.ByteaTypeField = fieldRef(
        entry.parent,
        n.attributes.ByteaTypeField,
        `${p}@ByteaTypeField`,
      );
    if (p === 'System/Table' || p === 'System/Function')
      ref(entry, 'SubsystemID', 'Subsystem', true);
    if (p === 'System/Table') {
      ref(entry, 'TableTypeID', 'TableType', true);
      if (!n.children.some((child) => child.name === 'TableKey'))
        throw new Error(`${p}: at least one TableKey is required by the native table list`);
    }
    if (p === 'System/Function') ref(entry, 'FunctionTypeID', 'FunctionType');
    if (p === 'System/Role') ref(entry, 'DepartmentID', 'Department', true);
    if (p === 'System/Task') {
      ref(entry, 'RoleID', 'Role', true);
      ref(entry, 'TaskTypeID', 'TaskType');
    }
    if (p === 'System/Table/TableField') ref(entry, 'DataTypeID', 'DataType', true);
    if (p === 'System/SubjectArea/DataflowNode') {
      ref(entry, 'RoleID', 'Role');
      ref(entry, 'TaskID', 'Task', n.attributes.Type === 'Process');
    }
    if (p === 'System/SubjectArea/DataflowLine') {
      ref(entry, 'NodeID1', 'DataflowNode', true, entry.parent);
      ref(entry, 'NodeID2', 'DataflowNode', true, entry.parent);
    }
    if (p === 'System/Subsystem/SubsystemTable') ref(entry, 'TableID', 'Table', true);
    if (p === 'System/Subsystem/SubsystemRelationship')
      ref(entry, 'RelationshipID', 'Relationship', true);
    if (p === 'System/Relationship') {
      const left = rootByOldId('Table', n.attributes.Table1ID ?? ''),
        right = rootByOldId('Table', n.attributes.Table2ID ?? '');
      ref(entry, 'TableKey1ID', 'TableKey', true, left);
      ref(entry, 'TableKey2ID', 'TableKey', true, right);
      ref(entry, 'Table1ID', 'Table', true);
      ref(entry, 'Table2ID', 'Table', true);
    }
    if (p === 'System/Table/TableKey/TableKeyField') {
      const table = entry.parent!.parent!;
      const target = definitions.filter(
        (owner) =>
          owner.path === 'System/Table/TableField' &&
          owner.parent!.node === table.node &&
          oldIds.get(owner.node.id) === n.attributes.FieldID,
      );
      if (target.length !== 1) throw new Error(`${p}@FieldID: missing table-local field`);
      n.attributes.FieldID = target[0]!.node.attributes.ID!;
    }
    if (p === 'System/Function/FunctionUsedByThis') ref(entry, 'FunctionID', 'Function', true);
    if (p === 'System/Function/IOTable') ref(entry, 'TableID', 'Table', true);
    if (p === 'System/Function/IOTable/IOTableField') {
      const tableId = entry.parent!.node.attributes.TableID;
      const table = definitions.find(
        (owner) => owner.path === 'System/Table' && owner.node.attributes.ID === tableId,
      );
      const target = definitions.filter(
        (owner) =>
          owner.path === 'System/Table/TableField' &&
          owner.parent!.node === table?.node &&
          oldIds.get(owner.node.id) === n.attributes.FieldID,
      );
      if (target.length !== 1) throw new Error(`${p}@FieldID: missing IOTable field`);
      n.attributes.FieldID = target[0]!.node.attributes.ID!;
    }
    if (p === 'System/Task/TaskAction/TaskFunctionIO') {
      const fn = rootByOldId('Function', n.attributes.FunctionID ?? '');
      ref(entry, 'FunctionID', 'Function', true);
      if (n.attributes.IOID !== '0') {
        const io = definitions.find(
          (owner) =>
            ioKinds.has(owner.node.name) &&
            owner.parent === fn &&
            oldIds.get(owner.node.id) === n.attributes.IOID,
        );
        ref(entry, 'IOID', 'FunctionIO', true, fn);
        // Modeler.java:23104/23127 dereference the classification for panel/spool previews.
        if (
          io &&
          ['IOPanel', 'IOSpool'].includes(io.node.name) &&
          !fn?.node.attributes.FunctionTypeID
        )
          throw new Error(`${p}@FunctionID: panel/spool preview requires FunctionTypeID`);
      }
    }
  }
  prepareDesignNumbers(all, originals);
  validateDataflowTerminals(all);
  // Modeler.java:9123-9128 and 18527-18530: newly materialized diagram boxes need widths.
  for (const entry of all)
    if (entry.path === 'System/Subsystem/SubsystemTable') {
      if (!originals.has(entry.node.id)) {
        entry.node.attributes.ExtDivLoc ??= '600';
        entry.node.attributes.IntDivLoc ??= '300';
        entry.node.attributes.ShowInstance ??= 'false';
      }
      if (
        !nativePair(entry.node.attributes.BoxPosition) ||
        !signedInt(entry.node.attributes.ExtDivLoc)
      )
        throw new Error(
          `${entry.path}: BoxPosition and ExtDivLoc must be parseable native integers`,
        );
    }
}

const signedInt = (value: string | undefined) =>
  value !== undefined &&
  /^[+-]?\d+$/.test(value) &&
  Number(value) >= -2147483648 &&
  Number(value) <= 2147483647;
const signedLong = (value: string | undefined) =>
  value !== undefined &&
  /^[+-]?\d+$/.test(value) &&
  BigInt(value) >= -9223372036854775808n &&
  BigInt(value) <= 9223372036854775807n;
const nativePair = (value: string | undefined) => {
  const tokens = (value ?? '').split(',').filter(Boolean);
  // Modeler uses StringTokenizer and consumes two tokens, not split/exact arity.
  return tokens.length >= 2 && tokens.slice(0, 2).every(signedInt);
};
function prepareDesignNumbers(all: Owner[], originals: Map<string, Owner>) {
  for (const entry of all) {
    const { node, path } = entry;
    const fresh = !originals.has(node.id);
    const number = (
      attribute: string,
      fallback?: string,
      minimum = -2147483648,
      maximum = 2147483647,
    ) => {
      if (fresh && fallback !== undefined) node.attributes[attribute] ??= fallback;
      const value = node.attributes[attribute];
      if (!signedInt(value) || Number(value) < minimum || Number(value) > maximum)
        throw new Error(`${path}@${attribute}: required native integer is missing or invalid`);
    };
    const pair = (attribute: string, fallback: string) => {
      if (fresh) node.attributes[attribute] ??= fallback;
      if (!nativePair(node.attributes[attribute]))
        throw new Error(`${path}@${attribute}: required native integer pair is missing or invalid`);
    };
    const order = () =>
      String(
        (entry.parent!.node.children.filter((child) => child.name === node.name).indexOf(node) +
          1) *
          10,
      ).padStart(4, '0');
    if (path === 'System/SubjectArea' && node.attributes.BoundarySetting !== 'H') {
      pair('BoundaryPosition', '70,70');
      pair('BoundarySize', '700,500');
    }
    if (path === 'System/SubjectArea/DataflowNode') pair('Position', '0,0');
    if (path === 'System/SubjectArea/DataflowLine') {
      number('TerminalPosIndex1', '0', 0, 9);
      number('TerminalPosIndex2', '0', 0, 9);
    }
    // Modeler.java:12599/15216 catch malformed SlideNumber and display 1. Do not
    // reject readable imported metadata or silently replace that source spelling.
    if (fresh && /^System\/SubjectArea\/Dataflow(?:Node|Line)$/.test(path))
      node.attributes.SlideNumber ??= '01';
    if (path === 'System/Table/TableField') {
      if (fresh) node.attributes.SortKey ??= order();
      const value = node.attributes.SortKey;
      // Modeler.java:38486-38525 writes ten-digit fractional order values via Long.
      // getNextSortKeyOfTableField consumes only the first four characters (20742).
      if (!signedLong(value) || value!.length < 4 || !signedInt(value!.slice(0, 4)))
        throw new Error(
          `${path}@SortKey: native field order needs a four-character integer prefix and Java long value`,
        );
    }
    if (path === 'System/Table/TableKey/TableKeyField') number('SortKey', order());
    if (path === 'System/DataType') {
      number('Length');
      number('Decimal');
    }
    if (path === 'System/Function/FunctionUsedByThis') number('SortKey', order());
    if (path === 'System/Task/TaskAction') {
      number('IndentLevel', '0', 0, 19);
      number('SortKey', order());
    }
    if (path === 'System/Task/TaskAction/TaskFunctionIO') {
      if (fresh) node.attributes.IOIDSeq ??= '0';
      // The original (26089/26110) and attachProcedureTool use empty for the first
      // association; only a nonempty duplicate suffix is parsed as an integer.
      if (node.attributes.IOIDSeq !== undefined && node.attributes.IOIDSeq !== '')
        number('IOIDSeq');
      number('SortKey', order());
    }
    if (path === 'System/Function/IOPanel') pair('Size', '100,30');
    if (path === 'System/Function/IOSpool') pair('Size', '200,30');
    if (path === 'System/Subsystem/SubsystemRelationship') {
      number('TerminalIndex1', '-1');
      number('TerminalIndex2', '-1');
      // Either -1 makes the original recompute both endpoints before array access.
      if (
        Number(node.attributes.TerminalIndex1) !== -1 &&
        Number(node.attributes.TerminalIndex2) !== -1
      )
        for (const attribute of ['TerminalIndex1', 'TerminalIndex2'])
          if (Number(node.attributes[attribute]) < 0 || Number(node.attributes[attribute]) > 40)
            throw new Error(`${path}@${attribute}: native terminal index must be from 0 to 40`);
    }
    if (path === 'System/Subsystem/SubsystemTable/Instance') number('SortKey');
    if (/^System\/Function\/(IOPanel\/IOPanelStyle|IOSpool\/IOSpoolStyle)$/.test(path)) {
      // StringTokenizer skips empty tokens; BG/FG require a fourth color token, UL does not.
      const tokens = (node.attributes.Value ?? '').split(',').filter(Boolean);
      if (
        tokens.length < 3 ||
        !signedInt(tokens[0]) ||
        !signedInt(tokens[1]) ||
        (['BG', 'FG'].includes(tokens[2]!) && tokens.length < 4)
      )
        throw new Error(`${path}@Value: native style needs integer start/end and a style token`);
      const start = Number(tokens[0]),
        end = Number(tokens[1]),
        style = tokens[2];
      const length = (entry.parent!.node.attributes.ImageText ?? '').replaceAll(
        '#EOL#',
        '\n',
      ).length;
      // Swing's styled document includes one implicit final newline. UL with an
      // empty/reversed interval is a no-op; unknown styles are ignored by the reader.
      if (
        (['BG', 'FG'].includes(style!) && end < start) ||
        (['BG', 'FG', 'UL'].includes(style!) && end > start && (start < 0 || end > length + 1))
      )
        throw new Error(`${path}@Value: native style offsets exceed its IO ImageText`);
    }
  }
  for (const task of all.filter((entry) => entry.path === 'System/Task')) {
    const actions = task.node.children
      .filter((node) => node.name === 'TaskAction')
      .sort((a, b) => {
        const left = a.attributes.SortKey ?? '',
          right = b.attributes.SortKey ?? '';
        return left < right ? -1 : left > right ? 1 : 0;
      });
    const seen = new Set<number>();
    let previousLevel = 0;
    actions.forEach((node, index) => {
      const level = Number(node.attributes.IndentLevel);
      // Mirror nodeArray[20], including its retained ancestors: an increase attaches to
      // the previous action; a same/decreasing level dereferences nodeArray[level - 1].
      if (index > 0 && level <= previousLevel && !seen.has(level - 1))
        throw new Error('System/Task/TaskAction@IndentLevel: missing native parent action');
      seen.add(level);
      previousLevel = level;
    });
  }
}

function validateDataflowTerminals(all: Owner[]) {
  // Modeler.java:13283-13765 populates ten points only for these shapes. Unknown
  // stand-alone shapes have a reader fallback, but cannot supply line terminals.
  const shapes = new Set([
    'Process',
    'Subject',
    'Folder',
    'Ledger',
    'Drum',
    'Store1',
    'Store2',
    'Tray',
    'Casher',
    'Safe',
    'Sofa',
    'Basket',
  ]);
  for (const line of all.filter((entry) => entry.path === 'System/SubjectArea/DataflowLine'))
    for (const side of ['1', '2']) {
      const node = line.parent!.node.children.find(
        (node) =>
          node.name === 'DataflowNode' &&
          node.attributes.ID === line.node.attributes[`NodeID${side}`],
      )!;
      const index = Number(line.node.attributes[`TerminalPosIndex${side}`]);
      if (
        !shapes.has(node.attributes.Type ?? '') ||
        (node.attributes.Type === 'Process' &&
          index < 2 &&
          !['', 'L', 'R'].includes(node.attributes.EventPos ?? ''))
      )
        throw new Error(
          `${line.path}@TerminalPosIndex${side}: endpoint Type/EventPos does not provide this native terminal`,
        );
    }
}

function prepareRuntimeChildren(all: Owner[]) {
  const maps = new Map<string, Map<string, string>>();
  // Runtime scripts can refer to DB/font IDs dynamically. Unlike Modeler internal IDs,
  // never rename these executable identifiers; require a native-compatible suffix instead.
  for (const [kind, prefix] of [
    ['SubDB', 'Sdb'],
    ['PrintFont', 'Font'],
  ] as const) {
    const mapping = new Map<string, string>();
    for (const entry of all.filter((owner) => owner.path === `System/${kind}`)) {
      const id = entry.node.attributes.ID ?? '';
      if (!integer(id.slice(prefix.length)) || mapping.has(id))
        throw new Error(
          `${kind}@ID: counter suffix must be a unique native Java int (for example ${prefix}1); retain JSON until the definition and its references are corrected`,
        );
      mapping.set(id, id);
    }
    maps.set(kind, mapping);
  }
  for (const entry of all) {
    const attributes = entry.node.attributes;
    const requiredInteger = (attribute: string, optional = false) => {
      const value = attributes[attribute];
      if (optional && (value === undefined || value === '')) return;
      if (!signedInt(value))
        throw new Error(
          `${entry.path}@${attribute}: required native integer is missing or invalid`,
        );
    };
    if (/^System\/Function(?:\/Detail)?\/Button$/.test(entry.path)) {
      requiredInteger('Position');
      requiredInteger('Number');
    }
    if (/^System\/Function\/(Phrase|HeaderPhrase)$/.test(entry.path)) {
      requiredInteger('FontSize');
      // Editor.java:18268/19013 takes Block.substring(0, 1) before selection.
      if (!attributes.Block)
        throw new Error(`${entry.path}@Block: native phrase block is required`);
    }
    if (entry.path === 'System/Function/Detail' && entry.parent!.node.attributes.Type === 'XF390') {
      requiredInteger('FontSize');
      requiredInteger('CaptionFontSize', true);
    }
    // Canonical overlays write these too; check preserved/extension descendants against the reader.
    if (entry.path === 'System/Table/Field') {
      requiredInteger('Size', true);
      requiredInteger('Decimal', true);
    }
    if (
      /^System\/(?:Table\/(?:Field|Refer|Script)|Function\/(?:Field|Column|Filter|BatchField|Script|Tab|Phrase|HeaderPhrase|Detail)(?:\/(?:Column|Filter|Button|Script|TabField))?)$/.test(
        entry.path,
      ) &&
      entry.node.name !== 'Button'
    )
      requiredInteger('Order');
    const rewrite = (attribute: string, kind: string) => {
      const value = attributes[attribute];
      if (!value) return;
      const target = maps.get(kind)?.get(value);
      if (!target)
        throw new Error(`${entry.path}@${attribute}: missing ${kind} reference ${value}`);
      attributes[attribute] = target;
    };
    if (entry.path === 'System/Table') rewrite('DB', 'SubDB');
    if (
      /^System\/Function(?:\/Detail)?\/(?:Phrase|HeaderPhrase)$/.test(entry.path) ||
      entry.path === 'System/Function/Detail' ||
      entry.path === 'System/Function'
    ) {
      rewrite('FontID', 'PrintFont');
      rewrite('TableFontID', 'PrintFont');
    }
    if (entry.path === 'System/Menu/Option') {
      if (
        !integer(attributes.Index) ||
        Number(attributes.Index) < 0 ||
        Number(attributes.Index) > 18
      )
        throw new Error('Menu Option@Index must be a native integer from 0 to 18');
    }
  }
}

/** Resolve the same table-local fields/aliases and PK fallbacks used by Editor's panes.
 * Function-call targets are deliberately not required: Editor displays N/A for those. */
function validateRuntimeReferences(root: XmlNode) {
  const tables = root.children.filter((node) => node.name === 'Table');
  const table = (id: string | undefined, context: string) => {
    const matches = tables.filter((node) => node.attributes.ID === id);
    if (!id || matches.length !== 1)
      throw new Error(`${context}: missing or ambiguous Table ${id ?? ''}`);
    return matches[0]!;
  };
  const fields = (owner: XmlNode, value: string | undefined, context: string) => {
    for (const id of (value ?? '').split(';').filter(Boolean))
      if (!owner.children.some((node) => node.name === 'Field' && node.attributes.ID === id))
        throw new Error(`${context}: missing table-local Field ${id}`);
  };
  const pk = (owner: XmlNode, context: string) => {
    const key = owner.children.find((node) => node.name === 'Key' && node.attributes.Type === 'PK');
    if (!key) throw new Error(`${context}: native reader requires a PK fallback`);
    return key.attributes.Fields;
  };
  const source = (
    value: string | undefined,
    primary: XmlNode,
    header: XmlNode | undefined,
    context: string,
  ) => {
    const separator = (value ?? '').indexOf('.');
    if (separator <= 0 || separator === value!.length - 1)
      throw new Error(`${context}: DataSource must be a qualified table/alias.Field`);
    const qualifier = value!.slice(0, separator),
      field = value!.slice(separator + 1);
    // Editor.java:12454-12478 starts with the literal table ID, then the first
    // detail reference, then the first header reference (the latter wins).
    let target = tables.find((node) => node.attributes.ID === qualifier);
    for (const owner of [primary, header]) {
      const ref = owner?.children.find(
        (node) =>
          node.name === 'Refer' &&
          (node.attributes.TableAlias || node.attributes.ToTable) === qualifier,
      );
      if (ref) target = table(ref.attributes.ToTable, context);
    }
    if (!target) throw new Error(`${context}: missing table/alias ${qualifier}`);
    if (!target.children.some((node) => node.name === 'Field' && node.attributes.ID === field))
      throw new Error(`${context}: missing table-local Field ${field}`);
  };
  for (const owner of tables) {
    for (const key of owner.children.filter((node) => node.name === 'Key')) {
      // DIM:838–843 writes XK direction syntax after the actual field identity.
      const members =
        key.attributes.Type === 'XK'
          ? key.attributes.Fields?.split(';')
              .map((field) => field.replace(/\([AD]\)$/, ''))
              .join(';')
          : key.attributes.Fields;
      fields(owner, members, 'System/Table/Key@Fields');
    }
    for (const ref of owner.children.filter((node) => node.name === 'Refer')) {
      const target = table(ref.attributes.ToTable, 'System/Table/Refer@ToTable');
      pk(target, 'System/Table/Refer@ToTable'); // Editor.java:16935 dereferences even with ToKeyFields.
      fields(target, ref.attributes.ToKeyFields, 'System/Table/Refer@ToKeyFields');
      fields(target, ref.attributes.Fields, 'System/Table/Refer@Fields');
    }
  }
  const screen = new Set(['Field', 'Column', 'Filter', 'BatchField', 'TabField']);
  for (const fn of root.children.filter((node) => node.name === 'Function')) {
    const type = fn.attributes.Type;
    if (type === 'XF000') continue;
    const headerType = ['XF300', 'XF310', 'XF390'].includes(type ?? '');
    const primary = table(
      fn.attributes[headerType ? 'HeaderTable' : 'PrimaryTable'],
      'System/Function',
    );
    const keys = fn.attributes[headerType ? 'HeaderKeyFields' : 'KeyFields'];
    // Header panes obtain the PK unconditionally, primary panes only for empty keys.
    if (headerType || !keys) pk(primary, 'System/Function');
    fields(primary, keys, 'System/Function@KeyFields');
    const inspect = (node: XmlNode, owner: XmlNode, header?: XmlNode) => {
      for (const child of node.children) {
        if (
          screen.has(child.name) &&
          !(
            node === fn &&
            (child.name === 'BatchField' ||
              (['XF310', 'XF390'].includes(type ?? '') && child.name === 'Column'))
          )
        )
          source(child.attributes.DataSource, owner, header, `${child.name}@DataSource`);
        if (child.name === 'Tab') inspect(child, owner, header);
      }
    };
    inspect(fn, primary);
    if (
      type === 'XF110' &&
      (fn.attributes.BatchTable || fn.children.some((node) => node.name === 'BatchField'))
    ) {
      const batch = table(fn.attributes.BatchTable, 'System/Function@BatchTable');
      pk(batch, 'System/Function@BatchTable');
      fields(batch, fn.attributes.BatchKeyFields, 'System/Function@BatchKeyFields');
      fields(primary, fn.attributes.BatchWithKeyFields, 'System/Function@BatchWithKeyFields');
      for (const field of fn.children.filter((node) => node.name === 'BatchField'))
        source(field.attributes.DataSource, batch, primary, 'BatchField@DataSource');
    }
    if (type === 'XF310') {
      const detail = table(fn.attributes.DetailTable, 'System/Function@DetailTable');
      if (!fn.attributes.DetailKeyFields) pk(detail, 'System/Function@DetailTable');
      fields(detail, fn.attributes.DetailKeyFields, 'System/Function@DetailKeyFields');
      for (const column of fn.children.filter((node) => node.name === 'Column'))
        source(column.attributes.DataSource, detail, primary, 'Column@DataSource');
    }
    if (type === 'XF300' && fn.attributes.StructureTable) {
      const structure = table(fn.attributes.StructureTable, 'System/Function@StructureTable');
      fields(structure, fn.attributes.StructureUpperKeys, 'System/Function@StructureUpperKeys');
      fields(structure, fn.attributes.StructureChildKeys, 'System/Function@StructureChildKeys');
    }
    for (const detail of fn.children.filter((node) => node.name === 'Detail')) {
      const owner = table(detail.attributes.Table, 'System/Function/Detail@Table');
      if (!detail.attributes.KeyFields) pk(owner, 'System/Function/Detail');
      fields(owner, detail.attributes.KeyFields, 'System/Function/Detail@KeyFields');
      fields(primary, detail.attributes.HeaderKeyFields, 'System/Function/Detail@HeaderKeyFields');
      inspect(detail, owner, primary);
    }
  }
}

function numericIds(
  entries: Owner[],
  originals: Map<string, Owner>,
  salt: string,
  reserved: Owner[] = [],
  identity: (entry: Owner) => string = (entry) => entry.node.id,
  derived = new Set<string>(),
) {
  const used = new Set(
    reserved
      .filter((entry) => integer(entry.node.attributes.ID))
      .map((entry) => Number(entry.node.attributes.ID)),
  );
  const seen = new Set<string>();
  const fresh = entries
    .filter((entry) => !originals.has(entry.node.id))
    .sort((a, b) => (identity(a) < identity(b) ? -1 : identity(a) > identity(b) ? 1 : 0));
  for (const entry of entries.filter((entry) => originals.has(entry.node.id))) {
    const id = entry.node.attributes.ID;
    if (!integer(id) || seen.has(id!))
      throw new Error(`${entry.path}@ID: imported native ID must be a unique native Java int`);
    seen.add(id!);
    used.add(Number(id));
  }
  const identities = new Set<string>();
  const declared = new Set<string>(),
    declaredNumbers = new Set<number>();
  for (const entry of fresh) {
    const raw = entry.node.attributes.ID;
    if (raw !== undefined && entry.node.name !== 'TableField') {
      if (
        declared.has(raw) ||
        (!derived.has(entry.node.id) && integer(raw) && declaredNumbers.has(Number(raw)))
      )
        throw new Error(`${entry.path}@ID: ambiguous declared native ID`);
      declared.add(raw);
      if (!derived.has(entry.node.id) && integer(raw)) declaredNumbers.add(Number(raw));
    }
    const key = identity(entry);
    if (identities.has(key)) throw new Error(`${entry.path}@ID: new native identity is ambiguous`);
    identities.add(key);
    const original = entry.node.attributes.ID;
    if (original !== undefined && /^[+-]?\d+$/.test(original) && !integer(original))
      throw new Error(`${entry.path}@ID: numeric ID is outside the native Java int range`);
    let id = original;
    if (!integer(id) || used.has(Number(id)) || derived.has(entry.node.id)) {
      id = String(
        1 +
          (createHash('sha256').update(`${salt}:${key}:0`).digest().readUInt32BE(0) %
            1_000_000_000),
      );
      if (used.has(Number(id)))
        throw new Error(
          `${entry.path}@ID: native identity collision; choose a different ID or retain canonical JSON`,
        );
    }
    if (seen.has(id!)) throw new Error(`${entry.path}@ID: duplicate native identity`);
    used.add(Number(id));
    seen.add(id!);
    entry.node.attributes.ID = id!;
  }
}
