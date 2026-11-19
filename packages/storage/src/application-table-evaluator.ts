import { randomUUID } from 'node:crypto';
import {
  assembleScript,
  retainedOwnerProgram,
  scriptFunctionsText,
} from './application-script-source';
import type { DatabaseSync } from 'node:sqlite';
import {
  autoNumberId,
  unpadChar,
  primaryKey,
  referenceDependencyFields,
  type ModelDocument,
  type ModelTable,
  type ModelField,
  type RecordValues,
} from '@xtea/model';
import { assertMainWrite, quoteIdentifier as quote } from './application-store';
import {
  referenceTable,
  runtimeReadProjection,
  runtimeTableFields,
  runtimeDeniedFieldBindings,
  assertRuntimeReadFields,
  ProtectedFieldReadError,
} from './application-reference-table';
import { comparableSqlValue, nativeFieldWriteValue } from './application-physical-values';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import {
  boundValue,
  normalizeFieldValue,
  normalizeNativeFieldValue,
  guardDelete,
  preflightDeleteGraph,
  keyCondition,
  normalizedNativeFields as normalized,
  validateNativeReferences as validateReferences,
  validateNativeUniqueKeys as validateUniqueKeys,
  wire,
} from './application-record-values';
import { runtimeSession, restoreRuntimeSession, type RuntimeSession } from './application-session';
import { StorageError, terminalHostError, webLimitRefusal } from './errors';
import { fieldChoices, validateFieldChoices } from './application-field-options';
import { beginNumberingPreview, recoverNumbering } from './numbering-journal';
import { automaticNumbers } from './application-numbering';
import { compileFixedWhere, FIXED_WHERE_ALIAS } from './application-fixed-where';
import { evaluatorDiagnostic } from './application-evaluator-diagnostic';
import { evaluatorDetailRowNoID } from './application-evaluator-definition';
import { onTransactionRollback } from './sqlite';

// XFTableEvaluator.java:1616–1625 checks CHAR length only. VARCHAR length
// belongs to the SQL operation (-1), not a field error (0), even in CHECK.
function evaluatorField(field: ModelField, value: string | null) {
  return field.type === 'VARCHAR' && value !== null
    ? { ...field, size: Math.max(field.size, value.length) }
    : field;
}
function evaluatorLookupTable(table: ModelTable, values: RecordValues): ModelTable {
  return {
    ...table,
    fields: table.fields.map((field) => evaluatorField(field, values[field.id] ?? null)),
  };
}
function evaluatorNormalized(table: ModelTable, values: RecordValues, skip: string[] = []) {
  return normalized(evaluatorLookupTable(table, values), values, skip);
}

type Entry = {
  table: ModelTable;
  rows: RecordValues[] | null;
  index: number;
  current: RecordValues | null;
  versions: string[];
  currentVersion: string;
  deniedFields: Record<string, string>;
  referenceDraft: RecordValues | null;
};
type Operation = {
  id: number;
  savepoint: string;
  checkOnly: boolean;
  kind?: WriteKind;
  session: RuntimeSession;
  changed: boolean;
  inserted: boolean;
  publish: () => void;
  rollbacks: (() => void)[];
  endNumberingPreview?: () => void;
};

// Evaluator writes may suspend into another function/VM on the same connection.
// The atomic owner is connection-scoped, not the guest registry or frame stack.
const atomicOperations = new WeakMap<DatabaseSync, Operation[]>();
export type EvaluatorRequest = { id?: number; action: string; args: unknown[] };
type WriteKind = 'insert' | 'update' | 'delete';
const writeEvents = { insert: 'C', update: 'U', delete: 'D' } as const;

/** XFUtility.isNullValue compares basic-type component sentinels, not SQL NULL
 * alone. This predicate uses Node's saved metadata and the latest draft data. */
function referenceKeyNull(field: ModelField, value: string | null) {
  const type = field.type;
  // The component reports its carrier kind, independently from stored Base64.
  if (type === 'BYTEA') return value !== 'bytes';
  if (['CLOB', 'BINARY', 'VARBINARY', 'BLOB'].includes(type)) return false;
  if (
    [
      'INTEGER',
      'SMALLINT',
      'BIGINT',
      'DECIMAL',
      'NUMERIC',
      'REAL',
      'FLOAT',
      'DOUBLE',
      'DOUBLE PRECISION',
    ].includes(type)
  )
    return value === null || value === '' || value === '0' || value === '0.0';
  return value === null || value === '';
}

