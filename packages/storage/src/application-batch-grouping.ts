import type { DatabaseSync } from 'node:sqlite';
import {
  autoNumberId,
  unpadChar,
  batchConfiguration,
  batchFieldEditable,
  nativeBinaryType,
  byteaCompanionSource,
  validByteaExtension,
  batchGroups,
  javaDoubleString,
  primaryKey,
  sourceField,
  fieldOptionDefinition,
  optionTokens,
  promptCall,
  promptParameters,
  promptResult,
  recordPromptFunction,
  recordInputError,
  recordScalarError,
  type AppRecord,
  type BatchDialog,
  type ExecutionReply,
  type ModelDocument,
  type ModelFunction,
  type RecordValues,
  type ScriptParameters,
} from '@xtea/model';
import { StorageError } from './errors';
import { assertMainWrite } from './application-store';
import { referenceTable } from './application-reference-table';
import { isDeepStrictEqual } from 'node:util';
import { recordListCandidates } from './application-record-controls';
import { RuleExecution } from './application-rule-execution';
import {
  applicationBatchReferences,
  applicationBatchInsert,
  applicationPrepareBatchFields,
  batchReferenceTable,
} from './application-runtime';
import {
  normalizedNativeFields as normalized,
  normalizeFieldValue,
  validateNativeUniqueKeys as validateUniqueKeys,
  validateNativeReferences as validateReferences,
} from './application-record-values';
import { fieldChoices, tableFieldChoices, validateFieldChoices } from './application-field-options';

export type BatchFollowUp = (
  functionId: string,
  parameters: ScriptParameters,
) => Promise<{
  returnMap: ScriptParameters;
}>;

/** XF110_SubList:546+, 838+, 1316–1464, 6680+.
 * Additive companion to R10, not a second UPDATE implementation. R10 checks all detail
 * rows first, calls check(), then update() with its checked-row persistence/AU callback.
 * No BEGIN/COMMIT here: failures (including follow-up failures) bubble to the common
 * invocation's transaction boundary. Explicit child commits keep their native meaning. */
