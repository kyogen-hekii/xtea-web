import {
  modelDocumentSchema,
  hydrateFieldIdentities,
  hydrateDomainDictionary,
  referenceNativeAttributes,
  referenceDependencyFields,
  hydrateRuntimeKeyIdentities,
  runtimeKeyFieldTokens,
  optionTokens,
  hydrateSubsystemDocument,
  hydrateMenuDocument,
  nativeDefinitionsOf,
  overlayModelerExtensionText,
  hydrateModelerBookmarkProvenance,
  nativeDefinitionsSchema,
  nativeDefinitionDescriptors,
  nativeDataTypeDescriptor,
  toNativeDataType,
  isNativeConvertiblePhysicalType,
  projectNativeDefinitions,
  isNativeXmlText,
  assertNativeXmlTree,
  encodeLegacyEol,
  classificationKinds,
  nativeDiagramPosition,
  nativeTerminalIndex,
  resolveDesignFunctionProvenance,
  type ModelDocument,
  type MenuEntry,
  type XmlNode,
} from '@xtea/model';
import { writeRowAdditionAttributes } from './row-addition-attributes';

function clearKnownAttributes(
  node: XmlNode,
  attributes: Record<string, string>,
  names: readonly string[],
) {
  for (const name of names) if (!Object.hasOwn(attributes, name)) delete node.attributes[name];
}

/** Replace managed child slots only. Unknown siblings and mixed text retain their positions. */
export function overlayMenus(document: ModelDocument, root: XmlNode) {
  const original = root.children.filter((node) => node.name === 'Menu');
  const used = new Set<string>();
  const businessIds = new Set<string>();
  const result: XmlNode[] = [];
  for (const menu of document.menus) {
    if (!menu.id || businessIds.has(menu.id)) throw new Error('Duplicate or empty native Menu ID');
    businessIds.add(menu.id);
    const candidates = menu.sourceNodeId
      ? original.filter((node) => node.id === menu.sourceNodeId)
      : original.filter((node) => node.id === `web-Menu:${menu.id}`);
    if (candidates.length > 1 || (menu.sourceNodeId && candidates.length !== 1))
      throw new Error('Missing or ambiguous native Menu owner');
    const node = candidates[0] ?? {
      id: `web-Menu:${menu.id}`,
      name: 'Menu',
      path: '',
      text: '',
      children: [],
      attributes: {},
    };
    if (
      used.has(node.id) ||
      (!candidates.length && root.children.some((child) => child.id === node.id))
    )
      throw new Error('Duplicate native Menu identity');
    used.add(node.id);
    if (!Object.hasOwn(menu.attributes ?? {}, 'FunctionsToBeLoaded'))
      delete node.attributes.FunctionsToBeLoaded;
    node.attributes = { ...node.attributes, ...menu.attributes, ID: menu.id, Name: menu.name };
    if (menu.helpUrl !== undefined) node.attributes.HelpURL = menu.helpUrl;
    else if (!Object.hasOwn(menu.attributes ?? {}, 'HelpURL')) delete node.attributes.HelpURL;
    const oldOptions = node.children.filter((child) => child.name === 'Option');
    const entries: MenuEntry[] =
      menu.options ??
      menu.functions.map((functionId, index) => ({ functionId, index: String(index) }));
    const usedOptions = new Set<string>();
    const options = entries.map((entry, index) => {
      const source = entry.sourceNodeId
        ? oldOptions.find((child) => child.id === entry.sourceNodeId)
        : oldOptions.find(
            (child) => child.id === `web-Option:${node.id}:${entry.identity ?? index}`,
          );
      if (entry.sourceNodeId && !source) throw new Error('Missing native Option owner');
      const id = source?.id ?? `web-Option:${node.id}:${entry.identity ?? index}`;
      if (usedOptions.has(id) || (!source && node.children.some((child) => child.id === id)))
        throw new Error('Duplicate native Option identity');
      usedOptions.add(id);
      const option: XmlNode = source ?? {
        id,
        name: 'Option',
        path: '',
        text: '',
        children: [],
        attributes: {},
      };
      option.attributes = {
        ...option.attributes,
        ...entry.attributes,
        FunctionID: entry.functionId,
      };
      if (entry.index !== undefined) option.attributes.Index = entry.index;
      else if (!Object.hasOwn(entry.attributes ?? {}, 'Index')) delete option.attributes.Index;
      const captionSlot =
        source &&
        Object.hasOwn(source.attributes, 'Name') &&
        !Object.hasOwn(source.attributes, 'OptionName')
          ? 'Name'
          : 'OptionName';
      if (entry.optionName !== undefined) option.attributes[captionSlot] = entry.optionName;
      else if (!Object.hasOwn(entry.attributes ?? {}, 'OptionName'))
        delete option.attributes.OptionName;
      return option;
    });
    reconcile(node, new Set(oldOptions.map((child) => child.id)), options);
    result.push(node);
  }
  reconcile(root, new Set(original.map((node) => node.id)), result);
}

export function reconcile(parent: XmlNode, managed: Set<string>, desired: XmlNode[]) {
  const old = parent.children;
  let cursor = 0;
  parent.children = old.flatMap((child) =>
    managed.has(child.id) ? (cursor < desired.length ? [desired[cursor++]!] : []) : [child],
  );
  parent.children.push(...desired.slice(cursor));
  if (parent.content) {
    cursor = 0;
    parent.content = parent.content.flatMap((part) =>
      typeof part !== 'string' && 'nodeId' in part && managed.has(part.nodeId)
        ? cursor < desired.length
          ? [{ nodeId: desired[cursor++]!.id }]
          : []
        : [part],
    );
    parent.content.push(...desired.slice(cursor).map((child) => ({ nodeId: child.id })));
  }
}

/**
 * Native foundation export: overlay descriptor-backed definitions and DataType canonical
 * values on immutable provenance. Other native nodes remain exactly as imported.
 * This is deliberately a library API, not a claim of whole-Modeler export support.
 */
