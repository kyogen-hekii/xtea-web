import { z } from 'zod';
import { recordValuesSchema } from './application';

const id = z.string().min(1).max(256);
const token = z.string().regex(/^[0-9a-f]{64}$/);
export const maintenanceTargetSchema = z
  .object({
    document: id,
    table: id,
    definitionRevision: z.number().int().positive(),
  })
  .strict();
const order = z.object({ field: id, direction: z.enum(['asc', 'desc']) }).strict();
const filter = z.object({ field: id, value: z.string().max(8000).nullable() }).strict();
const offset = z.number().int().min(0).max(100000);
export const maintenanceRangeLimit = 1000;
const range = z
  .object({ offset, count: z.number().int().min(1).max(maintenanceRangeLimit) })
  .strict();
export const maintenanceSelectionSchema = maintenanceTargetSchema.extend({
  order: z.array(order).max(8),
  filter: z.array(filter).max(8),
  whereText: z.string().max(4096).optional(),
  orderText: z.string().max(2048).optional(),
});
export const maintenanceBrowseSchema = maintenanceSelectionSchema.extend({ offset });
export const maintenancePlanSchema = maintenanceSelectionSchema.extend({
  range,
  numbering: z
    .object({
      field: id,
      start: z.string().regex(/^-?\d{1,19}$/),
      step: z.string().regex(/^-?[1-9]\d{0,18}$/),
    })
    .strict()
    .optional(),
});
const defaultFields = z.array(id).max(512).optional();
export const maintenanceCommandSchema = z.discriminatedUnion('operation', [
  maintenanceTargetSchema.extend({
    operation: z.literal('create'),
    values: recordValuesSchema,
    defaults: defaultFields,
  }),
  maintenanceTargetSchema.extend({
    operation: z.literal('update'),
    key: recordValuesSchema,
    revision: token,
    values: recordValuesSchema,
    defaults: defaultFields,
  }),
  maintenanceTargetSchema.extend({
    operation: z.literal('delete'),
    key: recordValuesSchema,
    revision: token,
  }),
  maintenancePlanSchema.extend({
    operation: z.literal('renumber'),
    numbering: maintenancePlanSchema.shape.numbering.unwrap(),
    preview: token,
  }),
  maintenanceTargetSchema.extend({
    operation: z.literal('compact'),
    confirmed: z.literal(true),
    scope: z.enum(['table', 'database']).optional(),
  }),
]);
export type MaintenanceTarget = z.infer<typeof maintenanceTargetSchema>;
export type MaintenanceBrowse = z.infer<typeof maintenanceBrowseSchema>;
export type MaintenancePlan = z.infer<typeof maintenancePlanSchema>;
export type MaintenanceCommand = z.infer<typeof maintenanceCommandSchema>;
