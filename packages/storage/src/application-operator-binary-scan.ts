import { sqlTypeBinary, type ModelTable } from '@xtea/model';
import { operatorComparisonRefusal } from './application-sql';
import {
  operatorCte,
  operatorCteName,
  operatorRefusal,
  type SqlNode as Node,
  type SqlToken,
} from './application-operator-input';

const key = (value: unknown) => (typeof value === 'string' ? value.toUpperCase() : '');
const identifier = (value: string) => key(value.replace(/^["`[]|["`\]]$/g, ''));
export const operatorPredicateComparisons = new Set([
  '=',
  '!=',
  '<>',
  '<',
  '>',
  '<=',
  '>=',
  'IN',
  'NOT IN',
  'BETWEEN',
  'NOT BETWEEN',
  'LIKE',
  'NOT LIKE',
  'GLOB',
  'NOT GLOB',
  'IS',
  'IS NOT',
]);
const byteFunctions = new Set([
  'COALESCE',
  'IFNULL',
  'IIF',
  'SUBSTR',
  'SUBSTRING',
  'TRIM',
  'LTRIM',
  'RTRIM',
  'UPPER',
  'LOWER',
  'REPLACE',
  'XTEA_UPPER',
]);
export function generatesOperatorBinaryFunction(
  name: string,
  aggregate: boolean,
  bytes: boolean,
  firstByte: boolean,
) {
  return (
    (name === 'NULLIF' && firstByte) ||
    (bytes && (byteFunctions.has(name) || (!aggregate && ['MIN', 'MAX'].includes(name))))
  );
}

type ByteColumn = { name: string; bytes: boolean };
type Scope = {
  parent?: Scope;
  ctes: Map<string, ByteColumn[]>;
  relations: Map<string, ByteColumn[]>;
  aliases: ByteColumn[];
  using: Map<string, boolean>;
};

/** Pure provenance pass: no operand conversion, SQL rewriting, binding or
 * execution. Unknown operands stay unresolved for the subsequent type pass. */
export function scanOperatorBinary(
  statement: Node,
  tables: ReadonlyMap<string, ModelTable>,
  tokens: SqlToken[],
  original: (offset: number) => number,
  inspection = false,
) {
  function reject(node: Node): never {
    let leaf = node;
    while (leaf.left) leaf = leaf.left;
    const token =
      leaf.column ??
      (leaf.type === 'double_quote_string'
        ? leaf.value
        : leaf.type === 'hex_string'
          ? `X'${leaf.value}'`
          : ['cast', 'case'].includes(leaf.type)
            ? leaf.type
            : functionName(leaf));
    let index = -1;
    if (node.operator === '||' && token) {
      index = tokens.findIndex(
        ({ text }, i) => identifier(text) === key(token) && tokens[i + 1]?.text === '||',
      );
      if (index > 1 && tokens[index - 1]?.text === '.') index -= 2;
    }
    if (index < 0 && token) index = tokens.findIndex(({ text }) => identifier(text) === key(token));
    const offset = Number.isInteger(node.loc?.start.offset)
      ? original(node.loc.start.offset)
      : (tokens[index]?.offset ?? tokens[0]?.offset ?? 0);
    operatorRefusal(
      'd16',
      `TableOperator SQL: D16(a)区分3 SQL式: computed binary の生成は許可されません（位置 ${offset + 1}）。`,
    );
  }
  function functionName(node: Node): string {
    return key(node.name?.name?.map((part: Node) => part.value).join('.') ?? node.name);
  }
  function isColumnBytes(
    scope: Scope,
    name: string,
    qualifier?: string,
    preferAlias = false,
  ): boolean {
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      if (qualifier) {
        const columns = current.relations.get(key(qualifier));
        if (columns) return columns.find((column) => column.name === name)?.bytes ?? false;
        continue;
      }
      const alias = current.aliases.find((column) => column.name === name);
      if (preferAlias && alias) return alias.bytes;
      if (current.using.has(name)) return current.using.get(name)!;
      const columns = [...current.relations.values()].flatMap((relation) =>
        relation.filter((column) => column.name === name),
      );
      if (columns.length) return columns.length === 1 && columns[0]!.bytes;
      if (alias) return alias.bytes;
    }
    return false;
  }
  function expr(node: Node | undefined, scope: Scope, preferAlias = false): boolean {
    if (!node || typeof node !== 'object') return false;
    if (node.ast) {
      const columns = query(node.ast, scope);
      return columns.length === 1 && columns[0]!.bytes;
    }
    const visit = (child: Node | undefined) => expr(child, scope, preferAlias);
    switch (node.type) {
      case 'column_ref':
        return isColumnBytes(scope, key(node.column), node.table, preferAlias);
      case 'double_quote_string':
        return isColumnBytes(scope, key(node.value), undefined, preferAlias);
      case 'hex_string':
        return true;
      case 'unary_expr':
        if (visit(node.expr)) reject(node);
        return false;
      case 'binary_expr': {
        const left = visit(node.left);
        const right = visit(node.right);
        if ((left || right) && !operatorPredicateComparisons.has(key(node.operator))) reject(node);
        return false;
      }
      case 'cast': {
        if (visit(node.expr) || sqlTypeBinary(key(node.target?.[0]?.dataType))) reject(node);
        return false;
      }
      case 'expr_list':
        return (node.value as Node[]).map(visit).includes(true);
      case 'case': {
        visit(node.expr);
        let bytes = false;
        for (const arm of node.args as Node[]) {
          visit(arm.cond);
          bytes = visit(arm.result) || bytes;
        }
        if (bytes) reject(node);
        return false;
      }
      case 'function':
      case 'aggr_func': {
        const args =
          node.args?.type === 'expr_list'
            ? node.args.value
            : node.args?.expr
              ? [node.args.expr]
              : [];
        const kinds: boolean[] = args.map(visit);
        const name = functionName(node);
        const bytes = kinds.includes(true);
        if (
          generatesOperatorBinaryFunction(name, node.type === 'aggr_func', bytes, kinds[0] === true)
        )
          reject(node);
        walk(node.over, scope, preferAlias);
        // Existing plain MIN/MAX and navigation results retain input provenance.
        return (
          bytes &&
          ['MIN', 'MAX', 'LEAD', 'LAG', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE'].includes(name)
        );
      }
      default:
        walk(Object.values(node), scope, preferAlias);
        return false;
    }
  }
  function walk(value: unknown, scope: Scope, preferAlias = false): void {
    if (!value || typeof value !== 'object') return;
    const node = value as Node;
    if (node.ast || typeof node.type === 'string') {
      expr(node, scope, preferAlias);
      return;
    }
    for (const child of Object.values(node)) walk(child, scope, preferAlias);
  }
  function relation(name: string, scope: Scope): ByteColumn[] {
    const cte = operatorCte(scope, name);
    return (
      cte ??
      tables
        .get(name)
        ?.fields.filter((field) => !field.virtual)
        .map((field) => ({
          name: key(field.id),
          bytes: sqlTypeBinary(field.type) && !operatorComparisonRefusal(field.type, '='),
        })) ??
      []
    );
  }
  function query(
    node: Node,
    parent?: Scope,
    publish?: (columns: ByteColumn[]) => void,
  ): ByteColumn[] {
    const scope: Scope = {
      parent,
      ctes: new Map(),
      relations: new Map(),
      aliases: [],
      using: new Map(),
    };
    if (inspection) for (const item of node.with ?? []) scope.ctes.set(operatorCteName(item), []);
    for (const item of node.with ?? []) {
      const name = operatorCteName(item);
      scope.ctes.set(name, []);
      if (item.stmt?.ast)
        query(item.stmt.ast, scope, (columns) => {
          scope.ctes.set(
            name,
            item.columns?.length
              ? item.columns.map((col: Node, i: number) => ({
                  name: key(col.column),
                  bytes: columns[i]?.bytes ?? false,
                }))
              : columns,
          );
        });
    }
    for (const source of node.from ?? node.table ?? []) {
      const alias = key(source.as ?? source.table);
      const columns = source.expr?.ast
        ? query(source.expr.ast, scope)
        : relation(key(source.table), scope);
      for (const using of source.using ?? []) {
        const name = key(using.value);
        const left = isColumnBytes(scope, name);
        const right = columns.some((column) => column.name === name && column.bytes);
        // A single known half does not resolve a merged column. The typed
        // visitor checks each side independently and owns the merged type.
        scope.using.set(name, inspection ? left && right : left || right);
      }
      if (alias) scope.relations.set(alias, columns);
      expr(source.on, scope);
    }
    const output: ByteColumn[] = [];
    if (node.columns === '*') output.push(...[...scope.relations.values()].flat());
    if (node.type === 'select' && Array.isArray(node.columns))
      for (const entry of node.columns) {
        const value = entry.expr as Node;
        if (value.column === '*')
          output.push(
            ...(value.table
              ? (scope.relations.get(key(value.table)) ?? [])
              : [...scope.relations.values()].flat()),
          );
        else
          output.push({
            name: key(
              entry.as ?? value.column ?? (value.type === 'double_quote_string' ? value.value : ''),
            ),
            bytes: expr(value, scope),
          });
      }
    scope.aliases = output;
    expr(node.where, scope);
    for (const item of node.set ?? []) expr(item.value, scope);
    if (node.values?.type === 'values') walk(node.values.values, scope);
    else if (node.values?.type === 'select') query(node.values, scope);
    else walk(node.values, scope);
    walk(node.returning, scope);
    walk(node.groupby, scope);
    expr(node.having, scope);
    for (const entry of node.orderby ?? []) expr(entry.expr, scope, true);
    walk(node.limit, scope);
    publish?.(output);
    if (node._next) {
      const other = query(node._next, {
        ...scope,
        relations: new Map(),
        aliases: [],
        using: new Map(),
      });
      output.forEach((column, i) => {
        if (inspection) column.bytes &&= output.length === other.length && other[i]?.bytes === true;
        else column.bytes ||= other[i]?.bytes === true;
      });
      publish?.(output);
    }
    return output;
  }
  for (const node of Array.isArray(statement) ? statement : [statement]) query(node);
}