export function exportNativeDefinitionTree(input: ModelDocument): XmlNode {
  const document = nativeFieldDomains(
    resolveDesignFunctionProvenance(
      hydrateDomainDictionary(
        hydrateFieldIdentities(
          hydrateMenuDocument(
            hydrateSubsystemDocument(
              hydrateModelerBookmarkProvenance(modelDocumentSchema.parse(input)),
            ),
            true,
          ),
        ),
        true,
      ),
    ),
  );
  if (document.kind !== 'design') throw new Error('Native definitions require a design document');
  const root: XmlNode = document.sourceTree
    ? (JSON.parse(document.sourceTree) as XmlNode)
    : {
        id: '$system',
        name: 'System',
        path: '/System[1]',
        attributes: { ...document.attributes, Name: document.name },
        text: '',
        children: [],
      };
  const nodes = new Map<string, XmlNode>();
  const index = (node: XmlNode, depth = 0) => {
    if (
      depth > 64 ||
      !node ||
      typeof node.id !== 'string' ||
      typeof node.name !== 'string' ||
      !node.attributes ||
      !Array.isArray(node.children) ||
      typeof node.text !== 'string' ||
      nodes.has(node.id)
    )
      throw new Error('Invalid or ambiguous native source tree');
    nodes.set(node.id, node);
    if (!node.content && node.children.length && node.text.trim())
      throw new Error('Reimport this older source to recover mixed-content ordering');
    for (const child of node.children) index(child, depth + 1);
  };
  index(root);
  // All copy templates must come from the same immutable import snapshot. Later
  // overlays mutate the output nodes in place (including an edited original table).
  const templates = new Map<string, XmlNode>();
  const snapshot = (node: XmlNode) => {
    templates.set(node.id, node);
    for (const child of node.children) snapshot(child);
  };
  snapshot(structuredClone(root));
  if (root.name !== 'System') throw new Error('Expected native System root');
  overlayModelerExtensionText(document, root);
  // M35: overlay only canonical DDL settings, preserving unrelated root metadata and children.
  // Missing keys mean untouched legacy settings, not a request to synthesize default values.
  for (const key of [
    'UseTableNameToCreateTable',
    'DDLCommentMark',
    'DDLSectionMark',
    'DDLAdditionalParms',
    'DDLCommentWithAlias',
    'DDLIgnoreFK',
    'DDLConvertCamel',
  ]) {
    if (Object.hasOwn(document.attributes, key)) root.attributes[key] = document.attributes[key]!;
  }
  const original = projectNativeDefinitions(root);
  const sourceDefinitions = new Map(original.entries.map((entry) => [entry.sourceId!, entry]));
  const importedIdentities = new Set(original.entries.map((entry) => entry.id));
  const canonical = nativeDefinitionsSchema.parse(nativeDefinitionsOf(document));
  const managed = new Set(original.entries.map((entry) => entry.sourceId!));
  const built = new Map<string, XmlNode>();
  const destinations = new Map<XmlNode, XmlNode[]>();
  const desired = (parent: XmlNode, child: XmlNode) => {
    const list = destinations.get(parent) ?? [];
    list.push(child);
    destinations.set(parent, list);
  };
  for (const entry of canonical.entries) {
    if (!entry.sourceId && importedIdentities.has(entry.id))
      throw new Error('Missing native source identity for imported definition');
    const spec = nativeDefinitionDescriptors[entry.kind];
    const source = entry.sourceId ? sourceDefinitions.get(entry.sourceId) : undefined;
    if (entry.sourceId && (!source || source.kind !== entry.kind || source.id !== entry.id))
      throw new Error('Native source identity does not match canonical definition');
    const template = entry.templateSourceId && templates.get(entry.templateSourceId);
    if (entry.templateSourceId && (!template || template.name !== entry.kind))
      throw new Error('Missing or invalid native copy template');
    // Only direct children projected at this descriptor's canonical path are managed.
    // Beneath an unknown element, even familiar tag names are unknown source metadata.
    const clone = (source: XmlNode, id: string, canonicalRoot = false): XmlNode => {
      const kept = canonicalRoot
        ? source.children.filter((child) => !spec.children.includes(child.name))
        : source.children;
      const children = kept.map((child, index) => clone(child, `${id}:unknown:${index}`));
      const childIds = new Map(kept.map((child, index) => [child.id, children[index]!.id]));
      return {
        ...source,
        id,
        path: '',
        attributes: { ...source.attributes },
        children,
        content: source.content?.reduce<NonNullable<XmlNode['content']>>((parts, part) => {
          if (typeof part === 'string' || !('nodeId' in part)) parts.push(part);
          else if (childIds.has(part.nodeId)) parts.push({ nodeId: childIds.get(part.nodeId)! });
          return parts;
        }, []),
      };
    };
    const node: XmlNode = entry.sourceId
      ? nodes.get(entry.sourceId)!
      : template
        ? clone(template, `web:${entry.id}`, true)
        : {
            id: `web:${entry.id}`,
            name: entry.kind,
            path: '',
            attributes: {},
            text: '',
            children: [],
          };
    if (!entry.sourceId && nodes.has(node.id)) throw new Error('Native export identity collision');
    // Only known attributes are canonical. Unknown attributes stay on the source node.
    const attributes: Record<string, string | undefined> = entry.attributes;
    for (const name of spec.attributes) {
      if (attributes[name] === undefined) delete node.attributes[name];
      else
        node.attributes[name] =
          name === 'Descriptions' && classificationKinds.some((kind) => kind === entry.kind)
            ? encodeLegacyEol(attributes[name])
            : attributes[name];
    }
    built.set(entry.id, node);
    managed.add(node.id);
  }
  const functionParent = (parentId: string): XmlNode => {
    if (parentId.startsWith('source-function:')) {
      const node = nodes.get(parentId.slice('source-function:'.length));
      if (!node || node.name !== 'Function' || !root.children.includes(node))
        throw new Error('Missing native Function parent');
      return node;
    }
    const id = parentId.slice('function:'.length);
    const definitions = document.functions.filter((fn) => fn.id === id);
    if (definitions.length !== 1) throw new Error('Missing or ambiguous canonical Function parent');
    // A native owner with the same old business ID can be deleted or renamed while
    // a new Web Function takes that ID. Only reuse the Web owner's own node here.
    const existing = root.children.find((node) => node.id === `function:${id}`);
    if (existing) {
      if (existing.name !== 'Function') throw new Error('Native export identity collision');
      return existing;
    }
    const fn = definitions[0]!;
    const node: XmlNode = {
      id: `function:${id}`,
      name: 'Function',
      path: '',
      attributes: { ...fn.attributes, ID: id, Name: fn.name },
      text: '',
      children: [],
    };
    root.children.push(node);
    root.content?.push({ nodeId: node.id });
    return node;
  };
  for (const entry of canonical.entries) {
    const parent =
      entry.parentId === '$system'
        ? root
        : (built.get(entry.parentId) ?? functionParent(entry.parentId));
    desired(parent, built.get(entry.id)!);
  }
  // TaskAction is a flat native sequence ordered by SortKey, not by canonical array
  // position. Reordering a hierarchy must therefore reorder the exported XML too.
  for (const [parent, children] of destinations) {
    if (parent.name === 'Task') {
      const actions = children.filter((node) => node.name === 'TaskAction');
      actions.sort((a, b) => {
        const left = a.attributes.SortKey ?? '';
        const right = b.attributes.SortKey ?? '';
        return left < right ? -1 : left > right ? 1 : 0;
      });
      let index = 0;
      destinations.set(
        parent,
        children.map((child) => (child.name === 'TaskAction' ? actions[index++]! : child)),
      );
    }
  }
  // Deleted children must be removed even where no surviving canonical children remain.
  for (const node of new Set([...nodes.values(), ...built.values(), ...destinations.keys()])) {
    if (node.children.some((child) => managed.has(child.id)) || destinations.has(node))
      reconcile(node, managed, destinations.get(node) ?? []);
  }
  overlayDomains(document, root);
  // Function metadata is canonical for both imported and browser-created designs. Preserve
  // unknown attributes and all non-managed child nodes on surviving native functions.
  const projected = new Set(document.functions.map((fn) => fn.sourceNodeId).filter(Boolean));
  const originalFunctions = new Set(
    document.sourceTree
      ? (JSON.parse(document.sourceTree) as XmlNode).children
          .filter((node) => node.name === 'Function')
          .map((node) => node.id)
      : [],
  );
  const deleted = new Set([...originalFunctions].filter((id) => !projected.has(id)));
  root.children = root.children.filter((node) => !deleted.has(node.id));
  if (root.content)
    root.content = root.content.filter(
      (part) => typeof part === 'string' || !('nodeId' in part) || !deleted.has(part.nodeId),
    );
  for (const fn of document.functions) {
    const candidates = root.children.filter(
      (node) =>
        node.name === 'Function' &&
        (fn.sourceNodeId ? node.id === fn.sourceNodeId : node.attributes.ID === fn.id),
    );
    if (candidates.length > 1 || (fn.sourceNodeId && candidates.length !== 1))
      throw new Error('Missing or ambiguous native Function owner');
    const node = candidates[0] ?? {
      id: `web-Function:${fn.id}`,
      name: 'Function',
      path: '',
      text: '',
      children: [],
      attributes: {},
    };
    if (!candidates.length) {
      root.children.push(node);
      root.content?.push({ nodeId: node.id });
    }
    node.attributes.ID = fn.id;
    node.attributes.Name = fn.name;
    // Do not synthesize empty native attributes in an unchanged imported document.
    // Explicit edits carry these keys in canonical attributes (including intentional clears).
    if (Object.hasOwn(fn.attributes, 'Descriptions'))
      node.attributes.Descriptions = fn.description.replaceAll('\n', '#EOL#');
    for (const attribute of [
      'Summary',
      'Parameters',
      'Return',
      'SortKey',
      'FunctionTypeID',
      'DocFile',
    ] as const)
      if (Object.hasOwn(fn.attributes, attribute))
        node.attributes[attribute] = fn.attributes[attribute]!;
      else delete node.attributes[attribute];
  }
  overlayMenus(document, root);
  overlaySubsystems(document, root);
  overlayRelationships(document, root);
  overlayTables(document, root, templates);
  // Classification references on projected Table/Function owners are canonical too.
  // Never select a native node by a duplicate business ID.
  for (const [kind, owners, attribute] of [
    ['Table', document.tables, 'TableTypeID'],
    ['Function', document.functions, 'FunctionTypeID'],
  ] as const) {
    for (const owner of owners) {
      const sourceId = 'sourceNodeId' in owner ? owner.sourceNodeId : undefined;
      const candidates = root.children.filter(
        (node) =>
          node.name === kind && (sourceId ? node.id === sourceId : node.attributes.ID === owner.id),
      );
      if (candidates.length > 1) throw new Error('Ambiguous native classification owner');
      if (candidates.length === 1) {
        const node = candidates[0]!;
        if (Object.hasOwn(owner.attributes, attribute))
          node.attributes[attribute] = owner.attributes[attribute]!;
        else delete node.attributes[attribute];
      } else if (sourceId && document.sourceTree)
        throw new Error('Missing native classification owner');
      else if (Object.hasOwn(owner.attributes, attribute)) {
        const node: XmlNode = {
          id: `web-${kind}:${owner.id}`,
          name: kind,
          path: '',
          text: '',
          children: [],
          attributes: { ...owner.attributes, ID: owner.id, Name: owner.name },
        };
        root.children.push(node);
        root.content?.push({ nodeId: node.id });
      }
    }
  }
  const validateText = (node: XmlNode) => {
    const texts = [node.text, ...Object.values(node.attributes)];
    for (const part of node.content ?? []) {
      if (typeof part === 'string') texts.push(part);
      else if ('comment' in part) texts.push(part.comment);
      else if ('instruction' in part) texts.push(part.instruction.target, part.instruction.body);
    }
    if (texts.some((text) => !isNativeXmlText(text))) throw new Error('Invalid XML character');
    for (const child of node.children) validateText(child);
  };
  validateText(root);
  return root;
}

