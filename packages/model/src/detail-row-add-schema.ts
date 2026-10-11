import { z } from 'zod';
import { aggregateWriteSchema, recordValuesSchema, executeQuerySchema } from './application';
const draftSchema = aggregateWriteSchema.pick({ header: true, rows: true });
const base = z.object({ key: recordValuesSchema, revision: z.string().length(64) });
export const aggregateAdditionSchema = z.discriminatedUnion('action', [
  base
    .extend({
      action: z.literal('list'),
      /** Final-slot definition index used to open a list; absent for Web fallbacks/re-search. */
      button: z.number().int().min(0).optional(),
      draft: draftSchema,
      query: executeQuerySchema.default({ search: '', offset: 0, direction: 'asc' }),
    })
    .strict(),
  base
    .extend({
      action: z.literal('select'),
      offerId: z.uuid(),
      selections: z
        .array(z.object({ key: recordValuesSchema, revision: z.string() }).strict())
        .min(1)
        .max(200),
    })
    .strict(),
  base.extend({ action: z.literal('cancel'), offerId: z.uuid() }).strict(),
  base
    .extend({ action: z.literal('call'), button: z.number().int().min(0), draft: draftSchema })
    .strict(),
  base.extend({ action: z.literal('finish'), executionId: z.uuid() }).strict(),
]);
export type AggregateAdditionInput = z.infer<typeof aggregateAdditionSchema>;
