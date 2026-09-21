import { z } from 'zod';
import { fieldOptionDefinition, type FieldChoiceMap } from './field-options';

/** XF310 names the header predicate separately in the original XML. An explicit Web value wins. */
export function functionFixedWhere(fn: ModelFunction): string {
  return (
    fn.attributes.FixedWhere ?? (fn.type === 'XF310' ? (fn.attributes.HeaderFixedWhere ?? '') : '')
  );
}

const id = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => [...value].every((char) => char.charCodeAt(0) >= 32));
const attributes = z.record(z.string().max(128), z.string().max(2_000_000));
export const modelFieldSchema = z
  .object({
    id,
    name: z.string().max(240),
    type: z.string().max(80),
    size: z.number().int().min(0).max(1_000_000),
    scale: z.number().int().min(0).max(100),
    nullable: z.boolean(),
    virtual: z.boolean(),
    description: z.string().max(20000),
    attributes,
  })
  .strict();
export const modelReferenceSchema = z
  .object({
    id,
    target: id,
    alias: z.string().max(128),
    fields: z.array(id),
    targetFields: z.array(id),
    displayFields: z.array(id),
    enforce: z.boolean(),
    attributes,
  })
  .strict();
export const modelScriptSchema = z
  .object({
    id,
    name: z.string().max(240),
    event: z.string().max(200),
    phase: z.string().max(200),
    text: z.string().max(2_000_000),
    attributes,
  })
  .strict();
export const modelTableSchema = z
  .object({
    id,
    name: z.string().max(240),
    code: z.string().max(128),
    group: z.string().max(128),
    description: z.string().max(20000),
    fields: z.array(modelFieldSchema).max(2000),
    keys: z.array(z.object({ type: z.string().max(32), fields: z.array(id) }).strict()),
    references: z.array(modelReferenceSchema),
    scripts: z.array(modelScriptSchema),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
    attributes,
  })
  .strict();
export const screenFieldSchema = z
  .object({
    source: id,
    caption: z.string().max(240),
    options: z.string().max(8000),
    visible: z.boolean(),
  })
  .strict();
export const modelButtonSchema = z
  .object({
    caption: z.string().max(240),
    action: z.string().max(2000),
    number: z.string().max(80).optional(),
    position: z.number().int().min(0).max(6).optional(),
    attributes: attributes.optional(),
  })
  .strict();
export type ModelButton = z.infer<typeof modelButtonSchema>;
export const modelFunctionSchema = z
  .object({
    id,
    name: z.string().max(240),
    type: z.string().max(80),
    group: z.string().max(128),
    table: z.string().max(128),
    headerKeys: z.array(id).default([]),
    details: z
      .array(
        z
          .object({
            id,
            name: z.string().max(240),
            table: id,
            headerFields: z.array(id),
            keyFields: z.array(id),
            columns: z.array(screenFieldSchema),
            filters: z.array(screenFieldSchema),
            buttons: z.array(modelButtonSchema),
            scripts: z.array(modelScriptSchema),
            attributes,
          })
          .strict(),
      )
      .max(20)
      .default([]),
    description: z.string().max(20000),
    columns: z.array(screenFieldSchema),
    fields: z.array(screenFieldSchema),
    filters: z.array(screenFieldSchema),
    buttons: z.array(modelButtonSchema),
    scripts: z.array(modelScriptSchema),
    attributes,
  })
  .strict();
export const modelDocumentSchema = z
  .object({
    id,
    kind: z.enum(['design', 'runtime']),
    name: z.string().max(240),
    sourceHash: z.string().max(64),
    tables: z.array(modelTableSchema).max(2000),
    functions: z.array(modelFunctionSchema).max(5000),
    relationships: z.array(
      z.object({ id, type: z.string().max(128), from: id, to: id, attributes }).strict(),
    ),
    menus: z.array(z.object({ id, name: z.string().max(240), functions: z.array(id) }).strict()),
    groups: z.array(z.object({ id, name: z.string().max(240) }).strict()),
    diagrams: z
      .array(
        z
          .object({
            id,
            name: z.string().max(240),
            nodes: z.array(
              z
                .object({
                  table: id,
                  x: z.number().finite(),
                  y: z.number().finite(),
                  visible: z.boolean(),
                  instance: z.string().max(20000),
                  attributes,
                })
                .strict(),
            ),
            attributes,
          })
          .strict(),
      )
      .default([]),
    sourceTree: z.string().max(15_000_000).default(''),
    scripts: z.array(modelScriptSchema),
    attributes,
  })
  .strict();
