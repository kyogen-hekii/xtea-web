import { z } from 'zod';
export * from './legacy';
export * from './native-definitions';
export * from './modeler-native-structure';
export * from './native-data-types';
export * from './native-binary';
export * from './native-xml';
export * from './legacy-data';
export * from './table-field-definition';
export * from './application';
export * from './table-maintenance';
export * from './design-runtime-conversion';
export * from './xeaf-merge';
export { designFunctionRuntimeId } from './design-function-conversion';
export * from './sql-ddl';
export * from './sql-temporal';
export * from './function-definitions';
export * from './float32';
export * from './timer';
export * from './report-definition';
export * from './header-detail-report';
export * from './script-bindings';
export * from './native-script-syntax';
export * from './reference-editing';
export * from './detail-row-add';
export * from './detail-row-add-schema';
export * from './menu';
export * from './runtime-preparation';
export * from './runtime-authorization';
export * from './field-options';
export * from './edit-codes';
export * from './report-edit-value';
export * from './filter-operands';
export * from './filter-time';
export * from './prompt-list';
export * from './system-content';
export * from './modeler-external-sync';
export * from './editor-system';
export * from './editor-launch';
export * from './model-maintenance';
export * from './maintenance-summary';
export * from './modeler-field-order';
export * from './modeler-fields';
export * from './diagram-width';
export * from './diagram-operations';
export * from './modeler-er-samples';
export { overlayModelerExtensionText } from './modeler-extension-text';
export { hydrateModelerBookmarkProvenance } from './modeler-bookmark-provenance';
export * from './modeler-crud-trace';
export * from './modeler-matrices';
export * from './modeler-key';
export * from './modeler-domains';
export * from './modeler-ddl';
export * from './modeler-bulk-list';
export * from './modeler-sql-import';
export * from './modeler-merge';
export type { ModelerImportPreview } from './modeler-import-common';
export * from './sqlite-affinity';
export * from './modeler-domain-provenance';
export * from './modeler-classifications';
export * from './modeler-roles';
export * from './modeler-business-flow';
export * from './modeler-protocol';
export * from './modeler-procedure-links';
export * from './modeler-io-presentation';
export * from './modeler-design-output';
export * from './modeler-native-lists';
export * from './modeler-subsystems';
export * from './modeler-tables';
export * from './modeler-design-functions';
export * from './modeler-function-links';
export * from './modeler-table-io';
export * from './modeler-webpage-io';
export * from './modeler-io-canvas';
export * from './io-canvas-text';
export * from './project-content';
export * from './project-assets';
export * from './project-backup';
export * from './project-users';
export * from './modeler-search';
export {
  modelerScanScopes,
  nativeScanAttributes,
  scanBookmarkOwners,
  scanEntries,
  scanHits,
  editScanText,
  previewScanReplacement,
  applyScanReplacement,
  resolveScanHit as resolveModelerScanHit,
  type ScanAddress,
  type ScanSelection,
  type ScanEntry as ModelerScanEntry,
  type ScanHit as ModelerScanHit,
  type ScanPreview as ModelerScanPreview,
} from './modeler-whole-scan';
export * from './modeler-name-replace';
export * from './definition-search';
export * from './definition-scan';
export * from './definition-sql';
export * from './definition-name-replace';
export * from './definition-history';
export { recordDeletedDefinitionSources } from './definition-source';
export * from './definition-nodes';
export * from './model-relations';
export * from './modeler-relationship-conditions';
export * from './modeler-relationship-diagnostics';

export * from './sql-compatibility-context';
export * from './sql-locale-profile';

export const projectIdSchema = z.uuid();
export const projectInputSchema = z.object({
  name: z.string().trim().min(1, 'プロジェクト名を入力してください。').max(80),
  description: z.string().trim().max(240).default(''),
  template: z.literal('blank').default('blank'),
});
export const projectSchema = projectInputSchema.extend({
  template: z.enum(['blank', 'department', 'legacy']),
  formatVersion: z.literal(1),
  id: projectIdSchema,
  createdAt: z.iso.datetime(),
});
export type Project = z.infer<typeof projectSchema>;
export type ProjectInput = z.input<typeof projectInputSchema>;

const fieldSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.literal('text'),
  maxLength: z.number().int().positive(),
  required: z.boolean(),
  role: z.enum(['key', 'reference', 'value']),
});
export const definitionSchema = z.object({
  formatVersion: z.literal(1),
  tables: z.array(z.object({ id: z.string(), name: z.string(), fields: z.array(fieldSchema) })),
});
export type Definition = z.infer<typeof definitionSchema>;
export * from './prompt';
export * from './input-prompt';
export * from './input-field';
export * from './java-numeric-input';
export * from './list-actions';
export * from './batch-navigation';
export * from './batch-grouping';
export * from './function-keys';
export * from './execution';
export * from './operational-history';
export * from './excel-output';
export * from './record-buttons';
export * from './aggregate-operations';
export * from './record-controls';
export * from './screen-layout';
export * from './button-definitions';
export * from './header-controls';
export * from './definition-diagnostics';
export * from './script-events';
