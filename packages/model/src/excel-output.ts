import { z } from 'zod';
import { aggregateWriteSchema, recordValuesSchema } from './application';
import { executionReplySchema } from './execution';

/** OUTPUT is a read of a retained step, not an execution reply or transaction checkpoint. */
export const excelOutputSchema = z
  .object({
    stepId: z.uuid(),
    source: z.string().max(256),
    values: recordValuesSchema.default({}),
    aggregate: aggregateWriteSchema.optional(),
    batchValues: recordValuesSchema.optional(),
    /** Optional visible-column permutation; cannot introduce hidden/foreign sources. */
    columns: z.array(z.string().max(128)).max(512).optional(),
    // The same current-row payload as ExecutionBatch sends for ordinary CHECK/UPDATE.
    edits: executionReplySchema.shape.edits.unwrap().max(1000).optional(),
  })
  .strict();
export type ExcelOutputInput = z.infer<typeof excelOutputSchema>;
