import {
  modelDocumentSchema,
  LEGACY_FILE_LIMIT,
  hydrateRuntimeKeyIdentities,
  runtimeKeyFieldTokens,
  hydrateMenuDocument,
  editorSystemOf,
  systemFields,
  referenceNativeAttributes,
  referenceDependencyFields,
  referenceProblems,
  nativeReferenceOrder,
  optionTokens,
  functionDefinitionProblems,
  type ModelDocument,
  type XmlNode,
} from '@xtea/model';
import { exportRuntimeFunctionsTree } from './function-export';
import {
  exportNativeDefinitionTree,
  overlayMenus,
  overlaySubsystems,
  reconcile,
  serializeNativeTree,
} from './native-export';
import { decodeXml, parseXml } from './xml';
import { encodeUtf32 } from './utf32';
import { encodeIso2022Jp } from './iso-2022-jp';
import { prepareNativeReaderTree } from './native-reader-export';
import {
  nativeRuntimeOrder,
  writeNativeRemarks,
  writeNativeScriptText,
} from './runtime-native-values';

const make = (id: string, name: string): XmlNode => ({
  id,
  name,
  path: '',
  attributes: {},
  text: '',
  children: [],
});
const eol = (value: string) => value.replaceAll('\n', '#EOL#');

function nativeRemarksBaseline(node: XmlNode, hasSource: boolean) {
  // Preserve original presence on import; new owners use the Editor's empty slot.
  return node.attributes.Remarks ?? (hasSource ? undefined : '');
}

/** Stable native identities are independent of visible/editable IDs. Never adopt a deleted
 * owner's unknown metadata by position. Old runtime field saves are hydrated only on a unique ID. */
function collection<T>(
  parent: XmlNode,
  kind: string,
  entries: T[],
  identity: (entry: T) => string | undefined,
  bind: (entry: T, node: XmlNode, index: number) => void,
  stableKey?: (entry: T) => string,
  ordered = false,
) {
  const original = parent.children.filter((node) => node.name === kind);
  const orderSnapshot = ordered
    ? original.map((node) => ({ ...node, attributes: { Order: node.attributes.Order! } }))
    : [];
  const used = new Set<string>();
  const desired = entries.map((entry, index) => {
    const id = identity(entry);
    const matches = id ? original.filter((node) => node.id === id) : [];
    if (matches.length > 1 || (id && !matches.length))
      throw new Error(`Missing or ambiguous ${kind} source identity: ${id}`);
    const node =
      matches[0] ?? make(`${parent.id}:export:${kind}:${stableKey?.(entry) ?? index}`, kind);
    if (used.has(node.id)) throw new Error(`Duplicate ${kind} source identity`);
    used.add(node.id);
    bind(entry, node, index);
    return node;
  });
  reconcile(
    parent,
    new Set(original.map((node) => node.id)),
    ordered ? nativeRuntimeOrder(orderSnapshot, desired) : desired,
  );
}

