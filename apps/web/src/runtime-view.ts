import {
  newDocument,
  newFunction,
  newTable,
  type MenuPreparation,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
} from '@xtea/model';
import type { runtimePresentation } from '../../server/src/runtime-presentation';

/** This DTO contains only server-approved presentation data; it is not an owner
 * ModelDocument and cannot recover scripts, source, connection attributes or
 * arbitrary unknown metadata. The adapter creates local display defaults rather
 * than casting the DTO or fetching the owner definition. */
export type RuntimeView = ReturnType<typeof runtimePresentation>;
export type AdaptedRuntimeView = {
  document: ModelDocument;
  revision: number;
  preload: MenuPreparation;
  menus: RuntimeView['menus'];
  access: ReadonlyMap<string, 'direct' | 'child'>;
};

const pick = (source: Record<string, string>, keys: readonly string[]) =>
  Object.fromEntries(
    keys.flatMap((key) => (source[key] === undefined ? [] : [[key, source[key]!]])),
  );
const functionKeys = [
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
const screen = (item: RuntimeView['functions'][number]['fields'][number]) => ({
  source: item.source,
  caption: item.caption,
  options: item.options,
  visible: item.visible,
  ...(item.tab === undefined ? {} : { tab: item.tab }),
});
const button = (item: RuntimeView['functions'][number]['buttons'][number]) => ({
  caption: item.caption,
  action: item.action,
  ...(item.number === undefined ? {} : { number: item.number }),
  ...(item.position === undefined ? {} : { position: item.position }),
});

export function adaptRuntimeView(view: RuntimeView): AdaptedRuntimeView {
  if (view.developerLaunch) throw Error('利用者向けの実行資料ではありません。');
  const unique = (ids: string[]) => new Set(ids).size === ids.length;
  if (
    !unique(view.functions.map((fn) => fn.id)) ||
    !unique(view.tables.map((table) => table.id)) ||
    !unique(view.menus.map((menu) => menu.id))
  )
    throw Error('実行資料の識別子が重複しています。');
  const access = new Map(view.functions.map((fn) => [fn.id, fn.access] as const));
  const menus = view.menus.map((menu) => ({
    id: menu.id,
    name: menu.name,
    ...(menu.help
      ? {
          help:
            menu.help.kind === 'external'
              ? { kind: 'external' as const, url: menu.help.url }
              : { kind: menu.help.kind },
        }
      : {}),
    options: menu.options
      .filter((item) => access.get(item.functionId) === 'direct')
      .map((item) => ({
        functionId: item.functionId,
        ...(item.optionName === undefined ? {} : { optionName: item.optionName }),
      })),
  }));
  const document = newDocument('runtime', view.document.id, view.document.name);
  document.attributes = pick(view.display, ['DateFormat', 'ImageFileFolder']);
  document.tables = view.tables.map((table, index): ModelTable => ({
    ...newTable(table.id, table.name, index),
    fields: table.fields.map((field) => ({
      id: field.id,
      name: field.name,
      description: field.description,
      type: field.type,
      size: field.size,
      scale: field.scale,
      nullable: field.nullable,
      virtual: field.virtual,
      attributes: pick(field.attributes, [
        'TypeOptions',
        'ByteaTypeField',
        'EditCode',
        'ColumnName',
      ]),
    })),
    keys: table.keys.map((key) => ({ type: key.type, fields: [...key.fields] })),
    references: table.references.map((ref) => ({
      id: ref.id,
      target: ref.target,
      alias: ref.alias,
      enforce: ref.enforce,
      fields: [...ref.fields],
      targetFields: [...ref.targetFields],
      displayFields: [...ref.displayFields],
      attributes: {},
    })),
    attributes: pick(table.attributes, ['DetailRowNumberAuto']),
  }));
  document.functions = view.functions.map((fn): ModelFunction => {
    const table = document.tables.find((item) => item.id === fn.table) ?? newTable(fn.table, '');
    return {
      ...newFunction(fn.id, table, fn.type),
      id: fn.id,
      name: fn.name,
      type: fn.type,
      table: fn.table,
      description: fn.description,
      headerKeys: [...fn.headerKeys],
      fields: fn.fields.map(screen),
      columns: fn.columns.map(screen),
      filters: fn.filters.map(screen),
      batchFields: fn.batchFields.map(screen),
      buttons: fn.buttons.map(button),
      tabs: fn.tabs.map((tab) => ({ id: tab.id, caption: tab.caption, attributes: {} })),
      details: fn.details.map((detail) => ({
        id: detail.id,
        name: detail.name,
        table: detail.table,
        headerFields: [...detail.headerFields],
        keyFields: [...detail.keyFields],
        columns: detail.columns.map(screen),
        filters: detail.filters.map(screen),
        buttons: detail.buttons.map(button),
        scripts: [],
        attributes: pick(detail.attributes, [
          'InitialListing',
          'InitialReadCount',
          'DetailFunction',
          'ParmType',
        ]),
      })),
      ...(fn.addRowList
        ? {
            addRowList: {
              table: fn.addRowList.table,
              columns: fn.addRowList.columns.map(screen),
              filters: fn.addRowList.filters.map(screen),
              buttons: fn.addRowList.buttons.map(button),
              mapping: fn.addRowList.mapping.map((item) => ({ from: item.from, to: item.to })),
              headerMapping: fn.addRowList.headerMapping.map((item) => ({
                from: item.from,
                to: item.to,
              })),
              fixedWhere: '',
              orderBy: '',
              attributes: {},
            },
          }
        : {}),
      scripts: [],
      attributes: pick(fn.attributes, functionKeys),
    };
  });
  document.menus = menus.map((menu) => ({
    id: menu.id,
    name: menu.name,
    functions: menu.options.map((item) => item.functionId),
    options: menu.options.map((item) => ({ ...item })),
  }));
  return {
    document,
    revision: view.revision,
    menus,
    access,
    preload: {
      skipped: view.preload.skipped,
      requested: [...view.preload.requested],
      prepared: view.preload.prepared.map((item) => ({
        functionId: item.functionId,
        type: item.type,
      })),
      diagnostics: view.preload.diagnostics.map((item) => ({
        functionId: item.functionId,
        status: item.status,
        message: '',
      })),
    },
  };
}
