import { randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  primaryKey,
  unpadChar,
  type ModelDocument,
  type ModelField,
  type RecordValues,
} from '@xtea/model';
import {
  enlistExternal,
  externalFailure,
  externalQuery,
  externalTarget,
  pgColumn,
  pgIdentifier,
  type ExternalTarget,
} from './external-database';
import { assertRuntimeReadFields, runtimeTableFields } from './application-reference-table';
import { bindQueryValue } from './application-sql';
import { operatorInputLimit } from './application-operator-input';
import { lowerExternalWrite } from './external-write-sql';
import type { OperatorRequest } from './application-table-operator';
import { boundValue } from './application-record-values';
import { terminalHostError } from './errors';
import { externalEvaluatorCounter, inspectExternalSchema } from './external-schema';
import { evaluatorDetailRowNoID } from './application-evaluator-definition';
import {
  assertExternalPublicationSettled,
  logExternalIntent,
  prepareExternalDecision,
  recoverExternalPublication,
} from './external-publication';

/** Named, bound TableOperator only. Raw text still belongs to the local SQL compiler. */
export function readExternalOperator(
  db: DatabaseSync,
  document: ModelDocument,
  target: ExternalTarget,
  input: OperatorRequest,
  literalValues: boolean,
) {
  const table = target.table;
  const operation = input.operation.toLowerCase();
  if (!['select', 'count'].includes(operation))
    externalFailure('TableOperator: PostgreSQL更新には対応する共有実行取引が必要です。');
  if (
    input.additionalWhere ||
    input.sqlText ||
    input.sqlConstructor ||
    input.renderSql ||
    input.resolveTable
  )
    externalFailure('TableOperator: PostgreSQLでは名前付き検索・件数のみ使用できます。');
  operatorInputLimit('keys', input.keys.length);
  operatorInputLimit('setOrderBy', input.order.length);
  const fields = input.fields
    ? input.fields.split(',').map((id) => id.trim())
    : runtimeTableFields(db, document, table)
        .filter((field) => !field.virtual)
        .map((field) => field.id);
  const order = input.order
    ? input.order.split(',').map((text) => {
        const match = /^\s*([a-zA-Z_][\w]*)(?:\s+(ASC|DESC))?\s*$/i.exec(text);
        if (!match)
          return externalFailure(
            'TableOperator: PostgreSQLの並び順は物理項目とASC/DESCのみ指定できます。',
          );
        return { field: match[1]!, desc: /^desc$/i.test(match[2] ?? '') };
      })
    : [];
  if (operation === 'count' && (input.fields || input.order || input.distinct))
    externalFailure(
      'TableOperator: PostgreSQLの件数取得には列、DISTINCT、並べ替えを指定できません。',
    );
  if (new Set(fields).size !== fields.length)
    externalFailure('TableOperator: 取得項目が重複しています。');
  assertRuntimeReadFields(db, document, table, [...fields, ...order.map(({ field }) => field)]);
  const params: SQLInputValue[] = [];
  const search = input.keys.map((key, index) => {
    if (key.postfix.trim() || key.prefix.trim().toUpperCase() !== (index ? 'AND' : ''))
      externalFailure('TableOperator: PostgreSQLの条件接続はANDのみです。');
    const match = /^(.*?)\s*(<=|>=|<>|!=|=|<|>)$/.exec(key.field.trim());
    const id = (match?.[1] ?? key.field).trim();
    const op = match?.[2] ?? '=';
    assertRuntimeReadFields(db, document, table, [id]);
    const column = pgColumn(table, id);
    const field = table.fields.find((entry) => entry.id === id)!;
    let value = key.value === null ? null : String(key.value);
    if (!literalValues && value && /^'(?:[^']|'')*'$/.test(value))
      value = value.slice(1, -1).replaceAll("''", "'");
    if (['DATE', 'TIME', 'TIMESTAMP'].includes(field.type) && value?.trim() === '') value = null;
    if (value === null) {
      if (op === '=') return column + ' IS NULL';
      if (['<>', '!='].includes(op)) return column + ' IS NOT NULL';
      return externalFailure('TableOperator: NULLの比較は等号・不等号で指定してください。');
    }
    return column + ' ' + op + ' $' + params.push(bindQueryValue(field, value));
  });
  if (operation === 'select' && !fields.length)
    externalFailure('TableOperator: PostgreSQLの取得列がありません。');
  const sort =
    operation === 'count' || order.length || input.distinct
      ? order
      : primaryKey(table)
          .filter((id) => fields.includes(id))
          .map((field) => ({ field, desc: false }));
  if (input.distinct && sort.some(({ field }) => !fields.includes(field)))
    externalFailure('TableOperator: DISTINCTの並べ替え項目は取得列に含めてください。');
  const projection =
    operation === 'count'
      ? 'COUNT(*) AS n'
      : (input.distinct ? 'DISTINCT ' : '') +
        fields.map((id) => pgColumn(table, id) + ' AS ' + pgIdentifier(id)).join(', ');
  const rows = externalQuery(
    target,
    'SELECT ' +
      projection +
      ' FROM ' +
      target.from +
      (search.length ? ' WHERE ' + search.join(' AND ') : '') +
      (sort.length
        ? ' ORDER BY ' +
          sort.map(({ field, desc }) => pgColumn(table, field) + (desc ? ' DESC' : '')).join(', ')
        : '') +
      (operation === 'select' ? ' LIMIT 10001' : ''),
    params,
  ).rows;
  if (operation === 'count') {
    const count = Number(rows[0]?.n);
    if (!Number.isSafeInteger(count) || count < 0)
      externalFailure('TableOperator: 件数が範囲を超えました。');
    return count;
  }
  if (rows.length > 10000)
    externalFailure('TableOperator: PostgreSQLの取得件数が10000件を超えました。');
  return rows.map(wireRow);
}