/** Project canonical tables by provenance, never by a duplicate business ID. A copied owner
 * receives a deep native template with fresh XML identities; its managed fields/keys are then
 * overlaid from the same canonical editor model as imported and Web-created tables. */
function overlayTables(document: ModelDocument, root: XmlNode, templates: Map<string, XmlNode>) {
  const original = root.children.filter((node) => node.name === 'Table');
  const used = new Set<string>();
  const copyTree = (node: XmlNode, prefix: string): XmlNode => {
    const children = node.children.map((child, index) => copyTree(child, `${prefix}:${index}`));
    const identities = new Map(
      node.children.map((child, index) => [child.id, children[index]!.id]),
    );
    return {
      ...node,
      id: prefix,
      path: '',
      attributes: { ...node.attributes },
      children,
      content: node.content?.map((part) =>
        typeof part !== 'string' && 'nodeId' in part
          ? { nodeId: identities.get(part.nodeId)! }
          : part,
      ),
    };
  };
  const desired = document.tables.map((table): XmlNode => {
    const candidates = table.sourceNodeId
      ? original.filter((node) => node.id === table.sourceNodeId)
      : original.filter((node) => node.id === `web-Table:${table.id}`);
    if (candidates.length > 1 || (table.sourceNodeId && candidates.length !== 1))
      throw new Error('Missing or ambiguous native Table owner');
    const source = candidates[0];
    if (source && used.has(source.id)) throw new Error('Duplicate native Table owner');
    if (source) used.add(source.id);
    const template = table.templateSourceNodeId
      ? templates.get(table.templateSourceNodeId)
      : undefined;
    if (table.templateSourceNodeId && !template)
      throw new Error('Missing native Table copy template');
    const node: XmlNode =
      source ??
      (template
        ? copyTree(template, `web-Table:${table.id}`)
        : {
            id: `web-Table:${table.id}`,
            name: 'Table',
            path: '',
            text: '',
            attributes: {},
            children: [],
          });
    if (!source && root.children.some((child) => child.id === node.id))
      throw new Error('Native Table identity collision');
    const wasIdless = source && !source.attributes.ID && table.id === `native:${source.id}`;
    clearKnownAttributes(node, table.attributes, ['SynchFile', 'Alias', 'TableTypeID']);
    node.attributes = {
      ...node.attributes,
      ...table.attributes,
      ID: wasIdless ? (source.attributes.ID ?? '') : table.id,
      Name: table.name,
      SubsystemID: table.group,
    };
    if (
      !source ||
      table.description !== (source.attributes.Descriptions ?? '').replaceAll('#EOL#', '\n')
    )
      node.attributes.Descriptions = table.description.replaceAll('\n', '#EOL#');
    if (!source || table.code !== (source.attributes.SortKey ?? table.code))
      node.attributes.SortKey = source ? table.code : (table.attributes.SortKey ?? table.code);
    const oldFields = node.children.filter((child) => child.name === 'TableField');
    const consumedFields = new Set<string>();
    const fields = table.fields.map((field): XmlNode => {
      // A new ID never inherits an unrelated deleted field's native node/unknown metadata.
      const templateIndex =
        template?.children.findIndex((child) => child.id === field.sourceNodeId) ?? -1;
      const candidates = oldFields.filter((child) =>
        field.sourceNodeId
          ? child.id === field.sourceNodeId ||
            (templateIndex >= 0 && child === node.children[templateIndex])
          : child.id === `${node.id}:web-field:${field.id}`,
      );
      if (candidates.length > 1 || (field.sourceNodeId && candidates.length !== 1))
        throw new Error('Missing or ambiguous native TableField owner');
      const match = candidates[0];
      if (match && consumedFields.has(match.id))
        throw new Error('Duplicate native TableField owner');
      if (match) consumedFields.add(match.id);
      const child: XmlNode = match ?? {
        id: `${node.id}:web-field:${field.id}`,
        name: 'TableField',
        path: '',
        text: '',
        attributes: {},
        children: [],
      };
      clearKnownAttributes(child, field.attributes, [
        'Alias',
        'AttributeType',
        'ShowOnModel',
        'NoUpdate',
        'Default',
      ]);
      child.attributes = {
        ...(!match
          ? {
              Alias: '',
              AttributeType: 'NATIVE',
              NoUpdate: 'false',
              ShowOnModel: 'true',
              Default: '',
            }
          : {}),
        ...child.attributes,
        ...field.attributes,
        ID: field.id,
        Name: field.name,
      };
      if (
        !match ||
        field.description !== (match.attributes.Descriptions ?? '').replaceAll('#EOL#', '\n')
      )
        child.attributes.Descriptions = field.description.replaceAll('\n', '#EOL#');
      if (field.domainId) child.attributes.DataTypeID = field.domainId;
      else delete child.attributes.DataTypeID;
      // Native TableField@NotNull is the inverse of canonical nullable (Modeler.java
      // 20475, 28614–28616). Preserve absent/unknown source spelling on unchanged
      // imports; new fields and changed constraints must be represented explicitly.
      if (!match || field.nullable !== (match.attributes.NotNull !== 'true'))
        child.attributes.NotNull = field.nullable ? 'false' : 'true';
      return child;
    });
    reconcile(node, new Set(oldFields.map((child) => child.id)), fields);
    const oldKeys = node.children.filter((child) => child.name === 'TableKey');
    const templateKeys = !source && template?.children.filter((child) => child.name === 'TableKey');
    const keySource = (id: string) =>
      templateKeys ? oldKeys[templateKeys.findIndex((child) => child.id === id)]?.id : id;
    const taken = new Set<string>();
    const anchored = new Set(
      table.keys.flatMap((key) => (key.sourceNodeId ? [keySource(key.sourceNodeId)] : [])),
    );
    const keys = table.keys.map((key, index): XmlNode => {
      // Ambiguous native business IDs must not move retained children between keys.
      const available = oldKeys.filter((child) => !taken.has(child.id));
      const candidates = available.filter((child) =>
        key.sourceNodeId
          ? child.id === keySource(key.sourceNodeId)
          : !anchored.has(child.id) && child.attributes.ID === key.id,
      );
      if ((key.sourceNodeId && candidates.length !== 1) || candidates.length > 1)
        throw new Error(
          'Missing or ambiguous TableKey source; reopen the original design to recover key identities',
        );
      const match = candidates[0];
      if (match) taken.add(match.id);
      const child: XmlNode = match ?? {
        id: `${node.id}:key:${index}`,
        name: 'TableKey',
        path: '',
        text: '',
        attributes: {},
        children: [],
      };
      child.attributes = { ...child.attributes, ...key.attributes, Type: key.type };
      if (key.id !== undefined) child.attributes.ID = key.id;
      else delete child.attributes.ID;
      if (key.sortKey !== undefined) child.attributes.SortKey = key.sortKey;
      else delete child.attributes.SortKey;
      const oldParts = child.children.filter((part) => part.name === 'TableKeyField');
      const usedParts = new Set<string>();
      const parts = key.fields.map((field, position): XmlNode => {
        // A new component must not inherit a removed component's unknown metadata.
        const original = oldParts.find(
          (part) => !usedParts.has(part.id) && part.attributes.FieldID === field,
        );
        if (original) usedParts.add(original.id);
        const part: XmlNode = original ?? {
          id: `${child.id}:part:${position}`,
          name: 'TableKeyField',
          path: '',
          text: '',
          attributes: {},
          children: [],
        };
        const component = key.components?.[position];
        part.attributes = { ...part.attributes, ...component?.attributes, FieldID: field };
        if (component?.sortKey !== undefined) part.attributes.SortKey = component.sortKey;
        else delete part.attributes.SortKey;
        if (component?.ascDesc !== undefined) part.attributes.AscDesc = component.ascDesc;
        else delete part.attributes.AscDesc;
        return part;
      });
      reconcile(child, new Set(oldParts.map((part) => part.id)), parts);
      return child;
    });
    reconcile(node, new Set(oldKeys.map((child) => child.id)), keys);
    const oldReferences = node.children.filter((child) => child.name === 'Refer');
    const references = table.references.map((reference, index): XmlNode => {
      const match = oldReferences.find((child) => child.id === reference.id);
      const child: XmlNode = match ?? {
        id: reference.id,
        name: 'Refer',
        path: '',
        text: '',
        attributes: {},
        children: [],
      };
      child.attributes = {
        ...child.attributes,
        ...referenceNativeAttributes(
          {
            ...reference,
            displayFields: [
              ...new Set([
                ...reference.displayFields,
                ...referenceDependencyFields(table, reference),
              ]),
            ],
          },
          index,
        ),
      };
      return child;
    });
    reconcile(node, new Set(oldReferences.map((child) => child.id)), references);
    const oldScripts = node.children.filter((child) => child.name === 'Script');
    const scripts = table.scripts.map((script): XmlNode => {
      // Identity, never position: a new script must not inherit a removed/reordered
      // script's unknown children or original attributes.
      const match = oldScripts.find((child) => child.id === script.id);
      const child: XmlNode = match ?? {
        id: script.id,
        name: 'Script',
        path: '',
        text: '',
        attributes: {},
        children: [],
      };
      const previousText = (child.attributes.Text || child.text).replaceAll('#EOL#', '\n');
      clearKnownAttributes(child, script.attributes, ['Hold']);
      child.attributes = { ...child.attributes, ...script.attributes };
      if (script.text !== previousText) {
        if ('Text' in child.attributes || !child.text)
          child.attributes.Text = script.text.replaceAll('\n', '#EOL#');
        else {
          child.text = script.text.replaceAll('\n', '#EOL#');
          if (child.content) {
            let written = false;
            child.content = child.content.flatMap<NonNullable<XmlNode['content']>[number]>(
              (part) => {
                if (typeof part !== 'string') return [part];
                if (written) return [];
                written = true;
                return [child.text];
              },
            );
            if (!written) child.content.unshift(child.text);
          }
        }
      }
      if (script.name !== (match?.attributes.Name ?? '')) child.attributes.Name = script.name;
      if (script.event !== (match?.attributes.EventP ?? '')) child.attributes.EventP = script.event;
      if (script.phase !== (match?.attributes.EventR ?? '')) child.attributes.EventR = script.phase;
      return child;
    });
    reconcile(node, new Set(oldScripts.map((child) => child.id)), scripts);
    return node;
  });
  reconcile(root, new Set(original.map((node) => node.id)), desired);
}

