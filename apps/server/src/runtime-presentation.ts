import {
  assetPath,
  directlyLaunchableFunctions,
  grantedMenus,
  menuEntries,
  safeMenuHelpUrl,
  batchFields as resolvedBatchFields,
  buttonDefinitions,
  sourceField,
  type MenuPreparation,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type ScreenField,
} from '@xtea/model';
import { StorageError } from '@xtea/storage';

/** Presentation is deliberately not a ModelDocument. An imported document carries
 * raw XML, unknown attributes, scripts and connection credentials. New fields do
 * not cross this boundary merely because the definition schema gains them. */
const functionAttributes = [
  'Size',
  'InitialListing',
  'InitialReadCount',
  'InitialMsg',
  'ProcessRowIfOnlyOne',
  'TimerOption',
  'ContinueAdd',
  'DetailFunction',
  'HeaderFunction',
  'FunctionAfterInsert',
  'BatchTable',
  'BatchKeyFields',
  'BatchWithKeyFields',
  'AddRowListTable',
  'StructureTable',
  'StructureViewWidth',
  'StructureViewTitle',
  'StructureRootText',
  'StructureNodeText',
  'StructureUpperKeys',
  'StructureChildKeys',
  'StructureOrderBy',
  'StructureNodeDefaultIcon',
  'StructureNodeIconsFieldID',
  'StructureNodeIconsFieldValues',
  'StructureNodeIcons',
] as const;
const detailAttributes = [
  'InitialListing',
  'InitialReadCount',
  'DetailFunction',
  'ParmType',
] as const;
const fieldAttributes = ['TypeOptions', 'ByteaTypeField', 'EditCode', 'ColumnName'] as const;
const tableAttributes = ['DetailRowNumberAuto'] as const;
function pick(attributes: Record<string, string> | undefined, keys: readonly string[]) {
  const result: Record<string, string> = {};
  for (const key of keys) if (attributes?.[key] !== undefined) result[key] = attributes[key]!;
  return result;
}

/** TXPASSWORD is the documented field of the configured legacy UserTable, not
 * a sample-specific column. References through aliases resolve to the same field.
 * Arbitrary SQL and alias-derived credential data still require the CP3 guard. */
function credentialField(document: ModelDocument, table: ModelTable, field: string) {
  return table.id === document.attributes.UserTable && field.toUpperCase() === 'TXPASSWORD';
}

/** Resolve a source in its owning table; a field name alone is not credential
 * provenance. An ambiguous alias pointing at UserTable cannot be represented
 * safely, so refuse rather than selecting the first matching reference. */
export function credentialSource(
  document: ModelDocument,
  tableId: string | undefined,
  source: string,
) {
  const userTable = document.attributes.UserTable;
  if (!userTable) return false;
  const dot = source.indexOf('.');
  const qualifier = dot < 0 ? undefined : source.slice(0, dot);
  const field = dot < 0 ? source : source.slice(dot + 1);
  if (field.toUpperCase() !== 'TXPASSWORD') return false;
  if (!tableId) return qualifier === userTable;
  const tables = document.tables.filter((table) => table.id === tableId);
  if (tables.length !== 1) throw new StorageError('実行状態を安全に表示できません。', 409);
  const table = tables[0]!;
  if (!qualifier || qualifier === table.id) return table.id === userTable;
  const references = table.references.filter((ref) => (ref.alias || ref.target) === qualifier);
  if (references.length > 1 && references.some((ref) => ref.target === userTable))
    throw new StorageError('実行状態を安全に表示できません。', 409);
  return references.length === 1 && references[0]!.target === userTable;
}

function screenField(item: ScreenField, text: (value: string) => string) {
  return {
    source: item.source,
    caption: text(item.caption),
    options: item.options,
    visible: item.visible,
    ...(item.tab === undefined ? {} : { tab: item.tab }),
  };
}
function button(item: ModelFunction['buttons'][number], text: (value: string) => string) {
  return {
    caption: text(item.caption),
    action: item.action,
    ...(item.number === undefined ? {} : { number: item.number }),
    ...(item.position === undefined ? {} : { position: item.position }),
  };
}