export const applicationSchema = z
  .object({
    formatVersion: z.literal(2),
    documents: z.array(modelDocumentSchema).max(50),
    mappings: z.array(
      z
        .object({
          designDocument: id,
          designId: id,
          runtimeDocument: id,
          runtimeId: id,
          confirmed: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export const saveApplicationSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    definition: applicationSchema,
  })
  .strict();
export const executeQuerySchema = z.object({
  search: z.string().max(200).default(''),
  offset: z.coerce.number().int().min(0).max(500000).default(0),
  sort: z.string().max(256).optional(),
  direction: z.enum(['asc', 'desc']).default('asc'),
  filters: z.string().max(20000).optional(),
  parameters: z.string().max(20000).optional(),
});
export type ExecuteQuery = z.input<typeof executeQuerySchema>;
export function optionTokens(options: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < options.length; index++) {
    if (options[index] === '(') depth++;
    if (options[index] === ')') depth--;
    if (options[index] === ',' && depth === 0) {
      tokens.push(options.slice(start, index).trim());
      start = index + 1;
    }
  }
  tokens.push(options.slice(start).trim());
  return tokens.filter(Boolean);
}
export function filterInitialValue(options: string): string {
  const value =
    optionTokens(options)
      .find((token) => token.startsWith('VALUE('))
      ?.slice(6, -1) ?? '';
  return value.startsWith('VALUE:') ? value.slice(6) : value;
}
export const recordValuesSchema = z.record(
  z.string().max(256),
  z.string().max(1_000_000).nullable(),
);
export const recordWriteSchema = z
  .object({
    definitionRevision: z.number().int().positive(),
    values: recordValuesSchema,
    key: recordValuesSchema.optional(),
    revision: z.string().max(128).optional(),
  })
  .strict();
export const applyApplicationSchema = z
  .object({ revision: z.number().int().nonnegative(), documentId: id })
  .strict();
export const detailQuerySchema = z
  .object({
    key: recordValuesSchema,
    query: executeQuerySchema.default({ search: '', offset: 0, direction: 'asc' }),
  })
  .strict();
export const aggregateWriteSchema = z
  .object({
    definitionRevision: z.number().int().positive(),
    key: recordValuesSchema,
    revision: z.string().length(64),
    header: recordValuesSchema,
    rows: z
      .array(
        z
          .object({
            operation: z.enum(['create', 'update', 'delete']),
            values: recordValuesSchema,
            key: recordValuesSchema.optional(),
            revision: z.string().length(64).optional(),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();
export type AggregateWrite = z.infer<typeof aggregateWriteSchema>;
export type AppAggregate = {
  header: AppRecord;
  detailId: string;
  rows: AppRecord[];
  revision: string;
  definitionRevision: number;
};
export type ModelField = z.infer<typeof modelFieldSchema>;
export function autoNumberId(field: ModelField): string | undefined {
  const option = /(?:^|,)\s*AUTO_NUMBER\(([^()]*)\)/.exec(field.attributes.TypeOptions ?? '');
  return option?.[1]?.trim() || undefined;
}
export type ModelReference = z.infer<typeof modelReferenceSchema>;
export type ModelTable = z.infer<typeof modelTableSchema>;
export type ModelFunction = z.infer<typeof modelFunctionSchema>;
export type ModelDetail = ModelFunction['details'][number];
export type ModelDocument = z.infer<typeof modelDocumentSchema>;
export type ModelScript = z.infer<typeof modelScriptSchema>;
export type ApplicationDefinition = z.infer<typeof applicationSchema>;
export type ScreenField = z.infer<typeof screenFieldSchema>;
export type RecordValues = z.infer<typeof recordValuesSchema>;
export type RecordWrite = z.infer<typeof recordWriteSchema>;
export type DefinitionIssue = {
  document: string;
  target: string;
  severity: 'error' | 'warning';
  message: string;
};
export type ApplicationState = {
  revision: number;
  definition: ApplicationDefinition;
  activeRevision: number | null;
  activeDocument: string | null;
  issues: DefinitionIssue[];
};
export type AppRecord = {
  key: RecordValues;
  revision: string;
  values: RecordValues;
  /** Column return values may normalize DB NULLs without replacing stored/displayed values. */
  replyValues?: RecordValues;
  /** Function key values are captured before read rules change column display values. */
  selectionKeys?: RecordValues;
  fieldChoices?: FieldChoiceMap;
};
export type AppPage = {
  records: AppRecord[];
  total: number;
  offset: number;
  limit: number;
  filterDefaults?: RecordValues;
  fieldChoices?: FieldChoiceMap;
};

export function newDocument(
  kind: ModelDocument['kind'],
  documentId: string,
  name: string,
): ModelDocument {
  return {
    id: documentId,
    kind,
    name,
    diagrams: [],
    sourceTree: '',
    sourceHash: '',
    tables: [],
    functions: [],
    relationships: [],
    menus: [],
    groups: [],
    scripts: [],
    attributes: {},
  };
}
export function newTable(tableId: string, name: string, index = 0): ModelTable {
  return {
    id: tableId,
    name,
    code: tableId,
    group: '',
    description: '',
    fields: [],
    keys: [],
    references: [],
    scripts: [],
    position: { x: (index % 3) * 660, y: Math.floor(index / 3) * 150 },
    attributes: {},
  };
}
export function newField(fieldId: string, name: string): ModelField {
  return {
    id: fieldId,
    name,
    type: 'VARCHAR',
    size: 100,
    scale: 0,
    nullable: true,
    virtual: false,
    description: '',
    attributes: {},
  };
}
export function newFunction(functionId: string, table: ModelTable, type: string): ModelFunction {
  const fields = table.fields.map((field) => ({
    source: table.id + '.' + field.id,
    caption: field.name,
    options: '',
    visible: true,
  }));
  return {
    id: functionId,
    name: table.name + (type === 'XF100' ? '一覧' : '編集'),
    type,
    group: table.group,
    table: table.id,
    headerKeys: [],
    details: [],
    description: '',
    columns: type === 'XF100' ? fields : [],
    fields: ['XF200', 'XF300', 'XF310'].includes(type) ? fields : [],
    filters: [],
    buttons: [],
    scripts: [],
    attributes: {},
  };
}
export function primaryKey(table: ModelTable): string[] {
  return table.keys.find((key) => key.type === 'PK')?.fields ?? [];
}
export function newDetail(id: string, header: ModelTable, table: ModelTable): ModelDetail {
  const reference = table.references.find((ref) => ref.target === header.id);
  const headerFields = reference?.targetFields.length ? reference.targetFields : primaryKey(header);
  const linked = reference?.fields.map((field) => field.replace(table.id + '.', '')) ?? [];
  return {
    id,
    name: table.name,
    table: table.id,
    headerFields,
    keyFields: linked.length
      ? [...linked, ...primaryKey(table).filter((field) => !linked.includes(field))]
      : primaryKey(table),
    columns: newFunction(id, table, 'XF100').columns,
    filters: [],
    buttons: [],
    scripts: [],
    attributes: {},
  };
}
export function detailKeyMapping(header: ModelTable, table: ModelTable, detail: ModelDetail) {
  const from = detail.headerFields.length ? detail.headerFields : primaryKey(header);
  const keys = detail.keyFields.length ? detail.keyFields : primaryKey(table);
  return from.map((field, index) => ({ header: field, detail: keys[index] ?? '' }));
}
export function sourceField(document: ModelDocument, table: ModelTable, source: string) {
  const separator = source.indexOf('.');
  const qualifier = separator < 0 ? table.id : source.slice(0, separator);
  const fieldId = separator < 0 ? source : source.slice(separator + 1);
  const reference = table.references.find((ref) => (ref.alias || ref.target) === qualifier);
  const target =
    qualifier === table.id
      ? table
      : reference
        ? document.tables.find((item) => item.id === reference.target)
        : undefined;
  const field = target?.fields.find((item) => item.id === fieldId);
  return field && target ? { table: target, field, reference } : undefined;
}
export function validateApplication(definition: ApplicationDefinition): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const duplicate = (values: string[]) =>
    values.filter((value, index) => values.indexOf(value) !== index);
  for (const document of definition.documents) {
    const issue = (
      target: string,
      message: string,
      severity: DefinitionIssue['severity'] = 'error',
    ) => issues.push({ document: document.id, target, severity, message });
    for (const value of duplicate(document.tables.map((item) => item.id)))
      issue(value, 'テーブルIDが重複しています。');
    for (const value of duplicate(document.functions.map((item) => item.id)))
      issue(value, '機能IDが重複しています。');
    for (const table of document.tables) {
      for (const value of duplicate(table.fields.map((item) => item.id)))
        issue(table.id, '項目IDが重複しています: ' + value);
      for (const key of table.keys)
        for (const field of key.fields)
          if (!table.fields.some((item) => item.id === field))
            issue(table.id, 'キー項目がありません: ' + field);
      if (document.kind === 'runtime' && !primaryKey(table).length)
        issue(table.id, '主キーを設定してください。');
      for (const field of table.fields) {
        try {
          const option = fieldOptionDefinition(field);
          if (option?.kind === 'kubun' && document.kind === 'runtime') {
            const control = document.tables.find(
              (item) => item.id === document.attributes.UserVariantsTable,
            );
            if (
              !control ||
              ['IDUSERKUBUN', 'KBUSERKUBUN', 'TXUSERKUBUN', 'SQLIST'].some(
                (id) => !control.fields.some((field) => field.id === id && !field.virtual),
              )
            )
              issue(table.id, field.name + ': 区分テーブルと必要な項目を設定してください。');
          }
          if (option?.values && option.values.length > 1000)
            issue(table.id, field.name + ': 候補は1000件までです。');
        } catch (error) {
          issue(table.id, error instanceof Error ? error.message : String(error));
        }
      }
      for (const reference of table.references) {
        const target = document.tables.find((item) => item.id === reference.target);
        const targetFields = reference.targetFields.length
          ? reference.targetFields
          : target
            ? primaryKey(target)
            : [];
        if (
          !target ||
          reference.fields.length !== targetFields.length ||
          !reference.fields.length ||
          reference.fields.some((field) => !sourceField(document, table, field)) ||
          targetFields.some((field) => !target.fields.some((item) => item.id === field))
        )
          issue(table.id, '参照先・対応項目を確認してください: ' + reference.id);
      }
    }
    for (const fn of document.functions) {
      if (document.kind === 'design') continue;
      const table = document.tables.find((item) => item.id === fn.table);
      if (fn.type !== 'XF000' && !table) issue(fn.id, '使用テーブルがありません。');
      if (fn.type === 'XF200' && fn.attributes.FunctionAfterInsert) {
        const target = document.functions.find(
          (item) => item.id === fn.attributes.FunctionAfterInsert,
        );
        if (!target)
          issue(
            fn.id,
            '登録後に開く機能がありません: ' + fn.attributes.FunctionAfterInsert,
            'warning',
          );
        else if (!['XF000', 'XF100', 'XF200'].includes(target.type))
          issue(fn.id, '登録後の呼出で未対応の機能タイプです: ' + target.type, 'warning');
      }
      if (table)
        for (const field of [
          ...fn.fields,
          ...(fn.type === 'XF310' ? [] : fn.columns),
          ...fn.filters,
        ])
          if (!sourceField(document, table, field.source))
            issue(fn.id, '参照項目がありません: ' + field.source);
      if (table && ['XF300', 'XF310'].includes(fn.type)) {
        for (const key of fn.headerKeys)
          if (!table.fields.some((field) => field.id === key && !field.virtual))
            issue(fn.id, '見出しキーがありません: ' + key);
        for (const value of duplicate(fn.details.map((detail) => detail.id)))
          issue(fn.id, '明細IDが重複しています: ' + value);
        for (const detail of fn.details) {
          const child = document.tables.find((item) => item.id === detail.table);
          if (!child) {
            issue(fn.id, '明細テーブルがありません: ' + detail.table);
            continue;
          }
          const mapping = detailKeyMapping(table, child, detail);
          if (
            !mapping.length ||
            mapping.some(
              (pair) =>
                !table.fields.some((field) => field.id === pair.header && !field.virtual) ||
                !child.fields.some((field) => field.id === pair.detail && !field.virtual),
            )
          )
            issue(fn.id, '見出しと明細のキー対応を確認してください: ' + detail.name);
          for (const field of [...detail.columns, ...detail.filters])
            if (!sourceField(document, child, field.source))
              issue(fn.id, '明細の参照項目がありません: ' + field.source);
          if (fn.type === 'XF300') {
            // 原典と同じく実行時にエラー表示される指定を、無言で消さず警告として残す。
            const target = String(detail.attributes.DetailFunction ?? '');
            if (
              target &&
              target !== 'NONE' &&
              !document.functions.some((item) => item.id === target.split(',')[0])
            )
              issue(fn.id, '明細から開く機能がありません: ' + target.split(',')[0], 'warning');
            const parmType = String(detail.attributes.ParmType ?? '');
            if (parmType && parmType !== 'KEYS' && parmType !== 'COLUMNS')
              issue(
                fn.id,
                '明細の交換値は未対応の指定です。保持してKEYSとして扱います: ' + parmType,
                'warning',
              );
          }
        }
      }
    }
    for (const relation of document.relationships)
      if (
        ![relation.from, relation.to].every((id) =>
          document.tables.some((table) => table.id === id),
        )
      )
        issue(relation.id, '関連線のテーブルがありません。');
    for (const menu of document.menus)
      for (const id of menu.functions)
        if (!document.functions.some((fn) => fn.id === id))
          issue(menu.id, 'メニューの機能がありません: ' + id);
  }
  for (const id of duplicate(definition.documents.map((item) => item.id)))
    issues.push({
      document: id,
      target: id,
      severity: 'error',
      message: '文書IDが重複しています。',
    });
  return issues;
}