/** Canonical relationships own native root nodes. Removing a relation releases its
 * Table1ID/Table2ID references before a table can be removed or renamed. */
function overlayRelationships(document: ModelDocument, root: XmlNode) {
  const originals = root.children.filter((node) => node.name === 'Relationship');
  const used = new Set<string>();
  const desired = document.relationships.map((relation): XmlNode => {
    const matches = relation.sourceNodeId
      ? originals.filter((node) => node.id === relation.sourceNodeId)
      : originals.filter((node) => node.attributes.ID === relation.id);
    if (matches.length > 1 || (relation.sourceNodeId && matches.length !== 1))
      throw new Error('Missing or ambiguous native Relationship owner');
    const source = matches[0];
    if (source && used.has(source.id)) throw new Error('Duplicate native Relationship owner');
    if (source) used.add(source.id);
    const node: XmlNode = source ?? {
      id: `web-Relationship:${relation.id}`,
      name: 'Relationship',
      path: '',
      text: '',
      attributes: {},
      children: [],
    };
    if (!source && root.children.some((child) => child.id === node.id))
      throw new Error('Native Relationship identity collision');
    const before = { ...node.attributes };
    clearKnownAttributes(node, relation.attributes, [
      'TableKey1ID',
      'TableKey2ID',
      'ExistWhen1',
      'ExistWhen2',
    ]);
    node.attributes = { ...node.attributes, ...relation.attributes };
    const bindings = {
      ID:
        source && !before.ID && relation.id === `native:${source.id}`
          ? (before.ID ?? '')
          : relation.id,
      Type: relation.type,
      Table1ID: relation.from,
      Table2ID: relation.to,
    };
    for (const [key, value] of Object.entries(bindings))
      if (
        !source ||
        Object.hasOwn(before, key) ||
        Object.hasOwn(relation.attributes, key) ||
        value !== (before[key] ?? '')
      )
        node.attributes[key] = value;
    return node;
  });
  reconcile(root, new Set(originals.map((node) => node.id)), desired);
}

