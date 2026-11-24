import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import {
  compileOperatorRead,
  guestOperatorRelations,
  operatorTables,
  preflightOperatorOrder,
  withOperatorReadAuthorization,
  type OperatorRemoteRead,
} from './application-operator-sql';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { nativeFieldWriteValue } from './application-physical-values';
import { compileOperatorWrite } from './application-operator-write-sql';
import { resolveSubDbTable, subDbSchema } from './subdb';
import {
  driverPromptTrim,
  editorSystemOf,
  unpadChar,
  newField,
  primaryKey,
  nativeBinaryType,
  sqlTypeBinary,
  type ModelDocument,
  type ModelTable,
} from '@xtea/model';
import { assertMainWrite, physicalTable, quoteIdentifier as quote } from './application-store';
import {
  runtimeReadProjection,
  runtimeTableFields,
  assertRuntimeReadFields,
} from './application-reference-table';
import {
  assertGuestOperatorFunctions,
  bindQueryValue,
  characterDeduplicationExpression,
  characterDeduplicationType,
  decimalField,
  orderedExpression,
  operatorComparisonRefusal,
  derbyCharacterOrder,
  derbyNullOrder,
  registerQueryFunctions,
} from './application-sql';
import { isTerminalHostError, terminalHostError } from './errors';
import {
  isOperatorResourceLimit,
  operatorInputLimit,
  withGuestOperatorSql,
  type OperatorInputLabel,
  type SqlInput,
} from './application-operator-input';
import {
  isOperatorRewriteGapRefusal,
  isPositiveOperatorD16Refusal,
  transformTypedOperatorSql,
} from './application-operator-typed-sql';

function scriptOperatorValue(value: string, type?: string) {
  if (type === 'DECIMAL' || type === 'NUMERIC') return { $xteaDecimal: driverPromptTrim(value) };
  if (type === 'CLOB') return { $xteaNativeClob: value };
  if (nativeBinaryType(type ?? ''))
    return { $xteaNativeBytes: value, kind: type === 'BLOB' ? 'blob' : 'bytes' };
  return driverPromptTrim(value);
}

export type OperatorRequest = {
  operation: string;
  table: string;
  keys: { field: string; value: string | number | null; prefix: string; postfix: string }[];
  order: string;
  fields: string;
  distinct: boolean;
  sqlText?: string;
  sqlConstructor?: boolean;
  resolveTable?: boolean;
  renderSql?: boolean;
  additionalWhere?: string;
  values?: Record<string, string | number | boolean | null>;
};

function compileAdditionalWhere<T>(
  fragment: string,
  prefix: string,
  write: boolean,
  compile: (sql: string, input: SqlInput) => T,
): T {
  const body = fragment.replace(/^\s*AND\s+/i, '');
  return compile(prefix + body + ')', {
    kind: 'where',
    text: fragment,
    write,
    statementOffset: prefix.length - (fragment.length - body.length),
  });
}

type OperatorWritePlan = ReturnType<typeof compileOperatorWrite>;
export type OperatorReplay =
  | {
      operation: 'select' | 'count';
      table: string;
      query: ReturnType<typeof compileOperatorRead>;
      params: SQLInputValue[];
    }
  | {
      operation: 'insert' | 'update' | 'delete';
      table: string;
      write: OperatorWritePlan;
      concatenates: boolean;
    };

export function evaluatorReadReplay(sql: {
  query: ReturnType<typeof compileOperatorRead> | null;
}): OperatorReplay {
  const query = sql.query;
  if (!query) throw new Error('TableOperator SQL: 診断SQLがありません。');
  return { operation: 'select', table: query.sources[0] ?? '', query, params: [] };
}