// Only documented owned attributes can be cleared by omission. Extension attributes
// absent from older projections remain source-owned rather than disappearing.
function clearOmitted(node: XmlNode, canonical: Record<string, string>, names: readonly string[]) {
  for (const name of names) if (!Object.hasOwn(canonical, name)) delete node.attributes[name];
}
function common(document: ModelDocument, root: XmlNode) {
  clearOmitted(root, document.attributes, [
    ...Object.values(systemFields).flat(),
    'Remarks',
    'Descriptions',
    'Version',
    'RefFiles',
    'DocFileFormat',
    'FormatVersion',
    'CurrencyTable',
    'CurrencyDetailTable',
    'DDLCommentMark',
    'DDLSectionMark',
    'DDLAdditionalParms',
    'DDLCommentWithAlias',
    'DDLIgnoreFK',
    'DDLConvertCamel',
    'UseTableNameToCreateTable',
  ]);
  root.attributes = { ...root.attributes, ...document.attributes, Name: document.name };
  if (document.system) {
    Object.assign(root.attributes, {
      Descriptions: eol(document.system.description),
      Version: document.system.version,
      RefFiles: document.system.refFiles,
      DocFileFormat: document.system.docFileFormat,
    });
    const ids = new Set(root.children.filter((n) => n.name === 'Terms').map((n) => n.id));
    collection(
      root,
      'Terms',
      document.system.terms,
      (term) => (ids.has(term.id) ? term.id : undefined),
      (term, node) => {
        node.attributes = {
          ...node.attributes,
          ...term.attributes,
          Header: term.header,
          Descriptions: eol(term.description),
          HtmlFileName: term.htmlFileName,
          SortKey: term.sortKey,
        };
      },
      (term) => term.id,
    );
  }
  if (document.maintenanceLogs) {
    const ids = new Set(root.children.filter((n) => n.name === 'MaintenanceLog').map((n) => n.id));
    collection(
      root,
      'MaintenanceLog',
      document.maintenanceLogs,
      (log) => (ids.has(log.id) ? log.id : undefined),
      (log, node) => {
        const oldHeading =
          !log.headingAttribute &&
          ids.has(log.id) &&
          Object.hasOwn(node.attributes, 'Header') &&
          !Object.hasOwn(node.attributes, 'Headder');
        const heading =
          log.headingAttribute ??
          (document.kind === 'runtime' && !ids.has(log.id) ? 'Header' : 'Headder');
        node.attributes = {
          ...node.attributes,
          ...log.attributes,
          // Pre-I01 saves did not project runtime Header, so an empty typed
          // heading cannot clear source metadata that was never editable.
          ...(oldHeading && !log.headder ? {} : { [heading]: log.headder }),
          Descriptions: eol(log.description),
          SortKey: log.sortKey,
        };
      },
      (log) => log.id,
    );
  }
  for (const [kind, entries] of [
    ['SubDB', editorSystemOf(document).subDBs],
    ['PrintFont', editorSystemOf(document).printFonts],
  ] as const) {
    unique(
      kind,
      entries.map((entry) => entry.attributes.ID ?? (entry.sourceId ? '' : entry.id)),
    );
    collection(
      root,
      kind,
      entries,
      (entry) => entry.sourceId,
      (entry, node) => {
        clearOmitted(
          node,
          entry.attributes,
          kind === 'SubDB'
            ? ['Name', 'User', 'Password', 'DBCP', 'Description']
            : ['FontName', 'PDFFontName', 'PDFEncoding'],
        );
        node.attributes = { ...node.attributes, ...entry.attributes };
        if (!entry.sourceId) node.attributes.ID = entry.attributes.ID ?? entry.id;
      },
      (entry) => entry.id,
    );
  }
  for (const key of ['LoginScript', 'ScriptFunctions']) {
    const scripts = document.scripts.filter((script) => script.event === key);
    if (scripts.length > 1) throw new Error(`System ${key} has only one native script slot`);
    if (scripts.length) root.attributes[key] = eol(scripts[0]!.text);
    else delete root.attributes[key];
  }
  if (document.scripts.some((script) => !['LoginScript', 'ScriptFunctions'].includes(script.event)))
    throw new Error('System script event cannot be represented in legacy XML');
}