export function overlaySubsystems(document: ModelDocument, root: XmlNode) {
  const original = root.children.filter((node) => node.name === 'Subsystem');
  const used = new Set<string>();
  const desired = document.groups.map((group): XmlNode => {
    const candidates = original.filter((node) =>
      group.sourceNodeId ? node.id === group.sourceNodeId : node.attributes.ID === group.id,
    );
    if (candidates.length > 1 || (group.sourceNodeId && candidates.length !== 1))
      throw new Error('Ambiguous Subsystem source');
    const source = candidates[0];
    if (source && used.has(source.id)) throw new Error('Duplicate Subsystem source');
    if (source) used.add(source.id);
    const node: XmlNode = source ?? {
      id: `subsystem:${group.id}`,
      name: 'Subsystem',
      path: '',
      attributes: {},
      text: '',
      children: [],
    };
    const before = { ...node.attributes };
    clearKnownAttributes(node, group.attributes ?? {}, ['DatamodelDescription']);
    node.attributes = { ...node.attributes, ...group.attributes };
    const bindings = {
      ID: group.id,
      Name: group.name,
      SortKey: group.sortKey ?? '',
      Descriptions: (group.description ?? '').replaceAll('\n', '#EOL#'),
    };
    for (const [key, value] of Object.entries(bindings))
      if (!source || value !== (before[key] ?? '')) node.attributes[key] = value;
    const diagram = document.diagrams.find((item) => item.id === group.id);
    if (diagram) {
      const originals = node.children.filter((child) => child.name === 'SubsystemTable');
      const taken = new Set<string>();
      const instances = diagram.nodes.map((instance, index) => {
        const candidates = instance.webPlacement
          ? []
          : originals.filter((child) =>
              instance.sourceNodeId
                ? child.id === instance.sourceNodeId
                : child.attributes.TableID === instance.table,
            );
        if (candidates.length > 1)
          throw new Error(
            'Ambiguous SubsystemTable source; reopen the original design to recover box identities',
          );
        const source = candidates.find((child) => !taken.has(child.id));
        if (instance.sourceNodeId && !source)
          throw new Error('Missing or duplicate SubsystemTable source');
        if (source) taken.add(source.id);
        const child = source ?? {
          id: `subsystem-table:${group.id}:${index}`,
          name: 'SubsystemTable',
          path: '',
          attributes: {},
          text: '',
          children: [],
        };
        const before = { ...child.attributes };
        child.attributes = { ...child.attributes, ...instance.attributes, TableID: instance.table };
        const position = nativeDiagramPosition(before.BoxPosition);
        if (!source || instance.x !== (position?.x ?? 0) || instance.y !== (position?.y ?? 0))
          child.attributes.BoxPosition = `${Math.round(instance.x / 1.5)},${Math.round(instance.y / 2)}`;
        if (!source || instance.visible !== (before.ShowOnModel !== 'false'))
          child.attributes.ShowOnModel = String(instance.visible);
        if (!source || instance.instance !== (before.Instance ?? ''))
          child.attributes.Instance = instance.instance;
        if (instance.samples !== undefined) {
          const originals = new Map(
            child.children.filter((row) => row.name === 'Instance').map((row) => [row.id, row]),
          );
          const managed = new Set(originals.keys());
          const rows = instance.samples.map((sample, rowIndex): XmlNode => {
            const original = sample.sourceId ? originals.get(sample.sourceId) : undefined;
            if (sample.sourceId && !original)
              throw new Error('Missing or duplicate Instance source');
            if (original) originals.delete(original.id);
            const row = original ?? {
              id: `${child.id}:sample:${rowIndex}`,
              name: 'Instance',
              path: '',
              attributes: {},
              text: '',
              children: [],
            };
            for (const [key, value] of [
              ['SortKey', sample.sortKey],
              ['Text', sample.text],
            ] as const)
              if (value !== undefined) row.attributes[key] = value;
              else delete row.attributes[key];
            return row;
          });
          reconcile(child, managed, rows);
        }
        return child;
      });
      reconcile(node, new Set(originals.map((child) => child.id)), instances);
      const oldRelations = node.children.filter((child) => child.name === 'SubsystemRelationship');
      const usedRelations = new Set<string>();
      const relations = diagram.relations
        .filter((relation) =>
          document.relationships.some((item) => item.id === relation.relationship),
        )
        .map((relation, index): XmlNode => {
          const candidates = relation.webPlacement
            ? []
            : oldRelations.filter(
                (child) => child.attributes.RelationshipID === relation.relationship,
              );
          const source = candidates.find((child) => !usedRelations.has(child.id));
          if (source) usedRelations.add(source.id);
          const child: XmlNode = source ?? {
            id: `subsystem-relationship:${group.id}:${index}`,
            name: 'SubsystemRelationship',
            path: '',
            attributes: {},
            text: '',
            children: [],
          };
          const before = { ...child.attributes };
          child.attributes = {
            ...child.attributes,
            ...relation.attributes,
            RelationshipID: relation.relationship,
          };
          for (const [key, value] of [
            ['TerminalIndex1', relation.sourceIndex],
            ['TerminalIndex2', relation.targetIndex],
          ] as const)
            if (!source || value !== (nativeTerminalIndex(before[key]) ?? -1))
              child.attributes[key] = String(value);
          if (!source || relation.visible !== (before.ShowOnModel !== 'false'))
            child.attributes.ShowOnModel = String(relation.visible);
          return child;
        });
      reconcile(node, new Set(oldRelations.map((child) => child.id)), relations);
    }
    return node;
  });
  reconcile(root, new Set(original.map((node) => node.id)), desired);
  for (const [kind, owners] of [
    ['Table', document.tables],
    ['Function', document.functions],
  ] as const) {
    for (const owner of owners) {
      const candidates = root.children.filter(
        (node) =>
          node.name === kind &&
          (owner.sourceNodeId ? node.id === owner.sourceNodeId : node.attributes.ID === owner.id),
      );
      if (candidates.length > 1 || (owner.sourceNodeId && candidates.length !== 1))
        throw new Error('Ambiguous Subsystem owner');
      if (candidates[0] && (candidates[0].attributes.SubsystemID ?? '') !== owner.group)
        candidates[0].attributes.SubsystemID = owner.group;
    }
  }
}