export function executeTableOperator(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
  functionId = '',
  options: {
    literalValues?: boolean;
    /** Evaluator-generated writes own their error/rollback contract, unlike TableOperator.execute. */
    throwWriteFailure?: boolean;
    rawRows?: boolean;
    capture?: (plan: OperatorReplay) => void;
    replay?: OperatorReplay;
    /** Already validated and bound by compileFixedWhere; used only by Evaluator selects. */
    selectPredicate?: { sql: string; params: SQLInputValue[] };
  } = {},
) {
  const replay = options.replay;
  const writeOperation = ['insert', 'update', 'delete'].includes(input.operation.toLowerCase());
  if (
    replay &&
    (input.operation.toLowerCase() !== replay.operation ||
      (!input.sqlConstructor &&
        writeOperation &&
        input.table.toUpperCase() !== replay.table.toUpperCase()))
  )
    throw new Error('TableOperator SQL: 操作種別またはテーブルが一致しません。');
  if ((input.sqlText && !writeOperation) || (replay && 'query' in replay)) {
    registerQueryFunctions(db);
    const query =
      replay && 'query' in replay
        ? replay.query
        : compileOperatorRead(db, document, input.sqlText!);
    // Explicit SQL overrides the operation-name constructor's filters and projections.
    // Authorize the exact prepared statement before it leaves this connection.
    // Execution is isolated: a synchronous SQLite loop cannot be interrupted
    // by the guest VM's deadline or by a JS worker's terminate().
    const nativeColumns = new Map<string, string>();
    let outputColumns: {
      name: string;
      table: string | null;
      column: string | null;
      database: string | null;
    }[] = [];
    withOperatorReadAuthorization(
      db,
      document,
      () => {
        const statement = db.prepare(query.sql);
        outputColumns = statement.columns();
        if (new Set(outputColumns.map((c) => c.name.toLowerCase())).size !== outputColumns.length)
          throw new Error('TableOperator SQL: 同名の取得列には別名を指定してください。');
      },
      query.ctes,
      undefined,
      query.remote.length ? query.remote : undefined,
    );
    // Resolve physical owners only after the read authorizer is removed; schema
    // inspection inside the authorized callback is intentionally prohibited.
    for (const [index, column] of outputColumns.entries()) {
      if (!column.table || !column.column) {
        if (
          (query.decimalByPosition?.length === outputColumns.length &&
            query.decimalByPosition[index]) ||
          query.decimalByName.has(column.name.toUpperCase())
        )
          nativeColumns.set(column.name, 'DECIMAL');
        continue;
      }
      const table = query.remote.length
        ? (query.remote.find(
            (item) => item.schema === column.database && item.physical === column.table,
          )?.table ??
          document.tables.find(
            (item) =>
              item.attributes.DB &&
              subDbSchema(document.id, item.attributes.DB) === column.database &&
              (item.attributes.ModuleID || item.id) === column.table,
          ))
        : document.tables.find(
            (item) =>
              !item.attributes.DB && physicalTable(db, document.id, item.id) === column.table,
          );
      const field = table?.fields.find((item) => item.id === column.column);
      if (field) nativeColumns.set(column.name, field.type);
      else if (query.decimalByName.has(column.name.toUpperCase()))
        nativeColumns.set(column.name, 'DECIMAL');
    }
    const rows = runBoundedOperatorRead(
      db,
      query.sql,
      replay && 'query' in replay ? replay.params : [],
      [...new Set(query.remote.map((item) => item.schema))],
    );
    // The constructor/operation name, not the SELECT projection, determines
    // whether the original operator returns a scalar Count or a result set.
    if (input.operation.toLowerCase() === 'count')
      return Number(Object.values(rows[0] ?? {})[0] ?? 0);
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          value === null
            ? options.rawRows
              ? null
              : ''
            : options.rawRows
              ? value
              : scriptOperatorValue(value, nativeColumns.get(key)),
        ]),
      ),
    );
  }
  const operation = input.operation.toLowerCase();
  if (writeOperation) {
    // Input limits precede table resolution: an oversized write operand must
    // refuse terminally before an ordinary missing-table error can be caught.
    operatorInputLimit('SQL', input.sqlText?.length ?? 0);
    operatorInputLimit('addWhere', input.additionalWhere?.length ?? 0);
    operatorInputLimit('keys', input.keys.length);
    operatorInputLimit('values', Object.keys(input.values ?? {}).length);
  }
  if (!['select', 'count', 'insert', 'update', 'delete'].includes(operation))
    throw terminalHostError(
      new Error('TableOperatorの操作はまだ実装されていません: ' + input.operation),
    );
  // Resolve SQL constructors from the validated AST, never a guest regex:
  // quoted identifiers and SQLite's case-insensitive names are legal here.
  const explicit =
    replay && 'write' in replay
      ? replay.write
      : input.sqlText && writeOperation
        ? compileOperatorWrite(db, document, input.sqlText, operation)
        : null;
  if (input.resolveTable && explicit) return explicit.table.id;
  if (
    explicit &&
    !input.sqlConstructor &&
    explicit.table.id.toUpperCase() !== input.table.toUpperCase()
  )
    throw new Error('TableOperator SQL: 操作対象テーブルが一致しません。');
  const table = explicit?.table ?? document.tables.find((item) => item.id === input.table);
  if (!table) throw new Error('テーブルがありません: ' + input.table);
  if (input.order) preflightOperatorOrder(db, document, table, input.order);
  const compiledExtra =
    input.additionalWhere && !writeOperation
      ? compileAdditionalWhere(
          input.additionalWhere,
          `SELECT 1 FROM ${quote(table.id)} WHERE (`,
          false,
          (sql, origin) => compileOperatorRead(db, document, sql, origin),
        )
      : null;
  const extraWrite =
    input.additionalWhere && writeOperation && !explicit
      ? compileAdditionalWhere(
          input.additionalWhere,
          `DELETE FROM ${quote(table.id)} WHERE (`,
          true,
          (sql, origin) => compileOperatorWrite(db, document, sql, 'delete', origin),
        )
      : null;
  if (writeOperation) assertMainWrite(db, document.id, table, 'TableOperator');
  const remote =
    !writeOperation && table.attributes.DB ? resolveSubDbTable(db, document, table) : null;
  const from = remote
    ? remote.from + ' AS ' + quote(table.id)
    : quote(physicalTable(db, document.id, table.id));
  const physicalFields = table.fields.filter((item) => !item.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (
    counter !== '*NONE' &&
    !physicalFields.some((item) => item.id === counter) &&
    (remote
      ? remote.columns.includes(counter)
      : db
          .prepare('PRAGMA table_info(' + from + ')')
          .all()
          .some((column) => column.name === counter))
  )
    physicalFields.push({
      ...newField(counter, counter),
      type: 'INTEGER',
      size: 10,
      nullable: false,
    });
  const field = (id: string) => {
    const found = physicalFields.find((item) => item.id === id);
    if (!found) throw new Error('物理項目がありません: ' + id);
    return found;
  };
  registerQueryFunctions(db);
  const params: SQLInputValue[] = [];
  let expectingValue = true,
    depth = 0;
  function fragment(text: string) {
    if (!/^(?:\s|\(|\)|\bAND\b|\bOR\b)*$/i.test(text))
      throw new Error('TableOperatorの条件接続にはAND・OR・括弧だけを指定できます。');
    const tokens = text.toUpperCase().match(/AND|OR|[()]/g) ?? [];
    for (const token of tokens) {
      if (token === '(' && expectingValue) {
        depth++;
        continue;
      }
      if (token === ')' && !expectingValue && depth > 0) {
        depth--;
        continue;
      }
      if ((token === 'AND' || token === 'OR') && !expectingValue) {
        expectingValue = true;
        continue;
      }
      throw new Error('TableOperatorの条件式の順序・括弧を確認してください。');
    }
    return tokens.join(' ');
  }
  const renderedConditions: string[] = [];
  const sqlLiteral = (value: SQLInputValue | null) =>
    value === null
      ? 'NULL'
      : ArrayBuffer.isView(value)
        ? "X'" + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex') + "'"
        : "'" + String(value).replaceAll("'", "''") + "'";
  const conditions = (input.sqlText && writeOperation ? [] : input.keys).map((key) => {
    const prefix = fragment(key.prefix);
    if (!expectingValue) throw new Error('TableOperatorの条件の間にANDまたはORが必要です。');
    const match = /^(.+?)\s*(<=|>=|<>|!=|=|<|>|\bLIKE)$/i.exec(key.field.trim());
    const column = field((match?.[1] ?? key.field).trim());
    const operator = match?.[2]?.toUpperCase() ?? '=';
    const name = quote(column.id);
    let value = key.value === null ? null : String(key.value);
    // Legacy quoted literals are decoded as values, never forwarded as SQL expressions.
    if (!options.literalValues && value && /^'(?:[^']|'')*'$/.test(value))
      value = value.slice(1, -1).replaceAll("''", "'");
    if (['DATE', 'TIME', 'TIMESTAMP'].includes(column.type) && value?.trim() === '') value = null;
    let condition: string;
    if (value === null) {
      if (!['=', '!=', '<>'].includes(operator))
        throw new Error('NULLの比較は等号・不等号で指定してください。');
      condition = name + (operator === '=' ? ' IS NULL' : ' IS NOT NULL');
    } else if (operator === 'LIKE') {
      const refusal = operatorComparisonRefusal(column.type, operator);
      if (refusal) throw terminalHostError(new Error('TableOperator SQL: ' + refusal));
      if (!['CHAR', 'VARCHAR', 'TEXT'].includes(column.type))
        throw new Error('LIKEは文字項目で使用してください。');
      // GLOB keeps SQL-standard case-sensitive matching; escape its extra metacharacters.
      const pattern = [...value]
        .map((char) => ({ '%': '*', _: '?', '*': '[*]', '?': '[?]', '[': '[[]' })[char] ?? char)
        .join('');
      params.push(pattern);
      condition = name + ' GLOB ?';
    } else {
      const refusal = operatorComparisonRefusal(column.type, operator);
      if (refusal) throw terminalHostError(new Error('TableOperator SQL: ' + refusal));
      params.push(bindQueryValue(column, value));
      condition = sqlTypeBinary(column.type)
        ? `xtea_sql_binary_compare(${name}, ?) ${operator} 0`
        : characterDeduplicationType(column.type)
          ? `xtea_sql_compare('string', ${name}, ?) ${operator} 0`
          : orderedExpression(column, name) + ' ' + operator + ' ' + orderedExpression(column, '?');
    }
    expectingValue = false;
    const postfix = fragment(key.postfix);
    renderedConditions.push(
      prefix +
        ' ' +
        name +
        (value === null
          ? operator === '='
            ? ' IS NULL'
            : ' IS NOT NULL'
          : ' ' +
            (operator === 'LIKE' ? 'GLOB' : operator) +
            ' ' +
            sqlLiteral(params[params.length - 1]!)) +
        ' ' +
        postfix,
    );
    return prefix + ' ' + condition + ' ' + postfix;
  });
  if (depth || (conditions.length && expectingValue))
    throw new Error('TableOperatorの条件式が完結していません。');
  const extra = compiledExtra?.sql ?? '';
  const where =
    conditions.length || extra
      ? ' WHERE ' +
        [
          conditions.join(' '),
          extra && '(' + extra.slice(extra.toUpperCase().indexOf(' WHERE ') + 7) + ')',
        ]
          .filter(Boolean)
          .join(' AND ')
      : '';
  if (options.selectPredicate?.sql && operation !== 'select')
    throw new Error('追加条件は検索だけに指定できます。');
  const selectWhere = options.selectPredicate?.sql
    ? ' WHERE ' +
      (where ? '(' + where.slice(7) + ') AND ' : '') +
      '(' +
      options.selectPredicate.sql +
      ')'
    : where;
  const selectParams = options.selectPredicate?.sql
    ? [...params, ...options.selectPredicate.params]
    : params;
  if (operation === 'insert' || operation === 'update' || operation === 'delete') {
    if (!input.renderSql && !db.isTransaction)
      throw new Error('TableOperatorの更新には実行中のトランザクションが必要です。');
    if (input.fields || input.order || input.distinct)
      throw new Error('更新操作に取得列や並べ替えは指定できません。');
    const writeWhere = explicit
      ? explicit.where
      : extraWrite?.where
        ? where
          ? ' WHERE (' + where.slice(7) + ') AND (' + extraWrite.where.slice(7) + ')'
          : extraWrite.where
        : where;
    const entries = explicit ? [] : Object.entries(input.values ?? {});
    if (!explicit && operation === 'insert' && input.keys.length)
      throw new Error('Insertには検索キーではなくsetValueOfで値を指定してください。');
    if (!explicit && operation === 'delete' && entries.length)
      throw new Error('Deleteには更新値を指定できません。');
    if (!explicit && operation !== 'delete' && !entries.length)
      throw new Error('登録・更新する値を指定してください。');
    const bound = entries.map(([id, raw]) => {
      const column = field(id);
      let value = raw === null ? null : String(raw);
      if (!options.literalValues && value && /^'(?:[^']|'')*'$/.test(value))
        value = value.slice(1, -1).replaceAll("''", "'");
      else if (!options.literalValues && table.fields.some((field) => field.id === column.id))
        value = nativeFieldWriteValue(column, value);
      if (['DATE', 'TIME', 'TIMESTAMP'].includes(column.type) && value?.trim() === '') value = null;
      if (!options.literalValues && value === 'CURRENT_TIMESTAMP' && column.type === 'TIMESTAMP')
        value = new Date().toISOString().replace('T', ' ').replace('Z', '');
      return value === null ? null : bindQueryValue(column, value);
    });
    const sql =
      explicit?.sql ??
      (operation === 'insert'
        ? `INSERT INTO ${from} (${entries.map(([id]) => quote(id)).join(',')}) VALUES (${entries.map(() => '?').join(',')})`
        : operation === 'update'
          ? `UPDATE ${from} SET ${entries.map(([id]) => quote(id) + ' = ?').join(',')}${writeWhere}`
          : 'DELETE FROM ' + from + writeWhere);
    if (input.renderSql) {
      options.capture?.({
        operation,
        table: table.id,
        write: { table, sql, params: bound, where: writeWhere, whereParams: params },
        concatenates: !!input.additionalWhere?.includes('||'),
      });
      const renderedWhere = [
        renderedConditions.join(' '),
        extraWrite ? input.additionalWhere!.replace(/^\s*AND\s+/i, '') : '',
      ]
        .filter(Boolean)
        .map((s) => '(' + s + ')')
        .join(' AND ');
      const suffix = renderedWhere ? ' WHERE ' + renderedWhere : '';
      const names = entries.map(([id]) => quote(field(id).id));
      const values = bound.map(sqlLiteral);
      return operation === 'insert'
        ? `INSERT INTO ${quote(table.id)} (${names.join(', ')}) VALUES (${values.join(', ')})`
        : operation === 'update'
          ? `UPDATE ${quote(table.id)} SET ${names.map((id, i) => id + ' = ' + values[i]).join(', ')}${suffix}`
          : `DELETE FROM ${quote(table.id)}${suffix}`;
    }
    const wire = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).map(([id, value]) => [
          id,
          value == null
            ? null
            : value instanceof Uint8Array
              ? Buffer.from(value).toString('base64')
              : String(value),
        ]),
      );
    const started = Date.now();
    const checkDeadline = () => {
      if (Date.now() - started > 5_000)
        throw terminalHostError(new Error('TableOperatorの更新実行時間が上限を超えました。'));
    };
    // SQLite's synchronous API has no progress handler. Bound the database
    // itself as well as checking time and bytes between iterator steps; never
    // call .all() before validating the transfer budget.
    const pages = Number(db.prepare('PRAGMA page_count').get()!.page_count);
    const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size);
    if (pages * pageSize > 128_000_000)
      throw terminalHostError(new Error('TableOperatorのDBがリソース制限を超えました。'));
    const collect = (iterator: Iterable<Record<string, unknown>>, label: string) => {
      const rows: Record<string, string | null>[] = [];
      let bytes = 2; // JSON array brackets; each row adds one comma except the first.
      for (const raw of iterator) {
        checkDeadline();
        if (
          Object.values(raw).some(
            (value) =>
              (typeof value === 'string' &&
                value.length >
                  (label === '更新対象' &&
                  (input.sqlText?.includes('||') ||
                    (replay && 'write' in replay && replay.concatenates))
                    ? 4_000_000
                    : 16_000_000)) ||
              (value instanceof Uint8Array && value.byteLength > 12_000_000),
          )
        )
          throw terminalHostError(
            new Error('TableOperatorの' + label + 'がリソース制限を超えました。'),
          );
        const row = wire(raw) as Record<string, string | null>;
        bytes += JSON.stringify(row).length + (rows.length ? 1 : 0);
        if (rows.length >= 100_000 || bytes > 16_000_000)
          throw terminalHostError(
            new Error('TableOperatorの' + label + 'がリソース制限を超えました。'),
          );
        rows.push(row);
      }
      checkDeadline();
      return rows;
    };
    const rowidColumn = ['rowid', '_rowid_', 'oid'].find(
      (id) => !physicalFields.some((f) => f.id.toLowerCase() === id),
    );
    if (!rowidColumn) throw new Error('TableOperator: 行識別子を解決できません。');
    const rowidAlias = '__xtea_rowid_' + randomUUID().replaceAll('-', '');
    const rowids: SQLInputValue[] = [];
    const read =
      operation === 'insert'
        ? null
        : db.prepare(
            'SELECT ' +
              rowidColumn +
              ' AS ' +
              quote(rowidAlias) +
              ', ' +
              runtimeReadProjection(db, document, table) +
              ' FROM ' +
              from +
              writeWhere,
          );
    read?.setReadBigInts(true);
    const before = read
      ? collect(
          (function* () {
            for (const raw of read.iterate(...(explicit?.whereParams ?? params))) {
              const { [rowidAlias]: rowid, ...record } = raw;
              rowids.push(rowid as SQLInputValue);
              yield record;
            }
          })(),
          '更新対象',
        )
      : [];
    // A caught statement failure must not leave a partial history/version update behind.
    db.exec('SAVEPOINT xtea_operator');
    try {
      // SQLite materializes the entire RETURNING result before yielding its first
      // row. Execute one selected row/VALUES tuple per step inside one SAVEPOINT;
      // no bulk DML can allocate an unbounded result before our budget check.
      const single =
        operation === 'insert'
          ? sql
          : sql.slice(0, writeWhere ? -writeWhere.length : undefined) +
            ' WHERE ' +
            rowidColumn +
            ' = ?';
      const returning = ' RETURNING ' + runtimeReadProjection(db, document, table);
      const statement = explicit?.insertRows ? null : db.prepare(single + returning);
      statement?.setReadBigInts(true);
      const rows = collect(
        (function* () {
          if (operation === 'insert') {
            if (explicit?.insertRows) {
              for (const tuple of explicit.insertRows) {
                checkDeadline();
                const one = db.prepare(tuple.sql + returning);
                one.setReadBigInts(true);
                yield* one.iterate(...tuple.params);
              }
            } else {
              checkDeadline();
              yield* statement!.iterate(...(explicit?.params ?? bound));
            }
          } else {
            for (const rowid of rowids) {
              checkDeadline();
              yield* statement!.iterate(...(explicit?.params ?? bound), rowid);
            }
          }
        })(),
        '更新結果',
      );
      const after = operation === 'delete' ? [] : rows;
      for (const row of [...before, ...after]) {
        checkDeadline();
        const key = JSON.stringify(
          primaryKey(table).map((id) =>
            field(id).type === 'CHAR' && row[id] != null ? unpadChar(row[id]) : (row[id] ?? null),
          ),
        );
        db.prepare(
          'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
        ).run(document.id, table.id, key, randomUUID());
      }
      if (rows.length)
        db.prepare('INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          randomUUID(),
          document.id,
          functionId,
          'operator-' + operation,
          new Date().toISOString(),
          JSON.stringify({ table: table.id, rows: before }),
          JSON.stringify({ table: table.id, rows: after }),
        );
      checkDeadline();
      db.exec('RELEASE xtea_operator');
      return rows.length;
    } catch (error) {
      db.exec('ROLLBACK TO xtea_operator; RELEASE xtea_operator');
      // XFTableOperator.execute returns -1 for a rejected SQL write; it does not
      // cancel the owner. Restrict this to SQLite constraint failures: policy,
      // compilation, resource and transaction failures must remain visible errors.
      if (
        !options.throwWriteFailure &&
        error instanceof Error &&
        'errcode' in error &&
        typeof error.errcode === 'number' &&
        (error.errcode & 0xff) === 19
      )
        return -1;
      throw error;
    }
  }
  if (operation === 'count') {
    const sql = 'SELECT COUNT(*) AS n FROM ' + from + where;
    const authorized = remote
      ? ({
          schema: remote.schema,
          physical: remote.physical,
          fields: physicalFields.map((field) => field.id),
        } satisfies OperatorRemoteRead)
      : undefined;
    withOperatorReadAuthorization(
      db,
      document,
      () => db.prepare(sql),
      compiledExtra?.ctes ?? [],
      undefined,
      authorized,
    );
    if (options.capture) {
      options.capture({
        operation,
        table: table.id,
        query: {
          sql,
          ctes: compiledExtra?.ctes ?? [],
          sources: [table.id],
          remote: remote ? [{ ...authorized!, table }] : [],
          decimalByName: new Set(),
          decimalByPosition: [],
        },
        params,
      });
      return null;
    }
    return Number(
      runBoundedOperatorRead(db, sql, params, remote ? [remote.schema] : [])[0]?.n ?? 0,
    );
  }
  const readable = new Set(
    runtimeTableFields(db, document, { ...table, fields: physicalFields }).map((field) => field.id),
  );
  const selected = input.fields
    ? input.fields.split(',').map((id) => field(id.trim()))
    : physicalFields.filter((field) => readable.has(field.id));
  assertRuntimeReadFields(
    db,
    document,
    table,
    selected.map((field) => field.id),
  );
  if (new Set(selected.map((item) => item.id)).size !== selected.length)
    throw new Error('取得する項目が重複しています。');
  if (input.distinct)
    for (const column of selected) {
      const refusal = operatorComparisonRefusal(column.type, 'SELECT DISTINCT');
      if (refusal)
        throw terminalHostError(
          new Error(
            `TableOperator SQL: ${refusal}（位置 ${Math.max(0, input.fields.indexOf(column.id)) + 1}、DISTINCT取得項目）`,
          ),
        );
    }
  // The projected alias has RTRIM equality, not SQLChar order. Supply an
  // independent UTF-16, blank-padded key for explicit ordering and tie breaks.
  const orderValue = (column: (typeof selected)[number], descending = false) => {
    const refusal = operatorComparisonRefusal(column.type, 'ORDER BY');
    if (refusal)
      throw terminalHostError(
        new Error(
          `TableOperator SQL: ${refusal}（位置 ${Math.max(0, input.order?.indexOf(column.id) ?? 0) + 1}、ORDER BY）`,
        ),
      );
    const name = quote(column.id);
    const value = characterDeduplicationType(column.type)
      ? derbyCharacterOrder(
          name,
          (fn, kind, width, value) => `${fn}('${kind}', ${width}, ${value})`,
        )
      : orderedExpression(column, name);
    return value + (descending ? ' DESC' : ' ASC') + ' NULLS ' + derbyNullOrder(descending);
  };
  const order = input.order
    ? input.order.split(/[,;]/).map((entry) => {
        const match = /^(.*?)(?:\s+(ASC|DESC)|\((A|D)\))?$/i.exec(entry.trim())!;
        const column = field(match[1]!.trim());
        if (input.distinct && !selected.some((item) => item.id === column.id))
          throw new Error('DISTINCTの並べ替えには取得項目を指定してください。');
        return orderValue(column, /^(DESC|D)$/i.test(match[2] ?? match[3] ?? ''));
      })
    : [];
  // Stable iteration for equal sort values; DISTINCT must not accidentally include primary keys.
  order.push(
    ...(input.distinct ? selected.map((item) => item.id) : primaryKey(table)).map((id) =>
      orderValue(field(id)),
    ),
  );
  const sql =
    'SELECT ' +
    (input.distinct ? 'DISTINCT ' : '') +
    selected
      .map((item) => {
        const name = quote(item.id);
        if (!input.distinct) return name;
        if (characterDeduplicationType(item.type))
          return characterDeduplicationExpression(name) + ' AS ' + name;
        if (!decimalField(item)) return name;
        const zero = '0' + (item.scale ? '.' + '0'.repeat(item.scale) : '');
        return (
          'CASE WHEN ' +
          orderedExpression(item, name) +
          " = '1' THEN '" +
          zero +
          "' ELSE " +
          name +
          ' END AS ' +
          name
        );
      })
      .join(', ') +
    ' FROM ' +
    from +
    selectWhere +
    (order.length ? ' ORDER BY ' + order.join(', ') : '');
  const authorized = remote
    ? ({
        schema: remote.schema,
        physical: remote.physical,
        fields: physicalFields.map((field) => field.id),
      } satisfies OperatorRemoteRead)
    : undefined;
  withOperatorReadAuthorization(
    db,
    document,
    () => db.prepare(sql),
    compiledExtra?.ctes ?? [],
    undefined,
    authorized,
  );
  if (options.capture) {
    options.capture({
      operation: 'select',
      table: table.id,
      query: {
        sql,
        ctes: compiledExtra?.ctes ?? [],
        sources: [table.id],
        remote: remote ? [{ ...authorized!, table }] : [],
        decimalByName: new Set(
          physicalFields
            .filter((field) => ['DECIMAL', 'NUMERIC'].includes(field.type))
            .map((field) => field.id.toUpperCase()),
        ),
        decimalByPosition: [],
      },
      params: selectParams,
    });
    return null;
  }
  const rows = runBoundedOperatorRead(db, sql, selectParams, remote ? [remote.schema] : []);
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value === null
          ? options.rawRows
            ? null
            : ''
          : options.rawRows
            ? value
            : scriptOperatorValue(value, selected.find((item) => item.id === key)?.type),
      ]),
    ),
  );
}

