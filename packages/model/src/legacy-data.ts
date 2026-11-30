import { z } from 'zod';
import { assetSchema } from './project-assets';

export const LEGACY_DATA_FILE_LIMIT = 10 * 1024 * 1024;
export const LEGACY_DATA_BODY_LIMIT = 14 * 1024 * 1024;
/** SQL CHAR pads with U+0020. This is not Java String.trim (native getters),
 * nor JS trimEnd: NBSP, ideographic spaces and line terminators are data. */
export function unpadChar(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === ' ') end--;
  return end === value.length ? value : value.slice(0, end);
}

/** Physical dimensions, independent of transfer identifiers and transport ceilings.
 * Application field IDs and decimal scales have their own schema contracts. */
export function dataTypeProblem(column: {
  type: string;
  size: number;
  scale: number;
}): string | null {
  if (!(losslessDataTypes as readonly string[]).includes(column.type))
    return '未対応のデータ型です: ' + column.type;
  if (
    !Number.isSafeInteger(column.size) ||
    column.size < 0 ||
    !Number.isSafeInteger(column.scale) ||
    column.scale < 0
  )
    return '桁数定義が不正です。';
  if (
    ['DECIMAL', 'NUMERIC'].includes(column.type) &&
    (column.size < 1 || column.scale > column.size)
  )
    return '小数の桁数定義が不正です。';
  return null;
}
const identifier = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
/** Source metadata labels only; they are never database identifiers on this host. */
const physicalIdentifier = z
  .string()
  .min(1)
  .max(128)
  .refine((value) => !/\p{Cc}/u.test(value));
const hash = z.string().regex(/^[a-f0-9]{64}$/);
/** Exact, lossless physical transfer types. Native virtual/opaque types are not
 * aliases for these: callers must diagnose unsupported storage explicitly. */
export const losslessDataTypes = [
  'CHAR',
  'VARCHAR',
  'LONG VARCHAR',
  'CLOB',
  'SMALLINT',
  'INTEGER',
  'BIGINT',
  'REAL',
  'DOUBLE',
  'DECIMAL',
  'NUMERIC',
  'DATE',
  'TIME',
  'TIMESTAMP',
  'BOOLEAN',
  'CHAR FOR BIT DATA',
  'VARCHAR FOR BIT DATA',
  'LONG VARCHAR FOR BIT DATA',
  'BLOB',
] as const;
export const dataColumnSchema = z
  .object({
    name: identifier,
    type: z.enum(losslessDataTypes),
    size: z.number().int().min(0).max(2147483647),
    scale: z.number().int().min(0).max(31),
    nullable: z.boolean(),
  })
  .strict()
  .refine(
    (column) =>
      !['DECIMAL', 'NUMERIC'].includes(column.type) ||
      (column.size > 0 && column.scale <= column.size),
    { message: 'Decimal precision must be positive and at least scale', path: ['scale'] },
  );
export const dataTableSchema = z
  .object({
    name: identifier,
    columns: z.array(dataColumnSchema).min(1).max(100),
    primaryKey: z.array(identifier).min(1).max(10),
    rows: z.array(z.array(z.string().max(1_000_000).nullable()).max(100)).max(50_000),
  })
  .strict();
export const legacyDataExportSchema = z
  .object({
    format: z.enum(['xtea-data', 'xtea-department-data']),
    version: z.literal(1),
    source: z
      .object({
        database: z.literal('Apache Derby'),
        databaseVersion: z.string().min(1).max(100),
        schema: identifier,
        definitionSha256: hash,
        snapshotSha256: hash,
      })
      .strict(),
    tables: z
      .array(
        dataTableSchema.extend({
          name: physicalIdentifier,
          columns: z
            .array(dataColumnSchema.safeExtend({ name: physicalIdentifier }))
            .min(1)
            .max(100),
          primaryKey: z.array(physicalIdentifier).min(1).max(10),
        }),
      )
      .min(1)
      .max(2000),
    // Explicit physical -> logical identifier map. Missing entries are identity.
    bindings: z
      .array(
        z
          .object({
            physicalTable: physicalIdentifier,
            table: identifier,
            columns: z
              .array(z.object({ physical: physicalIdentifier, field: identifier }).strict())
              .max(100)
              .optional(),
          })
          .strict(),
      )
      .max(2000)
      .optional(),
    assets: z.array(assetSchema).max(100).optional(),
  })
  .strict();
export const legacyDataInputSchema = z.object({
  base64: z
    .string()
    .min(1)
    .max(Math.ceil(LEGACY_DATA_FILE_LIMIT / 3) * 4),
});
export type DataColumn = z.infer<typeof dataColumnSchema>;
export type DataTable = z.infer<typeof dataTableSchema>;
export type LegacyDataExport = z.infer<typeof legacyDataExportSchema>;
export type LegacyDataInput = z.infer<typeof legacyDataInputSchema>;
export type DataTableReport = Omit<DataTable, 'rows'> & {
  rowCount: number;
  contentSha256: string;
  extraColumns: string[];
  virtualFields: string[];
};
export type LegacyDataReport = {
  importedAt: string;
  fileSha256: string;
  source: LegacyDataExport['source'];
  verified: true;
  tables: DataTableReport[];
  referenceComparison?: 'typed-v1';
  bindings?: LegacyDataExport['bindings'];
  references: { name: string; missing: number }[];
  unverifiedReferences?: string[];
  assets?: { path: string; size: number; sha256: string }[];
};
export type LegacyDataPage = {
  table: DataTableReport;
  rows: (string | null)[][];
  total: number;
  offset: number;
  limit: number;
};