/** Native TableField has no inline physical type. Materialize each explicitly individual Web
 * type as a distinct dictionary entry for export only, without conflating equal logical domains. */
function nativeFieldDomains(document: ModelDocument): ModelDocument {
  if (document.kind !== 'design') return document;
  const entries = [...(document.domains?.entries ?? [])];
  const source = document.sourceTree ? (JSON.parse(document.sourceTree) as XmlNode) : undefined;
  const sourceFields = new Map(
    source?.children
      .filter((node) => node.name === 'Table')
      .flatMap((node) => node.children.filter((child) => child.name === 'TableField'))
      .map((node) => [node.id, node]),
  );
  const used = new Set([
    ...entries.map((domain) => domain.id),
    // Deleted provenance is reserved too: auto domains must never adopt a former node.
    ...(source?.children
      .filter((node) => node.name === 'DataType')
      .map((node) => node.attributes.ID ?? '') ?? []),
    ...document.tables.flatMap((table) =>
      table.fields.flatMap((field) => (field.domainId ? [field.domainId] : [])),
    ),
  ]);
  let next = 1n;
  const tables = document.tables.map((table) => ({
    ...table,
    fields: table.fields.map((field) => {
      if (field.domainId) return field;
      const original = field.sourceNodeId ? sourceFields.get(field.sourceNodeId) : undefined;
      // A native TableField has no inline type. The importer represents absent DataTypeID as
      // VARCHAR/0/0, not an asserted physical VARCHAR(0). Keep that untouched absence visible;
      // an explicit physical edit or domain selection takes the normal compatibility path.
      if (
        original &&
        !original.attributes.DataTypeID &&
        field.type === 'VARCHAR' &&
        field.size === 0 &&
        field.scale === 0
      )
        return field;
      while (used.has(String(next))) next++;
      const id = String(next++);
      used.add(id);
      let converted;
      try {
        converted = toNativeDataType(field);
      } catch (error) {
        throw new Error(`Field ${table.id}.${field.id}: ${String(error)}`);
      }
      entries.push({
        id,
        name: field.name || field.id,
        type: converted.basicType,
        size: converted.size,
        scale: converted.scale,
        sqlExpression: converted.sqlExpression ?? '',
        attributes: {},
      });
      return { ...field, domainId: id };
    }),
  }));
  return entries.length ? { ...document, tables, domains: { format: 1, entries } } : document;
}

