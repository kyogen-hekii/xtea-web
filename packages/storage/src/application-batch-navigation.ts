import { isDeepStrictEqual } from 'node:util';
import type { DatabaseSync } from 'node:sqlite';
import {
  batchButtons,
  fieldOptionDefinition,
  batchColumnEditable,
  nativeBinaryType,
  byteaCompanionSource,
  validByteaExtension,
  optionTokens,
  promptCall,
  recordPromptFunction,
  sourceField,
  type AppRecord,
  type BatchDialog,
  type ExecutionReply,
  type ModelDocument,
  type ModelFunction,
  type RecordValues,
} from '@xtea/model';
import { StorageError } from './errors';
import { BatchGrouping } from './application-batch-grouping';
import { compileQuery } from './application-query';
import { recordListCandidates } from './application-record-controls';
import { normalizeFieldValue } from './application-record-values';
import { validateFieldChoices } from './application-field-options';

export const batchRowKey = (key: RecordValues) =>
  JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));

/** Navigation state is owned by the common invocation, never supplied as business rows by a client. */
export class BatchNavigation {
  stage: BatchDialog['stage'] = 'main';
  selected: BatchDialog['selected'] = [];
  filters: RecordValues = {};
  sort?: BatchDialog['sort'];
  close?: { message: string };
  rows: AppRecord[] = [];
  editOffset = 0;
  readonly grouping: BatchGrouping;
  private drafts = new Map<string, AppRecord>();
  constructor(
    private db: DatabaseSync,
    readonly document: ModelDocument,
    readonly fn: ModelFunction,
    private offered: () => Map<string, AppRecord>,
    private currentRevision: (key: RecordValues) => string | undefined,
  ) {
    this.grouping = new BatchGrouping(db, document, fn);
  }