export type EvaluatorProgramRequest =
  | { id: number; text: string }
  | { id: number; event: string; phase: string; index: number };

/** One registry per guest VM. Row snapshots and transactions stay on the host. */
export class TableEvaluators {
  private entries: Entry[] = [];
  private operations: Operation[] = [];
  private programs = new Map<string, ReturnType<typeof retainedOwnerProgram>>();
  private shared: string;

  /** Private adapter bridge: select from the saved definition, not a guest copy.
   * Compile one selected rule at a time so a later refusal cannot preempt an
   * earlier rule's in-memory effects. Unselected bodies are never compiled. */
  program(input: EvaluatorProgramRequest) {
    this.assertActive();
    const entry = this.entries[input.id];
    if (!entry) throw new Error('TableEvaluatorが見つかりません。');
    const body =
      'text' in input
        ? input.text
        : entry.table.scripts.filter(
            (script) =>
              script.text !== '' &&
              script.attributes.Hold !== 'T' &&
              (!input.phase || script.phase === input.phase) &&
              script.event.split(/[,;]/).some((event) => event.trim() === input.event),
          )[input.index]?.text;
    const text = body === undefined ? undefined : assembleScript(body, this.shared);
    if (text === undefined) return null;
    const cached = this.programs.get(text);
    if (cached) return cached;
    const program = retainedOwnerProgram(text, 'TableEvaluator.evalScript', { guardTypeof: true });
    if (this.programs.size < 128) this.programs.set(text, program);
    return program;
  }
  private ended = new Set<string>();
  private fatal: string | null = null;
  get failure() {
    return this.fatal;
  }
  assertActive() {
    if (this.fatal) throw new Error(this.fatal);
  }
  constructor(
    private db: DatabaseSync,
    private document: ModelDocument,
    private functionId: string,
    private changed = () => {},
    private onInsertScriptError?: (message: string) => boolean,
  ) {
    this.shared = scriptFunctionsText(document.scripts);
  }
  static inOperation(db: DatabaseSync) {
    return !!atomicOperations.get(db)?.length;
  }
  /** Journal non-SQL effects with the connection's atomic owner (including
   * nested child VMs). Successful work passes to its ancestor or the shared
   * transaction; only a real checkpoint makes it durable. */
  static onRollback(db: DatabaseSync, restore: () => void) {
    const op = atomicOperations.get(db)?.at(-1);
    if (op) op.rollbacks.push(restore);
    else onTransactionRollback(db, restore);
  }
  static noteWrite(db: DatabaseSync, publish: () => void) {
    const op = atomicOperations.get(db)?.at(-1);
    if (op) op.changed = true;
    else publish();
  }
  get inOperation() {
    return TableEvaluators.inOperation(this.db);
  }
  get checking() {
    return !!atomicOperations.get(this.db)?.some((op) => op.checkOnly);
  }
  get hasPendingOperations() {
    return this.operations.length > 0;
  }
  noteWrite() {
    TableEvaluators.noteWrite(this.db, this.changed);
  }

