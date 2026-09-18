import { z } from 'zod';

export const runtimeValuesSchema = z.record(z.string().max(64), z.string().max(1000).nullable());
export const runtimeCreateSchema = z.object({ values: runtimeValuesSchema }).strict();
export const runtimeChangeSchema = runtimeCreateSchema.extend({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
});
export const runtimeDeleteSchema = z
  .object({ revision: z.string().regex(/^[a-f0-9]{64}$/) })
  .strict();
export const runtimeQuerySchema = z.object({
  search: z.string().max(100).optional(),
  offset: z
    .string()
    .regex(/^\d{1,6}$/)
    .optional(),
  sort: z.string().max(100).optional(),
  direction: z.enum(['asc', 'desc']).optional(),
});
export type RuntimeField = {
  id: string;
  source: string;
  label: string;
  type: 'CHAR' | 'VARCHAR';
  maxLength: number;
  required: boolean;
  primaryKey: boolean;
  control: 'text' | 'textarea' | 'reference';
};
export type RuntimeColumn = { source: string; caption: string; visible: boolean };
export type RuntimeDefinition = {
  sourceHash: string;
  title: string;
  listId: string;
  editId: string;
  tableId: string;
  fields: RuntimeField[];
  columns: RuntimeColumn[];
  sort: { source: string; direction: 'asc' | 'desc' };
  search: { source: string; label: string };
  reference: { field: string; table: string; key: string; label: string };
};
export type RuntimeRecord = {
  key: string;
  revision: string;
  counter: string | null;
  values: Record<string, string | null>;
};
export type RuntimeList = {
  records: RuntimeRecord[];
  total: number;
  offset: number;
  limit: number;
};
export type RuntimeActivity = {
  id: string;
  operation: 'create' | 'update' | 'delete';
  key: string;
  name: string;
  at: string;
};
export type RuntimeWorkspace = {
  definition: RuntimeDefinition | null;
  reason: string;
  stats: { departments: number; employees: number; memberships: number };
  activities: RuntimeActivity[];
  functions: { id: string; name: string; type: string; available: boolean }[];
};
export type RuntimeDetail = {
  record: RuntimeRecord;
  parents: { code: string; name: string; from: string; until: string }[];
  children: { code: string; name: string; from: string; until: string }[];
  memberships: { employee: string; name: string; from: string }[];
  references: { hierarchy: number; children: number; memberships: number };
};
