import { z } from 'zod';

export const LEGACY_DATA_FILE_LIMIT = 10 * 1024 * 1024;
export const LEGACY_DATA_BODY_LIMIT = 14 * 1024 * 1024;
export const departmentTableIds = ['AT010', 'AT011', 'AT020', 'AT021'] as const;
const identifier = z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const dataColumnSchema = z
  .object({
    name: identifier,
    type: z.enum([
      'CHAR',
      'VARCHAR',
      'LONG VARCHAR',
      'SMALLINT',
      'INTEGER',
      'BIGINT',
      'DECIMAL',
      'NUMERIC',
      'DATE',
      'TIME',
      'TIMESTAMP',
      'BOOLEAN',
      'CHAR FOR BIT DATA',
      'VARCHAR FOR BIT DATA',
      'LONG VARCHAR FOR BIT DATA',
    ]),
    size: z.number().int().min(0).max(2147483647),
    scale: z.number().int().min(0).max(31),
    nullable: z.boolean(),
  })
  .strict();
export const dataTableSchema = z
  .object({
    name: z.enum(departmentTableIds),
    columns: z.array(dataColumnSchema).min(1).max(100),
    primaryKey: z.array(identifier).min(1).max(10),
    rows: z.array(z.array(z.string().max(1_000_000).nullable()).max(100)).max(50_000),
  })
  .strict();
export const legacyDataExportSchema = z
  .object({
    format: z.literal('xtea-department-data'),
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
    tables: z.array(dataTableSchema).length(4),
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
  references: { name: string; missing: number }[];
};
export type LegacyDataPage = {
  table: DataTableReport;
  rows: (string | null)[][];
  total: number;
  offset: number;
  limit: number;
};