  private from(table: ModelTable) {
    return referenceTable(this.db, this.document, table);
  }
  private row(table: ModelTable, key: RecordValues) {
    const where = keyCondition(table, key);
    const statement = this.db.prepare(
      'SELECT ' +
        runtimeReadProjection(this.db, this.document, table) +
        ' FROM ' +
        this.from(table) +
        ' WHERE ' +
        where.sql,
    );
    statement.setReadBigInts(true);
    const row = statement.get(...where.params);
    return row
      ? Object.fromEntries(Object.entries(row).map(([key, value]) => [key, wire(value)]))
      : null;
  }
  private key(table: ModelTable, values: RecordValues) {
    return Object.fromEntries(primaryKey(table).map((id) => [id, values[id] ?? null]));
  }
  private version(table: ModelTable, values: RecordValues) {
    const key = JSON.stringify(
      primaryKey(table).map((id) =>
        table.fields.find((field) => field.id === id)?.type === 'CHAR'
          ? values[id] == null
            ? null
            : unpadChar(values[id])
          : (values[id] ?? null),
      ),
    );
    return String(
      this.db
        .prepare(
          'SELECT token FROM xtea_app_versions WHERE document=? AND table_id=? AND record_key=?',
        )
        .get(this.document.id, table.id, key)?.token ?? '',
    );
  }
  private finish(abort: boolean) {
    const op = this.operations.at(-1)!;
    const shared = atomicOperations.get(this.db)!;
    if (shared.at(-1) !== op) throw new Error('TableEvaluatorの取引の復帰順序が不正です。');
    let released = false;
    try {
      if (abort || op.checkOnly) {
        this.db.exec('ROLLBACK TO ' + op.savepoint);
        restoreRuntimeSession(runtimeSession(this.db), op.session);
      }
      this.db.exec('RELEASE ' + op.savepoint);
      released = true;
    } catch (error) {
      this.fatal = 'TableEvaluatorの保存点の復旧に失敗しました: ' + String(error);
      throw error;
    } finally {
      // A host/ancestor rollback may already have removed the SQL savepoint.
      // Still retire ownership and preview resources, but propagate the SQL
      // failure to the frame owner rather than pretending cleanup succeeded.
      this.operations.pop();
      shared.pop();
      if (!shared.length) atomicOperations.delete(this.db);
      if (abort || op.checkOnly || !released) {
        for (const restore of op.rollbacks.toReversed()) restore();
      } else {
        for (const restore of op.rollbacks) TableEvaluators.onRollback(this.db, restore);
      }
      this.ended.add(op.savepoint);
      try {
        op.endNumberingPreview?.();
      } finally {
        recoverNumbering(this.db);
      }
    }
    if (!abort && !op.checkOnly && op.changed) TableEvaluators.noteWrite(this.db, op.publish);
    return null;
  }
  /** Host cleanup does not depend on guest catch/finally, API quota or VM liveness. */
  abortPending() {
    const errors: unknown[] = [];
    while (this.operations.length) {
      const previous = this.operations.length;
      try {
        this.finish(true);
      } catch (error) {
        errors.push(error);
        // Do not pop an operation owned by another suspended VM out of order.
        if (this.operations.length === previous) break;
      }
    }
    if (errors.length === 1) throw errors[0];
    if (errors.length > 1)
      throw new AggregateError(
        errors,
        'TableEvaluatorの保存点の復旧に失敗しました: ' + String(errors[0]),
      );
  }
  close() {
    this.abortPending();
  }

  private referenceValues(input: unknown): RecordValues {
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error('TableEvaluatorの項目値が不正です。');
    const values: RecordValues = Object.create(null);
    for (const [key, value] of Object.entries(input)) {
      if (value !== null && typeof value !== 'string')
        throw new Error('TableEvaluatorの項目値が不正です。');
      values[key] = value;
    }
    return values;
  }

  diagnostic(input: EvaluatorRequest) {
    this.assertActive();
    const entry = input.id == null ? undefined : this.entries[input.id];
    if (!entry) throw new Error('TableEvaluatorが見つかりません。');
    return evaluatorDiagnostic(
      this.db,
      this.document,
      entry.table,
      input.args[0] as Parameters<typeof evaluatorDiagnostic>[3],
    );
  }