// ---------------------------------------------------------------------------
// FIX-1124b stage 1a — private constructor/policy origin matrix.
//
// Decides, before a guest construction could be reported as successful, what
// the original XFTableOperator constructor would have done. PRIVATE in this
// stage: nothing in the shipped public path calls it (the public switch is
// stage 12), so the guest constructor in application-script-environment.ts and
// both factory spellings (instance/session) keep today's behavior.
//
// Review r2 pipeline, applied to every native (a) candidate in this order:
//   1. resource quotas for reads AND writes (the shared lexer pre-guards with
//      the statement's own semantics, including the write preflight's
//      concatenation budget);
//   2. authorization over the actual relation references of the statement
//      (quoted identifiers, CTE bodies and subqueries included, never string
//      literals) plus the protected internal helper namespace;
//   3. positive D16 proof over the one shared parse in classification mode —
//      unresolved types are recorded and the check continues, and only a
//      positively proven resolved-type refusal counts (the ORDER BY rewrite
//      gap keeps its own origin); no physical resolution and no attach;
//   4. the construction decision (a)/(b) from Java's text extraction.
// Outcome order (FIX-1124b design §3): (c) refusal keeps its existing terminal
//       provenance and precedes the native null; (a) constructor-failure is the
//       factory catch returning null (Session.java:3759–3774 returns null with
//       no owner transition); (b) constructed — anything failing later belongs
//       to execute (FIX-1124c stages 1b–1c), never to this classifier.
// ---------------------------------------------------------------------------