type Scope = { role: 'owner' } | { role: 'runtime'; menuGrant: unknown };

/** A script or display caption can repeat a configured password outside its
 * original key. Scrub those known values too, without copying the source tree.
 * This cannot identify aliases of legacy DB values; CP3 still needs SQL guards. */
export function definitionSecrets(document: ModelDocument): string[] {
  const secrets = new Set<string>();
  const visit = (value: unknown) => {
    if (Array.isArray(value)) return value.forEach(visit);
    if (!value || typeof value !== 'object') return;
    for (const [key, item] of Object.entries(value)) {
      if (key === 'sourceTree') continue;
      if (
        /password|passwd|credential|verifier|digest|secret/i.test(key) &&
        typeof item === 'string' &&
        item
      )
        secrets.add(item);
      else visit(item);
    }
  };
  visit(document);
  if (document.sourceTree) {
    try {
      visit(JSON.parse(document.sourceTree));
    } catch {
      /* Invalid provenance is never returned. */
    }
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}
// Defence in depth for explicitly designated display text only. A matching byte
// in an identifier, data value, URL or protocol attribute is not credential
// provenance; changing it corrupts the contract, especially for short secrets.
export function runtimeDisplayText(value: string, secrets: readonly string[]) {
  for (const secret of secrets) if (secret) value = value.replaceAll(secret, '[redacted]');
  return value;
}

/** Do not rewrite a URL. Refuse exact credential values in query parameters,
 * path segments and fragments, regardless of parameter names, without substring
 * matching host or unrelated identifiers. This is not a general output guard. */
export function unsafeHelpUrl(url: string, secrets: readonly string[]) {
  const parsed = new URL(url);
  const decode = (value: string) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  const components = [
    ...parsed.searchParams.values(),
    ...parsed.pathname.split('/').map(decode),
    decode(parsed.hash.slice(1)),
  ];
  return components.some((value) => value && secrets.includes(value));
}

/** Only actual, server-validated live frames may be passed as childIds; neither
 * static call-graph edges nor a client-supplied parent/function ID are authority. */
export function runtimePresentation(
  document: ModelDocument,
  revision: number,
  principal: Scope,
  preload: MenuPreparation,
  childIds: readonly string[] = [],
) {
  if (principal.role === 'runtime' && document.attributes.UserTable) {
    const tables = document.tables.filter((table) => table.id === document.attributes.UserTable);
    if (
      tables.length !== 1 ||
      tables[0]!.attributes.DB ||
      tables[0]!.fields.filter((field) => field.id === 'TXPASSWORD' && !field.virtual).length !== 1
    )
      throw new StorageError('実行資料を確認できません。', 409);
  }
  const direct = directlyLaunchableFunctions(document, principal);
  const children = new Set(
    childIds.filter((id) => document.functions.filter((fn) => fn.id === id).length === 1),
  );
  const selected = document.functions.filter((fn) => direct.has(fn.id) || children.has(fn.id));
  const secrets = definitionSecrets(document);
  const text = (value: string) => runtimeDisplayText(value, secrets);
  const menus = (
    principal.role === 'owner' ? document.menus : grantedMenus(document, principal.menuGrant)
  ).map((menu) => {
    const remote = menu.helpUrl && safeMenuHelpUrl(menu.helpUrl);
    const help = !menu.helpUrl
      ? undefined
      : remote && !unsafeHelpUrl(remote, secrets)
        ? { kind: 'external' as const, url: remote }
        : remote
          ? { kind: 'blocked' as const }
          : { kind: 'project' as const };
    return {
      id: menu.id,
      name: text(menu.name),
      ...(help ? { help } : {}),
      options: menuEntries(menu)
        .filter((entry) => direct.has(entry.functionId))
        .map((entry) => ({
          functionId: entry.functionId,
          ...(entry.optionName === undefined ? {} : { optionName: text(entry.optionName) }),
        })),
    };
  });
  const tableFields = new Map<string, Set<string>>();
  const usedReferences = new Map<string, Set<string>>();
  const includeTable = (id: string) => {
    const tables = document.tables.filter((table) => table.id === id);
    if (tables.length !== 1) return undefined;
    const table = tables[0]!;
    if (!tableFields.has(id)) tableFields.set(id, new Set());
    for (const key of table.keys.filter((item) => item.type === 'PK'))
      for (const field of key.fields)
        if (!credentialField(document, table, field)) tableFields.get(id)!.add(field);
    return table;
  };
  const includeLocal = (tableId: string, ids: readonly string[]) => {
    const table = includeTable(tableId);
    if (!table) return;
    for (const id of ids)
      if (table.fields.some((field) => field.id === id) && !credentialField(document, table, id))
        tableFields.get(tableId)!.add(id);
  };
  const fields = (tableId: string, items: ScreenField[]) => {
    const table = includeTable(tableId);
    if (!table) return [];
    return items.flatMap((item) => {
      if (credentialSource(document, tableId, item.source)) return [];
      const found = sourceField(document, table, item.source);
      if (!found) return [];
      if (!includeTable(found.table.id)) return [];
      tableFields.get(found.table.id)!.add(found.field.id);
      if (found.reference) {
        if (!usedReferences.has(table.id)) usedReferences.set(table.id, new Set());
        usedReferences.get(table.id)!.add(found.reference.id);
      }
      return [screenField(item, text)];
    });
  };
  const functions = selected.map((fn) => {
    includeLocal(fn.table, fn.headerKeys);
    includeLocal(fn.attributes.StructureTable ?? '', [
      ...(fn.attributes.StructureUpperKeys ?? '').split(';'),
      ...(fn.attributes.StructureChildKeys ?? '').split(';'),
      fn.attributes.StructureNodeIconsFieldID ?? '',
    ]);
    const mainFields = fields(fn.table, fn.fields);
    const columns = fields(fn.table, fn.columns);
    const filters = fields(fn.table, fn.filters);
    const batchFields = fields(fn.attributes.BatchTable ?? '', resolvedBatchFields(document, fn));
    const details = fn.details.map((detail, index) => {
      includeLocal(fn.table, detail.headerFields);
      includeLocal(detail.table, detail.keyFields);
      return {
        id: detail.id,
        name: text(detail.name),
        table: detail.table,
        headerFields: detail.headerFields.filter((id) => {
          const table = document.tables.find((item) => item.id === fn.table);
          return !table || !credentialField(document, table, id);
        }),
        keyFields: detail.keyFields.filter((id) => {
          const table = document.tables.find((item) => item.id === detail.table);
          return !table || !credentialField(document, table, id);
        }),
        columns: fields(detail.table, detail.columns),
        filters: fields(detail.table, detail.filters),
        buttons: buttonDefinitions(document, fn, index).map((item) => button(item, text)),
        attributes: pick(detail.attributes, detailAttributes),
      };
    });
    const addRowList = fn.addRowList && {
      table: fn.addRowList.table,
      columns: fields(fn.addRowList.table, fn.addRowList.columns),
      filters: fields(fn.addRowList.table, fn.addRowList.filters),
      buttons: fn.addRowList.buttons.map((item) => button(item, text)),
      // Do not expose mappings involving the configured credential field.
      mapping: fn.addRowList.mapping
        .filter(({ from, to }) => {
          const fromTable = document.tables.find((table) => table.id === fn.addRowList!.table);
          const toTable = document.tables.find((table) => table.id === fn.details[0]?.table);
          return (
            !credentialSource(document, fromTable?.id, from) &&
            !credentialSource(document, toTable?.id, to)
          );
        })
        .map(({ from, to }) => ({ from, to })),
      headerMapping: fn.addRowList.headerMapping
        .filter(({ from, to }) => {
          const fromTable = document.tables.find((table) => table.id === fn.addRowList!.table);
          const toTable = document.tables.find((table) => table.id === fn.table);
          return (
            !credentialSource(document, fromTable?.id, from) &&
            !credentialSource(document, toTable?.id, to)
          );
        })
        .map(({ from, to }) => ({ from, to })),
    };
    return {
      id: fn.id,
      name: text(fn.name),
      type: fn.type,
      table: fn.table,
      description: text(fn.description),
      access: direct.has(fn.id) ? ('direct' as const) : ('child' as const),
      headerKeys: fn.headerKeys.filter((id) => {
        const table = document.tables.find((item) => item.id === fn.table);
        return !table || !credentialField(document, table, id);
      }),
      fields: mainFields,
      columns,
      filters,
      batchFields,
      buttons: buttonDefinitions(document, fn).map((item) => button(item, text)),
      tabs: (fn.tabs ?? []).map(({ id, caption }) => ({ id, caption: text(caption) })),
      details,
      ...(addRowList ? { addRowList } : {}),
      attributes: (() => {
        const attributes = pick(fn.attributes, functionAttributes);
        for (const key of ['InitialMsg', 'StructureViewTitle'])
          if (attributes[key] !== undefined) attributes[key] = text(attributes[key]);
        return attributes;
      })(),
    };
  });
  // Local reference buttons and alias display both consume reference mappings.
  // Include only relationships reached by an exposed field and never one whose
  // key/display mappings contain the configured legacy credential field.
  for (const table of document.tables) {
    const included = tableFields.get(table.id);
    if (!included) continue;
    for (const ref of table.references) {
      const target = document.tables.find((item) => item.id === ref.target);
      const localIds = ref.fields.map((field) => field.split('.').at(-1)!);
      const targetIds = [...ref.targetFields, ...ref.displayFields].map((field) =>
        field.split('.').at(-1)!,
      );
      if (
        !target ||
        document.tables.filter((item) => item.id === ref.target).length !== 1 ||
        localIds.some((field) => credentialField(document, table, field)) ||
        targetIds.some((field) => credentialField(document, target, field)) ||
        (!usedReferences.get(table.id)?.has(ref.id) && !localIds.some((id) => included.has(id)))
      ) {
        usedReferences.get(table.id)?.delete(ref.id);
        continue;
      }
      if (!usedReferences.has(table.id)) usedReferences.set(table.id, new Set());
      usedReferences.get(table.id)!.add(ref.id);
      includeLocal(table.id, localIds);
      includeLocal(target.id, targetIds);
    }
  }
  const tables = document.tables.flatMap((table) => {
    const included = tableFields.get(table.id);
    if (!included) return [];
    return [
      {
        id: table.id,
        name: text(table.name),
        fields: table.fields
          .filter((field) => included.has(field.id) && !credentialField(document, table, field.id))
          .map((field) => ({
            id: field.id,
            name: text(field.name),
            description: text(field.description),
            type: field.type,
            size: field.size,
            scale: field.scale,
            nullable: field.nullable,
            virtual: field.virtual,
            attributes: pick(field.attributes, fieldAttributes),
          })),
        keys: table.keys
          .filter((key) => key.type === 'PK' && key.fields.every((id) => included.has(id)))
          .map((key) => ({ type: key.type, fields: [...key.fields] })),
        references: table.references
          .filter((ref) => usedReferences.get(table.id)?.has(ref.id))
          .map((ref) => ({
            id: ref.id,
            target: ref.target,
            alias: ref.alias,
            fields: [...ref.fields],
            targetFields: [...ref.targetFields],
            displayFields: [...ref.displayFields],
            enforce: ref.enforce,
          })),
        attributes: pick(table.attributes, tableAttributes),
      },
    ];
  });
  const folder = document.attributes.ImageFileFolder;
  const display = pick(document.attributes, ['DateFormat']);
  if (
    folder !== undefined &&
    (!folder || folder === '.' || folder === '<CURRENT>' || assetPath('probe', folder))
  )
    display.ImageFileFolder = folder;
  return {
    format: 1 as const,
    revision,
    document: { id: document.id, name: text(document.name) },
    developerLaunch: principal.role === 'owner',
    menus,
    functions,
    tables,
    display,
    // Diagnostic text may quote arbitrary imported scripts or attributes. Status
    // and function ID remain visible without disclosing source/connection data.
    preload: {
      skipped: preload.skipped,
      requested: [...preload.requested],
      prepared: preload.prepared.map(({ functionId, type }) => ({ functionId, type })),
      diagnostics: preload.diagnostics.map(({ functionId, status }) => ({ functionId, status })),
    },
  };
}