  request(input: EvaluatorRequest): unknown {
    if (input.action === 'transportRefusal')
      throw terminalHostError(new StorageError(String(input.args[0]), 422));
    if (input.action === 'close') {
      this.fatal = 'TableEvaluatorを中止しました: ' + String(input.args[0] ?? '');
      return null;
    }
    if (!['abort', 'finish'].includes(input.action)) this.assertActive();
    if (input.action === 'create') {
      if (this.entries.length >= 1000)
        throw webLimitRefusal('TableEvaluatorの作成数が上限を超えました。');
      const table = this.document.tables.find((table) => table.id === input.args[0]);
      if (!table) throw new Error('テーブルがありません: ' + String(input.args[0]));
      // Validate and attach before any guest read events or write attempts run.
      if (table.attributes.DB) this.from(table);
      if (!primaryKey(table).length) throw new Error('TableEvaluatorには主キーが必要です。');
      const refs = table.references.map((ref) => {
        const target = this.document.tables.find((table) => table.id === ref.target);
        if (!target) throw new Error('TableEvaluatorの参照先・条件を確認してください。');
        if (target.attributes.DB) this.from(target);
        if (ref.attributes.FixedWhere)
          compileFixedWhere(
            this.db,
            target,
            ref.attributes.FixedWhere,
            FIXED_WHERE_ALIAS,
            undefined,
            this.document,
          );
        return {
          ...ref,
          alias: ref.alias || ref.target,
          targetName: target.name,
          targetFields: ref.targetFields.length ? ref.targetFields : primaryKey(target),
          fieldDefinitions: [
            ...new Set([...ref.displayFields, ...referenceDependencyFields(table, ref)]),
          ].map((id) => {
            const field = target.fields.find((item) => item.id === id);
            if (!field) throw new Error('参照項目がありません: ' + id);
            return field;
          }),
        };
      });
      const deniedFields = runtimeDeniedFieldBindings(this.db, this.document, table);
      const id =
        this.entries.push({
          table,
          rows: null,
          index: -1,
          current: null,
          versions: [],
          currentVersion: '',
          deniedFields,
          referenceDraft: null,
        }) - 1;
      return {
        id,
        detailRowNoID: evaluatorDetailRowNoID(table) ?? '',
        deniedFields,
        table: {
          ...table,
          fields: runtimeTableFields(this.db, this.document, table),
          references: refs,
        },
      };
    }
    const entry = input.id == null ? undefined : this.entries[input.id];
    if (!entry) throw new Error('TableEvaluatorが見つかりません。');
    const { table } = entry;
    const [arg] = input.args;
    if (
      input.action === 'deniedField' &&
      typeof arg === 'string' &&
      Object.hasOwn(entry.deniedFields, arg)
    )
      throw new ProtectedFieldReadError(entry.deniedFields[arg]!);
    if (input.action === 'compile') throw new Error('未対応のTableEvaluator操作です: compile');
    if (input.action === 'diagnostic') return this.diagnostic(input).text;
    if (input.action === 'log') {
      console.error('[TableEvaluator] ' + String(arg));
      return null;
    }
    if (input.action === 'checkField') {
      const {
        alias,
        field: fieldId,
        value,
      } = arg as {
        alias: string;
        field: string;
        value: string | null;
      };
      const ref = table.references.find((item) => (item.alias || item.target) === alias);
      const target =
        alias === table.id ? table : this.document.tables.find((item) => item.id === ref?.target);
      const field = target?.fields.find((item) => item.id === fieldId);
      if (target) assertRuntimeReadFields(this.db, this.document, target, [fieldId]);
      if (!field || (alias !== table.id && !ref?.displayFields.includes(fieldId)))
        throw new Error('Evaluator項目がありません: ' + alias + '.' + fieldId);
      try {
        const normalized = normalizeNativeFieldValue(evaluatorField(field, value), value);
        const choices = fieldChoices(this.db, this.document, field);
        const selected =
          normalized !== null && field.type === 'CHAR' ? unpadChar(normalized) : normalized;
        if (
          choices &&
          (!field.nullable || (selected !== null && selected !== '')) &&
          !choices.items.some((item) => item.value === selected)
        )
          throw new StorageError(
            field.name + ': 定義された候補から選択してください。',
            422,
            field.id,
          );
        const tokens = (field.attributes.TypeOptions ?? '').split(',').map((token) => token.trim());
        const year = new Date().getFullYear();
        const validYear = (input: string) =>
          Number(input) >= year - 30 && Number(input) <= year + 10;
        if (
          selected !== null &&
          selected !== '' &&
          ((tokens.includes('MSEQ') &&
            (!/^\d{1,2}$/.test(selected) || Number(selected) < 1 || Number(selected) > 12)) ||
            (tokens.includes('FYEAR') && (!/^\d{4}$/.test(selected) || !validYear(selected))) ||
            (tokens.includes('YMONTH') &&
              (!/^\d{6}$/.test(selected) ||
                !validYear(selected.slice(0, 4)) ||
                Number(selected.slice(4)) < 1 ||
                Number(selected.slice(4)) > 12)))
        )
          throw new StorageError(field.name + ': 型・桁数と値が一致しません。', 422, field.id);
        return { error: '' };
      } catch (error) {
        if (error instanceof StorageError && error.status !== 500) return { error: error.message };
        throw error;
      }
    }
    if (input.action === 'clear') {
      entry.rows = null;
      entry.index = -1;
      entry.current = null;
      return null;
    }
    if (input.action === 'select') {
      const query = arg as Pick<OperatorRequest, 'keys' | 'order'>;
      const rows = executeTableOperator(
        this.db,
        this.document,
        {
          operation: 'select',
          table: table.id,
          keys: query.keys,
          order: query.order,
          fields: '',
          distinct: false,
        },
        this.functionId,
        { literalValues: true, rawRows: true },
      );
      if (
        !Array.isArray(rows) ||
        rows.some((row) =>
          Object.values(row).some((value) => value !== null && typeof value !== 'string'),
        )
      )
        throw new Error('取得結果が不正です。');
      const rawRows = rows as RecordValues[];
      entry.rows = rawRows;
      entry.versions = rawRows.map((row) => this.version(table, row));
      entry.index = -1;
      entry.current = null;
      return rawRows.length;
    }
    if (input.action === 'next') {
      if (!entry.rows) throw new Error('selectを先に実行してください。');
      entry.index = Math.min(entry.index + 1, entry.rows.length);
      const row = entry.rows[entry.index];
      if (!row) return null;
      entry.current = { ...row };
      entry.currentVersion = entry.versions[entry.index]!;
      return row;
    }
    if (input.action === 'readPhase') {
      if (arg === 'select' || (arg === 'next' && entry.rows === null))
        return { event: 'BR', phase: '' };
      return null;
    }
    if (input.action === 'referencePhase') {
      const [stage, token, index, draft] = input.args;
      const op = this.operations.at(-1);
      const event =
        token === null
          ? entry.current === null
            ? null
            : 'AR'
          : op && op.id === input.id && op.savepoint === token && op.kind
            ? 'B' + writeEvents[op.kind]
            : null;
      if (!event) throw new Error('TableEvaluatorの参照処理順序が不正です。');
      if (stage === 'start' || stage === 'end')
        return { event, phase: stage === 'start' ? 'BR()' : 'AR()' };
      if (typeof index !== 'number' || !Number.isSafeInteger(index))
        throw new Error('参照定義がありません。');
      const ref = table.references[index];
      if (!ref) throw new Error('参照定義がありません。');
      const alias = ref.alias || ref.target;
      if (stage === 'before') {
        if (event !== 'AR') {
          entry.referenceDraft = this.referenceValues(draft);
          const keys = ref.fields.map((id) => {
            const [owner, fieldId] = id.includes('.') ? id.split('.', 2) : [table.id, id];
            const source =
              owner === table.id
                ? table
                : this.document.tables.find(
                    (candidate) =>
                      candidate.id ===
                      table.references.find((item) => (item.alias || item.target) === owner)
                        ?.target,
                  );
            const field = source?.fields.find((item) => item.id === fieldId);
            if (!field) throw new Error('参照キーがありません: ' + id);
            return { field, value: entry.referenceDraft![owner + '.' + fieldId] ?? null };
          });
          if (
            keys.some(({ field }) => field.nullable) &&
            keys.some(({ field, value }) => referenceKeyNull(field, value))
          )
            return null;
        }
        return { event, phase: 'BR(' + alias + ')' };
      }
      if (stage !== 'lookup') throw new Error('TableEvaluatorの参照処理順序が不正です。');
      entry.referenceDraft = this.referenceValues(draft);
      const row = this.request({
        id: input.id,
        action: 'reference',
        args: [{ index, values: entry.referenceDraft }],
      });
      const after = row || event !== 'AR' ? { event, phase: 'AR(' + alias + ')' } : null;
      const missing =
        !row && event !== 'AR' && ref.attributes.Optional !== 'T'
          ? {
              fields: ref.fields.map((id) =>
                id.includes('.') ? id.replace('.', '_') : table.id + '_' + id,
              ),
              message:
                '参照先の' +
                this.document.tables.find((item) => item.id === ref.target)!.name +
                'が見つかりません。',
            }
          : null;
      return { row, after, missing };
    }
    if (input.action === 'reference') {
      const { index, values } = arg as { index: number; values: RecordValues };
      const ref = table.references[index];
      if (!ref) throw new Error('参照定義がありません。');
      const target = this.document.tables.find((table) => table.id === ref.target)!;
      const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
      if (keys.length !== ref.fields.length || !keys.length)
        throw new Error('参照キーの対応を確認してください。');
      const predicates = [ref.attributes.FixedWhere]
        .filter((text): text is string => !!text)
        .map((text) =>
          compileFixedWhere(this.db, target, text, FIXED_WHERE_ALIAS, undefined, this.document),
        );
      const statement = this.db.prepare(
        'SELECT ' +
          runtimeReadProjection(this.db, this.document, target, [
            ...ref.displayFields,
            ...referenceDependencyFields(table, ref),
            ...keys,
          ]) +
          ' FROM ' +
          this.from(target) +
          ' AS ' +
          quote(FIXED_WHERE_ALIAS) +
          ' WHERE ' +
          keys.map((id) => quote(id) + ' = ?').join(' AND ') +
          predicates.map((predicate) => ' AND (' + predicate.sql + ')').join(''),
      );
      statement.setReadBigInts(true);
      const row = statement.get(
        ...ref.fields.map((id, index) => {
          const value = values[id.includes('.') ? id : table.id + '.' + id] ?? null;
          // A lookup is not a target write: actual SQL NULL yields no match,
          // even for a NOT NULL target key. Do not use isNull() here: numeric
          // zero is its sentinel but must still be queried after BR(alias).
          return value === null ? null : boundValue(target, keys[index]!, value);
        }),
        ...predicates.flatMap((predicate) => predicate.params),
      );
      // The shared SQL row rule must not widen Evaluator's public reference
      // reply: it previously selected every defined physical field, not surplus
      // columns absent from the model (including remote private/counter columns).
      // Credential columns have already been excluded before the SQL read.
      return row
        ? Object.fromEntries(
            runtimeTableFields(this.db, this.document, target)
              .filter((field) => !field.virtual && Object.hasOwn(row, field.id))
              .map((field) => [field.id, wire(row[field.id])]),
          )
        : null;
    }
    if (input.action === 'begin' || input.action === 'beginWrite') {
      if (typeof arg !== 'boolean') throw new Error('TableEvaluatorの確認モードが不正です。');
      const kind = input.args[1];
      if (
        (input.action === 'beginWrite' || kind !== undefined) &&
        kind !== 'insert' &&
        kind !== 'update' &&
        kind !== 'delete'
      )
        throw new Error('更新操作を確認してください。');
      assertMainWrite(this.db, this.document.id, table, 'TableEvaluator');
      if (input.args[1] === 'delete') preflightDeleteGraph(this.db, this.document, table);
      if (!this.db.isTransaction)
        throw new Error('TableEvaluatorの更新には実行中のトランザクションが必要です。');
      if ((atomicOperations.get(this.db)?.length ?? 0) >= 16)
        throw webLimitRefusal('TableEvaluatorの呼出が深すぎます。');
      if (['T', 'true'].includes(table.attributes.NoUpdate ?? ''))
        throw new Error('このテーブルは更新禁止です。');
      const savepoint = 'evaluator_' + randomUUID().replaceAll('-', '');
      this.db.exec('SAVEPOINT ' + savepoint);
      const operation: Operation = {
        id: input.id!,
        savepoint,
        checkOnly: arg,
        kind: kind as WriteKind | undefined,
        session: structuredClone(runtimeSession(this.db)),
        changed: false,
        inserted: false,
        publish: this.changed,
        rollbacks: [],
        endNumberingPreview: arg === true ? beginNumberingPreview(this.db) : undefined,
      };
      this.operations.push(operation);
      const shared = atomicOperations.get(this.db) ?? [];
      shared.push(operation);
      atomicOperations.set(this.db, shared);
      return savepoint;
    }
    if (input.action === 'persistWrite') {
      const op = this.operations.at(-1);
      if (!op || op.id !== input.id || op.savepoint !== arg || !op.kind)
        throw new Error('TableEvaluatorの処理順序が不正です。');
      const invalid = input.args[2];
      if (typeof invalid !== 'boolean') throw new Error('TableEvaluatorの検証結果が不正です。');
      if (invalid) return { count: 0, abort: true, after: null };
      const result = this.request({
        id: input.id,
        action: 'persist',
        args: [{ kind: op.kind, values: this.referenceValues(input.args[1]) }],
      }) as { count: number };
      return {
        ...result,
        after:
          !op.checkOnly && result.count === 1
            ? { event: 'A' + writeEvents[op.kind], phase: '' }
            : null,
      };
    }
    const operation = this.operations.at(-1);
    if (input.action === 'abort' && this.ended.has(String(arg))) return null;
    if (!operation || operation.id !== input.id)
      throw new Error('TableEvaluatorの処理順序が不正です。');
    if ((input.action === 'abort' || input.action === 'finish') && arg !== operation.savepoint)
      throw new Error('TableEvaluatorの終了対象が一致しません。');
    if (input.action === 'abort' || input.action === 'finish') {
      const recover = input.action === 'abort' && operation.inserted && input.args[1] === true;
      const diagnostic = input.args[2];
      const completed = this.finish(input.action === 'abort' || this.fatal !== null);
      this.assertActive();
      // The local scope must be gone before the caller can do a shared rollback.
      if (
        recover &&
        !this.inOperation &&
        this.onInsertScriptError?.(
          typeof diagnostic === 'string' && diagnostic ? diagnostic : 'スクリプト例外',
        )
      )
        return true;
      return completed;
    }
    if (input.action !== 'persist')
      throw terminalHostError(new Error('未対応のTableEvaluator操作です: ' + input.action));
    assertMainWrite(this.db, this.document.id, table, 'TableEvaluator');
    const { kind, values: inputValues } = arg as {
      kind: 'insert' | 'update' | 'delete';
      values: RecordValues;
    };
    if (!['insert', 'update', 'delete'].includes(kind))
      throw new Error('更新操作を確認してください。');
    // The source picks the last INTEGER-basic field in the PK as the detail row number.
    // This sequence is transactional and scoped to the other PK fields, unlike
    // the independent control-table AUTO_NUMBER reservation.
    const detail = evaluatorDetailRowNoID(table);
    if (table.attributes.DetailRowNumberAuto === 'T' && (!detail || primaryKey(table).length < 2))
      throw new Error('明細内連番には親キーとINTEGERの行番号キーが必要です。');
    const auto =
      kind === 'insert'
        ? table.fields
            .filter((field) => !field.virtual && autoNumberId(field))
            .map((field) => field.id)
            .concat(detail ? [detail] : [])
        : [];
    let values = inputValues;
    let before: RecordValues | null = null;
    if (kind !== 'insert') {
      if (!entry.current) throw new Error('更新・削除するレコードを先に取得してください。');
      const oldKey = this.key(table, entry.current);
      before = this.row(table, oldKey);
      if (
        !before ||
        JSON.stringify(before) !== JSON.stringify(entry.current) ||
        this.version(table, before) !== entry.currentVersion
      ) {
        // XFTableEvaluator.java:624–630: optimistic UPDATE affects zero rows;
        // BU has already run, but AU must not run and no exception escapes.
        if (kind === 'update') return { count: 0 };
        throw new StorageError('取得後にデータが変更されています。再取得してください。', 409);
      }
      if (
        primaryKey(table).some(
          (id) =>
            comparableSqlValue(boundValue(table, id, values[id] ?? null)) !==
            comparableSqlValue(boundValue(table, id, oldKey[id]!)),
        )
      )
        throw new StorageError('登録済みの主キーは変更できません。', 422, primaryKey(table)[0]);
    }
    try {
      if (kind !== 'delete') {
        values = { ...inputValues, ...evaluatorNormalized(table, inputValues, auto) };
        validateFieldChoices(this.db, this.document, table, values, auto);
      }
      if (kind === 'delete') guardDelete(this.db, this.document, table, values);
      else {
        validateReferences(this.db, this.document, table, values);
        // XFTableEvaluator.java:690–765,919–975 binds the complete key to
        // a SELECT. VARCHAR length constrains storage, not duplicate lookup.
        validateUniqueKeys(
          this.db,
          this.document,
          evaluatorLookupTable(table, values),
          values,
          before,
          auto,
        );
      }
    } catch (error) {
      if (error instanceof StorageError && error.status !== 500)
        return { count: 0, error: error.message, field: error.field ?? primaryKey(table)[0] };
      throw error;
    }
    if (operation.checkOnly) return { count: 0, values };
    const generated = kind === 'insert' ? automaticNumbers(this.db, this.document, table) : {};
    if (kind === 'insert' && detail) {
      const parents = primaryKey(table).filter((id) => id !== detail);
      const statement = this.db.prepare(
        'SELECT MAX(' +
          quote(detail) +
          ') AS last FROM ' +
          this.from(table) +
          ' WHERE ' +
          parents.map((id) => quote(id) + ' = ?').join(' AND '),
      );
      statement.setReadBigInts(true);
      const last = statement.get(
        ...parents.map((id) => boundValue(table, id, values[id] ?? null)),
      )?.last;
      const next = BigInt(last == null ? 0 : String(last)) + 1n;
      if (next > 2147483647n)
        throw new StorageError('明細内連番が上限に達しています。', 422, detail);
      generated[detail] = String(next);
    }
    values = { ...values, ...generated };
    const emptyNumbers = Object.keys(generated).filter(
      (id) =>
        generated[id] === '' &&
        table.fields.some((field) => field.id === id && ['CHAR', 'VARCHAR'].includes(field.type)),
    );
    if (kind !== 'delete') {
      // XFTableEvaluator.java:548–562 assigns numbers AFTER input validation,
      // then writes their SQL string values (:845–877; XFUtility:926–935).
      // A generated empty character value is not a new missing user input:
      // NOT NULL CHAR stores a blank padded key, while ordinary blank inputs
      // still go through the unchanged pre-generation required validation.
      values = { ...values, ...evaluatorNormalized(table, values, emptyNumbers) };
      validateFieldChoices(this.db, this.document, table, values, emptyNumbers);
      validateReferences(this.db, this.document, table, values);
      validateUniqueKeys(
        this.db,
        this.document,
        evaluatorLookupTable(table, values),
        values,
        before,
      );
    }
    if (
      kind !== 'delete' &&
      table.fields.some(
        (field) =>
          !field.virtual &&
          field.type === 'VARCHAR' &&
          values[field.id] !== null &&
          (values[field.id]?.length ?? 0) > field.size,
      )
    )
      // SQLite has no VARCHAR bound: emulate the SQL constraint result at the
      // same persistence boundary. XFTableOperator.java:630–648,702–709.
      return { count: -1, values, generated };
    const fields: RecordValues = {};
    // DELETE consumes only its guarded PK/current-row snapshot, not an
    // INSERT/UPDATE payload or next counter. Never validate unused native values.
    if (kind !== 'delete') {
      const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
      const hasCounter =
        counter.toUpperCase() !== '*NONE' &&
        this.db
          .prepare('PRAGMA table_info(' + this.from(table) + ')')
          .all()
          .some((field) => field.name === counter);
      Object.assign(
        fields,
        Object.fromEntries(
          table.fields
            .filter((field) => !field.virtual)
            // SQL command payload only. Keep values/guest fields unchanged for
            // nullable checks and AC/AU; DECIMAL parameters still need their scale.
            .map((field) => [
              field.id,
              emptyNumbers.includes(field.id)
                ? (values[field.id] ?? null)
                : normalizeFieldValue(
                    field,
                    nativeFieldWriteValue(field, values[field.id] ?? null),
                    primaryKey(table).includes(field.id),
                  ),
            ]),
        ),
      );
      if (hasCounter) {
        const value =
          kind === 'insert' ? 0 : before![counter] == null ? NaN : Number(before![counter]) + 1;
        if (!Number.isSafeInteger(value) || value > 2147483647)
          throw new Error('更新カウンターが上限に達しています。');
        fields[counter] = String(value);
      }
    }
    const count = executeTableOperator(
      this.db,
      this.document,
      {
        operation: kind,
        table: table.id,
        keys:
          kind === 'insert'
            ? []
            : primaryKey(table).map((id, index) => ({
                field: id,
                value: before![id]!,
                prefix: index ? 'AND' : '',
                postfix: '',
              })),
        values: fields,
        order: '',
        fields: '',
        distinct: false,
      },
      this.functionId,
      { literalValues: true, throwWriteFailure: true },
    );
    operation.changed = true;
    operation.inserted = kind === 'insert' && count === 1;
    return { count, values, generated };
  }
}
