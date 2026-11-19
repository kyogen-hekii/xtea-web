import sqlParser from 'node-sql-parser';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { assertMainWrite, physicalTable, quoteIdentifier as quote } from './application-store';
import { bindQueryValue } from './application-sql';
import { transformTypedOperatorSql } from './application-operator-typed-sql';
import { terminalHostError } from './errors';

const parser = new sqlParser.Parser();
type Node = Record<string, any>;
const name = (value: unknown) => String(value).toUpperCase();

// Unlike SELECT, a write SQL string is a single-table statement. Parse the entire
// statement before touching the connection: no stacked statements, subqueries,
// attached databases, schema operations, or unbound identifiers can reach SQLite.
export function compileOperatorWrite(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  operation: string,
): {
  table: ModelTable;
  sql: string;
  params: SQLInputValue[];
  where: string;
  whereParams: SQLInputValue[];
  insertRows?: { sql: string; params: SQLInputValue[] }[];
} {
  if (/--|\/\*|\*\/|;|[?@:][$\w]*|\$[\w]+/.test(text.replace(/'(?:[^']|'')*'/g, "''")))
    throw new Error('TableOperator SQL: コメント・複数文・外部パラメータは禁止です。');
  let ast: Node;
  try {
    ast = parser.astify(text, { database: 'sqlite' }) as Node;
  } catch {
    throw new Error('TableOperator SQL: 更新文を解析できません。');
  }
  if (Array.isArray(ast) || name(ast.type) !== name(operation))
    throw new Error('TableOperator SQL: 操作種別と更新文が一致しません。');
  const relation = ast.table?.[0];
  if (
    ast.table?.length !== 1 ||
    !relation ||
    relation.db ||
    relation.as ||
    ast.returning ||
    ast.orderby ||
    ast.limit ||
    ast.on_duplicate_update ||
    ast.partition
  )
    throw new Error('TableOperator SQL: 単一の定義済みテーブルだけを更新できます。');
  const found = document.tables.find((item) => name(item.id) === name(relation.table));
  if (!found) throw new Error('TableOperator SQL: 定義されていないテーブルです: ' + relation.table);
  const table: ModelTable = found;
  assertMainWrite(db, document.id, table, 'TableOperator SQL');
  const fields = new Map(table.fields.filter((f) => !f.virtual).map((f) => [name(f.id), f]));
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (
    counter !== '*NONE' &&
    db
      .prepare('PRAGMA table_info(' + quote(physicalTable(db, document.id, table.id)) + ')')
      .all()
      .some((r) => r.name === counter)
  ) {
    const model = table.fields.find((f) => f.id === counter);
    if (model) fields.set(name(counter), model);
    else
      fields.set(name(counter), {
        id: counter,
        type: 'INTEGER',
        size: 10,
        nullable: false,
      } as ModelTable['fields'][number]);
  }
  const column = (id: string) => {
    const field = fields.get(name(id));
    if (!field) throw new Error('TableOperator SQL: 定義外/仮想項目です: ' + id);
    return field;
  };
  // Expression grammar is deliberately narrower than SQLite's: this is the
  // validated write adapter, not an arbitrary SQL execution endpoint.
  let expressionNodes = 0;
  let concatenations = 0;
  function validate(expr: Node): void {
    if (!expr || typeof expr !== 'object') throw new Error('TableOperator SQL: 不正な式です。');
    if (++expressionNodes > 256)
      throw terminalHostError(new Error('TableOperator SQL: 式がリソース制限を超えました。'));
    switch (expr.type) {
      case 'double_quote_string':
        // node-sql-parser models quoted identifiers inside expressions as
        // strings; in this validated scope they must resolve to a column.
        expr.column = column(expr.value).id;
        expr.table = null;
        expr.type = 'column_ref';
        return;
      case 'column_ref':
        if (expr.table && name(expr.table) !== name(table.id))
          throw new Error('TableOperator SQL: 外部テーブル参照は禁止です。');
        if (expr.column === '*' || expr.collate)
          throw new Error('TableOperator SQL: 不正な列参照です。');
        column(expr.column);
        // The logical relation is replaced with a physical table for execution.
        // A single-table write does not need a qualifier after validation.
        expr.table = null;
        return;
      case 'number':
      case 'bigint':
      case 'single_quote_string':
      case 'null':
      case 'bool':
        return;
      case 'binary_expr':
        // Concatenation can grow exponentially within a single synchronous
        // SQLite step, before a RETURNING row can be inspected.
        if (expr.operator === '||' && ++concatenations > 2)
          throw terminalHostError(
            new Error('TableOperator SQL: 連結式がリソース制限を超えました。'),
          );
        if (
          ![
            '=',
            '!=',
            '<>',
            '>',
            '>=',
            '<',
            '<=',
            'AND',
            'OR',
            'LIKE',
            'GLOB',
            'IS',
            'IS NOT',
            'IN',
            'NOT IN',
            'BETWEEN',
            'NOT BETWEEN',
            '+',
            '-',
            '*',
            '/',
            '%',
            '||',
          ].includes(name(expr.operator))
        )
          throw new Error('TableOperator SQL: 未対応の演算子です。');
        validate(expr.left);
        validate(expr.right);
        return;
      case 'unary_expr':
        if (!['NOT', '+', '-'].includes(name(expr.operator)))
          throw new Error('TableOperator SQL: 未対応の単項演算子です。');
        validate(expr.expr);
        return;
      case 'expr_list':
        for (const item of expr.value) validate(item);
        return;
      case 'function':
        // The parser represents NOT (...) as a function rather than a unary node.
        if (name(expr.name?.name?.[0]?.value) === 'NOT' && expr.args?.value?.length === 1) {
          validate(expr.args.value[0]);
          return;
        }
        if (name(expr.name?.name?.[0]?.value) === 'CURRENT_TIMESTAMP' && !expr.args) return;
        break;
      default:
        break;
    }
    throw new Error('TableOperator SQL: 副問合せ・関数・未対応の式は禁止です。');
  }
  const physical = quote(physicalTable(db, document.id, table.id));
  const params: SQLInputValue[] = [];
  const whereParams: SQLInputValue[] = [];
  function expression(expr: Node, decimalAssignment = false): string {
    validate(expr);
    // SELECT's existing type transformer handles decimal comparisons and
    // arithmetic exactly, including large SQL numeric literals.
    const wrapper = parser.astify(`SELECT 1 AS xtea_result FROM ${quote(table.id)}`, {
      database: 'sqlite',
    }) as Node;
    wrapper.columns[0].expr = expr;
    const source = parser.sqlify(wrapper as Parameters<typeof parser.sqlify>[0], {
      database: 'sqlite',
    });
    const typed = transformTypedOperatorSql(
      document,
      source,
      new Map([[name(table.id), table]]),
      decimalAssignment,
    );
    const match = /^SELECT\s+([\s\S]*?)\s+AS\s+[`"[]?xtea_result[`"\]]?\s+FROM\s/i.exec(typed);
    if (!match) throw new Error('TableOperator SQL: 型付き式を変換できません。');
    return match[1]!;
  }
  const where = ast.where ? ' WHERE ' + expression(ast.where) : '';
  if (operation === 'insert') {
    if (
      ast.values?.type !== 'values' ||
      !Array.isArray(ast.columns) ||
      !ast.columns.length ||
      !ast.values.values?.length
    )
      throw new Error('TableOperator SQL: INSERTには列とVALUESを指定してください。');
    const cols = ast.columns.map((id: string) => column(id));
    if (new Set(cols.map((f: ModelTable['fields'][number]) => name(f.id))).size !== cols.length)
      throw new Error('TableOperator SQL: 列が重複しています。');
    const insertRows: { sql: string; params: SQLInputValue[] }[] = [];
    const tuples = ast.values.values.map((tuple: Node) => {
      const start = params.length;
      if (tuple.type !== 'expr_list' || tuple.value.length !== cols.length)
        throw new Error('TableOperator SQL: VALUESの列数が違います。');
      const tupleSql =
        '(' +
        tuple.value
          .map((value: Node, i: number) => {
            if (
              value.type === 'function' &&
              name(value.name?.name?.[0]?.value) === 'CURRENT_TIMESTAMP' &&
              !value.args &&
              cols[i]!.type === 'TIMESTAMP'
            )
              return 'CURRENT_TIMESTAMP';
            if (!['number', 'bigint', 'single_quote_string', 'null'].includes(value.type))
              throw new Error('TableOperator SQL: VALUESには定数のみ指定してください。');
            params.push(
              value.type === 'null' ||
                (['DATE', 'TIME', 'TIMESTAMP'].includes(cols[i]!.type) && value.value === '')
                ? null
                : bindQueryValue(
                    cols[i]!,
                    value.type === 'single_quote_string'
                      ? String(value.value).replaceAll("''", "'")
                      : String(value.value),
                  ),
            );
            return '?';
          })
          .join(',') +
        ')';
      insertRows.push({
        sql: `INSERT INTO ${physical} (${cols.map((f: ModelTable['fields'][number]) => quote(f.id)).join(',')}) VALUES ${tupleSql}`,
        params: params.slice(start),
      });
      return tupleSql;
    });
    return {
      table,
      sql: `INSERT INTO ${physical} (${cols.map((f: ModelTable['fields'][number]) => quote(f.id)).join(',')}) VALUES ${tuples.join(',')}`,
      params,
      insertRows,
      where: '',
      whereParams,
    };
  }
  if (operation === 'update') {
    if (!ast.set?.length) throw new Error('TableOperator SQL: 更新列を指定してください。');
    const assignments = ast.set.map((entry: Node) => {
      if (entry.table) throw new Error('TableOperator SQL: 外部テーブル参照は禁止です。');
      const field = column(entry.column);
      const value = entry.value as Node;
      if (['number', 'bigint', 'single_quote_string', 'null'].includes(value.type)) {
        params.push(
          value.type === 'null' ||
            (['DATE', 'TIME', 'TIMESTAMP'].includes(field.type) && value.value === '')
            ? null
            : bindQueryValue(
                field,
                value.type === 'single_quote_string'
                  ? String(value.value).replaceAll("''", "'")
                  : String(value.value),
              ),
        );
        return quote(field.id) + ' = ?';
      }
      return (
        quote(field.id) + ' = ' + expression(value, ['DECIMAL', 'NUMERIC'].includes(field.type))
      );
    });
    if (new Set(ast.set.map((item: Node) => name(item.column))).size !== ast.set.length)
      throw new Error('TableOperator SQL: 更新列が重複しています。');
    return {
      table,
      sql: `UPDATE ${physical} SET ${assignments.join(', ')}${where}`,
      params,
      where,
      whereParams,
    };
  }
  if (ast.from?.length !== 1 || name(ast.from[0].table) !== name(table.id))
    throw new Error('TableOperator SQL: 外部テーブル参照は禁止です。');
  return { table, sql: `DELETE FROM ${physical}${where}`, params, where, whereParams };
}
