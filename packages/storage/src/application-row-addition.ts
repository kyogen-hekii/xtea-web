import { randomUUID } from 'node:crypto';
import { runtimeTableFields } from './application-reference-table';
import {
  callToAdd,
  externalAdditionRows,
  rowAdditionProblems,
  sourceField,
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
import { StorageError } from './errors';
import type { ScriptExecution } from './application-execution';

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
  private call?: { action: string; execution: ScriptExecution; consumed: boolean };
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
  ownsExecution(execution: ScriptExecution) {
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
    const list = this.definition('list').addRowList;
    if (!list) throw new StorageError('行追加候補が定義されていません。', 422);
    validateAggregateAdditionDraft(this.frame, input.draft);
    const page = await this.preview(() =>
      aggregateAdditionSourceAsync(this.frame, list, input.draft, input.query),
    );
    this.query = structuredClone(input.query);
    this.value = {
      draft: structuredClone(input.draft),
      offerId: randomUUID(),
      candidates: page.records,
      page,
    };
    return this.state();
  }
  async select(input: Extract<AggregateAdditionInput, { action: 'select' }>) {
    this.idle();
    if (input.offerId !== this.value.offerId || !this.value.draft)
      throw new StorageError('行追加候補を読み直してください。', 409);
    const list = this.definition('list').addRowList!;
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
  prepareCall(button: number, draft: AggregateAdditionDraft) {
    this.idle();
    if (this.call && !this.call.consumed)
      throw new StorageError('前の行追加の返信を確認してください。', 409);
    const fn = this.definition();
    const action = fn.buttons[button]?.action;
    if (!action?.startsWith('CALL_TO_ADD'))
      throw new StorageError('行追加の呼出ボタンがありません。', 422);
    validateAggregateAdditionDraft(this.frame, draft);
    const parsed = callToAdd(action);
    const { document } = runtimeApplication(this.frame.db);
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
  attach(action: string, execution: ScriptExecution) {
    this.call = { action, execution, consumed: false };
  }
  async finish(executionId: string) {
    this.idle(true);
    if (!this.call || this.call.consumed || this.call.execution.state.id !== executionId)
      throw new StorageError('この行追加返信は終了しています。', 409);
    const state = this.call.execution.state;
    try {
      const rows =
        state.status === 'completed' && state.result
          ? externalAdditionRows(this.call.action, state.result, this.frame.functionId)
          : [];
      return rows.length ? await this.stage(rows) : this.stateWithoutChild();
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError((error as Error).message, 422);
    } finally {
      this.call.consumed = true;
    }
  }
  private stateWithoutChild() {
    return structuredClone(this.value);
  }
  async complete(action: string, returned: ScriptParameters) {
    try {
      const rows = externalAdditionRows(action, returned, this.frame.functionId);
      return rows.length ? await this.stage(rows) : this.stateWithoutChild();
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError((error as Error).message, 422);
    }
  }
  private async stage(rows: RecordValues[]) {
    const added = await this.preview(() =>
      stageAggregateAdditionAsync(this.frame, this.value.draft!, rows),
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
