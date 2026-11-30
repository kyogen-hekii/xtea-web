import { z } from 'zod';
import { sqlCompatibilityContextSchema } from './sql-compatibility-context';
import { functionDefinitionProblems } from './function-definitions';
import { isNativeXmlText, nativeDefinitionsSchema } from './native-definitions';
import { erSampleSchema } from './modeler-er-samples';
import { modelerExtensionTextSchema } from './modeler-extension-text';
import { fieldOptionDefinition, type FieldChoiceMap } from './field-options';
import {
  applicationTypeProblem,
  byteaCompanionProblem,
  tableFieldOptionWarnings,
} from './table-field-definition';
import type { PromptListMap } from './prompt-list';
import { emptySystemContent, systemContentSchema } from './system-content';
import { maintenanceLogSchema } from './model-maintenance';
import { keyDefinitionProblems, keyRelationshipProblems } from './modeler-key';
import { relationshipDefinitionProblems } from './modeler-relationship-diagnostics';
import { editorSystemSchema } from './editor-system';
import { launchFunction } from './editor-launch';
import { menuEntries, menuHelpReferenceNotice, safeMenuHelpUrl } from './menu';
import { recordInput } from './record-controls';
import { filterOperandProblem } from './filter-operands';
import { batchConfiguration } from './batch-grouping';
import { rowAdditionProblems } from './detail-row-add';
import { headerInitialReadCount } from './header-controls';
import { referenceProblems } from './reference-editing';
import { definitionSqlProblems } from './definition-sql';
import { functionScriptContexts, scriptTargetProblems, tableScriptContexts } from './script-events';

/**
 * すべての設計ID（テーブル・項目・キー・関係・キー構成要素のfield等）に共通の
 * 文字数上限。採番側（modeler-keyのnextNativeKeyId）もこの上限内で生成値を選ぶため、
 * 定数はschemaと単一の情報源を共有する（RV-08）。
 */
export const MODEL_ID_MAX_LENGTH = 128;

/** XF310 names the header predicate separately in the original XML. An explicit Web value wins. */
export function functionFixedWhere(fn: ModelFunction): string {
  return (
    fn.attributes.FixedWhere ??
    (['XF310', 'XF390'].includes(fn.type) ? (fn.attributes.HeaderFixedWhere ?? '') : '')
  );
}

const id = z
  .string()
  .min(1)
  .max(MODEL_ID_MAX_LENGTH)
  .refine((value) => [...value].every((char) => char.charCodeAt(0) >= 32));
const attributes = z.record(z.string().max(128), z.string().max(2_000_000));
export const modelFieldSchema = z
  .object({
    id,
    name: z.string().max(240),
    type: z.string().max(80),
    /** Native field identity independent of editable table-local ID. */
    sourceNodeId: z.string().max(256).optional(),
    /** Stable identity in this document's shared data type dictionary (design only). */
    domainId: id.optional(),
    size: z.number().int().min(0).max(1_000_000),
    scale: z.number().int().min(0).max(100),
    nullable: z.boolean(),
    virtual: z.boolean(),
    description: z.string().max(20000),
    attributes,
  })
  .strict();
export const modelDomainSchema = z
  .object({
    id,
    sourceId: z.string().max(256).optional(),
    name: z.string().max(240),
    type: z.string().max(80),
    size: z.number().int().min(0).max(1_000_000),
    scale: z.number().int().min(0).max(100),
    sqlExpression: z.string().max(20000),
    attributes,
  })
  .strict();
export type ModelDomain = z.infer<typeof modelDomainSchema>;
export const modelReferenceSchema = z
  .object({
    id,
    target: id,
    alias: z.string().max(128),
    fields: z.array(id),
    targetFields: z.array(id),
    displayFields: z.array(id),
    enforce: z.boolean(),
    attributes,
  })
  .strict();
export const modelScriptSchema = z
  .object({
    id,
    name: z.string().max(240),
    event: z.string().max(200),
    phase: z.string().max(200),
    text: z.string().max(2_000_000),
    attributes,
  })
  .strict();
/**
 * キー構成要素1つの任意メタデータ（M09）。旧形式のTableKeyField要素が持つ値を、
 * fields配列の同一位置の項目IDに対応付けて保持する。
 *
 * - field: 対応するTableKeyField@FieldID。必ずkeys[].fields[i]と一致する（整列不変式）。
 * - sortKey: 原典の構成順TableKeyField@SortKey（4桁ゼロ埋め・10刻み。Modeler 1.4.49
 *   Modeler.java 25831付近の getFormatted4ByteString(lastSortKey + 10)）。XeadElement.compareTo
 *   と同じ属性文字列コード単位比較で昇順が原典の表示順。無い場合は無いまま（原典は""扱い）。
 * - ascDesc: 原典の昇降TableKeyField@AscDesc（原典はXK追加時のみ"A"を書き、昇降切替はA↔D。
 *   Modeler.java 35197-35221、属性が無い場合やA/D以外の値の切替は原典でも変化なし）。
 *   原典と同じく値をそのまま保持し（A/D以外も表示・保持はする）、XK以外のキー種別では
 *   原典は書かないため、取込できた値は保持し診断だけ出す。
 * - attributes: 上記で吸収しなかったTableKeyFieldの未知属性。
 */
export const modelKeyComponentSchema = z
  .object({
    field: id,
    sortKey: z.string().max(64).optional(),
    ascDesc: z.string().max(16).optional(),
    attributes: attributes.optional(),
  })
  .strict();
export type ModelKeyComponent = z.infer<typeof modelKeyComponentSchema>;
/**
 * テーブルのキー1つ。type/fieldsは既存契約のままで、構成順の安定した項目ID列を持つ。
 * M09で原典由来の次の任意メタデータを追加した（無いキーは {type, fields} のまま）:
 *
 * - id: 原典TableKey@ID（テーブル内で一意のキー識別子。関係はTableKey1ID/TableKey2IDで
 *   このIDを参照する。新規追加はテーブル内最大数値+1。Modeler.java 20504-20536）。
 * - sortKey: 原典TableKey@SortKey（キー一覧の並び順。PKは常に""で先頭に来て表示は"*TOP"。
 *   新規追加はSK/FK="010"、XK="900"。Modeler.java 20537-20544）。並び順の比較は
 *   XeadTreeNode.compareToと同じ属性文字列の昇順・安定。
 * - components: 構成要素のメタデータ（modelKeyComponentSchema）。ある時は必ずfieldsと
 *   同じ長さ・同じ順で整列する。1つもメタデータを持たない構成では配列自体を省略し、
 *   旧形式のキーと同じ形を保つ。
 * - attributes: 上記で吸収しなかったTableKey要素の未知属性（設計.xead）。実行.xeafの
 *   Key要素はType/Fieldsだけで表現されるため、文脈（文書種別）が決めるものであり
 *   属性の有無から推測しない。
 */