export type TableOperatorConstructionForm =
  /** Named overload createTableOperator(operation, tableID): the operation is merely stored. */
  | { kind: 'named'; operation: string; tableId: string }
  /** SQL-text overload createTableOperator(sqlText), including string copies of replay text. */
  | { kind: 'sql'; text: string }
  /** Verified replay carrier (application-sql-replay.ts bridge): keeps host provenance. */
  | { kind: 'replay'; operation: string; table: string };

export type TableOperatorConstructionReceiver = 'owner' | 'session';

export type TableOperatorConstructionRequest = {
  receiver: TableOperatorConstructionReceiver;
  form: TableOperatorConstructionForm;
  /** Neutral setOrderBy length preflight (UTF-16 units), applied to reads, writes
   *  and unresolved direct requests alike: 100,000 passes, 100,001 is terminal. */
  orderByLength?: number;
};

export type TableOperatorConstruction =
  | {
      outcome: 'refusal';
      receiver: TableOperatorConstructionReceiver;
      /** quota = admission/resource limit; authorization = protected root or
       *  protected internal helper namespace; d16 = positively proven
       *  unsupported form of a resolved type; rewrite-gap = a known type and
       *  position with no rewrite expression (own origin, review r2). */
      kind: 'quota' | 'authorization' | 'd16' | 'rewrite-gap';
      error: Error;
    }
  | {
      outcome: 'constructor-failure';
      receiver: TableOperatorConstructionReceiver;
      reason: 'unknown-table' | 'missing-db' | 'unrecognized-statement' | 'extraction-bounds';
      diagnostic: string;
    }
  | {
      outcome: 'constructed';
      receiver: TableOperatorConstructionReceiver;
      operation: string;
      tableId: string;
      moduleId: string;
      database: { kind: 'local' } | { kind: 'sub'; id: string };
    };

