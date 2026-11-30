import {
  applicationSchema,
  modelDocumentSchema,
  optionTokens,
  screenFieldWithOptions,
  validateApplication,
  type ApplicationDefinition,
  type ModelDocument,
  type ScreenField,
  type ModelButton,
} from './application';
import { caseInsensitiveSpans } from './modeler-search';
import { headerCallTarget } from './header-controls';
import { menuOptionIdentity } from './menu';
import { isNativeXmlText } from './native-definitions';
import { changedDefinitionSqlProblems } from './definition-sql';

/** Paths are draft-local; identity and value are rechecked before navigation or writes. */
export type ScanEntry = {
  path: (string | number)[];
  owner: string;
  attribute: string;
  text: string;
  scope: string;
};
export type ScanHit = ScanEntry & {
  start: number;
  end: number;
  snapshot: string;
  documentId: string;
};
export type ScanScope = 'all' | 'system' | 'menu' | 'table' | 'function';
const immutable = new Set([
  'ID',
  'id',
  'TableAlias',
  'alias',
  'FunctionID',
  'FieldID',
  'ToTable',
  'source',
]);
function unique<T extends { id: string }>(list: T[], item: T): boolean {
  return list.filter((row) => row.id === item.id).length === 1;
}
/** Visit canonical screen fields only. Preserve unchanged object references and native provenance. */
export function mapScanScreenFields(
  document: ModelDocument,
  map: (field: ScreenField) => ScreenField,
): ModelDocument {
  function screens<
    T extends Partial<Record<'columns' | 'fields' | 'filters' | 'batchFields', ScreenField[]>>,
  >(value: T): T {
    let next = value;
    for (const kind of ['columns', 'fields', 'filters', 'batchFields'] as const) {
      const list = value[kind];
      if (!list) continue;
      const fields = list.map(map);
      if (fields.some((field, index) => field !== list[index])) next = { ...next, [kind]: fields };
    }
    return next;
  }
  const functions = document.functions.map((fn) => {
    let next = screens(fn);
    const details = fn.details.map(screens);
    if (details.some((detail, index) => detail !== fn.details[index])) next = { ...next, details };
    if (fn.addRowList) {
      const addRowList = screens(fn.addRowList);
      if (addRowList !== fn.addRowList) next = { ...next, addRowList };
    }
    return next;
  });
  return functions.some((fn, index) => fn !== document.functions[index])
    ? { ...document, functions }
    : document;
}
/** Promote metadata-free Web fields before any editor surface can clone/edit them.
 * The caller keeps the returned draft and persists identities on its next explicit save.
 * Native sourceNodeId is never manufactured or altered. A UI may supply a WeakMap allocator
 * to keep metadata-free input objects stable across unrelated renders. */
export function identifyScanScreenFields(
  document: ModelDocument,
  identityFor: (field: ScreenField) => string = () => crypto.randomUUID(),
): ModelDocument {
  return mapScanScreenFields(document, (field) =>
    field.sourceNodeId || field.editorIdentity
      ? field
      : { ...field, editorIdentity: identityFor(field) },
  );
}

/** Promote editor identities at draft ingress, including unedited imports. */
export function identifyDraftScreenFields(
  definition: ApplicationDefinition,
): ApplicationDefinition {
  const documents = definition.documents.map((document) => identifyScanScreenFields(document));
  return documents.some((document, index) => document !== definition.documents[index])
    ? { ...definition, documents }
    : definition;
}

/** Read a Web definition exactly as the design/editor file picker does. */
export function parseWebDefinition(text: string): ApplicationDefinition {
  return identifyDraftScreenFields(applicationSchema.parse(JSON.parse(text)));
}

/** Provenance wins over editable labels/positions; older Web children use a unique logical key.
 * Duplicate identities fail closed, including after a sibling is removed. */