export const modelKeySchema = z
  .object({
    type: z.string().max(32),
    fields: z.array(id),
    id: id.optional(),
    /** Source identity for native keys with missing or repeated business IDs. */
    sourceNodeId: z.string().min(1).max(256).optional(),
    sortKey: z.string().max(64).optional(),
    components: z.array(modelKeyComponentSchema).optional(),
    attributes: attributes.optional(),
  })
  .strict();
export type ModelKey = z.infer<typeof modelKeySchema>;
export const modelTableSchema = z
  .object({
    id,
    /** Native source identity, independent of possibly duplicated business ID. */
    sourceNodeId: z.string().max(256).optional(),
    /** Native owner used as a copy template; not an identity of this table. */
    templateSourceNodeId: z.string().max(256).optional(),
    /** Last accepted external model snapshot; not part of the native Table attributes. */
    externalSync: z
      .object({
        path: z.string().min(1).max(1024),
        sha256: z.string().regex(/^[0-9a-f]{64}$/),
        fields: z
          .array(z.object({ local: modelFieldSchema, upstream: modelFieldSchema }).strict())
          .optional(),
        keys: z
          .array(z.object({ local: modelKeySchema, upstream: modelKeySchema }).strict())
          .optional(),
      })
      .strict()
      .optional(),
    name: z.string().max(240),
    code: z.string().max(128),
    group: z.string().max(128),
    description: z.string().max(20000),
    fields: z.array(modelFieldSchema).max(2000),
    keys: z.array(modelKeySchema),
    references: z.array(modelReferenceSchema),
    scripts: z.array(modelScriptSchema),
    position: z.object({ x: z.number().finite(), y: z.number().finite() }).strict(),
    attributes,
  })
  .strict();
export const screenFieldSchema = z
  .object({
    /** Web editor identity, independent of native provenance and editable DataSource/options. */
    editorIdentity: z.uuid().optional(),
    sourceNodeId: z.string().max(256).optional(),
    source: id,
    caption: z.string().max(240),
    options: z.string().max(8000),
    visible: z.boolean(),
    /** XF200 Tab membership; absent means the always-visible main panel. */
    tab: id.optional(),
    /** Original Field/TabField attributes retained independently of editable projections. */
    attributes: attributes.optional(),
  })
  .strict();
export const modelButtonSchema = z
  .object({
    sourceNodeId: z.string().max(256).optional(),
    caption: z.string().max(240),
    action: z.string().max(2000),
    number: z.string().max(80).optional(),
    position: z.number().int().min(0).max(6).optional(),
    attributes: attributes.optional(),
  })
  .strict();
export type ModelButton = z.infer<typeof modelButtonSchema>;
export const modelFunctionSchema = z
  .object({
    id,
    /** Stable editor owner, independent of editable business IDs; optional for older saves. */
    editorIdentity: z.string().max(256).optional(),
    /** Stable provenance for unprojected native child definitions (never an application ID). */
    sourceNodeId: z.string().max(256).optional(),
    name: z.string().max(240),
    type: z.string().max(80),
    group: z.string().max(128),
    table: z.string().max(128),
    headerKeys: z.array(id).default([]),
    /** R24: one-time old XF390 projection; prevents deleted blocks from resurrecting. */
    outputDefinitionVersion: z.literal(1).optional(),
    /** XF310 candidate source; incomplete imported definitions remain editable. */
    addRowList: z
      .object({
        table: id.or(z.literal('')),
        columns: z.array(screenFieldSchema),
        filters: z.array(screenFieldSchema),
        buttons: z.array(modelButtonSchema),
        mapping: z.array(
          z.object({ from: id.or(z.literal('')), to: id.or(z.literal('')) }).strict(),
        ),
        headerMapping: z.array(
          z.object({ from: id.or(z.literal('')), to: id.or(z.literal('')) }).strict(),
        ),
        fixedWhere: z.string().max(16000),
        orderBy: z.string().max(8000),
        attributes,
      })
      .strict()
      .optional(),
    details: z
      .array(
        z
          .object({
            id,
            sourceNodeId: z.string().max(256).optional(),
            name: z.string().max(240),
            table: id,
            headerFields: z.array(id),
            keyFields: z.array(id),
            columns: z.array(screenFieldSchema),
            filters: z.array(screenFieldSchema),
            buttons: z.array(modelButtonSchema),
            scripts: z.array(modelScriptSchema),
            attributes,
          })
          .strict(),
      )
      .max(20)
      .default([]),
    description: z.string().max(20000),
    columns: z.array(screenFieldSchema),
    fields: z.array(screenFieldSchema),
    /** XF110 BatchField projections; optional for pre-R11 documents. */
    batchFields: z.array(screenFieldSchema).max(2000).optional(),
    /** XF290 Phrase / XF390 HeaderPhrase, fully editable independently of runtime availability. */
    phrases: z
      .array(z.object({ id, sourceNodeId: z.string().max(256).optional(), attributes }).strict())
      .max(2000)
      .optional(),
    tabs: z
      .array(
        z
          .object({
            id,
            sourceNodeId: z.string().max(256).optional(),
            caption: z.string().max(240),
            attributes,
          })
          .strict(),
      )
      .max(100)
      .optional(),
    filters: z.array(screenFieldSchema),
    buttons: z.array(modelButtonSchema),
    scripts: z.array(modelScriptSchema),
    attributes,
  })
  .strict()
  .transform((fn) => {
    if (fn.type !== 'XF390' || fn.outputDefinitionVersion) return fn;
    fn.outputDefinitionVersion = 1;
    // XF390:349–367 clones the Function only in the absence of modern Detail.
    // TableKey is retained metadata: the native reader actually uses KeyFields/PK.
    if (!fn.details.length && fn.attributes.DetailTable) {
      const a = fn.attributes;
      const list = (value: string | undefined) => (value || '').split(';').filter(Boolean);
      // XF390_HeaderTable:2233–2249 reads root KeyFields for the header.
      // The legacy clone ALSO reads it for detail keys; HeaderKeyFields on that
      // clone is only the header-to-detail relation, not the header search key.
      fn.headerKeys = list(a.KeyFields);
      fn.details = [
        {
          id: 'legacy-output',
          name: '',
          table: a.DetailTable!,
          headerFields: list(a.HeaderKeyFields),
          keyFields: list(a.KeyFields),
          columns: fn.columns,
          filters: [],
          buttons: [],
          scripts: [],
          attributes: {
            ...a,
            Caption: '',
            CaptionFontSize: '',
            CaptionFontStyle: '',
            Table: a.DetailTable!,
            TableKey: a.DetailTableKey || '',
            FontID: a.TableFontID || '',
            FontSize: a.TableFontSize || 'NaN',
          },
        },
      ];
      fn.columns = [];
      // The old root FixedWhere belongs to the cloned detail, not the header.
      fn.attributes = { ...a, FixedWhere: a.HeaderFixedWhere || '' };
    } else if (fn.sourceNodeId) {
      // Modern HeaderKeyFields is the canonical exchange contract. Older native
      // roots with Detail blocks may still specify the Java-era KeyFields slot.
      if (!fn.headerKeys.length)
        fn.headerKeys = (fn.attributes.KeyFields || '').split(';').filter(Boolean);
      fn.attributes = { ...fn.attributes, FixedWhere: fn.attributes.HeaderFixedWhere || '' };
    }
    return fn;
  });