type SqlExtraction =
  | {
      kind: 'statement';
      operation: 'SELECT' | 'COUNT' | 'INSERT' | 'UPDATE' | 'DELETE';
      tableId: string;
    }
  | { kind: 'bounds' }
  | { kind: 'none' };

/** Java's purely textual extraction (XFTableOperator.java:116–171): prefix
 * recognition on the uppercased text (trailing space required, no trim), the
 * token bounded by the next space in the original text (end of text when
 * absent) and taken from the uppercased text — except the nested `FROM (`
 * fallback, which searches the next " FROM " from pos1+1 and reads the
 * original text without uppercasing. No quoting, no trimming and no AST
 * substitution: a successful parser's first relation never replaces this. */
function extractSqlTableOperatorForm(text: string): SqlExtraction {
  const upper = text.toUpperCase();
  const bound = (pos1: number) => {
    const pos2 = text.indexOf(' ', pos1);
    return pos2 < 0 ? text.length : pos2;
  };
  // Java String.substring throws when the range is inverted or past the end;
  // the factory catch turns that into the same null as any other failure.
  const cut = (source: string, pos1: number, pos2: number): string | null =>
    pos1 > pos2 || pos1 > source.length || pos2 > source.length
      ? null
      : source.substring(pos1, pos2);
  if (upper.startsWith('SELECT ')) {
    const operation = upper.startsWith('SELECT COUNT(*)') ? 'COUNT' : 'SELECT';
    const pos1 = upper.indexOf(' FROM ') + 6;
    let token = cut(upper, pos1, bound(pos1));
    if (token !== null && token.startsWith('(')) {
      const nested = upper.indexOf(' FROM ', pos1 + 1) + 6;
      token = cut(text, nested, bound(nested));
    }
    return token === null ? { kind: 'bounds' } : { kind: 'statement', operation, tableId: token };
  }
  for (const [operation, keyword] of [
    ['INSERT', 'INSERT INTO '],
    ['UPDATE', 'UPDATE '],
    ['DELETE', 'DELETE FROM '],
  ] as const) {
    if (!upper.startsWith(operation + ' ')) continue;
    const pos1 = upper.indexOf(keyword) + keyword.length;
    const token = cut(upper, pos1, bound(pos1));
    return token === null ? { kind: 'bounds' } : { kind: 'statement', operation, tableId: token };
  }
  return { kind: 'none' };
}

