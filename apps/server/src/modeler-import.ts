import { z } from 'zod';
import {
  legacyFileSchema,
  modelDocumentSchema,
  modelerBulkListSchema,
  modelerMergeOptions,
  modelerMergeSelectionSchema,
  modelerSqlImportSchema,
  previewModelerBulkList,
  previewModelerMerge,
  previewModelerSqlImport,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

const file = legacyFileSchema
  .extend({ name: legacyFileSchema.shape.name.regex(/\.xead$/i) })
  .strict();
export const modelerImportSchema = z.discriminatedUnion('operation', [
  z
    .object({
      operation: z.literal('bulk'),
      document: modelDocumentSchema,
      input: modelerBulkListSchema,
    })
    .strict(),
  z
    .object({
      operation: z.literal('sql'),
      document: modelDocumentSchema,
      input: modelerSqlImportSchema,
    })
    .strict(),
  z.object({ operation: z.literal('inspect'), file }).strict(),
  z
    .object({
      operation: z.literal('merge'),
      document: modelDocumentSchema,
      file,
      selection: modelerMergeSelectionSchema,
    })
    .strict(),
]);

/** Owner authoring only: parse the submitted text or source, never execute it or write a revision. */
export function modelerImport(input: z.infer<typeof modelerImportSchema>) {
  switch (input.operation) {
    case 'bulk':
      return { operation: input.operation, ...previewModelerBulkList(input.document, input.input) };
    case 'sql':
      return {
        operation: input.operation,
        ...previewModelerSqlImport(input.document, input.input),
      };
    default: {
      const { bundle, sources } = importLegacyFiles({
        name: 'Modeler merge source',
        files: [input.file],
      });
      const source = sources[0]!;
      const document = applicationFromLegacy(bundle, { [source.document.id]: source.tree })
        .documents[0]!;
      if (input.operation === 'inspect')
        return {
          operation: input.operation,
          options: modelerMergeOptions(document),
          warnings: source.document.warnings,
        };
      return {
        operation: input.operation,
        ...previewModelerMerge(input.document, document, input.selection),
      };
    }
  }
}