export const modelDocumentSchema = z
  .object({
    id,
    kind: z.enum(['design', 'runtime']),
    name: z.string().max(240),
    sourceHash: z.string().max(64),
    /** Field provenance migration marker; a new field must never inherit a deleted source ID. */
    fieldIdentityVersion: z.literal(1).optional(),
    /** E11: projected runtime child provenance, distinct from business IDs and immutable source. */
    functionDefinitionIdentityVersion: z.literal(1).optional(),
    tables: z.array(modelTableSchema).max(2000),
    /** Optional for earlier saves and runtime-only documents. */
    domains: z
      .object({ format: z.literal(1), entries: z.array(modelDomainSchema).max(2000) })
      .strict()
      .optional(),
    functions: z.array(modelFunctionSchema).max(5000),
    /** Versioned Function owner identity: imported owners carry sourceNodeId; Web owners do not.
     * Absence denotes a pre-provenance saved document requiring one-time migration. */
    designFunctionIdentityVersion: z.literal(1).optional(),
    relationships: z.array(
      z
        .object({
          id,
          /** Stable native node identity, independent of duplicate/missing business IDs. */
          sourceNodeId: z.string().max(256).optional(),
          type: z.string().max(128),
          /** Incomplete native endpoints remain editable/diagnosable, never invented. */
          from: id.or(z.literal('')),
          to: id.or(z.literal('')),
          attributes,
          /** Optional Web-created domain correspondence; legacy source attributes remain untouched. */
          mapping: z
            .object({
              format: z.literal(1),
              pairs: z.array(z.object({ from: id, to: id, domainId: id }).strict()),
            })
            .strict()
            .optional(),
        })
        .strict(),
    ),
    menus: z.array(
      z
        .object({
          /** Native imports may contain an empty ID; keep it for correction in Editor. */
          id: z.string().max(MODEL_ID_MAX_LENGTH),
          sourceNodeId: z.string().max(256).optional(),
          name: z.string().max(240),
          functions: z.array(id),
          helpUrl: z.string().max(20000).optional(),
          /** Native menu preload and cross-checker attributes, retained on import. */
          attributes: attributes.optional(),
          options: z
            .array(
              z
                .object({
                  functionId: z.string().max(MODEL_ID_MAX_LENGTH),
                  sourceNodeId: z.string().max(256).optional(),
                  /** Web-authored stable identity; never an application FunctionID or slot. */
                  identity: z.string().uuid().optional(),
                  index: z.string().max(64).optional(),
                  optionName: z.string().max(240).optional(),
                  attributes: attributes.optional(),
                })
                .strict(),
            )
            .optional(),
        })
        .strict(),
    ),
    groups: z.array(
      z
        .object({
          id,
          name: z.string().max(240),
          description: z.string().max(20000).optional(),
          sortKey: z.string().max(64).optional(),
          sourceNodeId: z.string().max(256).optional(),
          attributes: attributes.optional(),
        })
        .strict(),
    ),
    diagrams: z
      .array(
        z
          .object({
            id,
            name: z.string().max(240),
            /** Imported subsystems list only their own native SubsystemRelationship elements. */
            nativeRelationsExplicit: z.boolean().optional(),
            /** Native SubsystemRelationship instances, local to this subsystem. */
            relations: z
              .array(
                z
                  .object({
                    relationship: id,
                    webPlacement: z.literal(true).optional(),
                    visible: z.boolean(),
                    sourceIndex: z.number().int().min(-1).max(40),
                    targetIndex: z.number().int().min(-1).max(40),
                    attributes,
                  })
                  .strict(),
              )
              .default([]),
            nodes: z.array(
              z
                .object({
                  table: id,
                  webPlacement: z.literal(true).optional(),
                  x: z.number().finite(),
                  y: z.number().finite(),
                  visible: z.boolean(),
                  // Box width is native SubsystemTable@ExtDivLoc in attributes; it is diagram-local.
                  instance: z.string().max(20000),
                  sourceNodeId: z.string().optional(),
                  samples: z.array(erSampleSchema).optional(),
                  attributes,
                })
                .strict(),
            ),
            attributes,
          })
          .strict(),
      )
      .default([]),
    sourceTree: z.string().max(15_000_000).default(''),
    modelerExtensionText: modelerExtensionTextSchema.optional(),
    /** Most recent accepted selective import; saved and undone with the design, never native XML. */
    modelerMergeLog: z
      .object({
        format: z.literal(1),
        source: z.string().max(240),
        entries: z
          .array(
            z
              .object({ level: z.enum(['change', 'warning']), message: z.string().max(4000) })
              .strict(),
          )
          .max(10000),
      })
      .strict()
      .optional(),
    modelerBookmarkProvenanceVersion: z.literal(1).optional(),
    /** Explicit known-owner deletions, independent of retained immutable native provenance.
     * Missing means no recorded deletions, not that unprojected source owners are deleted. */
    deletedDefinitionSources: z
      .object({
        format: z.literal(1),
        ownerIds: z.array(z.string().min(1).max(256)).max(20000),
      })
      .strict()
      .optional(),
    editorSystem: editorSystemSchema.optional(),
    nativeDefinitions: nativeDefinitionsSchema.optional(),
    scripts: z.array(modelScriptSchema),
    // M02: System節（説明・版・参照元ファイル・外部資料Path様式・用語とルール）。
    // 旧い保存形式では節ごと欠落するため任意で、意味情報の版はsystemContentSchema.formatで持つ。
    system: systemContentSchema.optional(),
    /** Manually maintained System/MaintenanceLog entries. Optional for pre-M05 saves. */
    maintenanceLogs: z
      .array(maintenanceLogSchema)
      .max(2000)
      .superRefine((logs, ctx) => {
        const ids = new Set<string>();
        for (const [index, log] of logs.entries()) {
          if (ids.has(log.id))
            ctx.addIssue({
              code: 'custom',
              path: [index, 'id'],
              message: 'Duplicate maintenance identity',
            });
          ids.add(log.id);
        }
      })
      .optional(),
    attributes,
  })
  .strict();