function wireRow(row: ReturnType<typeof externalQuery>['rows'][number]) {
  return Object.fromEntries(
    Object.entries(row).map(([id, value]) => [
      id,
      value === null
        ? null
        : value instanceof Uint8Array
          ? Buffer.from(value).toString('base64')
          : String(value),
    ]),
  );
}

const audit = 'INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)';
const version =
  'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token';

type Participant = {
  target: ExternalTarget;
  gid: string;
  detach?: () => void;
  prepared?: true;
  validated: Set<string>;
  changed: number;
};

/** Session-workspace enlisted transactions. The main writer records all
 * participants before PREPARE, then atomically commits their receipts. */
export class ExternalOperatorEpoch {
  readonly #active = new Map<string, Participant>();
  #intentLogged = false;
  #prepared = false;

  constructor(
    private readonly db: DatabaseSync,
    private readonly document: ModelDocument,
  ) {}

  get changed() {
    return [...this.#active.values()].reduce((sum, participant) => sum + participant.changed, 0);
  }
  get prepared() {
    return this.#prepared;
  }

  write(
    target: ExternalTarget,
    input: OperatorRequest,
    functionId: string,
    literalValues: boolean,
    expected?: RecordValues,
    evaluator = false,
  ) {
    try {
      const { request, inserts } = lowerExternalWrite(input, target);
      return this.#write(
        target,
        request,
        functionId,
        literalValues || !!input.sqlText,
        expected,
        evaluator,
        !!input.sqlText,
        inserts,
      );
    } catch (error) {
      throw terminalHostError(error);
    }
  }

