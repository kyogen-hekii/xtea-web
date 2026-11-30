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
      /** Paging reuses the accepted search; this is not a request to change filters. */
      offerId: z.uuid().optional(),
      draft: draftSchema,
      query: executeQuerySchema.default({ search: '', offset: 0, direction: 'asc' }),
    })
    .strict(),
  base
    .extend({
      action: z.literal('select'),
      offerId: z.uuid(),
      /** Candidate modal control ID (not the parent XF310 button index). */
      button: z.string().min(1).max(30).optional(),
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
  base
    .extend({
      action: z.literal('prompt'),
      /** Standalone owners must match the exact host frame, not just DB row versions. */
      frameId: z.uuid().optional(),
      source: z.string().min(1).max(256),
      row: z.number().int().min(0).max(999).optional(),
      draft: draftSchema,
      filter: z.object({ offerId: z.uuid(), values: recordValuesSchema }).strict().optional(),
    })
    .strict(),
  base.extend({ action: z.literal('finish'), executionId: z.uuid() }).strict(),
]);
export type AggregateAdditionInput = z.infer<typeof aggregateAdditionSchema>;
