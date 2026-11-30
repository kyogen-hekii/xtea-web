import { z } from 'zod';

export const LEGACY_FILE_LIMIT = 5 * 1024 * 1024;
export const LEGACY_BODY_LIMIT = 15 * 1024 * 1024;
export const legacyFileSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(160)
    .regex(/^[^\\/:]+\.(xead|xeaf)$/i, 'xead または xeaf ファイルを選んでください。')
    .refine(
      (name) => [...name].every((char) => char.charCodeAt(0) >= 32),
      'ファイル名に使用できない文字があります。',
    ),
  base64: z.string().max(Math.ceil(LEGACY_FILE_LIMIT / 3) * 4),
});
export const legacyImportInputSchema = z.object({
  name: z.string().trim().min(1).max(80),
  files: z.array(legacyFileSchema).min(1).max(2),
});
export type LegacyImportInput = z.infer<typeof legacyImportInputSchema>;

const originSchema = z.object({ nodeId: z.string(), path: z.string() });
export type XmlMisc = { comment: string } | { instruction: { target: string; body: string } };
export type XmlNode = {
  id: string;
  name: string;
  path: string;
  attributes: Record<string, string>;
  text: string;
  children: XmlNode[];
  /** Ordered mixed content; absent on documents imported before native export support. */
  content?: (string | { nodeId: string } | { cdata: string } | XmlMisc)[];
  /** Root-only XML misc nodes; lexical whitespace is retained in the original asset. */
  beforeRoot?: XmlMisc[];
  afterRoot?: XmlMisc[];
};
const fieldSchema = originSchema.extend({
  id: z.string(),
  name: z.string(),
  alias: z.string(),
  dataType: z.string(),
  length: z.string(),
  decimals: z.string(),
  nullable: z.boolean().nullable(),
  primaryKey: z.boolean(),
  virtual: z.boolean().default(false),
  description: z.string(),
});
const tableSchema = originSchema.extend({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  subsystemId: z.string(),
  description: z.string(),
  fields: z.array(fieldSchema),
  // キーは原典のTableKey（設計）/Key（実行）を投影する。id/sortKey/componentsは設計だけが
  // 持つ属性で、実行形式には存在しないため文書種別が決める（属性の有無から推測しない）。
  keys: z.array(
    originSchema.extend({
      type: z.string(),
      fields: z.array(z.string()),
      id: z.string().optional(),
      sortKey: z.string().optional(),
      components: z
        .array(
          originSchema.extend({
            field: z.string(),
            sortKey: z.string().optional(),
            ascDesc: z.string().optional(),
          }),
        )
        .optional(),
    }),
  ),
  references: z.array(
    originSchema.extend({ targetTable: z.string(), fields: z.string(), targetFields: z.string() }),
  ),
});
const functionSchema = originSchema.extend({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  type: z.string(),
  subsystemId: z.string(),
  description: z.string(),
  tableIds: z.array(z.string()),
  calledFunctionIds: z.array(z.string()),
  fields: z.array(
    originSchema.extend({ kind: z.string(), dataSource: z.string(), options: z.string() }),
  ),
  execution: z.literal('unsupported'),
});
const scriptSchema = originSchema.extend({
  kind: z.enum(['element', 'function', 'login', 'shared']),
  name: z.string(),
  ownerId: z.string(),
  event: z.string(),
  text: z.string(),
});
const retainedSchema = z.object({
  kind: z.enum(['element', 'attribute']),
  path: z.string(),
  /** Scoped native catalog classification, absent from older import summaries. */
  scope: z.string().optional(),
  documented: z.boolean().optional(),
  name: z.string(),
  count: z.number(),
  examples: z.array(z.string()),
});
export const legacyDocumentSchema = z.object({
  id: z.uuid(),
  kind: z.enum(['design', 'runtime']),
  filename: z.string(),
  sha256: z.string().length(64),
  bytes: z.number(),
  encoding: z.string(),
  importedAt: z.iso.datetime(),
  systemName: z.string(),
  systemVersion: z.string(),
  sourceFormatVersion: z.string(),
  counts: z.record(z.string(), z.number()),
  tables: z.array(tableSchema),
  functions: z.array(functionSchema),
  subsystems: z.array(originSchema.extend({ id: z.string(), name: z.string() })),
  relationships: z.array(
    originSchema.extend({
      id: z.string(),
      type: z.string(),
      fromTable: z.string(),
      toTable: z.string(),
    }),
  ),
  menus: z.array(
    originSchema.extend({ id: z.string(), name: z.string(), functionIds: z.array(z.string()) }),
  ),
  scripts: z.array(scriptSchema),
  retained: z.array(retainedSchema),
  warnings: z.array(z.string()),
});
export const legacyBundleSchema = z.object({
  formatVersion: z.literal(1),
  documents: z.array(legacyDocumentSchema).min(1).max(2),
  mappingCandidates: z.array(
    z.object({
      kind: z.enum(['table', 'function']),
      designSourceId: z.string(),
      designId: z.string(),
      runtimeSourceId: z.string(),
      runtimeId: z.string(),
      basis: z.literal('sort-key'),
      status: z.literal('unconfirmed'),
    }),
  ),
});
export type LegacyDocument = z.infer<typeof legacyDocumentSchema>;
export type LegacyBundle = z.infer<typeof legacyBundleSchema>;
export type LegacyTable = LegacyDocument['tables'][number];
export type LegacyFunction = LegacyDocument['functions'][number];
