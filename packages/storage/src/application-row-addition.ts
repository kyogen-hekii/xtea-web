import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { runtimeTableFields } from './application-reference-table';
import {
  callToAdd,
  aggregateButtons,
  additionListControls,
  buttonDefinitions,
  PromptValidationError,
  externalAdditionRows,
  rowAdditionProblems,
  sourceField,
  promptCall,
  recordPromptFunction,
  promptParameters,
  promptResult,
  applyFormPrompt,
  primaryKey,
  detailKeyMapping,
  optionTokens,
  filterInitialValue,
  recordFieldVisible,
  type AggregateAdditionDraft,
  type AggregateAdditionState,
  type AggregateAdditionInput,
  type AggregateAddedRow,
  type ScriptParameters,
  type RecordValues,
  type ModelFunction,
} from '@xtea/model';
import {
  AggregateFrame,
  aggregateAdditionSourceAsync,
  stageAggregateAdditionAsync,
  validateAggregateAdditionDraft,
} from './application-runtime';
import { runtimeApplication, runtimeSession } from './application-session';
import { FieldValidationError, isTerminalHostError, StorageError } from './errors';
import type { ScriptExecution } from './application-execution';
import type { WorkspaceExecution } from './application-workspace-execution';
type AdditionChild = ScriptExecution | WorkspaceExecution;

const identity = (key: RecordValues) =>
  JSON.stringify(Object.entries(key).sort(([a], [b]) => a.localeCompare(b)));