/** Existing admission limits keep their terminal provenance; capture the
 * refusal object instead of throwing so the classifier can report outcome (c). */
function constructionQuota(label: OperatorInputLabel, length: number): Error | undefined {
  try {
    operatorInputLimit(label, length);
  } catch (error) {
    return error as Error;
  }
  return undefined;
}

/** Real syntax failures of the shared parse, marked structurally through the
 * transform's injectable syntax callback. Parser inability is never a policy
 * hit (design §3: not generic parser inability); the blanket terminal tag the
 * syntax callback applies today stays a public behavior that stage 1b splits. */
class ConstructionSyntaxError extends Error {}

/** Protected host roots: SQLite internal objects and the platform's own
 * management tables. They are never definition tables, so a guest request
 * naming one is an authorization refusal (design §3 outcome 1: protected
 * roots/schema are authorized before probing definitions), never a miss. */
function protectedConstructionRoot(name: string): boolean {
  return /^sqlite_/i.test(name) || /^xtea_/i.test(name);
}

/** RV-OC1A-08: the shared lexer pre-guards with the statement's own semantics —
 * write-prefixed statements get the write preflight's limits, including the
 * concatenation budget — for reads AND writes. Runs before any definition
 * probe, for every (a) candidate; no parse, no compile, no execution. */