function overlayDomains(document: ModelDocument, root: XmlNode) {
  if (!document.domains) return;
  const original = root.children.filter((node) => node.name === 'DataType');
  const used = new Set<string>();
  const desired = document.domains.entries.map((domain): XmlNode => {
    // Business ID reuse is not provenance. New entries may not acquire deleted source metadata.
    const candidates = domain.sourceId
      ? original.filter((node) => node.id === domain.sourceId)
      : [];
    if (candidates.length > 1 || (domain.sourceId && candidates.length !== 1))
      throw new Error('Ambiguous DataType source');
    const source = candidates[0];
    if (source && used.has(source.id)) throw new Error('Duplicate DataType source');
    if (source) used.add(source.id);
    const node: XmlNode = source ?? {
      id: `domain:${domain.id}`,
      name: 'DataType',
      path: '',
      attributes: {},
      text: '',
      children: [],
    };
    const before = { ...node.attributes };
    // Native metadata is authoritative in attributes; typed domain properties own
    // their bound fields. Compare normalized values to avoid rewriting 010 into 10.
    for (const name of nativeDataTypeDescriptor.attributes) {
      if (Object.hasOwn(domain.attributes, name)) node.attributes[name] = domain.attributes[name]!;
      else delete node.attributes[name];
    }
    const baselineType =
      before.BasicType === 'DATETIME' ? 'TIMESTAMP' : before.BasicType || 'VARCHAR';
    const baselineSize =
      Number.isFinite(Number(before.Length)) && before.Length !== undefined
        ? Number(before.Length)
        : 100;
    const baselineScale =
      Number.isFinite(Number(before.Decimal)) && before.Decimal !== undefined
        ? Number(before.Decimal)
        : 0;
    // Preserve untouched unknown/incomplete imported definitions. New/edited types and old
    // exports carrying known physical type words must use the same native compatibility adapter.
    let converted;
    if (
      !source ||
      domain.type !== baselineType ||
      domain.size !== baselineSize ||
      domain.scale !== baselineScale ||
      (before.BasicType !== undefined && isNativeConvertiblePhysicalType(domain.type))
    ) {
      try {
        converted = toNativeDataType(domain);
      } catch (error) {
        throw new Error(`DataType ${domain.id}: ${String(error)}`);
      }
    }
    const bindings: [string, string, string][] = [
      ['ID', domain.id, domain.id],
      ['Name', domain.name, before.Name ?? ''],
      ['BasicType', converted?.basicType ?? domain.type, baselineType],
      ['Length', String(converted?.size ?? domain.size), String(baselineSize)],
      ['Decimal', String(converted?.scale ?? domain.scale), String(baselineScale)],
      [
        'SQLExpression',
        domain.sqlExpression || converted?.sqlExpression || '',
        before.SQLExpression ?? '',
      ],
    ];
    for (const [name, value, baseline] of bindings)
      if (!source || value !== baseline) node.attributes[name] = value;
    return node;
  });
  reconcile(root, new Set(original.map((node) => node.id)), desired);
}

const escapeText = (text: string) =>
  text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\r', '&#13;');
const escapeAttribute = (text: string) =>
  escapeText(text).replaceAll('"', '&quot;').replaceAll('\n', '&#10;').replaceAll('\t', '&#9;');
function serializeMisc(part: import('@xtea/model').XmlMisc) {
  if ('comment' in part) return `<!--${part.comment}-->`;
  const { target, body } = part.instruction;
  return `<?${target}${body ? ' ' + body : ''}?>`;
}
function serialize(node: XmlNode): string {
  assertNativeXmlTree(node);
  return (
    (node.beforeRoot ?? []).map((part) => serializeMisc(part) + '\n').join('') +
    serializeValidated(node) +
    (node.afterRoot ?? []).map((part) => '\n' + serializeMisc(part)).join('')
  );
}
function serializeValidated(node: XmlNode): string {
  const attributes = Object.entries(node.attributes)
    .map(([key, value]) => ` ${key}="${escapeAttribute(value)}"`)
    .join('');
  const children = new Map(node.children.map((child) => [child.id, child]));
  const body = node.content
    ? node.content
        .map((part) => {
          if (typeof part === 'string') return escapeText(part);
          if ('nodeId' in part) {
            const child = children.get(part.nodeId);
            if (!child) throw new Error('Invalid native mixed-content reference');
            return serializeValidated(child);
          }
          if ('cdata' in part) return `<![CDATA[${part.cdata}]]>`;
          return serializeMisc(part);
        })
        .join('')
    : escapeText(node.text) + node.children.map(serializeValidated).join('');
  return `<${node.name}${attributes}>${body}</${node.name}>`;
}