function runtimeTables(document: ModelDocument, root: XmlNode) {
  const originals = root.children.filter((node) => node.name === 'Table');
  // The scoped exporter synthesizes Web tables. They are replaced here by the same full
  // overlay as imported tables, rather than treating source-less definitions differently.
  collection(
    root,
    'Table',
    document.tables,
    (table) =>
      table.sourceNodeId ?? originals.find((node) => node.id === `web-table:${table.id}`)?.id,
    (table, node) => {
      const originalRemarks = nativeRemarksBaseline(node, table.sourceNodeId !== undefined);
      clearOmitted(node, table.attributes, [
        'DB',
        'ModuleID',
        'PhysicalID',
        'UpdateCounter',
        'DetailRowNumberAuto',
      ]);
      node.attributes = {
        ...node.attributes,
        ...table.attributes,
        ID: table.id,
        Name: table.name,
        SubsystemID: table.group,
        X: String(table.position.x),
        Y: String(table.position.y),
      };
      writeNativeRemarks(node, originalRemarks, table.description);
      const oldFields = node.children.filter((child) => child.name === 'Field');
      collection(
        node,
        'Field',
        table.fields,
        (field) => {
          if (field.sourceNodeId) return field.sourceNodeId;
          if (document.fieldIdentityVersion)
            return oldFields.find((child) => child.id === `web-table:${table.id}:${field.id}`)?.id;
          const matches = oldFields.filter((child) => child.attributes.ID === field.id);
          if (matches.length > 1) throw new Error(`Ambiguous Field owner: ${table.id}.${field.id}`);
          if (!matches.length && table.sourceNodeId && oldFields.length)
            throw new Error(
              `Reimport this older source before exporting edited Field identities: ${table.id}.${field.id}`,
            );
          return matches[0]?.id;
        },
        (field, child) => {
          const originalRemarks = nativeRemarksBaseline(
            child,
            table.sourceNodeId !== undefined && oldFields.includes(child),
          );
          clearOmitted(child, field.attributes, [
            'ColumnName',
            'NoUpdate',
            'ByteaTypeField',
            'Default',
            'PhysicalID',
          ]);
          const options = optionTokens(field.attributes.TypeOptions ?? '').filter(
            (token) => token !== 'VIRTUAL',
          );
          if (field.virtual) options.push('VIRTUAL');
          child.attributes = {
            ...child.attributes,
            ...field.attributes,
            ID: field.id,
            Name: field.name,
            Type: field.type === 'TIMESTAMP' ? 'DATETIME' : field.type,
            Size: String(field.size),
            Decimal: String(field.scale),
            Nullable: field.nullable ? 'T' : 'F',
            TypeOptions: options.join(','),
          };
          writeNativeRemarks(child, originalRemarks, field.description);
        },
        undefined,
        true,
      );
      const keyIds = new Set(
        node.children.filter((child) => child.name === 'Key').map((child) => child.id),
      );
      collection(
        node,
        'Key',
        table.keys,
        (key) => {
          if (key.id === undefined && document.sourceTree && keyIds.size)
            throw new Error(`Missing or ambiguous runtime Key provenance: ${table.id}`);
          return key.id && keyIds.has(key.id) ? key.id : undefined;
        },
        (key, child) => {
          child.attributes = {
            ...child.attributes,
            ...key.attributes,
            Type: key.type,
            Fields: runtimeKeyFieldTokens(key).join(';'),
          };
        },
      );
      const refIds = new Set(
        node.children.filter((child) => child.name === 'Refer').map((child) => child.id),
      );
      collection(
        node,
        'Refer',
        nativeReferenceOrder(table.references),
        (ref) => (refIds.has(ref.id) ? ref.id : undefined),
        (ref, child, index) => {
          clearOmitted(child, ref.attributes, ['Optional', 'Acyclic', 'RangeKey', 'ActiveWhere']);
          child.attributes = {
            ...child.attributes,
            ...referenceNativeAttributes(
              {
                ...ref,
                displayFields: [
                  ...new Set([...ref.displayFields, ...referenceDependencyFields(table, ref)]),
                ],
              },
              index,
            ),
          };
        },
      );
      const scriptIds = new Set(
        node.children.filter((child) => child.name === 'Script').map((child) => child.id),
      );
      collection(
        node,
        'Script',
        table.scripts,
        (script) => (scriptIds.has(script.id) ? script.id : undefined),
        (script, child) => {
          const originalText = child.attributes.Text;
          clearOmitted(child, script.attributes, ['Hold']);
          child.attributes = {
            ...child.attributes,
            ...script.attributes,
            Name: script.name,
            EventP: script.event,
            EventR: script.phase,
          };
          if (originalText === undefined) delete child.attributes.Text;
          else child.attributes.Text = originalText;
          writeNativeScriptText(child, script);
        },
        undefined,
        true,
      );
    },
  );
}

