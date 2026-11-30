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
import {
  operatorInputLimit,
  withGuestOperatorSql,
  type SqlNode,
} from './application-operator-input';
import { parseOperatorWrite, preflightWriteExpressions } from './application-operator-write-sql';
import type { OperatorRequest } from './application-table-operator';
import { boundValue } from './application-record-values';
import { terminalHostError } from './errors';
import { inspectExternalSchema } from './external-schema';
import {
  assertExternalPublicationSettled,
  logExternalIntent,
  prepareExternalDecision,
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

/** Lower a deliberately small raw-write AST to the same bound named request.
 * Authored text never reaches PostgreSQL. The constructor's logical table remains
 * the authorization boundary; physical or cross-database aliases aren't accepted. */
export function lowerExternalWrite(
  input: OperatorRequest,
  target: ExternalTarget,
): OperatorRequest {
  if (!input.sqlText) return input;
  const text = input.sqlText;
  const operation = input.operation.toLowerCase();
  const unsupported = (): never =>
    externalFailure(
      'TableOperator SQL: PostgreSQL更新は単一の論理表、定数の設定とAND等値条件のみ対応しています。',
    );
  const idOf = (value: unknown) => {
    if (typeof value !== 'string') return unsupported();
    const matches = target.table.fields.filter(
      (field) => !field.virtual && field.id.toUpperCase() === value.toUpperCase(),
    );
    if (matches.length !== 1) return unsupported();
    return matches[0]!.id;
  };
  const literal = (node: SqlNode): string | null => {
    if (node.type === 'null') return null;
    if (node.type === 'single_quote_string') return String(node.value).replaceAll("''", "'");
    if (node.type === 'number' && Number.isSafeInteger(node.value)) return String(node.value);
    if (node.type === 'bigint' && /^-?\d+$/.test(String(node.value))) return String(node.value);
    return unsupported();
  };
  return withGuestOperatorSql(
    { kind: 'write', text },
    (tokens) => {
      const words = tokens.map(({ text }) => text.toUpperCase());
      if (
        words[0] !== operation.toUpperCase() ||
        (operation === 'insert' && words[1] !== 'INTO') ||
        (operation === 'delete' && words[1] !== 'FROM')
      )
        return unsupported();
      return parseOperatorWrite(text, operation, unsupported);
    },
    preflightWriteExpressions,
    (ast) => {
      const relation = ast.table?.[0];
      if (
        ast.table?.length !== 1 ||
        !relation ||
        relation.db ||
        relation.as ||
        relation.table?.toUpperCase() !== target.table.id.toUpperCase() ||
        ast.with ||
        ast.returning ||
        ast.orderby ||
        ast.limit ||
        ast.on_duplicate_update ||
        ast.partition ||
        (operation === 'delete' &&
          (ast.from?.length !== 1 ||
            ast.from[0].db ||
            ast.from[0].as ||
            ast.from[0].table !== relation.table))
      )
        return unsupported();
      const keys: OperatorRequest['keys'] = [];
      const values = new Map<string, string | null>();
      function condition(node: SqlNode) {
        if (node.type !== 'binary_expr') return unsupported();
        if (node.operator === 'AND') {
          condition(node.left);
          condition(node.right);
        } else {
          if (
            node.operator !== '=' ||
            node.left?.type !== 'column_ref' ||
            node.left.table ||
            node.left.collate
          )
            return unsupported();
          keys.push({
            field: idOf(node.left.column),
            value: literal(node.right),
            prefix: keys.length ? 'AND' : '',
            postfix: '',
          });
        }
      }
      const assign = (name: unknown, node: SqlNode) => {
        const id = idOf(name);
        if (values.has(id)) return unsupported();
        values.set(id, literal(node));
      };
      if (operation === 'insert') {
        const tuple = ast.values?.values?.[0];
        if (
          ast.where ||
          ast.values?.type !== 'values' ||
          ast.values.values.length !== 1 ||
          tuple?.type !== 'expr_list' ||
          !Array.isArray(ast.columns) ||
          ast.columns.length !== tuple.value.length
        )
          return unsupported();
        ast.columns.forEach((name: unknown, i: number) => assign(name, tuple.value[i]));
      } else {
        if (!ast.where) return unsupported();
        condition(ast.where);
        if (operation === 'update') {
          if (!Array.isArray(ast.set) || !ast.set.length) return unsupported();
          for (const change of ast.set) {
            if (change.table) return unsupported();
            assign(change.column, change.value);
          }
        }
      }
      return {
        operation,
        table: target.table.id,
        keys,
        values: Object.fromEntries(values),
        order: '',
        fields: '',
        distinct: false,
      };
    },
  );
}

const audit = 'INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)';
const version =
  'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token';

/** Session-workspace enlisted transaction. No prepare before the main writer lease,
 * no independent fallback, and no receipt until both participants can commit. */
export class ExternalOperatorEpoch {
  #active?: { target: ExternalTarget; gid: string; detach: () => void };
  #validated = new Set<string>();
  #prepared = false;
  #changed = 0;

  constructor(
    private readonly db: DatabaseSync,
    private readonly document: ModelDocument,
  ) {}

  get changed() {
    return this.#changed;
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
      return this.#write(
        target,
        lowerExternalWrite(input, target),
        functionId,
        literalValues || !!input.sqlText,
        expected,
        evaluator,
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
      table.attributes.UpdateCounter !== '*NONE'
    )
      return externalFailure(
        'TableOperator: PostgreSQL更新には他表参照のない主キー付きテーブルと UpdateCounter=*NONE が必要です。',
      );
    if (!this.db.isTransaction || this.#prepared)
      return externalFailure('TableOperator: PostgreSQL更新に実行中の取引が必要です。');
    const fields = table.fields.filter((field) => !field.virtual);
    const values = Object.entries(input.values ?? {});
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
    const params: SQLInputValue[] = [];
    const ids = new Set<string>();
    const where = input.keys
      .map((key, i) => {
        const id = key.field.trim().replace(/\s*=$/, '');
        if (
          key.postfix.trim() ||
          key.prefix.trim().toUpperCase() !== (i ? 'AND' : '') ||
          ids.has(id) ||
          key.value === null
        )
          return externalFailure(
            'TableOperator: PostgreSQL更新条件は重複しない物理項目のAND等値のみ対応しています。',
          );
        find(id);
        ids.add(id);
        return (
          pgColumn(table, id) + '=$' + params.push(boundValue(table, id, normalize(key.value)))
        );
      })
      .join(' AND ');
    if (
      operation === 'insert'
        ? ids.size ||
          tableKey.some((id) => !values.some(([name, value]) => name === id && value != null))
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
        : !values.length || (operation === 'update' && values.some(([id]) => tableKey.includes(id)))
    )
      return externalFailure('TableOperator: PostgreSQL更新値が不正です（主キーの変更は未対応）。');
    const columns = values.map(([id, raw]) => {
      find(id);
      const bind = '$' + params.push(boundValue(table, id, normalize(raw)));
      return { name: pgColumn(table, id), bind };
    });
    if (this.#active && this.#active.target.id !== target.id)
      return externalFailure('TableOperator: 共有取引に更新で参加できるPostgreSQL接続は1件です。');
    if (!this.#active) {
      const gid = 'xtea_' + randomUUID().replaceAll('-', '');
      const session = { ...target, tx: gid };
      externalQuery(session, 'BEGIN');
      const detach = enlistExternal(this.db, this.document.id, target, gid);
      this.#active = { target: session, gid, detach };
      externalQuery(session, 'SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
    }
    const remote = externalTarget(this.db, this.document, table)!;
    if (!this.#validated.has(table.id)) {
      externalQuery(remote, 'LOCK TABLE ONLY ' + remote.from + ' IN ROW EXCLUSIVE MODE');
      const supported = externalQuery(
        remote,
        `SELECT relkind='r' AND NOT (relhastriggers OR relhasrules OR relrowsecurity OR relhassubclass OR relispartition) AND NOT EXISTS (SELECT 1 FROM pg_catalog.pg_inherits i WHERE i.inhrelid=c.oid) AS ok
        FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=$1 AND c.relname=$2`,
        [remote.connection.schema, remote.name],
      ).rows[0];
      const schema = inspectExternalSchema(remote);
      if (
        !supported?.ok ||
        schema.unmanagedColumns ||
        schema.statements.length ||
        schema.errors.length
      )
        return externalFailure(
          'TableOperator: PostgreSQL更新の物理表、制約、トリガーまたは項目を確認してください。',
        );
      this.#validated.add(table.id);
    }
    const layout = fields
      .map((field) => pgColumn(table, field.id) + ' AS ' + pgIdentifier(field.id))
      .join(', ');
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
        ? 'INSERT INTO ' +
          remote.from +
          ' (' +
          columns.map(({ name }) => name).join(', ') +
          ') VALUES (' +
          columns.map(({ bind }) => bind).join(', ') +
          ')'
        : operation === 'update'
          ? 'UPDATE ONLY ' +
            remote.from +
            ' SET ' +
            columns.map(({ name, bind }) => name + '=' + bind).join(', ') +
            ' WHERE ' +
            where
          : 'DELETE FROM ONLY ' + remote.from + ' WHERE ' + where;
    const result = externalQuery(remote, sql + ' RETURNING ' + layout, params);
    if (
      result.count !== (operation === 'insert' ? 1 : before.length) ||
      result.rows.length !== result.count
    )
      return externalFailure('TableOperator: PostgreSQL更新結果が不正です。');
    const after = operation === 'delete' ? [] : result.rows;
    const stamp = this.db.prepare(version);
    for (const row of result.rows) {
      const keyRow = wireRow(row);
      const key = JSON.stringify(
        tableKey.map((id) => (find(id).type === 'CHAR' ? unpadChar(keyRow[id]!) : keyRow[id])),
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
    this.#changed += result.count;
    return result.count;
  }

  scope(name: string) {
    const target = this.#active?.target;
    if (!target) return;
    const marker = pgIdentifier(name);
    const changed = this.#changed;
    const verified = new Set(this.#validated);
    externalQuery(target, 'SAVEPOINT ' + marker);
    return {
      rewind: () => {
        externalQuery(target, 'ROLLBACK TO SAVEPOINT ' + marker);
        this.#changed = changed;
        this.#validated = new Set(verified);
      },
      release: () => externalQuery(target, 'RELEASE SAVEPOINT ' + marker),
    };
  }

  prepare(main: DatabaseSync) {
    const active = this.#active;
    if (!active || !this.#changed) return;
    assertExternalPublicationSettled(main);
    logExternalIntent(main, this.document.id, active.target, active.gid);
    prepareExternalDecision(main, active.target, active.gid);
    this.#prepared = true;
    active.detach();
  }

  close() {
    const active = this.#active;
    this.#active = undefined;
    if (active) {
      active.detach();
      if (!this.#prepared) {
        try {
          externalQuery(active.target, 'ROLLBACK');
        } catch {
          /* Broken connections discard unprepared work; a logged intent owns any ambiguous PREPARE. */
        }
      }
    }
  }
}