function constructionResourceQuota(
  text: string,
  write: boolean,
): { kind: 'quota'; error: Error } | undefined {
  try {
    withGuestOperatorSql(
      write ? { kind: 'write', text, write: true } : { kind: 'read', text },
      () => null,
      () => undefined,
      () => null,
    );
  } catch (error) {
    if (isTerminalHostError(error)) return { kind: 'quota', error: error as Error };
  }
  return undefined;
}

/** RV-OC1A-03: authorization over the ACTUAL relation references of the
 * statement — quoted identifiers, CTE bodies and subqueries included, never
 * string literals — plus the protected internal helper namespace. Runs after
 * the quotas, before the D16 proof. Definition-level only: no physical
 * resolution and no attach. Java's extraction is never used here. */
function constructionAuthorization(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
): { kind: 'authorization'; error: Error } | undefined {
  let tables: ReadonlyMap<string, ModelTable>;
  try {
    tables = operatorTables(db, document);
  } catch {
    return undefined;
  }
  for (const relation of guestOperatorRelations(text))
    if (!tables.has(relation) && protectedConstructionRoot(relation))
      return {
        kind: 'authorization',
        error: terminalHostError(
          new Error('TableOperator SQL: 保護された内部表 ' + relation + ' は指定できません。'),
        ),
      };
  try {
    assertGuestOperatorFunctions(db, text);
  } catch (error) {
    if (isTerminalHostError(error)) return { kind: 'authorization', error: error as Error };
  }
  return undefined;
}

/** RV-OC1A-01: positive D16 proof. ONE shared parse through the pre-guards,
 * the shared normalization and the definition-level typed checks, in
 * classification mode: unresolved scopes or types are recorded and the check
 * continues, so an independent, decidable refusal elsewhere still wins; only a
 * positively proven resolved-type refusal counts as D16, and the ORDER BY
 * rewrite gap keeps its own origin. Read-prefixed statements only (writes have
 * no read-form D16 at construction). No physical resolution, no attach. */
function certainD16Refusal(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
): { kind: 'quota' | 'd16' | 'rewrite-gap'; error: Error } | undefined {
  let tables: ReadonlyMap<string, ModelTable>;
  try {
    tables = operatorTables(db, document);
  } catch {
    return undefined;
  }
  try {
    transformTypedOperatorSql(document, text, tables, false, undefined, {
      input: { kind: 'read', text },
      validate: () => {
        if (!/^\s*(?:SELECT|WITH)\b/i.test(text))
          throw new Error('TableOperator SQL: SELECT読取のみ対応します。');
      },
      syntax: () => {
        throw new ConstructionSyntaxError();
      },
      policy: { onUnresolved: () => undefined },
    });
  } catch (error) {
    if (error instanceof ConstructionSyntaxError) return undefined;
    if (!isTerminalHostError(error)) return undefined;
    if (isOperatorResourceLimit(error)) return { kind: 'quota', error };
    if (isPositiveOperatorD16Refusal(error)) return { kind: 'd16', error };
    if (isOperatorRewriteGapRefusal(error)) return { kind: 'rewrite-gap', error };
    // Any other terminal error is not proof of a certain D16 policy hit.
  }
  return undefined;
}

/** Every native (a) candidate passes the certain refusal layers in order
 * (review r2 pipeline): 1. resource quotas for reads and writes, 2.
 * authorization over the actual relations, 3. positive D16 proof over the one
 * shared parse, 4. only then does the native null stand. */