function unique(label: string, ids: string[]) {
  if (ids.some((id) => !id) || new Set(ids).size !== ids.length)
    throw new Error(`${label}: empty or duplicate ID; correct the definition before export`);
}
function validate(document: ModelDocument) {
  const encodedTexts = [
    document.system?.description ?? '',
    ...(document.system?.terms.map((term) => term.description) ?? []),
    ...(document.maintenanceLogs?.map((log) => log.description) ?? []),
    ...document.groups.map((group) => group.description ?? ''),
    ...document.scripts.map((script) => script.text),
    ...document.tables.flatMap((table) => table.scripts.map((script) => script.text)),
    ...document.functions.flatMap((fn) =>
      [...fn.scripts, ...fn.details.flatMap((detail) => detail.scripts)].map(
        (script) => script.text,
      ),
    ),
    ...(document.kind === 'design'
      ? document.tables
          .flatMap((table) => [
            table.description,
            ...table.fields.map((field) => field.description),
          ])
          .concat(document.functions.map((fn) => fn.description))
      : []),
  ];
  if (encodedTexts.some((text) => text.includes('#EOL#')))
    throw new Error(
      'Legacy XML cannot represent literal #EOL# in decoded descriptions or scripts; retain canonical JSON',
    );
  unique('Terms identity', document.system?.terms.map((term) => term.id) ?? []);
  unique('MaintenanceLog identity', document.maintenanceLogs?.map((log) => log.id) ?? []);
  if (
    document.kind === 'runtime' &&
    (document.relationships.length ||
      document.domains?.entries.length ||
      document.nativeDefinitions?.entries.length)
  )
    throw new Error(
      'Modeler relationships, domains and workflow definitions require .xead, not .xeaf',
    );
  if (
    document.kind === 'design' &&
    document.functions.some(
      (fn) =>
        fn.fields.length ||
        fn.columns.length ||
        fn.filters.length ||
        fn.buttons.length ||
        fn.scripts.length ||
        fn.details.length ||
        fn.tabs?.length ||
        fn.phrases?.length ||
        fn.batchFields?.length ||
        fn.addRowList,
    )
  )
    throw new Error(
      'Runtime screen controls require .xeaf, not .xead; use native IO definitions for Modeler',
    );
  unique(
    'Table',
    document.tables.map((table) => table.id),
  );
  unique(
    'Function',
    document.functions.map((fn) => fn.id),
  );
  unique(
    'Subsystem',
    document.groups.map((group) => group.id),
  );
  unique('DataType', document.domains?.entries.map((domain) => domain.id) ?? []);
  unique(
    'Diagram',
    document.diagrams.map((diagram) => diagram.id),
  );
  for (const diagram of document.diagrams) {
    if (!document.groups.some((group) => group.id === diagram.id))
      throw new Error(`Diagram ${diagram.id}: missing Subsystem owner`);
    if (
      diagram.nodes.some((node) => !document.tables.some((table) => table.id === node.table)) ||
      diagram.relations.some(
        (relation) => !document.relationships.some((owner) => owner.id === relation.relationship),
      )
    )
      throw new Error(`Diagram ${diagram.id}: missing Table or Relationship`);
  }
  for (const relation of document.relationships)
    if (
      ![relation.from, relation.to].every((id) => document.tables.some((table) => table.id === id))
    )
      throw new Error(`Relationship ${relation.id}: missing Table endpoint`);
  for (const table of document.tables) {
    for (const field of table.fields) {
      if (!field.domainId) continue;
      const domain = document.domains?.entries.find((entry) => entry.id === field.domainId);
      if (
        !domain ||
        field.type !== domain.type ||
        field.size !== domain.size ||
        field.scale !== domain.scale
      )
        throw new Error(
          `Field ${table.id}.${field.id}: missing or inconsistent DataType ${field.domainId}`,
        );
    }
    unique(
      `Table ${table.id} Field`,
      table.fields.map((field) => field.id),
    );
    for (const key of table.keys)
      if (
        !key.fields.length ||
        key.fields.some((id) => !table.fields.some((field) => field.id === id))
      )
        throw new Error(`Table ${table.id}: Key refers to a missing field or has no fields`);
    const referenceErrors = referenceProblems(document, {
      ...table,
      references: nativeReferenceOrder(table.references),
    }).filter((problem) => problem.severity === 'error');
    if (referenceErrors.length)
      throw new Error(
        `Table ${table.id}: Refer ${referenceErrors.map((problem) => problem.message).join('; ')}`,
      );
    for (const ref of table.references) {
      if (ref.enforce)
        throw new Error(
          `Table ${table.id}: enforced Web reference is not representable in legacy XML`,
        );
    }
  }
  for (const fn of document.functions) {
    if (fn.fields.some((field) => field.tab && !fn.tabs?.some((tab) => tab.id === field.tab)))
      throw new Error(`Function ${fn.id}: field has a missing Tab`);
    if (document.kind === 'runtime') {
      const problems = functionDefinitionProblems(document, fn);
      if (problems.length)
        throw new Error(
          `Function ${fn.id}: ${problems.map((problem) => problem.message).join('; ')}`,
        );
    }
    if (
      document.kind === 'runtime' &&
      fn.type !== 'XF000' &&
      !document.tables.some((table) => table.id === fn.table)
    )
      throw new Error(`Function ${fn.id}: missing table ${fn.table}`);
  }
  for (const menu of document.menus)
    if (
      (menu.options?.map((option) => option.functionId) ?? menu.functions).some(
        (id) => !document.functions.some((fn) => fn.id === id),
      )
    )
      throw new Error(`Menu ${menu.id}: missing Function`);
}