export const applicationSchema = z
  .object({
    formatVersion: z.literal(2),
    /** Stored-definition migration contract; absent identifies pre-E08 reference ordering. */
    referenceOrderVersion: z.literal(1).optional(),
    /** Portable project context is an untrusted candidate until the owner confirms it. */
    sqlContextCandidate: sqlCompatibilityContextSchema.optional(),
    documents: z.array(modelDocumentSchema).max(50),
    /** E02: explicit conversion provenance, separate from immutable native source ownership. */
    designConversions: z
      .array(
        z
          .object({
            format: z.literal(1),
            designDocument: id,
            runtimeDocument: id,
            sourceHash: z.string().max(64),
            entries: z
              .array(
                z
                  .object({
                    kind: z.enum(['table', 'field', 'key', 'reference', 'domain', 'function']),
                    designTable: id,
                    designId: z.string().max(256),
                    runtimeTable: id,
                    runtimeId: z.string().max(256),
                    /** Native merge keeps removed runtime elements and their earlier provenance. */
                    retained: z.boolean().optional(),
                    sourceNodeId: z.string().max(256).optional(),
                  })
                  .strict(),
              )
              .max(100000),
          })
          .strict(),
      )
      .max(2000)
      .optional(),
    mappings: z.array(
      z
        .object({
          designDocument: id,
          designId: id,
          runtimeDocument: id,
          runtimeId: id,
          confirmed: z.boolean(),
        })
        .strict(),
    ),
  })
  .strict();
export const saveApplicationSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    definition: applicationSchema,
  })
  .strict();
/** Existing list/presentation page size, shared by default-all read windows. */
export const DEFAULT_LIST_PAGE_SIZE = 50;
export const executeQuerySchema = z.object({
  search: z.string().max(200).default(''),
  offset: z.coerce.number().int().min(0).max(500000).default(0),
  sort: z.string().max(256).optional(),
  direction: z.enum(['asc', 'desc']).default('asc'),
  /** Native Ctrl+Shift+L reverses the whole definition ordering, not a guessed column. */
  reverseOrder: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
  filters: z.string().max(20000).optional(),
  parameters: z.string().max(20000).optional(),
  more: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
  readAll: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
  refresh: z.uuid().optional(),
  /** User-initiated search; automatic initial listing must not save filter preferences. */
  remember: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
});
export type ExecuteQuery = z.input<typeof executeQuerySchema>;
export function optionTokens(options: string): string[] {
  const tokens: string[] = [];
  let start = 0;
  let depth = 0;
  for (let index = 0; index < options.length; index++) {
    if (options[index] === '(') depth++;
    if (options[index] === ')') depth--;
    if (options[index] === ',' && depth === 0) {
      tokens.push(options.slice(start, index).trim());
      start = index + 1;
    }
  }
  tokens.push(options.slice(start).trim());
  return tokens.filter(Boolean);
}
/** Keep FieldOptions and its canonical CAPTION/HIDDEN projections coherent for every owner. */
export function screenFieldWithOptions(field: ScreenField, options: string): ScreenField {
  const tokens = optionTokens(options);
  const caption = tokens.find((token) => token.startsWith('CAPTION(') && token.endsWith(')'));
  // Removing a CAPTION clears its unchanged projection, not a separately authored canonical label.
  const previousCaption = optionTokens(field.options).find(
    (token) => token.startsWith('CAPTION(') && token.endsWith(')'),
  );
  return {
    ...field,
    options,
    caption:
      caption !== undefined
        ? caption.slice(8, -1)
        : previousCaption !== undefined && field.caption === previousCaption.slice(8, -1)
          ? ''
          : field.caption,
    visible: !tokens.includes('HIDDEN'),
  };
}
/** XF100.java execute(): absent editable visible filters always list; otherwise only T opts in. */
export function xf100ListsOnOpen(fn: ModelFunction): boolean {
  return (
    !fn.filters.some(
      (filter) =>
        !optionTokens(filter.options).some((token) => ['HIDDEN', 'NON_EDITABLE'].includes(token)),
    ) || fn.attributes.InitialListing === 'T'
  );
}
export function filterInitialValue(options: string): string {
  const value =
    optionTokens(options)
      .find((token) => token.startsWith('VALUE('))
      ?.slice(6, -1) ?? '';
  return value.startsWith('VALUE:') ? value.slice(6) : value;
}
export const recordValuesSchema = z.record(
  z.string().max(256),
  z.string().max(1_000_000).nullable(),
);
export const recordWriteSchema = z
  .object({
    definitionRevision: z.number().int().positive(),
    values: recordValuesSchema,
    key: recordValuesSchema.optional(),
    revision: z.string().max(128).optional(),
  })
  .strict();
export const applyApplicationSchema = z
  .object({
    revision: z.number().int().nonnegative(),
    documentId: id,
    planToken: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    confirmDestructive: z.boolean().optional(),
  })
  .strict();
export const detailQuerySchema = z
  .object({
    key: recordValuesSchema,
    query: executeQuerySchema.default({ search: '', offset: 0, direction: 'asc' }),
  })
  .strict();