export function scanChildIdentity<T extends { sourceNodeId?: string; editorIdentity?: string }>(
  items: readonly T[],
  item: T,
  key: (value: T) => string,
): string | undefined {
  if (item.sourceNodeId)
    return items.filter((row) => row.sourceNodeId === item.sourceNodeId).length === 1
      ? `source:${item.sourceNodeId}`
      : undefined;
  if (item.editorIdentity)
    return items.filter((row) => !row.sourceNodeId && row.editorIdentity === item.editorIdentity)
      .length === 1
      ? `web:${item.editorIdentity}`
      : undefined;
  const value = key(item);
  return value &&
    items.filter((row) => !row.sourceNodeId && !row.editorIdentity && key(row) === value).length ===
      1
    ? value
    : undefined;
}
export function scanButtonIdentity(
  buttons: readonly ModelButton[],
  button: ModelButton,
): string | undefined {
  if (button.sourceNodeId) return scanChildIdentity(buttons, button, () => '');
  if (button.number && buttons.filter((b) => b.number === button.number).length === 1)
    return `number:${button.number}`;
  const metadata = (value: ModelButton) =>
    JSON.stringify(
      Object.fromEntries(
        Object.entries(value.attributes ?? {})
          .filter(([key]) => !['Caption', 'Action', 'Number', 'Order', 'Position'].includes(key))
          .sort(([a], [b]) => a.localeCompare(b)),
      ),
    );
  // Never choose between metadata and action depending on the sibling set: deleting a
  // sibling would silently change the owner's address and clear a valid bookmark.
  if (metadata(button) !== '{}' && button.action) {
    const identity = `${metadata(button)}:${button.action}`;
    if (buttons.filter((b) => !b.number && `${metadata(b)}:${b.action}` === identity).length === 1)
      return `metadata-action:${identity}`;
    return undefined;
  }
  if (metadata(button) !== '{}') {
    if (buttons.filter((b) => !b.number && metadata(b) === metadata(button)).length === 1)
      return `metadata:${metadata(button)}`;
    return undefined;
  }
  if (button.action && buttons.filter((b) => !b.number && b.action === button.action).length === 1)
    return `action:${button.action}`;
  return undefined;
}
/** Scan native editable attributes, not arbitrary retained provenance. Never search sourceTree. */
export function definitionScanEntries(doc: ModelDocument, scope: ScanScope = 'all'): ScanEntry[] {
  if (doc.kind !== 'runtime') return [];
  const rows: ScanEntry[] = [];
  const add = (
    path: (string | number)[],
    owner: string,
    attribute: string,
    text: string,
    category: ScanScope,
  ) => {
    if ((scope === 'all' || scope === category) && typeof text === 'string')
      rows.push({ path, owner, attribute, text, scope: category });
  };
  const attr = (
    value: { attributes?: Record<string, string> },
    path: (string | number)[],
    owner: string,
    keys: string[],
    category: ScanScope,
  ) => {
    for (const key of keys)
      if (value.attributes?.[key] !== undefined && !immutable.has(key))
        add([...path, 'attributes', key], owner, key, value.attributes[key]!, category);
  };
  const scripts = (
    list: typeof doc.scripts,
    path: (string | number)[],
    label: string,
    category: ScanScope,
  ) =>
    list.forEach((script, index) => {
      if (!unique(list, script)) return;
      const p = [...path, index];
      for (const key of ['name', 'event', 'phase', 'text'] as const)
        add([...p, key], `${label}/script:${script.id}`, key, script[key], category);
    });
  add(['name'], 'system', 'Name', doc.name, 'system');
  attr(
    doc,
    [],
    'system',
    [
      'Remarks',
      ...(['LoginScript', 'ScriptFunctions'] as const).filter(
        (key) => !doc.scripts.some((script) => script.event === key),
      ),
    ],
    'system',
  );
  scripts(doc.scripts, ['scripts'], 'system', 'system');
  doc.groups.forEach((group, i) => {
    if (!unique(doc.groups, group)) return;
    const owner = `group:${group.id}`;
    add(['groups', i, 'name'], owner, 'Name', group.name, 'system');
    add(['groups', i, 'description'], owner, 'Descriptions', group.description ?? '', 'system');
    // Editor 1.3.34 scans Descriptions, but its subsystem inspector writes Remarks.
    // Both canonical values exist; never fall back to the immutable XML snapshot.
    const diagrams = doc.diagrams.filter((diagram) => diagram.id === group.id);
    if (diagrams.length === 1) {
      const index = doc.diagrams.indexOf(diagrams[0]!);
      attr(diagrams[0]!, ['diagrams', index], owner, ['Remarks'], 'system');
    }
  });
  doc.menus.forEach((menu, i) => {
    if (!unique(doc.menus, menu)) return;
    const p = ['menus', i];
    const owner = `menu:${menu.id}`;
    add([...p, 'name'], owner, 'Name', menu.name, 'menu');
    add([...p, 'helpUrl'], owner, 'HelpURL', menu.helpUrl ?? '', 'menu');
    attr(menu, p, owner, ['CrossCheckersToBeLoaded'], 'menu');
    menu.options?.forEach((option, j) =>
      add(
        [...p, 'options', j, 'optionName'],
        `${owner}/option:${menuOptionIdentity(option) ?? (option.functionId && menu.options?.filter((o) => o.functionId === option.functionId).length === 1 ? option.functionId : JSON.stringify({ ...option, index: undefined, attributes: { ...option.attributes, Index: undefined } }))}`,
        'OptionName',
        option.optionName ?? '',
        'menu',
      ),
    );
  });
  doc.tables.forEach((table, i) => {
    if (!unique(doc.tables, table)) return;
    const p = ['tables', i];
    const owner = `table:${table.id}`;
    add([...p, 'name'], owner, 'Name', table.name, 'table');
    add([...p, 'description'], owner, 'Remarks', table.description, 'table');
    attr(table, p, owner, ['UpdateCounter', 'ActiveWhere'], 'table');
    table.fields.forEach((field, j) => {
      if (!unique(table.fields, field)) return;
      const fp = [...p, 'fields', j];
      const fo = `${owner}/field:${field.id}`;
      add([...fp, 'name'], fo, 'Name', field.name, 'table');
      add([...fp, 'description'], fo, 'Remarks', field.description, 'table');
      attr(field, fp, fo, ['ColumnName', 'TypeOptions'], 'table');
    });
    scripts(table.scripts, [...p, 'scripts'], owner, 'table');
    table.references.forEach((reference, j) => {
      if (unique(table.references, reference))
        attr(
          reference,
          [...p, 'references', j],
          `${owner}/reference:${reference.id}`,
          ['FixedWhere'],
          'table',
        );
    });
  });
  doc.functions.forEach((fn, i) => {
    if (!unique(doc.functions, fn)) return;
    const p = ['functions', i];
    const owner = `function:${fn.id}`;
    add([...p, 'name'], owner, 'Name', fn.name, 'function');
    const keys = [
      'FixedWhere',
      'HeaderFixedWhere',
      'DetailFixedWhere',
      'ParmAdditional',
      'HeaderParmAdditional',
      'InitialMsg',
      'BatchRecordFunctionMsg',
    ];
    attr(
      fn,
      p,
      owner,
      keys.filter(
        (key) => !(fn.type === 'XF310' && !fn.details.length && key === 'DetailFixedWhere'),
      ),
      'function',
    );
    // Script is a mandatory canonical collection on import; an empty collection is
    // an explicit deletion, not permission to offer the provenance snapshot as an editable rule.
    scripts(fn.scripts, [...p, 'scripts'], owner, 'function');
    const screens = (
      value: Pick<typeof fn, 'columns' | 'filters' | 'buttons'> &
        Partial<Pick<typeof fn, 'fields' | 'batchFields'>>,
      base: (string | number)[],
      label: string,
    ) => {
      for (const collection of ['columns', 'fields', 'filters', 'batchFields'] as const)
        (value[collection] ?? []).forEach((field, j, group) => {
          const fp = [...base, collection, j];
          const identity = scanChildIdentity(group, field, (row) => row.source);
          if (!identity) return;
          const fo = `${label}/${collection}:${identity}`;
          add([...fp, 'caption'], fo, 'FieldOptions_CAPTION', field.caption, 'function');
          add([...fp, 'options'], fo, 'FieldOptions', field.options, 'function');
        });
      value.buttons.forEach((button, j) => {
        const bp = [...base, 'buttons', j];
        const identity = scanButtonIdentity(value.buttons, button);
        if (!identity) return;
        const bo = `${label}/button:${identity}`;
        for (const key of ['caption', 'action'] as const)
          add([...bp, key], bo, key, button[key], 'function');
      });
    };
    screens(fn, p, owner);
    fn.tabs?.forEach((tab, j, tabs) => {
      const identity = scanChildIdentity(tabs, tab, (row) => row.id);
      if (identity)
        add(
          [...p, 'tabs', j, 'caption'],
          `${owner}/tab:${identity}`,
          'Caption',
          tab.caption,
          'function',
        );
    });
    fn.phrases?.forEach((phrase, j, phrases) => {
      const identity = scanChildIdentity(phrases, phrase, (row) => row.id);
      if (identity)
        attr(phrase, [...p, 'phrases', j], `${owner}/phrase:${identity}`, ['Value'], 'function');
    });
    if (fn.addRowList) {
      const base = [...p, 'addRowList'];
      const label = `${owner}/addRowList`;
      screens(fn.addRowList, base, label);
      add([...base, 'fixedWhere'], label, 'FixedWhere', fn.addRowList.fixedWhere, 'function');
      add([...base, 'orderBy'], label, 'OrderBy', fn.addRowList.orderBy, 'function');
    }
    fn.details.forEach((detail, j) => {
      if (!unique(fn.details, detail)) return;
      const dp = [...p, 'details', j];
      const label = `${owner}/detail:${detail.id}`;
      add([...dp, 'name'], label, 'Caption', detail.name, 'function');
      attr(
        detail,
        dp,
        label,
        ['FixedWhere', 'ParmAdditional', 'InitialMsg', 'OrderBy'],
        'function',
      );
      screens(detail, dp, label);
      scripts(detail.scripts, [...dp, 'scripts'], label, 'function');
    });
  });
  return rows;
}
export function scanDefinitions(
  doc: ModelDocument,
  query: string,
  scope: ScanScope = 'all',
  sensitive = false,
): ScanHit[] {
  if (!query) return [];
  return definitionScanEntries(doc, scope).flatMap((entry) => {
    const spans = sensitive
      ? [
          ...entry.text.matchAll(new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gu')),
        ].map((m) => ({ start: m.index, end: m.index + m[0].length }))
      : caseInsensitiveSpans(entry.text, query);
    return spans.map(({ start, end }) => ({
      ...entry,
      start,
      end,
      snapshot: entry.text,
      documentId: doc.id,
    }));
  });
}
export function resolveScanHit(doc: ModelDocument, hit: ScanHit): boolean {
  return (
    doc.id === hit.documentId &&
    (() => {
      const rows = definitionScanEntries(doc);
      return (
        rows.filter((row) => row.owner === hit.owner && row.attribute === hit.attribute).length ===
          1 &&
        rows.some(
          (row) =>
            JSON.stringify(row.path) === JSON.stringify(hit.path) &&
            row.owner === hit.owner &&
            row.attribute === hit.attribute &&
            row.text === hit.snapshot &&
            hit.start >= 0 &&
            hit.end <= row.text.length,
        )
      );
    })()
  );
}
export type ScanChange = ScanEntry & { after: string; occurrences: number };
export type ScanPreview = {
  documentId: string;
  snapshot: string;
  query: string;
  replacement: string;
  scope: ScanScope;
  sensitive: boolean;
  changes: ScanChange[];
  selectedPaths?: string[];
};
export function previewDefinitionScan(
  doc: ModelDocument,
  query: string,
  replacement: string,
  scope: ScanScope = 'all',
  sensitive = false,
): ScanPreview {
  const hits = scanDefinitions(doc, query, scope, sensitive);
  const changes: ScanChange[] = [];
  for (const entry of definitionScanEntries(doc, scope)) {
    const spans = hits.filter((hit) => JSON.stringify(hit.path) === JSON.stringify(entry.path));
    let cursor = 0;
    let after = '';
    let count = 0;
    for (const span of spans) {
      if (span.start < cursor) continue;
      after += entry.text.slice(cursor, span.start) + replacement;
      cursor = span.end;
      count++;
    }
    if (count)
      changes.push({ ...entry, after: after + entry.text.slice(cursor), occurrences: count });
  }
  return {
    documentId: doc.id,
    snapshot: JSON.stringify(doc),
    query,
    replacement,
    scope,
    sensitive,
    changes,
  };
}
function synchronizeNative(
  copy: ModelDocument,
  original: ModelDocument,
  path: (string | number)[],
  text: string,
  before = '',
): boolean {
  const [root, index, child, childIndex, property, nestedIndex] = path;
  const aliases: Record<string, string> = {
    name: 'Name',
    description: 'Remarks',
    helpUrl: 'HelpURL',
  };
  if (root === 'name' && copy.attributes.Name !== undefined) copy.attributes.Name = text;
  const scriptPosition = path.indexOf('scripts');
  if (scriptPosition >= 0 && typeof path[scriptPosition + 1] === 'number') {
    const parent = path
      .slice(0, scriptPosition)
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], copy) as {
      scripts: ModelDocument['scripts'];
      attributes?: Record<string, string>;
    };
    const script = parent.scripts[path[scriptPosition + 1] as number]!;
    const property = path.at(-1);
    const aliases: Record<string, string> = {
      name: 'Name',
      event: 'EventP',
      phase: 'EventR',
      text: 'Text',
    };
    const alias = aliases[String(property)];
    if (alias && script.attributes[alias] !== undefined)
      script.attributes[alias] = property === 'text' ? text.replaceAll('\n', '#EOL#') : text;
    if (property === 'text' && parent.attributes) {
      const native = script.event === 'execute' ? 'Script' : script.event;
      if (
        ['Script', 'LoginScript', 'ScriptFunctions'].includes(native) &&
        parent.attributes[native] !== undefined
      )
        parent.attributes[native] = text.replaceAll('\n', '#EOL#');
    }
  }
  if (root === 'diagrams' && child === 'attributes' && childIndex === 'Remarks') {
    const diagram = copy.diagrams[index as number]!;
    const groups = copy.groups.filter((group) => group.id === diagram.id);
    if (groups.length === 1 && groups[0]!.attributes?.Remarks !== undefined)
      groups[0]!.attributes.Remarks = text;
  }
  if (root === 'groups') {
    const group = copy.groups[index as number]!;
    const alias = child === 'description' ? 'Descriptions' : child === 'name' ? 'Name' : '';
    if (alias && group.attributes?.[alias] !== undefined)
      group.attributes[alias] = text.replaceAll('\n', '#EOL#');
    const diagrams = copy.diagrams.filter((diagram) => diagram.id === group.id);
    if (diagrams.length === 1 && alias) {
      if (child === 'name') diagrams[0]!.name = text;
      if (diagrams[0]!.attributes[alias] !== undefined)
        diagrams[0]!.attributes[alias] = text.replaceAll('\n', '#EOL#');
    }
  }
  if (root === 'functions') {
    const fn = copy.functions[index as number]!;
    if (child === 'addRowList' && fn.addRowList && typeof childIndex === 'string') {
      const alias =
        childIndex === 'fixedWhere'
          ? 'WebAddRowListFixedWhere'
          : childIndex === 'orderBy'
            ? 'WebAddRowListOrderBy'
            : '';
      if (alias) {
        if (fn.addRowList.attributes[alias] !== undefined) fn.addRowList.attributes[alias] = text;
        if (fn.attributes[alias] !== undefined) fn.attributes[alias] = text;
      }
    }
    if (child === 'tabs' && property === 'caption') {
      const tab = fn.tabs?.[childIndex as number];
      if (tab?.attributes.Caption !== undefined) tab.attributes.Caption = text;
    }
    const detail =
      child === 'details' && typeof childIndex === 'number' ? fn.details[childIndex] : undefined;
    const button =
      path.at(-3) === 'buttons'
        ? (path
            .slice(0, -1)
            .reduce<unknown>(
              (node, part) => (node as Record<string, unknown>)[part],
              copy,
            ) as (typeof fn.buttons)[number])
        : undefined;
    const buttonAttribute = path.at(-1);
    const buttonAlias =
      buttonAttribute === 'caption' ? 'Caption' : buttonAttribute === 'action' ? 'Action' : '';
    if (button && buttonAlias && button.attributes?.[buttonAlias] !== undefined)
      button.attributes[buttonAlias] = text;
    const fieldKind = path.at(-3);
    const fieldIndex = path.at(-2);
    const fieldProperty = path.at(-1);
    if (
      ['columns', 'fields', 'filters', 'batchFields'].includes(String(fieldKind)) &&
      typeof fieldIndex === 'number'
    ) {
      const field = path
        .slice(0, -1)
        .reduce<unknown>(
          (node, part) => (node as Record<string, unknown>)[part],
          copy,
        ) as ScreenField;
      if (fieldProperty === 'caption' && /CAPTION\(/.test(field.options)) {
        if (/[()]/.test(text) || !/CAPTION\([^()]*\)/.test(field.options)) return false;
        field.options = field.options.replace(/CAPTION\([^()]*\)/, () => `CAPTION(${text})`);
      }
      if (fieldProperty === 'options') {
        if (/CAPTION\(/.test(text) && !/CAPTION\([^()]*\)/.test(text)) return false;
        Object.assign(field, screenFieldWithOptions({ ...field, options: before }, text));
      }
      // XF310's imported Column nodes are projected twice, into root columns and the
      // synthetic detail. Link only an unchanged same-position/same-content pair from
      // the input snapshot: independently edited or unrelated columns must not be lost.
      if (
        fn.type === 'XF310' &&
        fieldKind === 'columns' &&
        child !== 'addRowList' &&
        fn.details.length === 1
      ) {
        const source = original.functions[index as number];
        const rootColumn = source?.columns[fieldIndex];
        const detailColumn = source?.details[0]?.columns[fieldIndex];
        if (
          rootColumn &&
          detailColumn &&
          rootColumn.source &&
          source.columns.filter((column) => column.source === rootColumn.source).length === 1 &&
          source.details[0]!.columns.filter((column) => column.source === rootColumn.source)
            .length === 1 &&
          rootColumn.source === detailColumn.source &&
          rootColumn.caption === detailColumn.caption &&
          rootColumn.options === detailColumn.options &&
          rootColumn.visible === detailColumn.visible
        ) {
          const peer = detail ? fn.columns[fieldIndex] : fn.details[0]?.columns[fieldIndex];
          if (peer && peer !== field) {
            peer.caption = field.caption;
            peer.options = field.options;
            peer.visible = field.visible;
          }
        }
      }
    }
    if (fn.type === 'XF310') {
      const rootKey =
        child === 'attributes' &&
        (childIndex === 'DetailFixedWhere' ||
          childIndex === 'DetailOrderBy' ||
          childIndex === 'FixedWhere' ||
          childIndex === 'HeaderFixedWhere')
          ? childIndex
          : undefined;
      if (rootKey === 'DetailFixedWhere' || rootKey === 'DetailOrderBy') {
        const key = rootKey === 'DetailFixedWhere' ? 'FixedWhere' : 'OrderBy';
        for (const item of fn.details) item.attributes[key] = text;
      }
      if (
        detail &&
        property === 'attributes' &&
        (nestedIndex === 'FixedWhere' || nestedIndex === 'OrderBy')
      ) {
        const key = nestedIndex === 'FixedWhere' ? 'DetailFixedWhere' : 'DetailOrderBy';
        fn.attributes[key] = text;
        // Native XF310 projects one detail condition/order into every tab. Updating a
        // single projection must not leave a second canonical tab with the old value.
        for (const item of fn.details) item.attributes[nestedIndex] = text;
      }
      if (rootKey === 'FixedWhere' || rootKey === 'HeaderFixedWhere') {
        fn.attributes.FixedWhere = text;
        fn.attributes.HeaderFixedWhere = text;
      }
    }
  }
  if (root === 'functions' && child === 'details' && property === 'name') {
    const detail = copy.functions[index as number]!.details[childIndex as number]!;
    if (detail.attributes.Caption !== undefined) detail.attributes.Caption = text;
  }
  if (root === 'menus') {
    const menu = copy.menus[index as number]!;
    const alias = aliases[String(child)];
    if (alias && menu.attributes?.[alias] !== undefined) menu.attributes[alias] = text;
    if (child === 'options') {
      const option = menu.options?.[childIndex as number];
      if (option?.attributes?.OptionName !== undefined) option.attributes.OptionName = text;
    }
  }
  if (root === 'tables' && child === 'fields' && typeof childIndex === 'number') {
    const field = copy.tables[index as number]!.fields[childIndex]!;
    const alias = aliases[String(property)];
    if (alias && field.attributes[alias] !== undefined) field.attributes[alias] = text;
    if (property === 'attributes' && nestedIndex === 'TypeOptions')
      field.virtual = optionTokens(text).includes('VIRTUAL');
  }
  if (root === 'tables' || root === 'functions') {
    const parent =
      root === 'tables' ? copy.tables[index as number]! : copy.functions[index as number]!;
    const alias = aliases[String(child)];
    if (alias && parent.attributes[alias] !== undefined) parent.attributes[alias] = text;
  }

  return true;
}
function validActionChanges(before: ModelDocument, after: ModelDocument): boolean {
  const valid = (previous: string, next: string) => {
    if (previous === next) return true;
    // Check destinations when introducing/changing a CALL. Leaving CALL for another
    // action (e.g. EXIT) does not require a CALL destination.
    if (!/^CALL\b/.test(next)) return true;
    const match = /^CALL\(([^()]*)\)$/.exec(next);
    if (!match) return false;
    const target = headerCallTarget(match[1]!, {}, false).functionId;
    return (
      !!target &&
      !/[;\s()]/.test(target) &&
      after.functions.filter((fn) => fn.id === target).length === 1
    );
  };
  for (const [index, fn] of after.functions.entries()) {
    const original = before.functions[index];
    if (!original) return false;
    if (fn.buttons.some((button, i) => !valid(original.buttons[i]?.action ?? '', button.action)))
      return false;
    if (
      fn.addRowList?.buttons.some(
        (button, i) => !valid(original.addRowList?.buttons[i]?.action ?? '', button.action),
      )
    )
      return false;
    for (const [i, detail] of fn.details.entries()) {
      const previous = original.details[i];
      if (
        !previous ||
        detail.buttons.some((button, j) => !valid(previous.buttons[j]?.action ?? '', button.action))
      )
        return false;
    }
  }
  return true;
}
function validChange(
  before: ModelDocument,
  after: ModelDocument,
  onProblem?: (message: string) => void,
  sqlContext?: import('./sql-compatibility-context').SqlCompatibilityContext | null,
): boolean {
  const sqlProblem = changedDefinitionSqlProblems(before, after, sqlContext)[0];
  if (sqlProblem) {
    onProblem?.(sqlProblem.message);
    return false;
  }
  if (!modelDocumentSchema.safeParse(after).success || !validActionChanges(before, after))
    return false;
  const errors = (doc: ModelDocument) =>
    validateApplication({ formatVersion: 2, documents: [doc], mappings: [] }, sqlContext)
      .filter((issue) => issue.severity === 'error')
      .map((issue) => `${issue.target}:${issue.message}`);
  const previous = errors(before);
  return errors(after).every((message) => {
    const index = previous.indexOf(message);
    if (index < 0) return false;
    previous.splice(index, 1);
    return true;
  });
}
export function editDefinitionScanEntry(
  doc: ModelDocument,
  entry: ScanEntry,
  text: string,
  onProblem?: (message: string) => void,
  sqlContext?: import('./sql-compatibility-context').SqlCompatibilityContext | null,
): ModelDocument | null {
  if (
    !isNativeXmlText(text) ||
    definitionScanEntries(doc).filter(
      (row) => row.owner === entry.owner && row.attribute === entry.attribute,
    ).length !== 1 ||
    !definitionScanEntries(doc).some(
      (row) =>
        row.owner === entry.owner &&
        row.attribute === entry.attribute &&
        JSON.stringify(row.path) === JSON.stringify(entry.path) &&
        row.text === entry.text,
    )
  )
    return null;
  const copy = structuredClone(doc) as ModelDocument;
  const parent = entry.path
    .slice(0, -1)
    .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], copy);
  (parent as Record<string, string>)[entry.path.at(-1)!] = text;
  if (!synchronizeNative(copy, doc, entry.path, text, entry.text)) return null;
  return validChange(doc, copy, onProblem, sqlContext) ? copy : null;
}
export function applyDefinitionScan(
  doc: ModelDocument,
  preview: ScanPreview,
  onProblem?: (message: string) => void,
  sqlContext?: import('./sql-compatibility-context').SqlCompatibilityContext | null,
): ModelDocument | null {
  if (
    !preview.changes.length ||
    preview.documentId !== doc.id ||
    preview.snapshot !== JSON.stringify(doc) ||
    JSON.stringify(preview.changes) !==
      JSON.stringify(
        previewDefinitionScan(
          doc,
          preview.query,
          preview.replacement,
          preview.scope,
          preview.sensitive,
        ).changes.filter(
          (change) =>
            !preview.selectedPaths || preview.selectedPaths.includes(JSON.stringify(change.path)),
        ),
      )
  )
    return null;
  const copy = structuredClone(doc) as ModelDocument;
  for (const change of preview.changes) {
    if (!isNativeXmlText(change.after)) return null;
    const parent = change.path
      .slice(0, -1)
      .reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], copy);
    (parent as Record<string, string>)[change.path.at(-1)!] = change.after;
    if (!synchronizeNative(copy, doc, change.path, change.after, change.text)) return null;
  }
  return validChange(doc, copy, onProblem, sqlContext) ? copy : null;
}
/** DialogScanField uses OR of semicolon-separated, whole/prefix/suffix/contains patterns. */
export function scanFieldDefinitions(doc: ModelDocument, idQuery: string, nameQuery: string) {
  const matches = (value: string, query: string, id: boolean) =>
    query
      .split(';')
      .map((v) => v.replaceAll(' ', ''))
      .filter(Boolean)
      .some((raw) => {
        const pattern = id ? raw.toUpperCase() : raw;
        const text = id ? value.toUpperCase() : value;
        const core = pattern.replaceAll('*', '');
        return pattern.startsWith('*')
          ? pattern.endsWith('*')
            ? text.includes(core)
            : text.endsWith(core)
          : pattern.endsWith('*')
            ? text.startsWith(core)
            : text === core;
      });
  return doc.tables.flatMap((table) =>
    table.fields
      .filter(
        (field) =>
          (!idQuery && !nameQuery) ||
          matches(field.id, idQuery, true) ||
          matches(field.name, nameQuery, false),
      )
      .map((field) => ({
        tableId: table.id,
        tableName: table.name,
        group: table.group,
        fieldId: field.id,
        name: field.name,
        type: field.type,
        size: field.size,
        scale: field.scale,
        virtual: field.virtual,
        options: field.attributes.TypeOptions ?? '',
        remarks: field.description,
      })),
  );
}