/** Whole edited document export. Provenance is never mutated and original-byte download
 * remains a separate operation. Unknown elements/attributes retain their native ownership. */
export function exportLegacyDocumentXml(input: ModelDocument): string {
  const document = hydrateRuntimeKeyIdentities(
    hydrateMenuDocument(modelDocumentSchema.parse(input), true),
  );
  validate(document);
  const root =
    document.kind === 'design'
      ? exportNativeDefinitionTree(document)
      : exportRuntimeFunctionsTree(document, true);
  common(document, root);
  if (document.kind === 'design') {
    document.tables.forEach((table, index) => {
      const node = root.children.find(
        (child) =>
          child.name === 'Table' &&
          (table.sourceNodeId ? child.id === table.sourceNodeId : child.attributes.ID === table.id),
      );
      if (!node) return;
      const coordinate = (key: string, fallback: number) =>
        node.attributes[key] !== undefined && Number.isFinite(Number(node.attributes[key]))
          ? Number(node.attributes[key])
          : fallback;
      if (
        table.position.x !== coordinate('X', (index % 3) * 660) ||
        table.position.y !== coordinate('Y', Math.floor(index / 3) * 150)
      )
        Object.assign(node.attributes, {
          X: String(table.position.x),
          Y: String(table.position.y),
        });
    });
    for (const fn of document.functions) {
      const node = root.children.find(
        (child) =>
          child.name === 'Function' &&
          (fn.sourceNodeId ? child.id === fn.sourceNodeId : child.attributes.ID === fn.id),
      );
      if (node)
        node.attributes = {
          ...node.attributes,
          ...fn.attributes,
          ID: fn.id,
          Name: fn.name,
          SubsystemID: fn.group,
          Descriptions: eol(fn.description),
        };
    }
  }
  if (document.kind === 'runtime') {
    runtimeTables(document, root);
    overlayMenus(document, root);
    overlaySubsystems(document, root);
    for (const fn of document.functions) {
      const node = root.children.find(
        (child) =>
          child.name === 'Function' &&
          (fn.sourceNodeId ? child.id === fn.sourceNodeId : child.attributes.ID === fn.id),
      );
      if (node)
        writeNativeRemarks(
          node,
          nativeRemarksBaseline(node, fn.sourceNodeId !== undefined),
          fn.description,
        );
    }
  }
  // Editor owns subsystem Remarks in diagram metadata. Unchanged duplicate attributes
  // must not overwrite a group's edited values; project diagram-only edits separately.
  const original: XmlNode | undefined = document.sourceTree
    ? JSON.parse(document.sourceTree)
    : undefined;
  for (const group of document.groups) {
    const diagram = document.diagrams.find((item) => item.id === group.id);
    const node = root.children.find(
      (child) =>
        child.name === 'Subsystem' &&
        (group.sourceNodeId ? child.id === group.sourceNodeId : child.attributes.ID === group.id),
    );
    const before = original?.children.find((child) => child.id === group.sourceNodeId);
    if (node) clearOmitted(node, group.attributes ?? {}, ['Remarks', 'DatamodelDescription']);
    if (diagram && node)
      for (const [key, value] of Object.entries(diagram.attributes))
        if (
          !['ID', 'Name', 'Descriptions', 'SortKey'].includes(key) &&
          value !== before?.attributes[key]
        )
          node.attributes[key] = value;
  }
  prepareNativeReaderTree(document, root);
  const xml = '<?xml version="1.0" encoding="UTF-8"?>\n' + serializeNativeTree(root);
  // Reuse the import element/depth contract; oversized trees must not become downloads.
  parseXml(xml);
  return xml;
}