export const aggregateWriteSchema = z
  .object({
    offerRevision: z.string().length(64).optional(),
    definitionRevision: z.number().int().positive(),
    key: recordValuesSchema,
    revision: z.string().length(64),
    header: recordValuesSchema,
    headerBinaryInputs: z.array(z.string().max(128)).max(200).optional(),
    rows: z
      .array(
        z
          .object({
            operation: z.enum(['create', 'update', 'delete']),
            values: recordValuesSchema,
            key: recordValuesSchema.optional(),
            revision: z.string().length(64).optional(),
            rowId: z.string().uuid().optional(),
            binaryInputs: z.array(z.string().max(128)).max(200).optional(),
          })
          .strict(),
      )
      .max(1000),
  })
  .strict();
export type AggregateWrite = z.infer<typeof aggregateWriteSchema>;
export type AppAggregate = {
  /** Host-only registered sync owner marker. Public projection never emits it. */
  directWrite?: true;
  /** Runtime-only standalone frame selector; never authentication or delegation.
   * Owner/local business DTOs do not expose this internal identity. */
  frameId?: string;
  /** Current field/constraint offer identity, separate from immutable DB concurrency revision. */
  offerRevision?: string;
  /** Retained BC/AS offers for staged rows (not part of the DB collection snapshot). */
  previews?: Record<string, AppRecord>;
  /** Retained preview counters, including manual rows across CHECK/child waits/reload. */
  previewVersions?: Record<string, number>;
  rowAddition?: import('./detail-row-add').AggregateAdditionState;
  header: AppRecord;
  detailId: string;
  rows: AppRecord[];
  revision: string;
  definitionRevision: number;
};
export type ModelField = z.infer<typeof modelFieldSchema>;
/** An unmodified native field can carry an invalid Size even when import normalized its numeric projection. */
export function invalidRetainedNativeSize(field: ModelField): boolean {
  const raw = field.attributes.Size;
  return (
    Object.hasOwn(field.attributes, 'ID') &&
    (!raw || !/^\+?\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 1_000_000)
  );
}
export function autoNumberId(field: ModelField): string | undefined {
  const option = /(?:^|,)\s*AUTO_NUMBER\(([^()]*)\)/.exec(field.attributes.TypeOptions ?? '');
  return option?.[1]?.trim() || undefined;
}
export type ModelReference = z.infer<typeof modelReferenceSchema>;
export type ModelTable = z.infer<typeof modelTableSchema>;
export type ModelFunction = z.infer<typeof modelFunctionSchema>;
export type ModelDetail = ModelFunction['details'][number];
export type ModelDocument = z.infer<typeof modelDocumentSchema>;
export type ModelScript = z.infer<typeof modelScriptSchema>;
export type ApplicationDefinition = z.infer<typeof applicationSchema>;

/** Reject newly introduced non-XML text without making old saved projects unreadable. */
export function tableCompatibilityTextProblems(
  previous: ModelDocument | undefined,
  next: ModelDocument,
): string[] {
  return next.tables.flatMap((table) => {
    const candidates =
      previous?.tables.filter((old) =>
        table.sourceNodeId
          ? old.sourceNodeId === table.sourceNodeId
          : !old.sourceNodeId && old.id === table.id,
      ) ?? [];
    const old = candidates.length === 1 ? candidates[0] : undefined;
    return ['RangeKey', 'ActiveWhere'].flatMap((key) => {
      const value = table.attributes[key];
      return value !== undefined && value !== old?.attributes[key] && !isNativeXmlText(value)
        ? [`テーブル ${table.id} の ${key} にXMLで使えない文字があります。`]
        : [];
    });
  });
}
export type ScreenField = z.infer<typeof screenFieldSchema>;
export type RecordValues = z.infer<typeof recordValuesSchema>;
export type RecordWrite = z.infer<typeof recordWriteSchema>;
export type DefinitionIssue = {
  /** Stable category for publication policy; do not dispatch on translated messages. */
  code?: 'sql-predicate' | 'start-script';
  document: string;
  target: string;
  severity: 'error' | 'warning';
  message: string;
  /** Structured defect identity for lossless incremental relationship repair, never UI prose. */
  constraint?: { kind: 'relationship'; identity: string[] };
};
export type ApplicationState = {
  /** Owner-side diagnostics use the project's current SQL context, not Web identity. */
  sqlContext?: import('./sql-compatibility-context').SqlCompatibilityContext | null;
  revision: number;
  definition: ApplicationDefinition;
  activeRevision: number | null;
  activeDocument: string | null;
  issues: DefinitionIssue[];
};
export type AppFieldState = {
  color: string;
  enabled: boolean;
  editable: boolean;
  error: string;
  warning: string;
  invalid: boolean;
  valueList: string[] | null;
};
export type AppRecord = {
  key: RecordValues;
  revision: string;
  values: RecordValues;
  /** Native component presentation is separate from immutable raw bytes used by keys and writes. */
  displayValues?: RecordValues;
  /** Column return values may normalize DB NULLs without replacing stored/displayed values. */
  replyValues?: RecordValues;
  /** Numeric columns read from physical SQL NULL retain String "0"/"0.0", not boxed numbers. */
  replyReadNulls?: string[];
  /** Function key values are captured before read rules change column display values. */
  selectionKeys?: RecordValues;
  fieldChoices?: FieldChoiceMap;
  /** Rule-owned presentation, scoped to this row and returned with its offered values. */
  fieldStates?: Record<string, AppFieldState>;
};
export type AppPage = {
  records: AppRecord[];
  total: number;
  offset: number;
  limit: number;
  filterDefaults?: RecordValues;
  filterPromptLists?: PromptListMap;
  fieldChoices?: FieldChoiceMap;
  /** Source positions consumed (D13 includes absent snapshot keys), not accepted rows. */
  readCount?: number;
  hasMore?: boolean;
  /** D13: source candidates may exceed the accepted rows read so far. */
  pagedRead?: boolean;
  loadedCount?: number;
  /** D13: initial-snapshot keys missing when reached (deletion/key change). */
  missingCount?: number;
};

