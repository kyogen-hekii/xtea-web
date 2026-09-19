import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  autoNumberId,
  primaryKey,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import {
  boundValue,
  guardDelete,
  keyCondition,
  normalized,
  validateReferences,
  validateUniqueKeys,
  wire,
} from './application-record-values';
import { runtimeSession, type RuntimeSession } from './application-session';
import { StorageError } from './errors';
import { validateFieldChoices } from './application-field-options';
import { beginNumberingPreview, recoverNumbering } from './numbering-journal';
import { automaticNumbers } from './application-numbering';

type Entry = {
  table: ModelTable;
  rows: RecordValues[] | null;
  index: number;
  current: RecordValues | null;
  versions: string[];
  currentVersion: string;
};
type Operation = {
  id: number;
  savepoint: string;
  checkOnly: boolean;
  session: RuntimeSession;
  changed: boolean;
  endNumberingPreview?: () => void;
};
export type EvaluatorRequest = { id?: number; action: string; args: unknown[] };

/** One registry per guest VM. Row snapshots and transactions stay on the host. */
export class TableEvaluators {
  private entries: Entry[] = [];
  private operations: Operation[] = [];
  private ended = new Set<string>();
  constructor(
    private db: DatabaseSync,
    private document: ModelDocument,
    private functionId: string,
    private changed = () => {},
  ) {}
  get inOperation() {
    return this.operations.length > 0;
  }
  get checking() {
    return this.operations.some((op) => op.checkOnly);
  }
  noteWrite() {
    const op = this.operations.at(-1);
    if (op) op.changed = true;
    else this.changed();
  }

  private from(table: ModelTable) {
    return quote(physicalTable(this.db, this.document.id, table.id));
  }
  private row(table: ModelTable, key: RecordValues) {
    const where = keyCondition(table, key);
    const statement = this.db.prepare('SELECT * FROM ' + this.from(table) + ' WHERE ' + where.sql);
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
          ? (values[id]?.trimEnd() ?? null)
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
    if (abort || op.checkOnly) {
      this.db.exec('ROLLBACK TO ' + op.savepoint);
      Object.assign(runtimeSession(this.db), op.session);
    }
    this.db.exec('RELEASE ' + op.savepoint);
    this.operations.pop();
    this.ended.add(op.savepoint);
    op.endNumberingPreview?.();
    recoverNumbering(this.db);
    if (!abort && !op.checkOnly && op.changed) this.noteWrite();
    return null;
  }
  close() {
    while (this.operations.length) this.finish(true);
  }