export class BatchGrouping {
  readonly configuration;
  readonly values: RecordValues = {};
  followUp = true;
  generated: { key: RecordValues; scope: RecordValues }[] = [];
  private rules?: RuleExecution;
  // RowNumber snapshots belong to BU, not to later BC mutations of the active
  // detail objects. Raw values alone cannot represent signed zero/setter NULL.
  private keyTexts = new WeakMap<RecordValues, { raw: RecordValues; texts: string[] }>();
  constructor(
    private db: DatabaseSync,
    readonly document: ModelDocument,
    readonly fn: ModelFunction,
  ) {
    this.configuration = batchConfiguration(document, fn);
  }
  /** NEXT and CHECK must resolve every batch-reference DB before any BU/BC rule. */
  assertWritable() {
    const config = this.configuration;
    if (!config) return;
    assertMainWrite(this.db, this.document.id, config.table, 'XF110 batch');
    assertMainWrite(this.db, this.document.id, config.detail, 'XF110 detail');
    const reads = batchReferenceTable(this.document, config.table, {
      ...this.fn,
      batchFields: config.fields,
    });
    for (const ref of reads.references) {
      const target = this.document.tables.find((table) => table.id === ref.target);
      if (target?.attributes.DB) referenceTable(this.db, this.document, target);
    }
  }
  /** XF110_SubList:6561–6596 hydrates numeric NULL to 0/0.0 before
   * compareTo:5685–5695 and isBatchKeyBreak:1527–1545 compare strings.
   * This is grouping-only: never rewrite detail snapshots or stored NULLs. */
  private groupingKey(row: AppRecord, index: number, rowIndex = 0) {
    const config = this.configuration!;
    const source = config.sources[index]!;
    const field = sourceField(this.document, config.detail, source)!.field;
    const raw = row.values[source] ?? null;
    const type = field.type.toUpperCase();
    if (!/^(?:SMALLINT|INTEGER|INT|BIGINT|DECIMAL|NUMERIC|REAL|FLOAT|DOUBLE)(?:\b|\()/.test(type))
      return { value: raw, text: raw ?? '' };
    const value = raw === null || raw === '' ? '0' : raw;
    const significant = value
      .split(/[eE]/, 1)[0]!
      .replace(/^[+-]/, '')
      .replace('.', '')
      .replace(/^0+/, '')
      .replace(/0+$/, '').length;
    const position = `XF110 ${this.fn.id} BatchWithKeyFields[${index + 1}] ${source}: 第${rowIndex + 1}行 (${JSON.stringify(row.key)})`;
    // O09-1111A-11, coordinator disposition: D16(a) category 1. Do not
    // reproduce Double's silent collapse, nor silently keep different groups.
    // Count exact input digits BEFORE any Number conversion (scale/exponent
    // padding is immaterial). Non-group DECIMAL values remain fully exact.
    if (significant > 15)
      throw new StorageError(
        `${position}: 数値グループキーの有効桁数が15桁を超えています。原版のDouble内部表現に依存する集約はWebでは実行しません（D16(a)仕様差）。キーまたはグループ定義を修正してください。`,
        422,
        source,
      );
    const number = Number(value);
    if (!Number.isFinite(number))
      throw new StorageError(`${position}: 数値グループキーを解釈できません。`, 422, source);
    return {
      value,
      text: /^(?:SMALLINT|INTEGER|INT|BIGINT)$/.test(type)
        ? BigInt(value).toString()
        : javaDoubleString(number),
    };
  }
  private keyRows(rows: AppRecord[], refresh = false) {
    const config = this.configuration!;
    // Guard exact precision for ALL rows before obtaining native Double text.
    const keys = rows.map((row, rowIndex) =>
      config.sources.map((_, index) => this.groupingKey(row, index, rowIndex)),
    );
    const cached = rows.map((row) => {
      const previous = this.keyTexts.get(row.values);
      return !refresh &&
        previous &&
        config.sources.every((source) => previous.raw[source] === (row.values[source] ?? null))
        ? previous
        : undefined;
    });
    const missing = rows.map((_, index) => index).filter((index) => !cached[index]);
    const native = this.rules?.batchGroupingTexts(
      missing.map((index) => rows[index]!.values),
      config.sources,
    );
    missing.forEach((index, offset) => {
      const snapshot = {
        raw: Object.fromEntries(
          config.sources.map((source) => [source, rows[index]!.values[source] ?? null]),
        ),
        texts: config.sources.map(
          (source, key) => native?.[offset]?.[source] ?? keys[index]![key]!.text,
        ),
      };
      this.keyTexts.set(rows[index]!.values, snapshot);
      cached[index] = snapshot;
    });
    return keys.map((row, index) =>
      row.map((key, source) => ({ ...key, text: cached[index]!.texts[source]! })),
    );
  }
  /** Preflight raw precision only; origin-aware snapshots are captured after BU. */
  assertKeys(rows: AppRecord[]) {
    this.configuration?.sources.forEach((_, index) => {
      rows.forEach((row, rowIndex) => this.groupingKey(row, index, rowIndex));
    });
  }
  private groups(rows: AppRecord[], refresh = false) {
    const config = this.configuration!;
    const keys = this.keyRows(rows, refresh);
    const keyed = rows.map((row, rowIndex) => ({
      row,
      keys: keys[rowIndex]!,
      values: Object.fromEntries(
        config.sources.map((source, index) => [source, keys[rowIndex]![index]!.text]),
      ),
    }));
    return batchGroups(keyed, config.sources).map((group) => ({
      rows: group.map(({ row }) => row),
      keys: group[0]!.keys,
    }));
  }
  private local(scope = this.values) {
    const table = this.configuration!.table;
    return Object.fromEntries(
      table.fields.map((field) => [field.id, scope[table.id + '.' + field.id] ?? null]),
    );
  }
  private async references(rules: RuleExecution, check: boolean) {
    const config = this.configuration!;
    return applicationBatchReferences(
      this.db,
      rules,
      this.document,
      config.table,
      { ...this.fn, batchFields: config.fields },
      this.values,
      check,
    );
  }
  /** Allocate the shared batch objects before detail BU, without executing batch events. */
  prepare(rules: RuleExecution) {
    const config = this.configuration;
    if (!config) return;
    this.rules = rules;
    applicationPrepareBatchFields(
      this.db,
      rules,
      this.document,
      config.table,
      { ...this.fn, batchFields: config.fields },
      this.values,
    );
  }
  async initialize(rows: AppRecord[], rules: RuleExecution) {
    const config = this.configuration;
    if (!config) return;
    // Initialization dispatches BC reference phases; fail before guest rules.
    this.assertWritable();
    this.rules = rules;
    const keys = this.keyRows(rows, true);
    this.prepare(rules);
    // A new sublist request initializes group fields from equal values only. Preserve
    // authored inputs across PREV/NEXT, child calls and dialog waits in this invocation.
    config.keys.forEach((id, index) => {
      const first = keys[0]?.[index] ?? { value: null, text: '' };
      this.values[config.table.id + '.' + id] = keys.every((row) => row[index]!.text === first.text)
        ? first.value
        : null;
    });
    this.generated = [];
    await this.references(rules, false);
    rules.setupByteaTypes(this.values);
  }
  input(rules?: RuleExecution): BatchDialog['batch'] {
    const config = this.configuration;
    if (!config) return undefined;
    const states = rules?.states(this.values) ?? {};
    return {
      values: { ...this.values },
      editable: Object.fromEntries(
        config.fields.map((field) => [
          field.source,
          batchFieldEditable(this.document, this.fn, field) &&
            states[field.source.replace('.', '_')]?.editable !== false &&
            states[field.source.replace('.', '_')]?.enabled !== false,
        ]),
      ),
      captions: Object.fromEntries(
        config.fields.map((field) => [
          field.source,
          field.caption || sourceField(this.document, config.table, field.source)!.field.name,
        ]),
      ),
      fieldStates: Object.fromEntries(
        config.fields.flatMap((field) => {
          const state = states[field.source.replace('.', '_')];
          return state
            ? [
                [
                  field.source,
                  {
                    color: state.color,
                    enabled: state.enabled,
                    editable: state.editable,
                    error: state.error,
                    warning: state.warning,
                    invalid: state.invalid,
                    valueList: state.valueList,
                  },
                ],
              ]
            : [];
        }),
      ),
      choices: {
        ...tableFieldChoices(
          this.db,
          this.document,
          config.table,
          config.fields.map((field) => field.source),
        ),
        ...Object.fromEntries(
          config.fields.flatMap((field) => {
            const list = states[field.source.replace('.', '_')]?.valueList;
            return list?.length
              ? [
                  [
                    field.source,
                    {
                      kind: 'values' as const,
                      items: list.map((value) => ({ value, label: value })),
                    },
                  ],
                ]
              : [];
          }),
        ),
      },
      lists: this.lists(),
      ...(config.followUp
        ? {
            followUp: {
              selected: this.followUp,
              caption:
                this.fn.attributes.BatchRecordFunctionMsg || 'バッチレコードの処理を実行する',
            },
          }
        : {}),
    };
  }
  private lists() {
    const config = this.configuration!;
    const states = this.rules?.states(this.values) ?? {};
    const controls = Object.fromEntries(
      config.fields.map((field) => {
        const state = states[field.source.replace('.', '_')];
        return [
          field.source,
          {
            editable:
              batchFieldEditable(this.document, this.fn, field) &&
              state?.editable !== false &&
              state?.enabled !== false,
            selectable: false,
            enabled: state?.enabled ?? true,
            warning: state?.warning ?? '',
            error: state?.error ?? '',
            color: state?.color ?? 'black',
          },
        ];
      }),
    );
    return Object.fromEntries(
      config.fields
        .filter((field) => {
          const resolved = sourceField(this.document, config.table, field.source)!;
          return (
            optionTokens(field.options).includes('PROMPT_LIST') &&
            !!resolved.reference &&
            !fieldOptionDefinition(resolved.field)
          );
        })
        .map((field) => [
          field.source,
          recordListCandidates(
            this.db,
            this.document,
            config.table,
            {
              ...this.fn,
              type: 'XF200',
              table: config.table.id,
              fields: config.fields,
              // XF110_SubList:6707–6719, 7067–7075 uses the batch table's PK,
              // not the detail function's KeyFields or the grouping BatchKeyFields.
              attributes: { ...this.fn.attributes, KeyFields: primaryKey(config.table).join(';') },
            },
            field.source,
            this.values,
            controls,
          ),
        ]),
    );
  }
  promptTarget(source: string) {
    const field = this.configuration?.fields.find((field) => field.source === source);
    const call = field && promptCall(field.options);
    const state = this.rules?.states(this.values)[source.replace('.', '_')];
    if (
      !field ||
      !call ||
      !batchFieldEditable(this.document, this.fn, field) ||
      state?.editable === false ||
      state?.enabled === false
    )
      throw new StorageError('このバッチ項目から候補を呼び出せません。', 422);
    const target = recordPromptFunction(this.document, call);
    return {
      functionId: target.id,
      parameters: promptParameters(call, (source) => this.values[source]),
      call,
    };
  }
  async applyPrompt(source: string, returned: ScriptParameters) {
    const target = this.promptTarget(source);
    const mapped = promptResult(
      target.call,
      returned,
      this.document,
      recordPromptFunction(this.document, target.call),
      '00',
    );
    this.applyMapped(mapped);
  }
  private applyMapped(mapped: RecordValues) {
    const config = this.configuration!;
    const states = this.rules?.states(this.values) ?? {};
    for (const [source, value] of Object.entries(mapped)) {
      const resolved = sourceField(this.document, config.table, source);
      const item = config.fields.find((item) => item.source === source);
      const state = states[source.replace('.', '_')];
      // A selectable reference is not permission to rewrite its protected with-key.
      // Hidden FK outputs keep the native mapping behavior; visible locked inputs
      // and explicitly disabled fields remain authoritative across child waits.
      if (
        value !== this.values[source] &&
        (state?.enabled === false ||
          (item?.visible &&
            !optionTokens(item.options).includes('HIDDEN') &&
            (!batchFieldEditable(this.document, this.fn, item) || state?.editable === false)))
      )
        throw new StorageError('候補から変更できないバッチ項目です: ' + source, 422, source);
      if (
        !resolved ||
        (!resolved.reference &&
          (autoNumberId(resolved.field) || config.keys.includes(resolved.field.id)) &&
          value !== this.values[source])
      )
        throw new StorageError('候補から変更できないバッチ項目です: ' + source, 422);
      normalizeFieldValue(resolved.field, value);
    }
    Object.assign(this.values, mapped);
    if (Object.keys(mapped).length) this.rules?.initialize(config.table, this.local(), this.values);
  }
  async applyList(source: string, candidate: { label: string; key: RecordValues }) {
    if (!this.lists()[source]?.some((choice) => isDeepStrictEqual(choice, candidate)))
      throw new StorageError('バッチ参照の候補が変更されました。', 409);
    // Native combo/prompt actions change inputs and dependent candidate lists only.
    // BC/reference scripts run on NEXT and CHECK/UPDATE, never on candidate selection.
    this.applyMapped({ ...candidate.key, [source]: candidate.label });
  }
  validateInput(reply: ExecutionReply, input: BatchDialog['batch'], stage: BatchDialog['stage']) {
    const fieldAction = ['batchFieldPrompt', 'batchFieldList'].includes(reply.action ?? '');
    if (fieldAction) {
      if (stage !== 'edit' || !input || !reply.source || !input.editable[reply.source])
        throw new StorageError('表示されたバッチ項目を選んでください。', 422);
      if (reply.action === 'batchFieldPrompt') this.promptTarget(reply.source);
      else if (reply.choice === undefined || !input.lists?.[reply.source]?.[reply.choice])
        throw new StorageError('表示されたバッチ参照候補を選んでください。', 422);
    }
    if (
      reply.batchValues === undefined &&
      reply.batchFollowUp === undefined &&
      !reply.batchBinaryInputs?.length
    )
      return;
    if (
      stage !== 'edit' ||
      reply.cancel ||
      !input ||
      ![
        'batchEdit',
        'batchCheck',
        'batchButton',
        'batchCellPrompt',
        'batchList',
        'batchFieldPrompt',
        'batchFieldList',
      ].includes(reply.action ?? '')
    )
      throw new StorageError('この画面ではバッチ項目を変更できません。', 422);
    if (reply.batchFollowUp !== undefined && !input.followUp)
      throw new StorageError('バッチレコードの呼出先がありません。', 422);
    const config = this.configuration!;
    const supplied = reply.batchValues ?? {};
    const binaryInputs = reply.batchBinaryInputs ?? [];
    if (new Set(binaryInputs).size !== binaryInputs.length)
      throw new StorageError('同じバイナリ項目は重複して指定できません。', 422);
    for (const source of binaryInputs) {
      const field = sourceField(this.document, config.table, source)?.field;
      if (
        !field ||
        !nativeBinaryType(field.type) ||
        !input.editable[source] ||
        !Object.hasOwn(supplied, source)
      )
        throw new StorageError('変更できないバイナリ項目です: ' + source, 422, source);
    }
    const companions = new Map<string, string>();
    for (const item of config.fields) {
      const field = sourceField(this.document, config.table, item.source)?.field;
      const companion =
        field?.type === 'BYTEA' && field.attributes.ByteaTypeField
          ? byteaCompanionSource(Object.keys(input.values), field.attributes.ByteaTypeField)
          : undefined;
      if (
        companion &&
        companion !== item.source &&
        input.editable[item.source] &&
        Object.hasOwn(supplied, item.source) &&
        Object.hasOwn(supplied, companion)
      )
        companions.set(companion, item.source);
    }
    for (const [source, value] of Object.entries(supplied)) {
      if (!config.fields.some((field) => field.source === source) || !input.editable[source]) {
        const binary = companions.get(source);
        if (
          binary &&
          typeof value === 'string' &&
          validByteaExtension(value) &&
          (supplied[binary] !== null || value === '')
        )
          continue;
        if (
          !config.fields.some((field) => field.source === source) ||
          value !== this.values[source]
        )
          throw new StorageError('変更できないバッチ項目です: ' + source, 422, source);
      }
      if (!input.editable[source]) continue;
      const item = config.fields.find((field) => field.source === source)!;
      const field = sourceField(this.document, config.table, source)!.field;
      if (
        optionTokens(item.options).includes('PROMPT_LIST') &&
        !fieldOptionDefinition(field) &&
        value !== this.values[source]
      )
        throw new StorageError('バッチ参照の候補から選択してください。', 422);
      const choices = input.fieldStates?.[source]?.valueList;
      if (choices?.length && value !== null && !choices.includes(value))
        throw new StorageError('定義されたバッチ候補から選択してください。', 422, source);
      const problem = recordInputError(field, item, value) || recordScalarError(field, item, value);
      if (problem) throw new StorageError(problem, 422, source);
      normalizeFieldValue(field, value);
      const fixed = fieldChoices(this.db, this.document, field);
      if (
        fixed &&
        value !== null &&
        !fixed.items.some(
          (choice) => choice.value === (field.type === 'CHAR' ? unpadChar(value) : value),
        )
      )
        throw new StorageError('定義されたバッチ候補から選択してください。', 422, source);
    }
  }
  accept(reply: ExecutionReply) {
    Object.assign(this.values, reply.batchValues);
    if (Object.keys(reply.batchValues ?? {}).length && this.configuration)
      this.rules?.applyInput(this.configuration.table, this.local(), this.values);
    if (reply.batchBinaryInputs?.length) {
      this.rules?.applyBinaryInputs(this.values, reply.batchBinaryInputs);
      this.rules?.setupByteaTypes(this.values);
    }
    if (reply.batchFollowUp !== undefined) this.followUp = reply.batchFollowUp;
  }
  async check(rules: RuleExecution, rows: AppRecord[]) {
    const config = this.configuration;
    if (!config) return;
    assertMainWrite(this.db, this.document.id, config.table, 'XF110 batch');
    assertMainWrite(this.db, this.document.id, config.detail, 'XF110 detail');
    if (!rows.length) throw new StorageError('更新する明細がありません。', 422);
    this.rules = rules;
    const groups = this.groups(rows, true);
    rules.clearErrors(this.values);
    await this.references(rules, true);
    const skip = config.table.fields
      .filter((field) => autoNumberId(field))
      .map((field) => field.id);
    // Mixed group values are checked against each group's mapped values, never against
    // an artificial null displayed in the common batch panel. CHECK consumes no numbers.
    for (const group of groups) {
      const values = this.local();
      config.keys.forEach((id, index) => {
        values[id] = group.keys[index]!.value;
      });
      for (const item of config.fields.filter(
        (item) => item.visible && !optionTokens(item.options).includes('HIDDEN'),
      )) {
        const resolved = sourceField(this.document, config.table, item.source)!;
        if (resolved.reference || autoNumberId(resolved.field)) continue;
        const value = values[resolved.field.id] ?? null;
        const problem = recordScalarError(resolved.field, item, value);
        if (problem) throw new StorageError(problem, 422, item.source);
        if (
          !resolved.field.nullable &&
          [
            'SMALLINT',
            'INTEGER',
            'BIGINT',
            'DECIMAL',
            'NUMERIC',
            'REAL',
            'FLOAT',
            'DOUBLE',
          ].includes(resolved.field.type) &&
          value !== null &&
          Number(value) === 0
        )
          throw new StorageError(resolved.field.name + 'を入力してください。', 422, item.source);
      }
      const checked = {
        ...values,
        ...normalized(config.table, values, skip),
      };
      // BC may replace the offered candidates after accepting the browser's input.
      // Validate the final typed value, not only the list from the previous dialog.
      const states = rules.states(this.values);
      for (const item of config.fields) {
        const resolved = sourceField(this.document, config.table, item.source)!;
        if (resolved.reference || skip.includes(resolved.field.id)) continue;
        const list = states[item.source.replace('.', '_')]?.valueList;
        const value = checked[resolved.field.id];
        if (
          list?.length &&
          value != null &&
          !(resolved.field.nullable && value === '') &&
          !list.some((choice) => normalizeFieldValue(resolved.field, choice) === value)
        ) {
          const message = resolved.field.name + ': 定義されたバッチ候補から選択してください。';
          rules.setFieldError(this.values, item.source, message);
          throw new StorageError(message, 422, item.source);
        }
      }
      validateFieldChoices(this.db, this.document, config.table, checked, skip);
      validateReferences(this.db, this.document, config.table, { ...this.values, ...checked });
      validateUniqueKeys(this.db, this.document, config.table, checked, undefined, skip);
    }
  }
  /** Call after all row checks succeed. The callback receives a cloned row with protected
   * link fields set using the target DETAIL type; do not reapply browser-edit eligibility.
   * It must persist + audit + AU using R10's prepared-row adapter, inside the same boundary. */
  async update(
    rules: RuleExecution,
    rows: AppRecord[],
    updateDetail: (
      row: AppRecord,
      links: RecordValues,
      projectedRows: RecordValues[],
    ) => Promise<void>,
    invoke: BatchFollowUp,
  ) {
    const config = this.configuration;
    this.rules = rules;
    if (config) {
      assertMainWrite(this.db, this.document.id, config.table, 'XF110 batch');
      assertMainWrite(this.db, this.document.id, config.detail, 'XF110 detail');
      this.assertKeys(rows);
    }
    // Keep every BU-final row in the projected graph, including rows not yet
    // persisted. Group links enrich this graph before the group's first write.
    const projected = rows.map((row) => {
      const copy = { ...row, values: { ...row.values } };
      rules.transferScope(row.values, copy.values);
      const keys = this.keyTexts.get(row.values);
      if (keys) this.keyTexts.set(copy.values, keys);
      return copy;
    });
    // AU may mutate shared cells; those after-write calculations are not the
    // prepared values being persisted and must not rewrite the checked graph.
    const projectedRows = projected.map((row) => ({ ...row.values }));
    const graphByRow = new Map(projected.map((row, index) => [row, projectedRows[index]!]));
    if (!config) {
      for (const row of projected) await updateDetail(row, {}, projectedRows);
      return;
    }
    if (['T', 'true'].includes(config.table.attributes.NoUpdate ?? ''))
      throw new StorageError('バッチテーブルは更新禁止です。', 422);
    this.generated = [];
    for (const group of this.groups(projected)) {
      const scope = { ...this.values };
      config.keys.forEach((id, index) => {
        scope[config.table.id + '.' + id] = group.keys[index]!.value;
      });
      // The shared create adapter supplies AUTO_NUMBER/auto-detail values, validates keys,
      // inserts and publishes version/audit before any child can explicitly commit.
      const inserted = await applicationBatchInsert(
        this.db,
        rules,
        this.document,
        config.table,
        this.fn,
        scope,
      );
      if (!inserted) throw new Error('バッチレコードを作成できません。');
      // persistWrite supplies generated fields in scope. Capture component-internal
      // text before a DB round trip could canonicalize zeros, spaces or decimals.
      const key = Object.fromEntries(
        primaryKey(config.table).map((id) => [id, scope[config.table.id + '.' + id] ?? null]),
      );
      this.generated.push({ key, scope });
      // Generated/group-mapped values are the current shared BatchField state during AU.
      Object.assign(this.values, scope);
      rules.initialize(config.table, this.local(), this.values);
      const links = Object.fromEntries(
        config.links.map((link) => {
          const field = sourceField(this.document, config.detail, link.source)!.field;
          return [
            link.source,
            normalizeFieldValue(field, scope[config.table.id + '.' + link.key] ?? null),
          ];
        }),
      );
      for (const row of group.rows) {
        Object.assign(row.values, links);
        Object.assign(graphByRow.get(row)!, links);
      }
      for (const row of group.rows) await updateDetail(row, links, projectedRows);
    }
    // Native AC runs only after every detail AU, once per generated key.
    for (const generated of this.generated) {
      // BC and AC share the native batch-field objects, controls and variants.
      // XF110_SubList:1415–1424 resets keys only. Non-key AU/AC changes accumulate.
      for (const [id, value] of Object.entries(generated.key))
        this.values[config.table.id + '.' + id] = value;
      await rules.evaluateAsync(
        config.table,
        { ...this.fn, scripts: [] },
        this.local(),
        'AC',
        '',
        undefined,
        this.values,
      );
    }
    if (config.followUp && this.followUp) {
      for (const generated of this.generated) {
        // XFHashMap captures BatchField.getInternalValue: exact strings, not XF300
        // script-facing Long/Double values. The native loop ignores every returned map;
        // only an exception interrupts later calls and triggers its rollback contract.
        await invoke(config.followUp, { ...generated.key });
      }
    }
  }
}