function certainRefusalConstruction(
  db: DatabaseSync,
  document: ModelDocument,
  receiver: TableOperatorConstructionReceiver,
  text: string,
  write: boolean,
  candidate: TableOperatorConstruction,
): TableOperatorConstruction {
  const quota = constructionResourceQuota(text, write);
  if (quota) return { outcome: 'refusal', receiver, ...quota };
  const authorization = constructionAuthorization(db, document, text);
  if (authorization) return { outcome: 'refusal', receiver, ...authorization };
  if (!write) {
    const certain = certainD16Refusal(db, document, text);
    if (certain) return { outcome: 'refusal', receiver, ...certain };
  }
  return candidate;
}

/** Session.getTableElement (Session.java:4343–4354): the first table whose ID
 * equals the request, case-sensitively. A physical ModuleID is not an ID. */
function resolveConstructionTable(document: ModelDocument, tableId: string) {
  return document.tables.find((table) => table.id === tableId);
}

/** XFTableOperator.java:98–109/173–186: after the ID hit, resolve ModuleID
 * (empty → ID) and the DB attribute (empty → local database; otherwise an exact
 * lookup in the definition's sub-DB list — Session.getSubDBName's indexOf/get
 * throws for a missing ID, which the factory catch also turns into null). */
function finishConstruction(
  receiver: TableOperatorConstructionReceiver,
  operation: string,
  table: NonNullable<ReturnType<typeof resolveConstructionTable>>,
  document: ModelDocument,
): TableOperatorConstruction {
  const moduleId = table.attributes.ModuleID || table.id;
  const dbId = table.attributes.DB;
  if (dbId) {
    const declared = editorSystemOf(document).subDBs.some(
      (entry) => (entry.attributes.ID ?? entry.id) === dbId,
    );
    if (!declared)
      return {
        outcome: 'constructor-failure',
        receiver,
        reason: 'missing-db',
        diagnostic: `'${dbId}' is invalid to get Table-Operator.`,
      };
    return {
      outcome: 'constructed',
      receiver,
      operation,
      tableId: table.id,
      moduleId,
      database: { kind: 'sub', id: dbId },
    };
  }
  return {
    outcome: 'constructed',
    receiver,
    operation,
    tableId: table.id,
    moduleId,
    database: { kind: 'local' },
  };
}

/** FIX-1124b stage 1a: private origin matrix for TableOperator construction.
 * Test-only entry point until stage 12; no production caller may exist yet. */
export function classifyTableOperatorConstruction(
  db: DatabaseSync,
  document: ModelDocument,
  request: TableOperatorConstructionRequest,
): TableOperatorConstruction {
  const { receiver, form } = request;
  // Outcome (c) runs first: admission/resource limits with their existing
  // terminal provenance, before probing definitions.
  const orderQuota =
    request.orderByLength === undefined
      ? undefined
      : constructionQuota('setOrderBy', request.orderByLength);
  if (orderQuota) return { outcome: 'refusal', receiver, kind: 'quota', error: orderQuota };
  if (form.kind !== 'sql') {
    const tableId = form.kind === 'named' ? form.tableId : form.table;
    const table = resolveConstructionTable(document, tableId);
    // The named overload stores the operation verbatim without validating it;
    // a verified replay carrier keeps its plan's operation/table provenance
    // and is never re-classified from text. The requested ID itself is the
    // relation reference, so a protected host root is an authorization refusal.
    if (table) return finishConstruction(receiver, form.operation, table, document);
    if (protectedConstructionRoot(tableId))
      return {
        outcome: 'refusal',
        receiver,
        kind: 'authorization',
        error: terminalHostError(
          new Error('TableOperator SQL: 保護された内部表 ' + tableId + ' は指定できません。'),
        ),
      };
    return {
      outcome: 'constructor-failure',
      receiver,
      reason: 'unknown-table',
      diagnostic: `'${tableId}' is invalid to get Table-Operator.`,
    };
  }
  const sqlQuota = constructionQuota('SQL', form.text.length);
  if (sqlQuota) return { outcome: 'refusal', receiver, kind: 'quota', error: sqlQuota };
  const extraction = extractSqlTableOperatorForm(form.text);
  const write =
    extraction.kind === 'statement' &&
    ['INSERT', 'UPDATE', 'DELETE'].includes(extraction.operation);
  if (extraction.kind === 'statement') {
    const table = resolveConstructionTable(document, extraction.tableId);
    if (table) {
      const finished = finishConstruction(receiver, extraction.operation, table, document);
      if (finished.outcome === 'constructed') return finished;
      // An undeclared DB is a native (a) candidate; certain refusals still win.
      return certainRefusalConstruction(db, document, receiver, form.text, write, finished);
    }
  }
  // The original constructor throws here (inverted bounds, an unrecognized
  // statement prefix or an unknown table). The ordered certain-refusal layers
  // (review r2 pipeline: resource quotas for reads and writes, authorization
  // over the actual relations, positive D16 proof over the one shared parse)
  // run before the native null stands.
  const candidate: TableOperatorConstruction =
    extraction.kind === 'bounds'
      ? {
          outcome: 'constructor-failure',
          receiver,
          reason: 'extraction-bounds',
          diagnostic: 'TableOperator SQL: テーブル位置が文字列の範囲外です。',
        }
      : extraction.kind === 'none'
        ? {
            outcome: 'constructor-failure',
            receiver,
            reason: 'unrecognized-statement',
            diagnostic: `'null' is invalid to get Table-Operator.`,
          }
        : {
            outcome: 'constructor-failure',
            receiver,
            reason: 'unknown-table',
            diagnostic: `'${extraction.tableId}' is invalid to get Table-Operator.`,
          };
  return certainRefusalConstruction(db, document, receiver, form.text, write, candidate);
}