/** No application-specific dispatch: one retained addition owner per AggregateFrame. */
export class AggregateRowAddition {
  private value: AggregateAdditionState = {};
  private query: Extract<AggregateAdditionInput, { action: 'list' }>['query'] = {
    search: '',
    offset: 0,
    direction: 'asc',
  };
  private call?: { action: string; execution: AdditionChild; consumed: boolean };
  private promptCompletion?: (returned: ScriptParameters) => Promise<AggregateAdditionState>;
  private reflectPromptOffers = false;
  private reflectedOffers() {
    return this.reflectPromptOffers
      ? {
          headerOffer: this.frame.offer.header,
          detailOffers: this.frame.offer.rows,
          previews: Object.fromEntries(
            [...this.frame.rowPreviews].map(([id, row]) => [id, row.offer]),
          ),
        }
      : {};
  }
  constructor(readonly frame: AggregateFrame) {}
  state(): AggregateAdditionState {
    const added = this.value.draft?.rows
      .filter((row) => row.operation === 'create' && row.rowId)
      .flatMap((row) => {
        const previous = this.frame.rowPreviews.get(row.rowId!);
        return previous
          ? [
              {
                rowId: row.rowId!,
                version: previous.version,
                values: row.values,
                offer: previous.offer,
              },
            ]
          : [];
      });
    return structuredClone({
      ...this.value,
      ...this.reflectedOffers(),
      ...(added?.length ? { added } : {}),
      ...(this.value.draft ? { headerOffer: this.frame.offer.header } : {}),
      ...(this.call && !this.call.consumed ? { child: this.call.execution.state } : {}),
    });
  }
  busy() {
    return !!this.call && ['running', 'waiting'].includes(this.call.execution.state.status);
  }
  pendingReply() {
    return !!this.call && !this.call.consumed;
  }
  /** Host-only proof that the actual aggregate frame owns this detached child. */
  ownsExecution(execution: AdditionChild) {
    return !!this.call && !this.call.consumed && this.call.execution === execution;
  }
  /** Restore hint only; a terminal child never grants a live frame capability. */
  terminalExecution() {
    const execution = this.call?.execution;
    return execution && ['completed', 'cancelled', 'failed'].includes(execution.state.status)
      ? execution
      : undefined;
  }
  observePreview(rowId: string, offer: AggregateAddedRow['offer']) {
    const draft = this.value.draft;
    const row = draft?.rows.find((item) => item.operation === 'create' && item.rowId === rowId);
    if (!draft || !row) return;
    const { document } = runtimeApplication(this.frame.db);
    const fn = document.functions.find((item) => item.id === this.frame.functionId)!;
    const table = document.tables.find((item) => item.id === fn.details[0]!.table)!;
    row.values = Object.fromEntries(
      runtimeTableFields(this.frame.db, document, table)
        .filter((field) => !field.virtual)
        .map((field) => [field.id, offer.values[table.id + '.' + field.id] ?? null]),
    );
    this.syncHeader();
  }
  private syncHeader() {
    if (!this.value.draft) return;
    const { document } = runtimeApplication(this.frame.db);
    const fn = document.functions.find((item) => item.id === this.frame.functionId)!;
    const table = document.tables.find((item) => item.id === fn.table)!;
    this.value.draft.header = Object.fromEntries(
      runtimeTableFields(this.frame.db, document, table)
        .filter((field) => !field.virtual)
        .map((field) => [
          field.id,
          this.frame.offer.header.values[table.id + '.' + field.id] ?? null,
        ]),
    );
  }
  private preview<T>(operation: () => Promise<T>): Promise<T> {
    return this.frame.previewAsync(operation);
  }
  private definition(scope: 'list' | 'call' = 'call'): ModelFunction {
    const { document } = runtimeApplication(this.frame.db);
    const fn = document.functions.find((item) => item.id === this.frame.functionId)!;
    const errors = rowAdditionProblems(document, fn, scope);
    if (errors.length) throw new StorageError(errors.join('\n'), 422);
    return fn;
  }
  private idle(allowTerminalReply = false) {
    if (this.busy() || (!allowTerminalReply && this.pendingReply()))
      throw new StorageError('行追加の子処理が入力待ち、または返信が未受取です。', 409);
  }
  async list(input: Extract<AggregateAdditionInput, { action: 'list' }>) {
    this.idle();
    const fn = this.definition('list');
    const list = fn.addRowList;
    if (!list) throw new StorageError('行追加候補が定義されていません。', 422);
    if (!this.value.offerId) {
      const { document } = runtimeApplication(this.frame.db);
      if (
        input.button !== undefined ||
        buttonDefinitions(document, fn).some(({ action }) => action === 'ADD_SELECTED')
      ) {
        const buttons = aggregateButtons(document, fn, this.frame.rules.parameterMap());
        if (
          !buttons.some(
            ({ id, action, enabled }) =>
              action === 'ADD_SELECTED' &&
              enabled &&
              (input.button === undefined || id === String(input.button)),
          )
        )
          throw new StorageError('ADD_SELECTED ボタンは無効です。', 422);
      }
    }
    if (input.offerId !== undefined) {
      if (input.offerId !== this.value.offerId || !this.value.page)
        throw new StorageError('行追加候補を読み直してください。', 409);
      this.assertCandidateDraft(input.draft);
    }
    const query =
      input.offerId === undefined ? input.query : { ...this.query, offset: input.query.offset };
    validateAggregateAdditionDraft(this.frame, input.draft);
    const page = await this.preview(() =>
      aggregateAdditionSourceAsync(this.frame, list, input.draft, query),
    );
    this.query = structuredClone(query);
    this.value = {
      draft: structuredClone(input.draft),
      offerId: randomUUID(),
      candidates: page.records,
      page,
      candidateSearch: query.search,
      filterDraft:
        input.offerId === undefined
          ? ({ ...page.filterDefaults, ...JSON.parse(query.filters ?? '{}') } as RecordValues)
          : this.value.filterDraft,
    };
    return this.state();
  }
  async select(input: Extract<AggregateAdditionInput, { action: 'select' }>) {
    this.idle();
    if (input.offerId !== this.value.offerId || !this.value.draft)
      throw new StorageError('行追加候補を読み直してください。', 409);
    const list = this.definition('list').addRowList!;
    if (
      !additionListControls(list.buttons).buttons.some(
        ({ id, action, enabled }) =>
          action === 'ADD_SELECTED' &&
          enabled &&
          (input.button === undefined || input.button === id),
      )
    )
      throw new StorageError('候補の ADD_SELECTED ボタンは無効です。', 422);
    const current = (
      await this.preview(() =>
        aggregateAdditionSourceAsync(this.frame, list, this.value.draft!, this.query),
      )
    ).records;
    const seen = new Set<string>();
    const rows = input.selections.map((selection) => {
      const key = identity(selection.key);
      const offered = this.value.candidates?.find((row) => identity(row.key) === key);
      const fresh = current.find((row) => identity(row.key) === key);
      if (
        !offered ||
        !fresh ||
        fresh.revision !== offered.revision ||
        selection.revision !== offered.revision
      )
        throw new StorageError('候補が変更されました。再検索してください。', 409);
      if (seen.has(key)) throw new StorageError('同じ候補を重複して追加できません。', 422);
      seen.add(key);
      return Object.fromEntries(
        list.mapping.map(({ from, to }) => {
          const { document } = runtimeApplication(this.frame.db);
          const table = document.tables.find((item) => item.id === list.table)!;
          const resolved = sourceField(document, table, from)!;
          const qualified =
            (resolved.reference
              ? resolved.reference.alias || resolved.reference.target
              : resolved.table.id) +
            '.' +
            resolved.field.id;
          if (!Object.hasOwn(fresh.values, qualified))
            throw new StorageError('行追加の候補項目がありません: ' + from, 422);
          if (fresh.values[qualified] !== offered.values[qualified])
            throw new StorageError('候補の参照値が変更されました。再検索してください。', 409);
          return [to, offered.values[qualified]!];
        }),
      );
    });
    return this.stage(rows);
  }
  cancel(offerId: string) {
    this.idle();
    if (offerId !== this.value.offerId)
      throw new StorageError('この行追加候補は終了しています。', 409);
    this.value = { draft: this.value.draft };
    return this.state();
  }
  private assertCandidateDraft(draft: AggregateAdditionDraft) {
    if (!isDeepStrictEqual(this.value.draft, draft))
      throw new StorageError('候補を閉じてから見出し・明細の入力を変更してください。', 409);
  }
  /** Resolve only a prompt actually rendered by this aggregate or its current
   * candidate offer. Neither a target function nor a delegation comes from HTTP. */
  async preparePrompt(input: Extract<AggregateAdditionInput, { action: 'prompt' }>) {
    this.idle();
    validateAggregateAdditionDraft(this.frame, input.draft);
    const { document } = runtimeApplication(this.frame.db);
    const fn = document.functions.find((item) => item.id === this.frame.functionId)!;
    const lockedFilter = (options: string) =>
      optionTokens(options).some((option) =>
        ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(option),
      );
    if (input.filter) {
      const list = this.definition('list').addRowList;
      if (!list || input.row !== undefined || input.filter.offerId !== this.value.offerId)
        throw new StorageError('表示された検索条件を読み直してください。', 409);
      this.assertCandidateDraft(input.draft);
      const fields = list.filters.filter((field) => field.source === input.source);
      const field = fields[0];
      if (
        fields.length !== 1 ||
        !field ||
        !recordFieldVisible(field) ||
        lockedFilter(field.options)
      )
        throw new StorageError('この検索条件から候補を呼び出せません。', 422);
      const previous = JSON.parse(this.query.filters ?? '{}') as RecordValues;
      const values: RecordValues = {
        ...Object.fromEntries(
          list.filters.map((field, index) => [index, filterInitialValue(field.options)]),
        ),
        ...this.value.page?.filterDefaults,
        ...previous,
        ...this.value.filterDraft,
      };
      for (const [index, value] of Object.entries(input.filter.values)) {
        if (!/^(0|[1-9]\d*)$/.test(index) || !list.filters[Number(index)])
          throw new StorageError('検索条件への引数が不正です。', 422);
        if (lockedFilter(list.filters[Number(index)]!.options) && value !== values[index])
          throw new StorageError('変更できない検索条件です。', 422);
        values[index] = value;
      }
      const call = promptCall(field.options);
      if (!call) throw new StorageError('候補呼出が定義されていません。', 422);
      const target = recordPromptFunction(document, call);
      const parameters = {
        ...promptParameters(call, (source) => {
          const indexes = list.filters.flatMap((field, index) =>
            field.source === source ? [index] : [],
          );
          if (indexes.length > 1) throw new StorageError('検索条件の送信元が重複しています。', 422);
          return indexes.length ? values[String(indexes[0])] : undefined;
        }),
        RETURN_TO: fn.id,
      };
      this.value = { ...this.value, draft: structuredClone(input.draft), filterDraft: values };
      this.promptCompletion = async (returned) => {
        // Candidate filters belong to XF310. Match its field prompt contract:
        // a cancelled/unsuccessful child must not apply GET, even if it returned values.
        const mapped = promptResult(call, returned, document, target, '00');
        const filters = { ...values };
        list.filters.forEach((field, index) => {
          if (!lockedFilter(field.options) && Object.hasOwn(mapped, field.source))
            filters[String(index)] = mapped[field.source]!;
        });
        this.value.filterDraft = filters;
        return this.stateWithoutChild();
      };
      return {
        functionId: target.id,
        parameters,
        action: 'prompt',
        session: runtimeSession(this.frame.db),
      };
    }
    if (this.value.offerId) throw new StorageError('行追加候補を終了してください。', 409);
    const header = document.tables.find((table) => table.id === fn.table)!;
    const detail = fn.details[0]!;
    const table =
      input.row === undefined
        ? header
        : document.tables.find((table) => table.id === detail.table)!;
    const fields = (input.row === undefined ? fn.fields : detail.columns).filter(
      (field) => field.source === input.source,
    );
    const field = fields[0];
    if (fields.length !== 1 || !field || !recordFieldVisible(field) || lockedFilter(field.options))
      throw new StorageError('この項目から候補を呼び出せません。', 422);
    const draft = structuredClone(input.draft);
    const row = input.row === undefined ? undefined : draft.rows[input.row];
    if (input.row !== undefined && (!row || row.operation === 'delete'))
      throw new StorageError('表示されたプロンプト行を読み直してください。', 409);
    const original = row
      ? row.operation === 'create'
        ? this.frame.rowPreviews.get(row.rowId!)?.offer
        : this.frame.offer.rows.find((item) => identity(item.key) === identity(row.key!))
      : this.frame.offer.header;
    const scope = row
      ? row.operation === 'create'
        ? this.frame.rowPreviews.get(row.rowId!)?.scope
        : this.frame.snapshot.rows.find((item) => identity(item.key) === identity(row.key!))?.values
      : this.frame.snapshot.header.values;
    if (!original || !scope)
      throw new StorageError('表示されたプロンプト対象を読み直してください。', 409);
    const state = original.fieldStates?.[field.source];
    if (state?.enabled === false || state?.editable === false)
      throw new StorageError('このプロンプト項目は無効です。', 422);
    const local = (table: typeof header, values: RecordValues) =>
      Object.fromEntries(
        runtimeTableFields(this.frame.db, document, table)
          .filter((field) => !field.virtual)
          .map((field) => [field.id, values[table.id + '.' + field.id] ?? null]),
      );
    const headerValues = { ...local(header, this.frame.offer.header.values), ...draft.header };
    const values = { ...local(table, original.values), ...(row?.values ?? draft.header) };
    const call = promptCall(field.options);
    if (!call) throw new StorageError('候補呼出が定義されていません。', 422);
    const target = recordPromptFunction(document, call);
    const parameters = {
      ...promptParameters(call, (source) => {
        const headerField = row ? sourceField(document, header, source) : undefined;
        if (headerField && Object.hasOwn(this.frame.offer.header.values, source))
          return headerField.reference
            ? this.frame.offer.header.values[source]
            : headerValues[headerField.field.id];
        const resolved = sourceField(document, table, source);
        return resolved
          ? resolved.reference
            ? original.values[source]
            : values[resolved.field.id]
          : undefined;
      }),
      RETURN_TO: fn.id,
    };
    await this.preview(async () => {
      if (row) this.frame.rules.applyInput(header, headerValues, this.frame.snapshot.header.values);
      this.frame.rules.applyInput(table, values, scope);
      this.frame.refreshOffer();
    });
    this.value = { draft };
    this.promptCompletion = async (returned) => {
      try {
        const mapped = promptResult(call, returned, document, target, '00');
        const linked = detailKeyMapping(
          header,
          document.tables.find((table) => table.id === detail.table)!,
          detail,
        );
        const locked = row
          ? row.operation === 'create'
            ? linked.map((pair) => pair.detail)
            : [...primaryKey(table), ...linked.map((pair) => pair.detail)]
          : [...primaryKey(header), ...linked.map((pair) => pair.header)];
        const changed = applyFormPrompt(document, table, values, mapped, locked);
        const next = Object.fromEntries(
          Object.entries(changed).filter(([id]) => table.fields.some((field) => field.id === id)),
        );
        await this.preview(async () => {
          for (const [source, value] of Object.entries(changed))
            if (sourceField(document, table, source)?.reference) scope[source] = value;
          this.frame.rules.applyInput(table, next, scope);
          this.frame.refreshOffer();
        });
        if (row) row.values = next;
        else draft.header = next;
        this.reflectPromptOffers = true;
        return this.stateWithoutChild();
      } catch (error) {
        if (
          isTerminalHostError(error) ||
          !(error instanceof PromptValidationError || error instanceof FieldValidationError)
        )
          throw error;
        this.frame.rules.clearErrors(
          scope,
          row ? header.fields.map((field) => header.id + '.' + field.id) : [],
        );
        this.frame.rules.setFieldError(
          scope,
          field.source,
          error instanceof Error ? error.message : String(error),
        );
        this.frame.refreshOffer();
        this.reflectPromptOffers = true;
        return this.stateWithoutChild();
      }
    };
    return {
      functionId: target.id,
      parameters,
      action: 'prompt',
      session: runtimeSession(this.frame.db),
    };
  }
  async completePrompt(returned: ScriptParameters) {
    if (!this.promptCompletion) throw new StorageError('このプロンプト返信は終了しています。', 409);
    const complete = this.promptCompletion;
    this.promptCompletion = undefined;
    const route = returned.RETURN_TO == null ? '' : String(returned.RETURN_TO);
    if (route && route !== this.frame.functionId) {
      this.value.returnTo = route;
      return this.stateWithoutChild();
    }
    return complete(returned);
  }
  prepareCall(button: number, draft: AggregateAdditionDraft) {
    this.idle();
    if (this.value.offerId) throw new StorageError('行追加候補を終了してください。', 409);
    this.promptCompletion = undefined;
    if (this.call && !this.call.consumed)
      throw new StorageError('前の行追加の返信を確認してください。', 409);
    const fn = this.definition();
    const { document } = runtimeApplication(this.frame.db);
    const control = aggregateButtons(document, fn, this.frame.rules.parameterMap()).find(
      ({ id }) => id === String(button),
    );
    if (!control?.enabled || !control.action.startsWith('CALL_TO_ADD'))
      throw new StorageError('表示された有効な行追加ボタンを選んでください。', 422);
    const action = control.action;
    validateAggregateAdditionDraft(this.frame, draft);
    const parsed = callToAdd(action);
    const header = document.tables.find((t) => t.id === fn.table)!;
    const parameters: ScriptParameters = { RETURN_TO: fn.id };
    for (const pair of parsed.put) {
      const resolved = sourceField(document, header, pair.from)!;
      const value = resolved.reference
        ? this.frame.offer.header.values[pair.from]
        : Object.hasOwn(draft.header, resolved.field.id)
          ? draft.header[resolved.field.id]
          : this.frame.offer.header.values[header.id + '.' + resolved.field.id];
      if (value == null) throw new StorageError('行追加の送信項目が空です: ' + pair.from, 422);
      parameters[pair.to] = value;
    }
    parameters.RETURN_TO = fn.id; // Native overwrites PUT_TO(RETURN_TO) after mapping.
    this.value = { draft: structuredClone(draft) };
    return { ...parsed, parameters, action, session: runtimeSession(this.frame.db) };
  }
  attach(action: string, execution: AdditionChild) {
    this.call = { action, execution, consumed: false };
  }
  /** Host cleanup only: cancel() cannot settle an execution that never started. */
  detachUnstarted(execution: AdditionChild) {
    if (this.call?.execution === execution) this.call = undefined;
  }
  async finish(executionId: string, routeWorkspaceExit = false) {
    this.idle(true);
    if (!this.call || this.call.consumed || this.call.execution.state.id !== executionId)
      throw new StorageError('この行追加返信は終了しています。', 409);
    const state = this.call.execution.state;
    try {
      const target = state.status === 'completed' ? state.result?.RETURN_TO : undefined;
      if (
        routeWorkspaceExit &&
        typeof target === 'string' &&
        target &&
        target !== this.frame.functionId
      ) {
        this.value.returnTo = target;
        return this.stateWithoutChild();
      }
      if (this.call.action === 'prompt')
        return state.status === 'completed' && state.result
          ? await this.completePrompt(state.result)
          : this.stateWithoutChild();
      const rows =
        state.status === 'completed' && state.result
          ? externalAdditionRows(
              this.call.action,
              routeWorkspaceExit && target === ''
                ? { ...state.result, RETURN_TO: null }
                : state.result,
              this.frame.functionId,
            )
          : [];
      return rows.length ? await this.stage(rows) : this.stateWithoutChild();
    } catch (error) {
      if (isTerminalHostError(error) || error instanceof StorageError) throw error;
      throw new StorageError((error as Error).message, 422);
    } finally {
      this.call.consumed = true;
    }
  }
  private stateWithoutChild() {
    return structuredClone({ ...this.value, ...this.reflectedOffers() });
  }
  async complete(action: string, returned: ScriptParameters) {
    try {
      const rows = externalAdditionRows(action, returned, this.frame.functionId);
      return rows.length ? await this.stage(rows) : this.stateWithoutChild();
    } catch (error) {
      // Restoring provisional numbering happens after BC leaves the VM. Keep
      // the original marker so the caller cannot catch and checkpoint it.
      if (isTerminalHostError(error) || error instanceof StorageError) throw error;
      throw new StorageError((error as Error).message, 422);
    }
  }
  private async stage(rows: RecordValues[]) {
    // Candidate and CALL_TO_ADD mappings admit rows through the same BC
    // handler as a manual row. Only retained owners have a later SAVE turn.
    const added = await this.frame.previewAsync(
      () => stageAggregateAdditionAsync(this.frame, this.value.draft!, rows),
      this.frame.rules.interactive,
    );
    this.value = {
      added,
      draft: {
        ...this.value.draft!,
        rows: [
          ...this.value.draft!.rows,
          ...added.map((row) => ({
            operation: 'create' as const,
            rowId: row.rowId,
            values: row.values,
          })),
        ],
      },
    };
    this.syncHeader();
    return { ...this.stateWithoutChild(), headerOffer: structuredClone(this.frame.offer.header) };
  }
  private closing?: Promise<void>;
  close(): Promise<void> | undefined {
    if (this.closing) return this.closing;
    if (this.busy()) {
      this.closing = this.call!.execution.cancel()
        .then(() => {
          const failure = this.call!.execution.disposalFailure;
          if (failure) throw failure;
        })
        .finally(() => this.frame.close());
      return this.closing;
    }
    this.frame.close();
  }
}
const owners = new WeakMap<AggregateFrame, AggregateRowAddition>();
export function aggregateRowAddition(frame: AggregateFrame) {
  let owner = owners.get(frame);
  if (!owner) {
    owner = new AggregateRowAddition(frame);
    owners.set(frame, owner);
  }
  return owner;
}