  #write(
    target: ExternalTarget,
    input: OperatorRequest,
    functionId: string,
    literalValues: boolean,
    expected: RecordValues | undefined,
    evaluator: boolean,
    rawSql: boolean,
    inserts?: Record<string, string | null>[],
  ) {
    const { table } = target;
    const tableKey = primaryKey(table);
    const operation = input.operation.toLowerCase();
    if (!target.connection.writable || !['insert', 'update', 'delete'].includes(operation))
      return externalFailure('TableOperator: PostgreSQL接続での更新が許可されていません。');
    if (
      input.sqlText ||
      input.sqlConstructor ||
      input.resolveTable ||
      input.renderSql ||
      input.additionalWhere ||
      input.fields ||
      input.order ||
      input.distinct
    )
      return externalFailure(
        'TableOperator: PostgreSQL更新は追加SQLのない操作名形式のみ対応しています。',
      );
    if (
      !tableKey.length ||
      (!evaluator &&
        (table.references.length ||
          this.document.tables.some((from) =>
            from.references.some((ref) => ref.target === table.id),
          ))) ||
      (!evaluator && table.attributes.UpdateCounter !== '*NONE') ||
      ['T', 'true'].includes(table.attributes.NoUpdate ?? '')
    )
      return externalFailure(
        'TableOperator: PostgreSQL更新には他表参照のない主キー付きテーブルと UpdateCounter=*NONE が必要です。',
      );
    if (!this.db.isTransaction || this.#intentLogged)
      return externalFailure('TableOperator: PostgreSQL更新に実行中の取引が必要です。');
    const fields = table.fields.filter((field) => !field.virtual);
    const counter = evaluator ? externalEvaluatorCounter(table) : undefined;
    const values = Object.entries(input.values ?? {});
    const insertRows = operation === 'insert' ? (inserts ?? [Object.fromEntries(values)]) : [];
    operatorInputLimit('keys', input.keys.length);
    operatorInputLimit('values', values.length);
    const find = (id: string): ModelField =>
      fields.find((field) => field.id === id) ??
      externalFailure(table.id + ': 物理項目がありません: ' + id);
    assertRuntimeReadFields(
      this.db,
      this.document,
      table,
      fields.map((field) => field.id),
    );
    const normalize = (raw: string | number | boolean | null) => {
      const str = raw === null ? null : String(raw);
      if (str !== null) operatorInputLimit('SQL', str.length);
      return !literalValues && str && /^'(?:[^']|'')*'$/.test(str)
        ? str.slice(1, -1).replaceAll("''", "'")
        : str;
    };
    const parameter = (id: string, raw: string | number | boolean | null) => {
      const value = normalize(raw);
      // In raw SQL the exact literal need not spell all scale digits. Use the
      // shared decimal binder for zero padding; it still rejects any rounding.
      return rawSql && value !== null && find(id).type === 'DECIMAL'
        ? bindQueryValue(find(id), value)
        : boundValue(table, id, value);
    };
    const params: SQLInputValue[] = [];
    const ids = new Set<string>();
    const where = input.keys
      .map((key, i) => {
        const id = key.field.trim().replace(/\s*=$/, '');
        if (
          key.postfix.trim() ||
          key.prefix.trim().toUpperCase() !== (i ? 'AND' : '') ||
          ids.has(id) ||
          (key.value === null && !rawSql)
        )
          return externalFailure(
            'TableOperator: PostgreSQL更新条件は重複しない物理項目のAND等値のみ対応しています。',
          );
        find(id);
        ids.add(id);
        const column = pgColumn(table, id);
        return key.value === null
          ? column + ' IS NULL'
          : column + '=$' + params.push(parameter(id, key.value));
      })
      .join(' AND ');
    if (
      operation === 'insert'
        ? ids.size || insertRows.some((row) => tableKey.some((id) => row[id] == null))
        : !ids.size ||
          (evaluator && (ids.size !== tableKey.length || tableKey.some((id) => !ids.has(id))))
    )
      return externalFailure(
        'TableOperator: PostgreSQL更新には条件が必要です。登録・Evaluator更新には主キー全項目を指定してください。',
      );
    const boundKeyCount = params.length;
    if (
      operation === 'delete'
        ? values.length
        : (!counter && !values.length) ||
          (operation === 'update' && values.some(([id]) => tableKey.includes(id)))
    )
      return externalFailure('TableOperator: PostgreSQL更新値が不正です（主キーの変更は未対応）。');
    if (counter && operation !== 'delete') {
      const old = expected?.[counter];
      const next =
        operation === 'insert' ? 0 : old != null && /^-?\d+$/.test(old) ? Number(old) + 1 : NaN;
      if (!Number.isInteger(next) || next < -2147483648 || next > 2147483647)
        return externalFailure('TableEvaluator: 更新カウンターが範囲を超えています。');
      const index = values.findIndex(([id]) => id === counter);
      if (index === -1) values.push([counter, String(next)]);
      else values[index] = [counter, String(next)];
      if (operation === 'insert') insertRows[0] = { ...insertRows[0], [counter]: String(next) };
    }
    const columns = values.map(([id]) => {
      find(id);
      return pgColumn(table, id);
    });
    const bind = (id: string, raw: string | number | boolean | null) =>
      '$' + params.push(parameter(id, raw));
    // Validate and bind every tuple before acquiring a remote transaction.
    const tuples = insertRows.map(
      (row) => '(' + values.map(([id]) => bind(id, row[id]!)).join(', ') + ')',
    );
    const assignments =
      operation === 'update' ? values.map(([id, raw], i) => columns[i] + '=' + bind(id, raw)) : [];
    const { participant, remote } = this.#enlist(target);
    const layout = fields
      .map((field) => pgColumn(table, field.id) + ' AS ' + pgIdentifier(field.id))
      .join(', ');
    return this.#mutate({
      operation,
      evaluator,
      expected,
      beforeWhere: where,
      params,
      boundKeyCount,
      columns,
      tuples,
      assignments,
      layout,
      remote,
      participant,
      functionId,
    });
  }

  #enlist(target: ExternalTarget) {
    if (!target.connection.writable || !this.db.isTransaction || this.#intentLogged)
      return externalFailure('PostgreSQL更新に実行中の書込取引が必要です。');
    const { table } = target;
    let participant = this.#active.get(target.id);
    if (!participant) {
      if (this.#active.size >= 8)
        return externalFailure('TableOperator: 共有取引に参加できるPostgreSQL接続は8件までです。');
      const gid = 'xtea_' + randomUUID().replaceAll('-', '');
      const session = { ...target, tx: gid };
      participant = { target: session, gid, validated: new Set(), changed: 0 };
      this.#active.set(target.id, participant);
      externalQuery(session, 'BEGIN');
      participant.detach = enlistExternal(this.db, this.document.id, target, gid);
      externalQuery(session, 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    }
    const remote = externalTarget(this.db, this.document, table)!;
    if (!participant.validated.has(table.id)) {
      externalQuery(remote, 'LOCK TABLE ONLY ' + remote.from + ' IN ROW EXCLUSIVE MODE');
      const schema = inspectExternalSchema(remote);
      if (
        !schema.safeForWrite ||
        schema.unmanagedColumns ||
        schema.statements.length ||
        schema.errors.length
      )
        return externalFailure(
          'TableOperator: PostgreSQL更新の物理表、制約、トリガーまたは項目を確認してください。',
        );
      participant.validated.add(table.id);
    }
    return { participant, remote };
  }

  nextDetail(target: ExternalTarget, values: RecordValues) {
    const { table } = target;
    const detail = evaluatorDetailRowNoID(table);
    const parents = primaryKey(table).filter((id) => id !== detail);
    if (!detail || !parents.length)
      return externalFailure(table.id + ': 明細内連番には親キーとINTEGERの行番号キーが必要です。');
    assertRuntimeReadFields(this.db, this.document, table, [detail, ...parents]);
    const params = parents.map((id) => boundValue(table, id, values[id] ?? null));
    if (params.some((value) => value === null))
      return externalFailure(table.id + ': 親キーが必要です。');
    const { remote } = this.#enlist(target);
    const row = externalQuery(
      remote,
      'SELECT MAX(' +
        pgColumn(table, detail) +
        ') AS last FROM ONLY ' +
        remote.from +
        ' WHERE ' +
        parents.map((id, i) => pgColumn(table, id) + '=$' + (i + 1)).join(' AND '),
      params,
    ).rows[0];
    const next = BigInt(String(row?.last ?? 0)) + 1n;
    const small = table.fields.find(({ id }) => id === detail)?.type === 'SMALLINT';
    if (next > (small ? 32767n : 2147483647n))
      return externalFailure(table.id + ': 明細内連番が上限に達しています。');
    return String(next);
  }

  #mutate({
    operation,
    evaluator,
    expected,
    beforeWhere: where,
    params,
    boundKeyCount,
    columns,
    tuples,
    assignments,
    layout,
    remote,
    participant,
    functionId,
  }: {
    operation: string;
    evaluator: boolean;
    expected?: RecordValues;
    beforeWhere: string;
    params: SQLInputValue[];
    boundKeyCount: number;
    columns: string[];
    tuples: string[];
    assignments: string[];
    layout: string;
    remote: ExternalTarget;
    participant: Participant;
    functionId: string;
  }) {
    const table = remote.table;
    const before =
      operation === 'insert'
        ? []
        : externalQuery(
            remote,
            'SELECT ' +
              layout +
              ' FROM ONLY ' +
              remote.from +
              ' WHERE ' +
              where +
              ' LIMIT 1001 FOR UPDATE',
            params.slice(0, boundKeyCount),
          ).rows;
    if (before.length > 1000 || (evaluator && before.length > 1))
      return externalFailure('TableOperator: PostgreSQLの更新対象行数が上限を超えています。');
    if (operation !== 'insert' && !before.length) return 0;
    if (
      expected &&
      Object.entries(wireRow(before[0]!)).some(([id, value]) => expected[id] !== value)
    )
      return 0;
    const sql =
      operation === 'insert'
        ? 'INSERT INTO ' + remote.from + ' (' + columns.join(', ') + ') VALUES ' + tuples.join(', ')
        : operation === 'update'
          ? 'UPDATE ONLY ' + remote.from + ' SET ' + assignments.join(', ') + ' WHERE ' + where
          : 'DELETE FROM ONLY ' + remote.from + ' WHERE ' + where;
    const result = externalQuery(remote, sql + ' RETURNING ' + layout, params);
    if (
      result.count !== (operation === 'insert' ? tuples.length : before.length) ||
      result.rows.length !== result.count
    )
      return externalFailure('TableOperator: PostgreSQL更新結果が不正です。');
    const after = operation === 'delete' ? [] : result.rows;
    const stamp = this.db.prepare(version);
    for (const row of result.rows) {
      const keyRow = wireRow(row);
      const key = JSON.stringify(
        primaryKey(table).map((id) =>
          table.fields.find((field) => field.id === id)?.type === 'CHAR'
            ? unpadChar(keyRow[id]!)
            : keyRow[id],
        ),
      );
      stamp.run(this.document.id, table.id, key, randomUUID());
    }
    this.db
      .prepare(audit)
      .run(
        randomUUID(),
        this.document.id,
        functionId,
        'operator-' + operation,
        new Date().toISOString(),
        JSON.stringify({ table: table.id, rows: before.map(wireRow) }),
        JSON.stringify({ table: table.id, rows: after.map(wireRow) }),
      );
    participant.changed += result.count;
    return result.count;
  }

  scope(name: string) {
    const marker = pgIdentifier(name);
    const saved = new Map(
      [...this.#active].map(([id, participant]) => {
        externalQuery(participant.target, 'SAVEPOINT ' + marker);
        return [
          id,
          { participant, changed: participant.changed, validated: new Set(participant.validated) },
        ];
      }),
    );
    return {
      rewind: () => {
        for (const [id, participant] of [...this.#active].reverse()) {
          const prior = saved.get(id);
          if (!prior) {
            this.#active.delete(id);
            this.#closeParticipant(participant);
            continue;
          }
          externalQuery(participant.target, 'ROLLBACK TO SAVEPOINT ' + marker);
          participant.changed = prior.changed;
          participant.validated = new Set(prior.validated);
        }
      },
      release: () => {
        for (const { participant } of saved.values())
          externalQuery(participant.target, 'RELEASE SAVEPOINT ' + marker);
      },
    };
  }

  prepare(main: DatabaseSync) {
    if (this.#intentLogged) externalFailure('外部DB取引を再準備できません。', 409);
    const participants = [...this.#active.keys()]
      .sort()
      .map((id) => this.#active.get(id)!)
      .filter(({ changed }) => changed > 0);
    if (!participants.length) return;
    assertExternalPublicationSettled(main);
    for (const { target, gid } of participants) {
      logExternalIntent(main, this.document.id, target, gid);
      this.#intentLogged = true;
    }
    for (const participant of participants) {
      prepareExternalDecision(main, participant.target, participant.gid);
      participant.prepared = true;
      participant.detach?.();
      participant.detach = undefined;
    }
    this.#prepared = true;
  }

  /** Only after the SQLite transaction has unwound. An ambiguous PREPARE is
   * resolved against the durable receipt, not the adapter error. */
  abortPreparation(main: DatabaseSync) {
    if (!this.#intentLogged) return;
    this.close();
    recoverExternalPublication(main, this.document);
  }

  #closeParticipant(participant: Participant) {
    participant.detach?.();
    if (!participant.prepared) {
      try {
        externalQuery(participant.target, 'ROLLBACK');
      } catch {
        /* Broken connections discard unprepared work; a logged intent owns any ambiguous PREPARE. */
      }
    }
  }

  close() {
    for (const participant of [...this.#active.values()].reverse())
      this.#closeParticipant(participant);
    this.#active.clear();
  }
}