/** E08 feature-scoped export: canonical keys/references over immutable imported provenance. */
export function exportRuntimeReferenceXml(input: ModelDocument): string {
  const document = hydrateRuntimeKeyIdentities(modelDocumentSchema.parse(input));
  if (document.kind !== 'runtime' || !document.sourceTree)
    throw new Error('Runtime reference export requires imported native provenance');
  const root = JSON.parse(document.sourceTree) as XmlNode;
  for (const table of document.tables) {
    const matches = root.children.filter(
      (child) => child.name === 'Table' && child.id === table.sourceNodeId,
    );
    if (matches.length !== 1) throw new Error('Missing or ambiguous runtime Table provenance');
    const node = matches[0]!;
    const overlay = (kind: string, desired: XmlNode[]) =>
      reconcile(
        node,
        new Set(node.children.filter((child) => child.name === kind).map((child) => child.id)),
        desired,
      );
    const refs = node.children.filter((child) => child.name === 'Refer');
    const used = new Set<string>();
    overlay(
      'Refer',
      table.references.map((ref, index) => {
        if (used.has(ref.id)) throw new Error('Duplicate reference identity');
        used.add(ref.id);
        return {
          ...(refs.find((child) => child.id === ref.id) ?? {
            id: ref.id,
            name: 'Refer',
            path: '',
            text: '',
            children: [],
          }),
          attributes: referenceNativeAttributes(
            {
              ...ref,
              displayFields: [
                ...new Set([...ref.displayFields, ...referenceDependencyFields(table, ref)]),
              ],
            },
            index,
          ),
        };
      }),
    );
    const keys = node.children.filter((child) => child.name === 'Key');
    const usedKeys = new Set<string>();
    overlay(
      'Key',
      table.keys.map((key, index) => {
        // An identity-less key in an imported table may be an edited/ambiguous legacy key.
        // Never replace its unknown child metadata with an empty new node or an old slot.
        if (key.id === undefined && keys.length)
          throw new Error(
            'Missing or ambiguous runtime Key provenance; retain the canonical JSON or reimport before editing keys',
          );
        const id = key.id ?? `${node.id}:key:${index}`;
        if (usedKeys.has(id)) throw new Error('Duplicate runtime Key identity');
        usedKeys.add(id);
        const matches = keys.filter((child) => child.id === id);
        if (matches.length > 1) throw new Error('Missing or ambiguous runtime Key provenance');
        const source = matches[0];
        return {
          ...(source ?? {
            id,
            name: 'Key',
            path: '',
            text: '',
            children: [],
          }),
          attributes: {
            ...source?.attributes,
            ...key.attributes,
            Type: key.type,
            Fields: runtimeKeyFieldTokens(key).join(';'),
          },
        };
      }),
    );
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + serialize(root);
}

/** Feature-scoped runtime overlay; unrelated native definitions and extension nodes stay immutable. */
export function exportRuntimeRowAdditionXml(input: ModelDocument): string {
  const document = modelDocumentSchema.parse(input);
  if (document.kind !== 'runtime' || !document.sourceTree)
    throw new Error('Runtime row-add export requires imported native provenance');
  const root = JSON.parse(document.sourceTree) as XmlNode;
  for (const fn of document.functions.filter((item) => item.type === 'XF310')) {
    const node = root.children.find(
      (child) => child.name === 'Function' && child.id === fn.sourceNodeId,
    );
    if (!node) throw new Error('Missing runtime Function provenance');
    const list = fn.addRowList;
    writeRowAdditionAttributes(node.attributes, list);
    const overlay = (
      kind: string,
      items: { sourceNodeId?: string; attributes?: Record<string, string> }[],
      project: (
        item: { attributes?: Record<string, string> },
        index: number,
      ) => Record<string, string>,
    ) => {
      const original = node.children.filter((child) => child.name === kind);
      const used = new Set<string>();
      const desired = items.map((item, index) => {
        const candidates = item.sourceNodeId
          ? original.filter((child) => child.id === item.sourceNodeId)
          : item.attributes && Object.keys(item.attributes).length
            ? original.filter((child) =>
                Object.entries(item.attributes!).every(
                  ([key, value]) => child.attributes[key] === value,
                ),
              )
            : [];
        if (candidates.length > 1 || (item.sourceNodeId && candidates.length !== 1))
          throw new Error('Missing or ambiguous runtime row-add child provenance');
        const source = candidates[0];
        if (source && used.has(source.id))
          throw new Error('Duplicate runtime row-add child provenance');
        if (source) used.add(source.id);
        return {
          ...(source ?? {
            id: `${node.id}:${kind}:web:${index}`,
            name: kind,
            path: '',
            text: '',
            children: [],
          }),
          attributes: { ...source?.attributes, ...item.attributes, ...project(item, index) },
        };
      });
      reconcile(node, new Set(original.map((child) => child.id)), desired);
    };
    for (const [kind, fields] of [
      ['AddRowListColumn', list?.columns ?? []],
      ['AddRowListFilter', list?.filters ?? []],
    ] as const) {
      overlay(kind, fields, (_item, index) => {
        const field = fields[index]!;
        const options = optionTokens(field.options).filter(
          (option) => option !== 'HIDDEN' && !option.startsWith('CAPTION('),
        );
        if (!field.visible) options.push('HIDDEN');
        if (field.caption) options.push('CAPTION(' + field.caption + ')');
        return { DataSource: field.source, Order: String(index), FieldOptions: options.join(',') };
      });
    }
    for (const [kind, buttons] of [
      ['Button', fn.buttons],
      ['AddRowListButton', list?.buttons ?? []],
    ] as const)
      overlay(kind, buttons, (_item, index) => ({
        Caption: buttons[index]!.caption,
        Action: buttons[index]!.action,
        Order: String(index),
        ...(buttons[index]!.number === undefined ? {} : { Number: buttons[index]!.number! }),
        ...(buttons[index]!.position === undefined
          ? {}
          : { Position: String(buttons[index]!.position) }),
      }));
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + serialize(root);
}

/** Shared serializer for feature-scoped overlays; does not mutate the tree. */
export function serializeNativeTree(root: XmlNode): string {
  return serialize(root);
}

export function exportNativeDefinitionsXml(document: ModelDocument): string {
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' + serialize(exportNativeDefinitionTree(document))
  );
}