export function newDocument(
  kind: ModelDocument['kind'],
  documentId: string,
  name: string,
): ModelDocument {
  return {
    id: documentId,
    kind,
    name,
    diagrams: [],
    sourceTree: '',
    editorSystem: { format: 1, subDBs: [], printFonts: [] },
    nativeDefinitions: { format: 1, entries: [] },
    sourceHash: '',
    functionDefinitionIdentityVersion: 1,
    fieldIdentityVersion: 1,
    tables: [],
    domains: { format: 1, entries: [] },
    functions: [],
    designFunctionIdentityVersion: 1,
    modelerBookmarkProvenanceVersion: 1,
    relationships: [],
    menus: [],
    groups: [],
    scripts: [],
    system: emptySystemContent(),
    maintenanceLogs: [],
    attributes: {},
  };
}
export function newTable(tableId: string, name: string, index = 0): ModelTable {
  return {
    id: tableId,
    name,
    code: tableId,
    group: '',
    description: '',
    fields: [],
    keys: [],
    references: [],
    scripts: [],
    position: { x: (index % 3) * 660, y: Math.floor(index / 3) * 150 },
    attributes: {},
  };
}
export function newField(fieldId: string, name: string): ModelField {
  return {
    id: fieldId,
    name,
    type: 'VARCHAR',
    size: 100,
    scale: 0,
    nullable: true,
    virtual: false,
    description: '',
    attributes: {},
  };
}
export function newFunction(functionId: string, table: ModelTable, type: string): ModelFunction {
  const fields = table.fields.map((field) => ({
    source: table.id + '.' + field.id,
    caption: field.name,
    options: '',
    visible: true,
  }));
  return {
    id: functionId,
    name: table.name + (type === 'XF100' ? '一覧' : '編集'),
    type,
    ...(type === 'XF390' ? { outputDefinitionVersion: 1 as const } : {}),
    group: table.group,
    table: table.id,
    headerKeys: [],
    details: [],
    description: '',
    columns: ['XF100', 'XF110'].includes(type) ? fields : [],
    fields: ['XF200', 'XF300', 'XF310'].includes(type) ? fields : [],
    filters: [],
    buttons:
      type === 'XF110'
        ? [
            { action: 'EXIT', caption: '閉じて戻る', position: 0, number: '2' },
            { action: 'NEXT', caption: '選択した対象を編集', position: 1, number: '6' },
            { action: 'PREV', caption: '検索条件に戻る', position: 2, number: '6' },
            { action: 'UPDATE', caption: '更新', position: 3, number: '8' },
          ]
        : [],
    scripts: [],
    attributes: {},
  };
}
export function primaryKey(table: ModelTable): string[] {
  return table.keys.find((key) => key.type === 'PK')?.fields ?? [];
}
export function newDetail(id: string, header: ModelTable, table: ModelTable): ModelDetail {
  const reference = table.references.find((ref) => ref.target === header.id);
  const headerFields = reference?.targetFields.length ? reference.targetFields : primaryKey(header);
  const linked = reference?.fields.map((field) => field.replace(table.id + '.', '')) ?? [];
  return {
    id,
    name: table.name,
    table: table.id,
    headerFields,
    keyFields: linked.length
      ? [...linked, ...primaryKey(table).filter((field) => !linked.includes(field))]
      : primaryKey(table),
    columns: newFunction(id, table, 'XF100').columns,
    filters: [],
    buttons: [],
    scripts: [],
    attributes: {},
  };
}
export function detailKeyMapping(header: ModelTable, table: ModelTable, detail: ModelDetail) {
  const from = detail.headerFields.length ? detail.headerFields : primaryKey(header);
  const keys = detail.keyFields.length ? detail.keyFields : primaryKey(table);
  return from.map((field, index) => ({ header: field, detail: keys[index] ?? '' }));
}
export function sourceField(document: ModelDocument, table: ModelTable, source: string) {
  const separator = source.indexOf('.');
  const qualifier = separator < 0 ? table.id : source.slice(0, separator);
  const fieldId = separator < 0 ? source : source.slice(separator + 1);
  const reference = table.references.find((ref) => (ref.alias || ref.target) === qualifier);
  const target =
    qualifier === table.id
      ? table
      : reference
        ? document.tables.find((item) => item.id === reference.target)
        : undefined;
  const field = target?.fields.find((item) => item.id === fieldId);
  return field && target ? { table: target, field, reference } : undefined;
}
export function validateApplication(
  definition: ApplicationDefinition,
  sqlContext?: import('./sql-compatibility-context').SqlCompatibilityContext | null,
): DefinitionIssue[] {
  const issues: DefinitionIssue[] = [];
  const duplicate = (values: string[]) =>
    values.filter((value, index) => values.indexOf(value) !== index);
  for (const document of definition.documents) {
    const issue = (
      target: string,
      message: string,
      severity: DefinitionIssue['severity'] = 'error',
    ) => issues.push({ document: document.id, target, severity, message });
    if (definition.documents.filter((item) => item.id === document.id).length !== 1)
      issue(document.id, '文書IDが重複しています。');
    for (const problem of definitionSqlProblems(document, sqlContext)) {
      const owners = problem.path[0] === 'functions' ? document.functions : document.tables;
      issues.push({
        document: document.id,
        target: owners[Number(problem.path[1])]?.id ?? document.id,
        severity: 'error',
        code: 'sql-predicate',
        message: '固定検索条件: ' + problem.message,
      });
    }
    const launch = document.kind === 'runtime' ? launchFunction(document) : undefined;
    if (launch?.error) issue('WebStartFunction', launch.error);
    for (const value of duplicate(document.tables.map((item) => item.id)))
      issue(value, 'テーブルIDが重複しています。');
    for (const value of duplicate(document.functions.map((item) => item.id)))
      issue(value, '機能IDが重複しています。');
    for (const value of duplicate(document.domains?.entries.map((item) => item.id) ?? []))
      issue(value, 'データタイプIDが重複しています。');
    for (const table of document.tables) {
      if (document.kind === 'runtime') {
        if (table.attributes.DeleteOperation?.trim())
          issue(
            table.id,
            'DeleteOperation は旧形式出力専用です。Webで実行に適用するには値を消してください。',
          );
        for (const script of table.scripts)
          if (script.attributes.Function?.trim())
            issue(
              table.id,
              `ルール ${script.name}: Function は旧形式出力専用です。Webで実行に適用するには値を消してください。`,
            );
      }
      for (const value of duplicate(table.fields.map((item) => item.id)))
        issue(table.id, '項目IDが重複しています: ' + value);
      for (const key of table.keys)
        for (const field of key.fields)
          if (!table.fields.some((item) => item.id === field))
            issue(table.id, 'キー項目がありません: ' + field);
      for (const problem of keyDefinitionProblems(table).filter((p) => p.severity === 'warning'))
        issue(table.id, problem.message, problem.severity);
      // 原典はテーブルに1つのPKだけを許す（新規テーブルに自動追加され、追加後は種別変更も
      // もう1つのPK追加もできない。TableKey.HTML L46とModeler.java 20504-20544）。
      if (table.keys.filter((key) => key.type === 'PK').length > 1)
        issue(table.id, '一次識別子(PK)は1つだけです。');
      for (const value of duplicate(
        table.keys.flatMap((key) => (key.id === undefined ? [] : [key.id])),
      ))
        issue(table.id, 'キーIDが重複しています: ' + value);
      for (const key of table.keys) {
        // 構成メタデータはfieldsと必ず整列する。崩れたまま実行へ進めないため診断する。
        if (
          key.components &&
          (key.components.length !== key.fields.length ||
            key.components.some((component, index) => component.field !== key.fields[index]))
        )
          issue(table.id, 'キーの構成メタデータと項目の対応が壊れています: ' + key.type);
        for (const value of duplicate(key.fields))
          issue(table.id, 'キーに同じ項目が重複しています: ' + value);
        // 原典はXK以外にAscDescを書かない（新規追加・採番とも）。取込できた値は保持し、
        // 無言で削除しない。既存値のA/D切替は原典でも種別を問わず可能なので、これは
        // 「原典が書かない値」への目印であり、切替の禁止ではない。
        if (
          key.type !== 'XK' &&
          key.components?.some((component) => component.ascDesc !== undefined)
        )
          issue(
            table.id,
            'インデックスキー以外の昇降指定は原典にありません。保持はしています: ' + key.type,
            'warning',
          );
        // 原典が書く昇降はA/Dだけ。A/D以外の値（例: Z）は原典でも切替不可・そのまま
        // 表示・適用は昇順扱いのため、欠落と同じに見せず未知の値として保持を明示する。
        for (const value of new Set(
          (key.components ?? [])
            .map((component) => component.ascDesc)
            .filter((value) => value !== undefined && value !== 'A' && value !== 'D'),
        ))
          issue(
            table.id,
            '昇降の値「' +
              value +
              '」は原典のA/D以外です。保持はしていますが、切替はできません（原典もA/D以外は変化しません）。適用は昇順として扱われます: ' +
              key.type,
            'warning',
          );
        // 構成順の値（欠落は原典と同じ""扱い）が配列順に対して非減少でないキーは、
        // 原典の文字列比較での表示順がWebの配列順とずれる。取込は常に一致するため、
        // これは主に手修正・PK補完経路の状態の目印。値は保持し、無言で振り直さない。
        if (
          key.components &&
          key.components.some(
            (component, index) =>
              index > 0 && (key.components![index - 1]!.sortKey ?? '') > (component.sortKey ?? ''),
          )
        )
          issue(
            table.id,
            'キーの構成順の値が並び順と一致していません。保持はしています: ' + key.type,
            'warning',
          );
      }
      if (document.kind === 'runtime' && !primaryKey(table).length)
        issue(table.id, '主キーを設定してください。');
      if (table.attributes.DetailRowNumberAuto === 'T') {
        const keys = primaryKey(table);
        const last = table.fields.find((field) => field.id === keys.at(-1));
        if (
          keys.length < 2 ||
          !last ||
          last.virtual ||
          !['INTEGER', 'SMALLINT', 'BIGINT'].includes(last.type)
        )
          issue(table.id, '明細内連番には複合主キーの末尾に物理整数項目が必要です。');
      }
      for (const field of table.fields) {
        if (document.kind === 'runtime') {
          const typeProblem = !field.virtual && applicationTypeProblem(field);
          if (typeProblem) issue(table.id, field.id + ': ' + typeProblem);
          const invalidCompanion = byteaCompanionProblem(table, field);
          for (const warning of tableFieldOptionWarnings(table, field))
            issue(
              table.id,
              field.id + ': ' + warning,
              warning === invalidCompanion ? 'error' : 'warning',
            );
        }
        if (field.domainId !== undefined) {
          const matches =
            document.domains?.entries.filter((item) => item.id === field.domainId) ?? [];
          if (matches.length !== 1)
            issue(
              table.id,
              '項目のデータタイプ参照が解決できません: ' + field.id + ' → ' + field.domainId,
            );
          else if (
            field.type !== matches[0]!.type ||
            field.size !== matches[0]!.size ||
            field.scale !== matches[0]!.scale
          )
            issue(table.id, '項目とデータタイプの型・桁・小数が一致しません: ' + field.id);
        }
        try {
          const option = fieldOptionDefinition(field);
          if (option?.kind === 'kubun' && document.kind === 'runtime') {
            const control = document.tables.find(
              (item) => item.id === document.attributes.UserVariantsTable,
            );
            if (
              !control ||
              ['IDUSERKUBUN', 'KBUSERKUBUN', 'TXUSERKUBUN', 'SQLIST'].some(
                (id) => !control.fields.some((field) => field.id === id && !field.virtual),
              )
            )
              issue(table.id, field.name + ': 区分テーブルと必要な項目を設定してください。');
          }
          if (option?.values && option.values.length > 1000)
            issue(table.id, field.name + ': 候補は1000件までです。');
        } catch (error) {
          issue(table.id, error instanceof Error ? error.message : String(error));
        }
      }
      for (const problem of referenceProblems(document, table))
        issue(table.id, problem.path + ': ' + problem.message, problem.severity);
      for (const script of table.scripts)
        for (const problem of scriptTargetProblems(
          script,
          tableScriptContexts(document, table),
          table,
        ))
          issue(table.id + '/scripts[' + script.id + ']', problem, 'warning');
    }
    for (const fn of document.functions) {
      if (document.kind === 'design') continue;
      for (const problem of functionDefinitionProblems(document, fn))
        issue(fn.id + '/' + problem.path, problem.message);
      const table = document.tables.find((item) => item.id === fn.table);
      if (fn.type !== 'XF000' && !table) issue(fn.id, '使用テーブルがありません。');
      const checkTargets = (
        scripts: ModelScript[],
        target: string,
        owner?: ModelTable,
        detail = false,
      ) => {
        for (const script of scripts)
          for (const problem of scriptTargetProblems(
            script,
            functionScriptContexts(fn, detail),
            owner,
          ))
            issue(target + '/scripts[' + script.id + ']', problem, 'warning');
      };
      if (fn.type === 'XF300') {
        for (const detail of fn.details) {
          try {
            headerInitialReadCount(detail);
          } catch (error) {
            issue(fn.id + '/' + detail.id, (error as Error).message);
          }
        }
      }
      if (fn.type === 'XF110') {
        try {
          batchConfiguration(document, fn);
        } catch (error) {
          issue(fn.id, (error as Error).message);
        }
      }
      const unresolvedNativeList =
        fn.type === 'XF310' &&
        !!fn.sourceNodeId &&
        (!fn.addRowList?.table || !fn.addRowList.mapping.length);
      for (const problem of rowAdditionProblems(document, fn, 'list'))
        issue(fn.id, problem, unresolvedNativeList ? 'warning' : 'error');
      if (fn.type === 'XF310')
        for (const problem of rowAdditionProblems(document, fn, 'call')) issue(fn.id, problem);
      checkTargets(fn.scripts, fn.id, table);
      for (const detail of fn.details)
        checkTargets(
          detail.scripts,
          fn.id + '/' + detail.id,
          document.tables.find((table) => table.id === detail.table),
          true,
        );
      if (fn.type === 'XF200' && fn.attributes.FunctionAfterInsert) {
        const target = document.functions.find(
          (item) => item.id === fn.attributes.FunctionAfterInsert,
        );
        if (!target)
          issue(
            fn.id,
            '登録後に開く機能がありません: ' + fn.attributes.FunctionAfterInsert,
            'warning',
          );
        else if (
          !['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(
            target.type,
          )
        )
          issue(fn.id, '登録後の呼出で未対応の機能タイプです: ' + target.type, 'warning');
      }
      if (fn.type === 'XF200') {
        for (const value of duplicate((fn.tabs ?? []).map((tab) => tab.id)))
          issue(fn.id, 'タブIDが重複しています: ' + value);
        for (const field of fn.fields) {
          if (field.tab && !fn.tabs?.some((tab) => tab.id === field.tab))
            issue(fn.id, '項目のタブがありません: ' + field.source);
          const resolved = table && sourceField(document, table, field.source);
          if (resolved) {
            const input = recordInput(resolved.field, field);
            if (input.unknown.length)
              issue(
                fn.id,
                field.source + ': 未対応・不正な入力オプション: ' + input.unknown.join(', '),
                'warning',
              );
            if (input.blocked) issue(fn.id, field.source + ': ' + input.blocked, 'warning');
          }
        }
      }
      if (table)
        for (const field of [
          ...fn.fields,
          ...(['XF310', 'XF390'].includes(fn.type) ? [] : fn.columns),
          ...fn.filters,
        ])
          if (!sourceField(document, table, field.source))
            issue(fn.id, '参照項目がありません: ' + field.source);
      if (table)
        for (const filter of fn.filters) {
          const field = sourceField(document, table, filter.source)?.field;
          const problem = field && filterOperandProblem(field, filter.options);
          if (problem) issue(fn.id, problem);
        }
      if (fn.type === 'XF390' && !fn.details.length && fn.columns.length) {
        const detailTable = document.tables.find((item) => item.id === fn.attributes.DetailTable);
        for (const field of fn.columns)
          if (!detailTable || !sourceField(document, detailTable, field.source))
            issue(fn.id, '帳票明細の参照項目がありません: ' + field.source);
      }
      if (table && ['XF300', 'XF310', 'XF390'].includes(fn.type)) {
        for (const key of fn.headerKeys)
          if (!table.fields.some((field) => field.id === key && !field.virtual))
            issue(fn.id, '見出しキーがありません: ' + key);
        for (const value of duplicate(fn.details.map((detail) => detail.id)))
          issue(fn.id, '明細IDが重複しています: ' + value);
        for (const detail of fn.details) {
          const child = document.tables.find((item) => item.id === detail.table);
          if (!child) {
            issue(fn.id, '明細テーブルがありません: ' + detail.table);
            continue;
          }
          const mapping = detailKeyMapping(table, child, detail);
          if (
            !mapping.length ||
            mapping.some(
              (pair) =>
                !table.fields.some((field) => field.id === pair.header && !field.virtual) ||
                !child.fields.some((field) => field.id === pair.detail && !field.virtual),
            )
          )
            issue(fn.id, '見出しと明細のキー対応を確認してください: ' + detail.name);
          for (const field of [...detail.columns, ...detail.filters])
            if (!sourceField(document, child, field.source))
              issue(fn.id, '明細の参照項目がありません: ' + field.source);
          for (const filter of detail.filters) {
            const field = sourceField(document, child, filter.source)?.field;
            const problem = field && filterOperandProblem(field, filter.options);
            if (problem) issue(fn.id, problem);
          }
          if (fn.type === 'XF300') {
            // 原典と同じく実行時にエラー表示される指定を、無言で消さず警告として残す。
            const target = String(detail.attributes.DetailFunction ?? '');
            if (
              target &&
              target !== 'NONE' &&
              !document.functions.some((item) => item.id === target.split(',')[0])
            )
              issue(fn.id, '明細から開く機能がありません: ' + target.split(',')[0], 'warning');
            const parmType = String(detail.attributes.ParmType ?? '');
            if (parmType && parmType !== 'KEYS' && parmType !== 'COLUMNS')
              issue(
                fn.id,
                '明細の交換値は未対応の指定です。保持してKEYSとして扱います: ' + parmType,
                'warning',
              );
          }
        }
      }
    }
    for (const problem of keyRelationshipProblems(document))
      issue(problem.target, problem.message, problem.severity);
    issues.push(...relationshipDefinitionProblems(document));
    for (const relation of document.relationships)
      if (
        ![relation.from, relation.to].every((id) =>
          document.tables.some((table) => table.id === id),
        )
      )
        issue(relation.id, '関連線のテーブルがありません。');
    for (const menu of document.menus) {
      if (!menu.id) issue(menu.id, 'メニュー ID が空です。', 'warning');
      if (document.menus.filter((item) => item.id === menu.id).length > 1)
        issue(menu.id, 'メニュー ID が重複しています。', 'warning');
      if (menu.helpUrl && !safeMenuHelpUrl(menu.helpUrl))
        issue(menu.id, menuHelpReferenceNotice + ': ' + menu.helpUrl, 'warning');
      for (const entry of menuEntries(menu))
        if (!document.functions.some((fn) => fn.id === entry.functionId))
          issue(menu.id, 'メニューの機能がありません: ' + entry.functionId, 'warning');
    }
  }
  for (const id of duplicate(definition.documents.map((item) => item.id)))
    issues.push({
      document: id,
      target: id,
      severity: 'error',
      message: '文書IDが重複しています。',
    });
  return issues;
}