const legacyMaps = new Map<string, Map<string, number[]>>();
export function encodeWindows932(text: string): Uint8Array {
  return encodeJapanese(text, 'shift_jis');
}
function encodeJapanese(text: string, encoding: 'shift_jis' | 'euc-jp'): Uint8Array {
  const mapping = legacyMaps.get(encoding) ?? new Map<string, number[]>();
  if (!legacyMaps.has(encoding)) {
    const decoder = new TextDecoder(encoding, { fatal: true });
    const add = (bytes: number[]) => {
      try {
        const char = decoder.decode(new Uint8Array(bytes));
        if ([...char].length === 1 && !mapping.has(char)) mapping.set(char, bytes);
      } catch {
        /* Undefined byte sequences are not encodable. */
      }
    };
    for (let byte = 0; byte <= 255; byte++) add([byte]);
    if (encoding === 'shift_jis') {
      for (let lead = 0x81; lead <= 0xfc; lead++)
        if (lead <= 0x9f || lead >= 0xe0)
          for (let trail = 0x40; trail <= 0xfc; trail++) if (trail !== 0x7f) add([lead, trail]);
    } else {
      for (let lead = 0xa1; lead <= 0xfe; lead++) {
        if (lead <= 0xdf) add([0x8e, lead]);
        for (let trail = 0xa1; trail <= 0xfe; trail++) {
          add([lead, trail]);
          add([0x8f, lead, trail]);
        }
      }
    }
    legacyMaps.set(encoding, mapping);
  }
  const bytes = new Uint8Array(text.length * (encoding === 'shift_jis' ? 2 : 3));
  const label = encoding === 'shift_jis' ? 'CP932' : 'EUC-JP';
  let written = 0;
  for (const char of text) {
    const value = mapping.get(char);
    if (!value)
      throw new Error(
        `Edited text cannot be represented in the original ${label} encoding; export UTF-8 instead`,
      );
    bytes.set(value, written);
    written += value.length;
  }
  return bytes.subarray(0, written);
}

/** Preserve supported imported encoding (including BOM), not lexical XML formatting.
 * XML normalizes physical CRLF; attribute/text line-break meaning is escaped by serializer. */
export function exportLegacyDocument(input: ModelDocument, original?: Uint8Array): Uint8Array {
  const bytes = encodeDocument(input, original);
  if (bytes.byteLength > LEGACY_FILE_LIMIT)
    throw new Error('Legacy XML exceeds the 5 MiB import/export file limit');
  return bytes;
}
function encodeDocument(input: ModelDocument, original?: Uint8Array): Uint8Array {
  let xml = exportLegacyDocumentXml(input);
  if (!original) return new TextEncoder().encode(xml);
  const { encoding } = decodeXml(original);
  if (encoding === 'shift_jis')
    return encodeWindows932(xml.replace('encoding="UTF-8"', 'encoding="Shift_JIS"'));
  if (encoding === 'euc-jp')
    return encodeJapanese(xml.replace('encoding="UTF-8"', 'encoding="EUC-JP"'), encoding);
  if (encoding === 'iso-2022-jp')
    return encodeIso2022Jp(xml.replace('encoding="UTF-8"', 'encoding="ISO-2022-JP"'));
  if (encoding === 'utf-32be' || encoding === 'utf-32le') {
    const bom = original[0] === 0xff || original[2] === 0xfe;
    const label = bom ? 'UTF-32' : encoding.toUpperCase();
    return encodeUtf32(xml.replace('encoding="UTF-8"', `encoding="${label}"`), encoding, bom);
  }
  if (encoding.startsWith('utf-16')) {
    xml = xml.replace('encoding="UTF-8"', 'encoding="UTF-16"');
    const buffer = Buffer.from(xml, 'utf16le');
    if (encoding === 'utf-16be') buffer.swap16();
    const bom = original[0] === 0xff || original[0] === 0xfe;
    return bom
      ? Buffer.concat([Buffer.from(encoding === 'utf-16be' ? [0xfe, 0xff] : [0xff, 0xfe]), buffer])
      : buffer;
  }
  const bytes = new TextEncoder().encode(xml);
  return original[0] === 0xef && original[1] === 0xbb && original[2] === 0xbf
    ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes])
    : bytes;
}