  editable(row: AppRecord) {
    const table = this.document.tables.find((table) => table.id === this.fn.table)!;
    return Object.fromEntries(
      this.fn.columns.map((column) => [
        column.source,
        batchColumnEditable(this.document, table, this.fn, column) &&
          row.fieldStates?.[column.source]?.editable !== false &&
          row.fieldStates?.[column.source]?.enabled !== false,
      ]),
    );
  }
  lists(row: AppRecord) {
    const table = this.document.tables.find((table) => table.id === this.fn.table)!;
    const editable = this.editable(row);
    const controls = Object.fromEntries(
      Object.keys(row.values).map((source) => [
        source,
        {
          editable:
            editable[source] ??
            batchColumnEditable(this.document, table, this.fn, {
              source,
              visible: true,
              caption: '',
              options: '',
            }),
          selectable: false,
          enabled: true,
          warning: '',
          error: '',
          color: 'black',
        },
      ]),
    );
    return Object.fromEntries(
      this.fn.columns
        .filter(
          (column) =>
            optionTokens(column.options).includes('PROMPT_LIST') &&
            sourceField(this.document, table, column.source)?.reference &&
            !fieldOptionDefinition(sourceField(this.document, table, column.source)!.field),
        )
        .map((column) => [
          column.source,
          recordListCandidates(
            this.db,
            this.document,
            table,
            { ...this.fn, fields: this.fn.columns },
            column.source,
            row.values,
            controls,
          ),
        ]),
    );
  }
  validate(input: ExecutionReply, dialog: BatchDialog) {
    this.grouping.validateInput(input, dialog.batch, this.stage);
    if (input.cancel) {
      if (
        input.action ||
        input.edits ||
        input.selections ||
        input.selectionDelta ||
        input.editOffset !== undefined ||
        Object.keys(input.values).length
      )
        throw new StorageError('終了操作に編集内容は送信できません。', 422);
      return;
    }
    const allowed =
      this.stage === 'main'
        ? ['batchQuery', 'batchSelect', 'batchButton', 'batchPrompt', 'batchSort']
        : [
            'batchButton',
            'batchEdit',
            'batchCheck',
            'batchCellPrompt',
            'batchList',
            'batchFieldPrompt',
            'batchFieldList',
          ];
    if (!allowed.includes(input.action ?? ''))
      throw new StorageError('この一括画面では実行できない操作です。', 422);
    if (
      input.action === 'batchSort' &&
      (!input.query?.sort ||
        !this.fn.columns.some(
          (column) =>
            column.source === input.query?.sort &&
            column.visible &&
            !optionTokens(column.options).includes('HIDDEN'),
        ))
    )
      throw new StorageError('並べ替える列がありません。', 422);
    if (input.action !== 'batchQuery' && input.action !== 'batchSort' && input.query)
      throw new StorageError('この操作に検索要求は送信できません。', 422);
    if (input.action === 'batchPrompt') {
      const field = this.fn.filters.find((field) => field.source === input.source);
      if (
        !field ||
        optionTokens(field.options).some((token) =>
          ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
        ) ||
        !promptCall(field.options)
      )
        throw new StorageError('この条件から候補を呼び出せません。', 422);
      try {
        recordPromptFunction(this.document, promptCall(field.options)!);
      } catch (error) {
        throw new StorageError((error as Error).message, 422);
      }
    }
    if (input.action === 'batchCellPrompt') {
      const row = this.rows.find(
        (row) => input.selection && batchRowKey(row.key) === batchRowKey(input.selection.key),
      );
      const column = this.fn.columns.find((column) => column.source === input.source);
      if (
        !row ||
        row.revision !== input.selection?.revision ||
        this.currentRevision(row.key) !== row.revision
      )
        throw new StorageError('編集対象を選び直してください。', 409);
      if (!column || !this.editable(row)[column.source] || !promptCall(column.options))
        throw new StorageError('この列からプロンプトを呼び出せません。', 422);
      try {
        recordPromptFunction(this.document, promptCall(column.options)!);
      } catch (error) {
        throw new StorageError((error as Error).message, 422);
      }
    }
    if (input.action === 'batchList') {
      const index = this.rows.findIndex(
        (row) => input.selection && batchRowKey(row.key) === batchRowKey(input.selection.key),
      );
      const row = this.rows[index];
      if (
        !row ||
        row.revision !== input.selection?.revision ||
        this.currentRevision(row.key) !== row.revision
      )
        throw new StorageError('編集対象を選び直してください。', 409);
      if (
        !input.source ||
        !this.editable(row)[input.source] ||
        input.choice === undefined ||
        !dialog.lists[index]?.[input.source]?.[input.choice]
      )
        throw new StorageError('表示された参照候補を選んでください。', 422);
    }
    if (
      (input.selection && !['batchCellPrompt', 'batchList'].includes(input.action ?? '')) ||
      input.checked
    )
      throw new StorageError('一括画面の行選択形式が不正です。', 422);
    if (input.action === 'batchQuery') {
      if (!input.query) throw new StorageError('検索条件がありません。', 422);
      const table = this.document.tables.find((table) => table.id === this.fn.table)!;
      compileQuery(this.db, this.document, table, this.fn, {
        ...input.query,
        parameters: JSON.stringify(dialog.parameters),
        initialFilters: dialog.metadata.filterDefaults,
      });
    }
    if (input.action === 'batchButton') {
      const button = batchButtons(this.document, this.fn, this.stage).find(
        (button) => button.id === input.source,
      );
      if (!button?.enabled)
        throw new StorageError(button?.reason ?? 'この画面のボタンがありません。', 422);
      if (button.action === 'NEXT' && !(input.selections ?? this.selected).length)
        throw new StorageError('編集する対象を選んでください。', 422);
    }
    if (this.stage === 'edit' && input.selections)
      throw new StorageError('編集画面で対象を変更できません。', 422);
    if (this.stage === 'main' && input.edits)
      throw new StorageError('対象一覧から編集値は送信できません。', 422);
    if (
      input.selectionDelta &&
      (this.stage !== 'main' || input.action !== 'batchSelect' || input.selections)
    )
      throw new StorageError('この操作では選択行の差分を送信できません。', 422);
    if (
      input.editOffset !== undefined &&
      (this.stage !== 'edit' ||
        input.action !== 'batchEdit' ||
        input.editOffset % 50 !== 0 ||
        (input.editOffset > 0 && input.editOffset >= this.rows.length))
    )
      throw new StorageError('編集ページがありません。', 422);
    const selections = input.selections ?? input.selectionDelta?.rows;
    if (selections) {
      const keys = new Set<string>();
      for (const selection of selections) {
        const key = batchRowKey(selection.key),
          row = this.offered().get(key);
        if (
          !row ||
          row.revision !== selection.revision ||
          this.currentRevision(row.key) !== row.revision
        )
          throw new StorageError('候補を再検索して行を選び直してください。', 409);
        if (keys.has(key)) throw new StorageError('同じ行を重複して選べません。', 422);
        keys.add(key);
      }
    }
    for (const [index, value] of Object.entries(input.values)) {
      const filter = this.fn.filters[Number(index)];
      if (
        this.stage !== 'main' ||
        !/^(0|[1-9]\d*)$/.test(index) ||
        !filter ||
        (value !== null && typeof value !== 'string')
      )
        throw new StorageError('検索条件への引数が不正です。', 422);
      if (
        optionTokens(filter.options).some((token) =>
          ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(token),
        ) &&
        value !== (dialog.metadata.filterDefaults?.[index] ?? '')
      )
        throw new StorageError('変更できない検索条件です: ' + filter.source, 422);
    }
    const keys = new Set<string>();
    const table = this.document.tables.find((table) => table.id === this.fn.table)!;
    for (const edit of input.edits ?? []) {
      const key = batchRowKey(edit.key),
        row = this.rows.find((row) => batchRowKey(row.key) === key);
      if (!row || row.revision !== edit.revision || this.currentRevision(row.key) !== row.revision)
        throw new StorageError('編集対象が変更されました。再検索してください。', 409);
      if (keys.has(key)) throw new StorageError('同じ編集行を重複して送れません。', 422);
      keys.add(key);
      const editable = this.editable(row);
      const binaryInputs = edit.binaryInputs ?? [];
      if (new Set(binaryInputs).size !== binaryInputs.length)
        throw new StorageError('同じバイナリ項目は重複して指定できません。', 422);
      for (const source of binaryInputs) {
        const field = sourceField(this.document, table, source)?.field;
        if (
          !field ||
          !nativeBinaryType(field.type) ||
          !editable[source] ||
          !Object.hasOwn(edit.values, source)
        )
          throw new StorageError('変更できないバイナリ列です: ' + source, 422, source);
      }
      const companions = new Map<string, string>();
      for (const column of this.fn.columns) {
        const field = sourceField(this.document, table, column.source)?.field;
        const companion =
          field?.type === 'BYTEA' && field.attributes.ByteaTypeField
            ? byteaCompanionSource(Object.keys(row.values), field.attributes.ByteaTypeField)
            : undefined;
        if (
          companion &&
          companion !== column.source &&
          editable[column.source] &&
          Object.hasOwn(edit.values, column.source) &&
          Object.hasOwn(edit.values, companion)
        )
          companions.set(companion, column.source);
      }
      for (const [source, value] of Object.entries(edit.values)) {
        const column = this.fn.columns.find((column) => column.source === source);
        if (!column || !editable[source]) {
          const binary = companions.get(source);
          if (
            binary &&
            typeof value === 'string' &&
            validByteaExtension(value) &&
            (edit.values[binary] !== null || value === '')
          )
            continue;
          if (!column || !isDeepStrictEqual(value, row.values[source]))
            throw new StorageError('変更できない列です: ' + source, 422, source);
        }
        if (!editable[source]) continue;
        const resolved = sourceField(this.document, table, source)!;
        const field = resolved.field;
        if (
          resolved.reference &&
          optionTokens(column.options).includes('PROMPT_LIST') &&
          !fieldOptionDefinition(field) &&
          value !== row.values[source]
        )
          throw new StorageError('参照候補から選択してください。', 422, source);
        // CHECK/UPDATE report every row/field through the shared lifecycle, rather than
        // rejecting the first malformed cell before the authoritative set is checked.
        if (
          input.action === 'batchCheck' ||
          (input.action === 'batchButton' &&
            dialog.buttons.find((button) => button.id === input.source)?.action === 'UPDATE')
        )
          continue;
        normalizeFieldValue(field, value);
        const dynamic = row.fieldStates?.[source]?.valueList;
        if (dynamic?.length && value !== null && !dynamic.includes(value))
          throw new StorageError('定義された候補から選択してください。', 422, source);
        validateFieldChoices(
          this.db,
          this.document,
          table,
          { [field.id]: value },
          table.fields.filter((item) => item.id !== field.id).map((item) => item.id),
        );
      }
    }
  }
  accept(input: ExecutionReply) {
    this.grouping.accept(input);
    if (input.selections) this.selected = structuredClone(input.selections);
    if (input.selectionDelta) {
      const selected = new Map(this.selected.map((row) => [batchRowKey(row.key), row]));
      for (const row of input.selectionDelta.rows) {
        if (input.selectionDelta.select) selected.set(batchRowKey(row.key), structuredClone(row));
        else selected.delete(batchRowKey(row.key));
      }
      this.selected = [...selected.values()];
    }
    if (input.editOffset !== undefined) this.editOffset = input.editOffset;
    if (this.stage === 'main')
      this.filters = { ...this.filters, ...(input.values as RecordValues) };
    for (const edit of input.edits ?? []) {
      const row = this.rows.find((row) => batchRowKey(row.key) === batchRowKey(edit.key))!;
      Object.assign(row.values, edit.values);
      this.remember(row, edit.values);
    }
  }
  private remember(row: AppRecord, values: RecordValues) {
    const previous = this.drafts.get(batchRowKey(row.key));
    this.drafts.set(batchRowKey(row.key), {
      ...structuredClone(row),
      values: {
        ...(previous?.revision === row.revision ? previous.values : {}),
        ...structuredClone(values),
      },
    });
  }
  enter(rows: AppRecord[], restoredInput?: (row: AppRecord, sources: string[]) => void) {
    this.rows = rows.map((row) => {
      const draft = this.drafts.get(batchRowKey(row.key));
      if (draft?.revision === row.revision) {
        const editable = this.editable(row);
        const restored: string[] = [];
        for (const [source, value] of Object.entries(draft.values))
          if (editable[source]) {
            row.values[source] = value;
            restored.push(source);
          }
        restoredInput?.(row, restored);
      }
      return row;
    });
    this.stage = 'edit';
    this.editOffset = 0;
  }
  applyList(row: AppRecord, source: string, candidate: { label: string; key: RecordValues }) {
    const choices = this.lists(row)[source] ?? [];
    if (!choices.some((choice) => isDeepStrictEqual(choice, candidate)))
      throw new StorageError('参照候補が変更されました。再選択してください。', 409);
    const table = this.document.tables.find((table) => table.id === this.fn.table)!;
    for (const [name, value] of Object.entries(candidate.key)) {
      const resolved = sourceField(this.document, table, name);
      if (
        !resolved ||
        (!resolved.reference &&
          !batchColumnEditable(this.document, table, this.fn, {
            source: name,
            options: '',
            caption: '',
            visible: true,
          }) &&
          value !== row.values[name])
      )
        throw new StorageError('参照選択で変更できないキーです: ' + name, 422);
    }
    Object.assign(row.values, candidate.key, { [source]: candidate.label });
    this.remember(row, { ...candidate.key, [source]: candidate.label });
  }
  applyPrompt(row: AppRecord, mapped: RecordValues, dialog: BatchDialog) {
    const values = mapped;
    const reply: ExecutionReply = {
      stepId: '',
      cancel: false,
      action: 'batchEdit',
      values: {},
      edits: [{ key: row.key, revision: row.revision, values }],
    };
    this.validate(reply, dialog);
    this.accept(reply);
  }
  offers() {
    return this.selected.map((selection) => {
      const row = this.offered().get(batchRowKey(selection.key));
      if (
        !row ||
        row.revision !== selection.revision ||
        this.currentRevision(row.key) !== row.revision
      )
        throw new StorageError('候補を再検索して行を選び直してください。', 409);
      return row;
    });
  }
}