  request(input: EvaluatorRequest): unknown {
    if (input.action === 'create') {
      if (this.entries.length >= 1000)
        throw new Error('TableEvaluatorの作成数が上限を超えました。');
      const table = this.document.tables.find((table) => table.id === input.args[0]);
      if (!table) throw new Error('テーブルがありません: ' + String(input.args[0]));
      if (table.attributes.DB || table.attributes.ActiveWhere || table.attributes.RangeKey)
        throw new Error('TableEvaluatorのサブDB・ActiveWhere・範囲キーは未対応です。');
      if (!primaryKey(table).length) throw new Error('TableEvaluatorには主キーが必要です。');
      const refs = table.references.map((ref) => {
        const target = this.document.tables.find((table) => table.id === ref.target);
        if (
          !target ||
          target.attributes.DB ||
          target.attributes.ActiveWhere ||
          target.attributes.RangeKey ||
          ref.attributes.FixedWhere
        )
          throw new Error('TableEvaluatorの参照先・条件を確認してください。');
        return {
          ...ref,
          alias: ref.alias || ref.target,
          targetName: target.name,
          targetFields: ref.targetFields.length ? ref.targetFields : primaryKey(target),
          fieldDefinitions: target.fields,
        };
      });
      const id =
        this.entries.push({
          table,
          rows: null,
          index: -1,
          current: null,
          versions: [],
          currentVersion: '',
        }) - 1;
      return { id, table: { ...table, references: refs } };
    }
    const entry = input.id == null ? undefined : this.entries[input.id];
    if (!entry) throw new Error('TableEvaluatorが見つかりません。');
    const { table } = entry;
    const [arg] = input.args;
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
      if (!Array.isArray(rows)) throw new Error('取得結果が不正です。');
      entry.rows = rows;
      entry.versions = entry.rows.map((row) => this.version(table, row));
      entry.index = -1;
      entry.current = null;
      return rows.length;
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
    if (input.action === 'reference') {
      const { index, values } = arg as { index: number; values: RecordValues };
      const ref = table.references[index];
      if (!ref) throw new Error('参照定義がありません。');
      const target = this.document.tables.find((table) => table.id === ref.target)!;
      const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
      if (keys.length !== ref.fields.length || !keys.length)
        throw new Error('参照キーの対応を確認してください。');
      const statement = this.db.prepare(
        'SELECT * FROM ' +
          this.from(target) +
          ' WHERE ' +
          keys.map((id) => quote(id) + ' = ?').join(' AND '),
      );
      statement.setReadBigInts(true);
      const row = statement.get(
        ...ref.fields.map((id, index) =>
          boundValue(
            target,
            keys[index]!,
            values[id.includes('.') ? id : table.id + '.' + id] ?? null,
          ),
        ),
      );
      return row
        ? Object.fromEntries(Object.entries(row).map(([id, value]) => [id, wire(value)]))
        : null;
    }
    if (input.action === 'begin') {
      if (!this.db.isTransaction)
        throw new Error('TableEvaluatorの更新には実行中のトランザクションが必要です。');
      if (this.operations.length >= 16) throw new Error('TableEvaluatorの呼出が深すぎます。');
      if (['T', 'true'].includes(table.attributes.NoUpdate ?? ''))
        throw new Error('このテーブルは更新禁止です。');
      const savepoint = 'evaluator_' + randomUUID().replaceAll('-', '');
      this.db.exec('SAVEPOINT ' + savepoint);
      this.operations.push({
        id: input.id!,
        savepoint,
        checkOnly: arg === true,
        session: structuredClone(runtimeSession(this.db)),
        changed: false,
        endNumberingPreview: arg === true ? beginNumberingPreview(this.db) : undefined,
      });
      return savepoint;
    }
    const operation = this.operations.at(-1);
    if (input.action === 'abort' && this.ended.has(String(arg))) return null;
    if (!operation || operation.id !== input.id)
      throw new Error('TableEvaluatorの処理順序が不正です。');
    if ((input.action === 'abort' || input.action === 'finish') && arg !== operation.savepoint)
      throw new Error('TableEvaluatorの終了対象が一致しません。');
    if (input.action === 'abort' || input.action === 'finish')
      return this.finish(input.action === 'abort');
    if (input.action !== 'persist')
      throw new Error('未対応のTableEvaluator操作です: ' + input.action);
    const { kind, values: inputValues } = arg as {
      kind: 'insert' | 'update' | 'delete';
      values: RecordValues;
    };
    if (!['insert', 'update', 'delete'].includes(kind))
      throw new Error('更新操作を確認してください。');
    // Unsupported automatic values are never silently stored as blanks or caller-supplied IDs.
    if (kind === 'insert' && table.attributes.DetailRowNumberAuto === 'T')
      throw new Error('TableEvaluatorの明細内連番はまだ対応していません。');
    const auto =
      kind === 'insert'
        ? table.fields
            .filter((field) => !field.virtual && autoNumberId(field))
            .map((field) => field.id)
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
      )
        throw new StorageError('取得後にデータが変更されています。再取得してください。', 409);
      if (
        primaryKey(table).some(
          (id) =>
            String(boundValue(table, id, values[id] ?? null)) !==
            String(boundValue(table, id, oldKey[id]!)),
        )
      )
        throw new StorageError('登録済みの主キーは変更できません。', 422, primaryKey(table)[0]);
    }
    try {
      if (kind !== 'delete') {
        values = { ...inputValues, ...normalized(table, inputValues, auto) };
        validateFieldChoices(this.db, this.document, table, values, auto);
      }
      if (kind === 'delete') guardDelete(this.db, this.document, table, values);
      else {
        validateReferences(this.db, this.document, table, values);
        validateUniqueKeys(this.db, this.document, table, values, before, auto);
      }
    } catch (error) {
      if (error instanceof StorageError && error.status !== 500)
        return { count: 0, error: error.message, field: error.field ?? primaryKey(table)[0] };
      throw error;
    }
    if (operation.checkOnly) return { count: 0, values };
    const generated = kind === 'insert' ? automaticNumbers(this.db, this.document, table) : {};
    values = { ...values, ...generated };
    if (kind !== 'delete') {
      values = { ...values, ...normalized(table, values) };
      validateFieldChoices(this.db, this.document, table, values);
      validateReferences(this.db, this.document, table, values);
      validateUniqueKeys(this.db, this.document, table, values, before);
    }
    const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
    const hasCounter =
      counter.toUpperCase() !== '*NONE' &&
      this.db
        .prepare('PRAGMA table_info(' + this.from(table) + ')')
        .all()
        .some((field) => field.name === counter);
    const fields = Object.fromEntries(
      table.fields
        .filter((field) => !field.virtual)
        .map((field) => [field.id, values[field.id] ?? null]),
    );
    if (hasCounter) {
      const value =
        kind === 'insert' ? 0 : before![counter] == null ? NaN : Number(before![counter]) + 1;
      if (!Number.isSafeInteger(value) || value > 2147483647)
        throw new Error('更新カウンターが上限に達しています。');
      fields[counter] = String(value);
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
        values: kind === 'delete' ? {} : fields,
        order: '',
        fields: '',
        distinct: false,
      },
      this.functionId,
      { literalValues: true },
    );
    operation.changed = true;
    return { count, values, generated };
  }
}
