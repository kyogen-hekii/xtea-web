import sqlParser from 'node-sql-parser';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { exactDecimalOperation } from './application-decimal';
import { sqlNativeFunctionNames } from './sql-native-functions';
import { sqlQueryAggregateNames } from './sql-query-aggregates';
const nativeFunctions = new Set(
  [...sqlNativeFunctionNames(), ...sqlQueryAggregateNames].map((name) => name.toUpperCase()),
);

// Work on parsed expression trees, never SQL token adjacency: decimal types
// follow resolved relation bindings through aliases, correlated queries and CTEs.
// node-sql-parser retains decimal literals as strings; JS Number must never
// touch a numeric literal in an expression involving a DECIMAL column.
type Node = Record<string, any>;
type ValueType = 'decimal' | 'other' | 'unknown';
type Relation = Map<string, ValueType>;
type Scope = {
  bindings: Map<string, Relation>;
  parent?: Scope;
  aliases: Relation;
  ctes?: Map<string, Relation>;
  using?: Map<string, { left: string; right: string; join: string; type: ValueType }>;
  preferAlias?: boolean;
};
const key = (name: unknown) => String(name).toUpperCase();
const parser = new sqlParser.Parser();

/** node-sql-parser omits SQLite LIMIT/OFFSET scalar expressions. The predicate
 * compiler emits only this private five-literal bound ABI. Mask that finite
 * grammar, not arbitrary expressions/reads; resolved authorization still sees
 * the restored call. Markers avoid original numeric values and quoted data. */
function encodeRowBounds(text: string) {
  const tokens = sqlTokens(text),
    calls = new Map<string, string>();
  const numeric = new Set(
    (
      tokens
        .map((token) => (/^['"`[]/.test(token) ? ' ' : token))
        .join('')
        .match(/[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/g) ?? []
    ).map(Number),
  );
  let marker = 1900000000;
  for (let i = 0; i < tokens.length; i++) {
    if (key(tokens[i]) !== 'XTEA_QUERY_BOUND') continue;
    let before = i - 1;
    while (/^\s+$/.test(tokens[before] ?? '')) before--;
    if (!['LIMIT', 'OFFSET'].includes(key(tokens[before]))) continue;
    let open = i + 1;
    while (/^\s+$/.test(tokens[open] ?? '')) open++;
    if (tokens[open] !== '(') continue;
    let end = open + 1;
    for (; end < tokens.length && tokens[end] !== ')' && tokens[end] !== '('; end++);
    if (tokens[end] !== ')') continue;
    const parts: string[] = [''];
    for (const token of tokens.slice(open + 1, end)) {
      if (token === ',') parts.push('');
      else parts[parts.length - 1] += token;
    }
    if (
      parts.length !== 5 ||
      !parts.every((value) =>
        /^(?:NULL|'(?:[^']|'')*'|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)$/i.test(
          value.trim(),
        ),
      )
    )
      continue;
    while (numeric.has(marker) || text.includes(String(marker))) marker++;
    const id = String(marker++);
    calls.set(id, tokens.slice(i, end + 1).join(''));
    tokens.splice(i, end - i + 1, id);
  }
  return { sql: tokens.join(''), calls };
}
function restoreRowBounds(text: string, calls: Map<string, string>): string {
  const tokens = sqlTokens(text);
  for (let i = 0; i < tokens.length; i++)
    if (/^\d+$/.test(tokens[i]!)) {
      let end = i + 1;
      while (/^\d+$/.test(tokens[end] ?? '')) end++;
      const value = tokens.slice(i, end).join(''),
        call = calls.get(value);
      if (call) {
        tokens.splice(i, end - i, call);
      } else i = end - 1;
    }
  return tokens.join('');
}

// The parser reads COUNT(DISTINCT expression), but does not accept the same
// SQLite grammar for SUM/AVG/TOTAL/MIN/MAX. Encode only that grammar into a
// marked COUNT node and restore its original aggregate in the AST. Quoted
// strings and identifiers remain atomic lexer items; types are never inferred
// from this compatibility bridge.
function sqlTokens(text: string): string[] {
  return (
    text.match(
      /'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[(?:[^\]]|\]\])*\]|[\p{L}_][\p{L}\p{N}_]*|\s+|./gu,
    ) ?? []
  );
}
/** Preserve bare identifiers in unchanged projections, where sqlify's added
 * identifier quotes would otherwise become part of SQLite's implicit label.
 * Only undo quotes when the source and serialized tokens otherwise agree. */
function restoreBareProjectionIdentifiers(expr: Node, source: string): string | undefined {
  const input = sqlTokens(source).filter((token) => !/^\s+$/.test(token));
  const output = sqlTokens(parser.exprToSQL(expr, { database: 'sqlite' }));
  let i = 0;
  let changed = false;
  for (const [at, token] of output.entries()) {
    if (/^\s+$/.test(token)) continue;
    const before = input[i++];
    if (before === token) continue;
    if (before && /^[\p{L}_][\p{L}\p{N}_]*$/u.test(before) && token === `"${before}"`) {
      output[at] = before;
      changed = true;
    } else if (before?.toUpperCase() !== token.toUpperCase() || !/^[A-Z_]+$/i.test(token)) {
      return undefined;
    }
  }
  if (changed && i === input.length) return output.join('');
  return undefined;
}

/** The SQLite parser does not expose projection source locations. Tag SELECT
 * lists before lowering so the AST can pair each projection with its original
 * spelling, including projections in CTEs, scalar subqueries and UNION arms. */
function labelProjections(text: string) {
  const tokens = sqlTokens(text);
  let tag = 'xtea_projection_source_';
  while (text.toLowerCase().includes(tag)) tag += '_';
  const lists = new Map<string, string[][]>();
  const prefixes = new Map<number, string>();
  const active = new Map<number, { parts: string[][]; start: number }>();
  const ends = new Set([
    'FROM',
    'WHERE',
    'GROUP',
    'HAVING',
    'ORDER',
    'LIMIT',
    'UNION',
    'INTERSECT',
    'EXCEPT',
    'WINDOW',
    'OFFSET',
    'FOR',
  ]);
  let depth = 0;
  const finish = (at: number, more: boolean) => {
    const list = active.get(depth);
    if (!list) return;
    list.parts.push(tokens.slice(list.start, at));
    if (more) list.start = at + 1;
    else active.delete(depth);
  };
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const name = key(token);
    if (token === ',' || token === ')' || ends.has(name)) finish(i, token === ',');
    if (token === '(') depth++;
    else if (token === ')') depth--;
    else if (name === 'SELECT') {
      let at = i + 1;
      while (/^\s+$/.test(tokens[at] ?? '')) at++;
      if (['ALL', 'DISTINCT'].includes(key(tokens[at]))) at++;
      const marker = tag + lists.size;
      const parts: string[][] = [];
      lists.set(marker, parts);
      prefixes.set(at, ` 0 AS ${marker}, `);
      active.set(depth, { parts, start: at });
    }
  }
  finish(tokens.length, false);
  return { sql: tokens.map((token, i) => (prefixes.get(i) ?? '') + token).join(''), lists };
}
function encodeAggregateDistinct(text: string) {
  const tokens = sqlTokens(text);
  let prefix = 'XTEA_DISTINCT_MARKER_';
  const original = key(text);
  while (original.includes(prefix)) prefix += '_';
  const names = new Map<string, string>();
  const next = (at: number) => {
    let i = at + 1;
    while (i < tokens.length && /^\s+$/.test(tokens[i]!)) i++;
    return i;
  };
  const change = new Map<number, string>();
  const before = new Map<number, string>();
  for (let i = 0; i < tokens.length; i++) {
    const name = tokens[i]!.toUpperCase();
    if (!['SUM', 'AVG', 'TOTAL', 'MIN', 'MAX'].includes(name)) continue;
    const open = next(i);
    const distinct = next(open);
    if (tokens[open] !== '(' || tokens[distinct]?.toUpperCase() !== 'DISTINCT') continue;
    const arg = next(distinct);
    let depth = 1,
      end = open + 1;
    for (; end < tokens.length && depth; end++) {
      if (tokens[end] === '(') depth++;
      if (tokens[end] === ')') depth--;
    }
    if (depth) return fail('DISTINCT集約の括弧が不正です。');
    const marker = prefix + names.size;
    names.set(marker, name);
    change.set(i, 'COUNT');
    before.set(arg, `${marker}(` + (before.get(arg) ?? ''));
    before.set(end - 1, ')' + (before.get(end - 1) ?? ''));
  }
  return {
    sql: tokens.map((token, i) => (before.get(i) ?? '') + (change.get(i) ?? token)).join(''),
    names,
  };
}

// node-sql-parser also omits SQLite's NULLS FIRST/LAST order suffix. Encode
// only the grammar as an adjacent ORDER BY marker; expression types still come
// from the scoped AST, and the suffix is restored after SQL generation.
function encodeNullOrdering(text: string) {
  const tokens = sqlTokens(text);
  const markers: { marker: string; placement: 'FIRST' | 'LAST' }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (key(tokens[i]) !== 'NULLS') continue;
    let end = i + 1;
    while (end < tokens.length && /^\s+$/.test(tokens[end]!)) end++;
    const placement = key(tokens[end]);
    if (placement !== 'FIRST' && placement !== 'LAST') continue;
    const marker = `xtea_null_order_marker_${markers.length}`;
    markers.push({ marker, placement });
    tokens[i] = `, ${marker}()`;
    for (let j = i + 1; j <= end; j++) tokens[j] = '';
    i = end;
  }
  return { sql: tokens.join(''), markers };
}
function restoreNullOrdering(
  text: string,
  markers: ReturnType<typeof encodeNullOrdering>['markers'],
) {
  let result = text;
  for (const { marker, placement } of markers) {
    const pattern = new RegExp(String.raw`,\s*${marker}\s*\(\s*\)(?:\s+(?:ASC|DESC))?`, 'gi');
    if (!pattern.test(result)) return fail('NULLS順序指定を復元できません。');
    result = result.replace(pattern, ` NULLS ${placement}`);
  }
  return result;
}

function encodeWindowFrames(text: string) {
  const tokens = sqlTokens(text);
  const frames: { marker: string; text: string; hadOrder: boolean }[] = [];
  const next = (at: number) => {
    let i = at + 1;
    while (i < tokens.length && /^\s+$/.test(tokens[i]!)) i++;
    return i;
  };
  for (let i = 0; i < tokens.length; i++) {
    if (key(tokens[i]) !== 'OVER') continue;
    const open = next(i);
    if (tokens[open] !== '(') continue; // Named window references remain SQLite's responsibility.
    let depth = 1,
      close = open + 1;
    let frame = -1,
      hasOrder = false;
    for (; close < tokens.length && depth; close++) {
      if (tokens[close] === '(') depth++;
      else if (tokens[close] === ')') depth--;
      else if (depth === 1 && key(tokens[close]) === 'ORDER') hasOrder = true;
      else if (depth === 1 && ['ROWS', 'RANGE', 'GROUPS'].includes(key(tokens[close])) && frame < 0)
        frame = close;
    }
    if (depth) return fail('窓関数の括弧が不正です。');
    const start = next(open);
    const missingPartition = key(tokens[start]) !== 'PARTITION';
    if (frame >= 0) {
      const marker = `xtea_window_frame_marker_${frames.length}`;
      const original = tokens
        .slice(frame, close - 1)
        .join('')
        .trim();
      frames.push({ marker, text: original, hadOrder: hasOrder });
      tokens[frame] =
        (missingPartition && start === frame ? 'PARTITION BY 1 ' : '') +
        (hasOrder ? `, ${marker}()` : ` ORDER BY ${marker}()`);
      for (let j = frame + 1; j < close - 1; j++) tokens[j] = '';
    }
    if (missingPartition && start !== frame) tokens[start] = 'PARTITION BY 1 ' + tokens[start];
    i = close - 1;
  }
  return { sql: tokens.join(''), frames };
}

function restoreWindowFrames(
  text: string,
  frames: ReturnType<typeof encodeWindowFrames>['frames'],
): string {
  let result = text;
  for (const frame of frames) {
    const marker = frame.marker + String.raw`\s*\(\s*\)`;
    const prefix = frame.hadOrder ? String.raw`,\s*` : String.raw`ORDER\s+BY\s+`;
    const pattern = new RegExp(prefix + marker + String.raw`\s*(?:ASC|DESC)?`, 'gi');
    if (!pattern.test(result)) return fail('窓関数のフレームを復元できません。');
    result = result.replace(pattern, ' ' + frame.text);
  }
  return result;
}
// The AST parser does not understand SQLite's window frame grammar. This
// bridge parses only frame bounds; relation and expression types come from the
// scoped AST visitor below. Frame offset expressions are constant and evaluated
// as exact base-10 arithmetic, never as JS numbers.
function exactRangeOffset(text: string): string {
  const tree = parser.astify(`SELECT ${text} AS X`, { database: 'sqlite' }) as Node;
  const calculate = (node: Node): string => {
    if (node.type === 'number' || node.type === 'bigint') return String(node.value);
    if (node.type === 'unary_expr' && ['+', '-'].includes(node.operator))
      return node.operator === '+'
        ? calculate(node.expr)
        : String(exactDecimalOperation('-', '0', calculate(node.expr)));
    if (node.type === 'binary_expr' && ['+', '-', '*', '/', '%'].includes(node.operator))
      return String(
        exactDecimalOperation(node.operator, calculate(node.left), calculate(node.right)),
      );
    return fail('RANGE境界には定数の数式を指定してください。');
  };
  const value = calculate(tree.columns[0].expr);
  if (Number(exactDecimalOperation('cmp', value, '0')) < 0)
    return fail('RANGE境界は負数にできません。');
  return value;
}
function numericRangeBounds(frame: string): [string, string, string] | null {
  if (!/^RANGE\s+/i.test(frame)) return null;
  const exclude = /\s+EXCLUDE\s+(CURRENT ROW|GROUP|TIES|NO OTHERS)$/i.exec(frame);
  const body = frame
    .replace(/^RANGE\s+/i, '')
    .slice(0, exclude ? -exclude[0].length : undefined)
    .trim();
  const between = /^BETWEEN\s+(.+?)\s+AND\s+(.+)$/i.exec(body);
  const parseBound = (part: string): string => {
    const bound = part.trim().toUpperCase();
    if (bound === 'CURRENT ROW' || /^UNBOUNDED (?:PRECEDING|FOLLOWING)$/.test(bound)) return bound;
    const offset = /^(.+)\s+(PRECEDING|FOLLOWING)$/.exec(bound);
    if (!offset) return fail('RANGE境界の構文が不正です: ' + part);
    return exactRangeOffset(offset[1]!) + ' ' + offset[2];
  };
  const start = parseBound(between?.[1] ?? body);
  const end = parseBound(between?.[2] ?? 'CURRENT ROW');
  if (/^(?:UNBOUNDED |CURRENT ROW$)/.test(start) && /^(?:UNBOUNDED |CURRENT ROW$)/.test(end))
    return null; // No distance offset: SQLite's exact decimal sort key already preserves the frame.
  return [start, end, exclude?.[1] ? key(exclude[1]) : 'NO OTHERS'];
}
const comparison = new Set(['=', '!=', '<>', '<', '>', '<=', '>=']);
const arithmetic = new Map([
  ['+', 'xtea_decimal_add'],
  ['-', 'xtea_decimal_sub'],
  ['*', 'xtea_decimal_mul'],
  ['/', 'xtea_decimal_div'],
  ['%', 'xtea_decimal_mod'],
]);
function expression(name: string, args: Node[]): Node {
  return {
    type: 'function',
    name: { name: [{ type: 'default', value: name }] },
    args: { type: 'expr_list', value: args },
    over: null,
  };
}
const integer = (value: number): Node => ({ type: 'number', value });
function exactLiteral(node: Node): Node {
  if (node.type === 'number' || node.type === 'bigint')
    return { type: 'single_quote_string', value: String(node.value) };
  return node;
}
function decimalKey(node: Node): Node {
  return expression('xtea_decimal_key', [exactOperand(node)]);
}
function decimalComparison(left: Node, right: Node): Node {
  return expression('xtea_decimal_cmp', [exactOperand(left), exactOperand(right)]);
}
function decimalTruthy(node: Node): Node {
  return {
    type: 'binary_expr',
    operator: '<>',
    left: decimalComparison(node, integer(0)),
    right: integer(0),
  };
}
// Numeric subexpressions inherit a DECIMAL context. Without this propagation,
// AMOUNT + (0.01 + 0.02) rounds the inner expression before exact evaluation.
function exactOperand(node: Node): Node {
  if (!node || typeof node !== 'object') return node;
  if (node.ast) {
    const columns = node.ast.columns as Node[] | undefined;
    if (!columns || columns.length !== 1) return fail('DECIMALの副問合せは一列を返してください。');
    columns[0]!.expr = exactOperand(columns[0]!.expr);
    return node;
  }
  if (node.type === 'number' || node.type === 'bigint') return exactLiteral(node);
  if (node.type === 'binary_expr' && arithmetic.has(key(node.operator)))
    return expression(arithmetic.get(key(node.operator))!, [
      exactOperand(node.left),
      exactOperand(node.right),
    ]);
  if (node.type === 'unary_expr' && ['+', '-'].includes(node.operator))
    return node.operator === '+'
      ? exactOperand(node.expr)
      : expression('xtea_decimal_neg', [exactOperand(node.expr)]);
  if (node.type === 'case') {
    for (const arm of node.args ?? []) if (arm.result) arm.result = exactOperand(arm.result);
    return node;
  }
  if (node.type === 'function') {
    const name = functionName(node);
    if (
      name.startsWith('XTEA_DECIMAL_') ||
      name === 'XTEA_RANGE_EVAL' ||
      name === 'XTEA_FIXED_UNIQUE' ||
      name === 'XTEA_FIXED_UNIQUE_VALUE' ||
      name.startsWith('XTEA_DERBY_')
    )
      return node;
    const args = node.args?.value as Node[] | undefined;
    if (name === 'ABS' && args?.length === 1)
      return expression('xtea_decimal_abs', [exactOperand(args[0]!)]);
    if (name === 'ROUND' && args?.length && args.length <= 2)
      return expression('xtea_decimal_round', args.map(exactOperand));
    if (['COALESCE', 'IFNULL', 'IIF'].includes(name) && args) {
      node.args.value = args.map((arg, i) => (name === 'IIF' && i === 0 ? arg : exactOperand(arg)));
      return node;
    }
    return fail('DECIMALの式に含まれる関数を正確に評価できません: ' + name);
  }
  if (node.type === 'cast') {
    if (['DECIMAL', 'NUMERIC'].includes(key(node.target?.[0]?.dataType)))
      return exactOperand(node.expr);
    return fail('DECIMALの式に含まれるCASTを正確に評価できません。');
  }
  if (
    ['column_ref', 'null', 'single_quote_string', 'string', 'double_quote_string'].includes(
      node.type,
    )
  )
    return node;
  return fail('DECIMALの式を正確に評価できません: ' + node.type);
}
function fail(message: string): never {
  throw new Error('TableOperator SQL: ' + message);
}
function fieldType(scope: Scope, name: string, qualifier?: string | null): ValueType {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (qualifier) {
      const source = current.bindings.get(key(qualifier));
      if (source) return source.get(key(name)) ?? 'unknown';
    } else {
      const alias = current.aliases.get(key(name));
      if (current.preferAlias && alias) return alias;
      const found = [...current.bindings.values()].filter((source) => source.has(key(name)));
      if (found.length > 1) return 'unknown'; // SQLite reports the ambiguous column.
      if (found.length) return found[0]!.get(key(name))!;
      if (alias) return alias;
    }
  }
  return 'unknown';
}
function functionName(node: Node): string {
  return key(node.name?.name?.map((part: Node) => part.value).join('.') ?? node.name);
}

function visitExpr(
  node: Node,
  scope: Scope,
  visitQuery: (query: Node, scope: Scope) => Relation,
): ValueType {
  if (!node || typeof node !== 'object') return 'unknown';
  if (node.ast) {
    const result = visitQuery(node.ast, scope);
    return result.values().next().value ?? 'unknown';
  }
  switch (node.type) {
    case 'column_ref': {
      if (node.column === '*') return 'unknown';
      if (!node.table && scope.using?.has(key(node.column))) {
        const merged = scope.using.get(key(node.column))!;
        const left = { type: 'column_ref', table: merged.left, column: node.column };
        const right = { type: 'column_ref', table: merged.right, column: node.column };
        if (merged.join.includes('FULL'))
          Object.assign(node, expression('COALESCE', [left, right]));
        else node.table = merged.join.includes('RIGHT') ? merged.right : merged.left;
        return merged.type;
      }
      return fieldType(scope, node.column, node.table);
    }
    case 'number':
    case 'bigint':
      return 'other';
    case 'double_quote_string': {
      if (scope.using?.has(key(node.value))) {
        Object.assign(node, { type: 'column_ref', table: null, column: node.value });
        delete node.value;
        return visitExpr(node, scope, visitQuery);
      }
      // The parser emits a string for SQLite's double-quoted identifiers. SQLite
      // resolves these as columns when the binding exists (DQS otherwise).
      const kind = fieldType(scope, node.value);
      if (kind !== 'unknown') {
        Object.assign(node, { type: 'column_ref', table: null, column: node.value });
        delete node.value;
      }
      return kind === 'unknown' ? 'other' : kind;
    }
    case 'null':
    case 'string':
    case 'single_quote_string':
      return 'other';
    case 'expr_list': {
      const kinds = (node.value as Node[]).map((item) => visitExpr(item, scope, visitQuery));
      return kinds.includes('decimal') ? 'decimal' : 'other';
    }
    case 'unary_expr': {
      const kind = visitExpr(node.expr, scope, visitQuery);
      if (kind === 'decimal' && key(node.operator) === 'NOT') {
        node.expr = decimalTruthy(node.expr);
        return 'other';
      }
      if (kind === 'decimal' && ['+', '-'].includes(node.operator)) {
        if (node.operator === '-') Object.assign(node, expression('xtea_decimal_neg', [node.expr]));
        else Object.assign(node, node.expr);
        return 'decimal';
      }
      if (kind === 'decimal')
        return fail('DECIMAL単項演算を正確に評価できません: ' + node.operator);
      return kind;
    }
    case 'binary_expr': {
      const left = visitExpr(node.left, scope, visitQuery);
      const right = visitExpr(node.right, scope, visitQuery);
      const op = key(node.operator);
      if (left !== 'decimal' && right !== 'decimal') return 'other';
      if (arithmetic.has(op)) {
        Object.assign(
          node,
          expression(arithmetic.get(op)!, [exactOperand(node.left), exactOperand(node.right)]),
        );
        return 'decimal';
      }
      if (comparison.has(op)) {
        node.left = decimalComparison(node.left, node.right);
        node.right = integer(0);
        return 'other';
      }
      if (op === 'BETWEEN' || op === 'NOT BETWEEN') {
        if (node.right.type !== 'expr_list' || node.right.value.length !== 2)
          return fail('DECIMAL BETWEENの式が不正です。');
        node.left = decimalKey(node.left);
        node.right.value = node.right.value.map((value: Node) => decimalKey(value));
        return 'other';
      }
      if (op === 'IN' || op === 'NOT IN') {
        node.left = decimalKey(node.left);
        if (node.right.type !== 'expr_list') return fail('DECIMAL INの式が不正です。');
        node.right.value = node.right.value.map((value: Node) => {
          if (value.ast) {
            const select = value.ast as Node;
            const columns = select.columns as Node[];
            if (!columns || columns.length !== 1)
              return fail('DECIMAL INの副問合せは一列を返してください。');
            columns[0]!.expr = decimalKey(columns[0]!.expr);
            return value;
          }
          return decimalKey(value);
        });
        return 'other';
      }
      if (op === 'IS' || op === 'IS NOT') {
        if (node.left.type !== 'null' && node.right.type !== 'null') {
          node.left = expression('xtea_decimal_is', [
            exactOperand(node.left),
            exactOperand(node.right),
          ]);
          node.right = integer(1);
          node.operator = op === 'IS' ? '=' : '<>';
        }
        return 'other';
      }
      if (['LIKE', 'NOT LIKE', 'GLOB', '||'].includes(op)) return 'other'; // Textual semantics stay in SQLite.
      if (op === 'AND' || op === 'OR') {
        if (left === 'decimal') node.left = decimalTruthy(node.left);
        if (right === 'decimal') node.right = decimalTruthy(node.right);
        return 'other';
      }
      return fail('DECIMAL演算子の精度を保証できません: ' + op);
    }
    case 'aggr_func':
    case 'function': {
      const name = functionName(node);
      const args =
        node.args?.type === 'expr_list'
          ? (node.args.value as Node[])
          : node.args?.expr
            ? [node.args.expr as Node]
            : [];
      const kinds = args.map((arg) => visitExpr(arg, scope, visitQuery));
      if (node.over) {
        for (const part of node.over.partitionby ?? [])
          if (visitExpr(part.expr, scope, visitQuery) === 'decimal')
            part.expr = decimalKey(part.expr);
        const context = visitQuery as typeof visitQuery & {
          frames?: ReturnType<typeof encodeWindowFrames>['frames'];
          nullOrder?: ReturnType<typeof encodeNullOrdering>['markers'];
        };
        const frames = context.frames ?? [];
        const nullMarkers = context.nullOrder ?? [];
        const frame = frames.find((item) =>
          node.over.orderby?.some((order: Node) => functionName(order.expr) === key(item.marker)),
        );
        const ordered = (node.over.orderby ?? []).filter(
          (order: Node) =>
            !frames.some((item) => functionName(order.expr) === key(item.marker)) &&
            !nullMarkers.some((item) => functionName(order.expr) === key(item.marker)),
        );
        let numericOrder: Node | undefined;
        for (const order of ordered)
          if (visitExpr(order.expr, scope, visitQuery) === 'decimal') {
            numericOrder = order.expr;
            order.expr = decimalKey(order.expr);
          }
        if (frame && numericOrder) {
          const bounds = numericRangeBounds(frame.text);
          if (bounds) {
            if (ordered.length !== 1)
              return fail('数値RANGEには単一のORDER BY式を指定してください。');
            if (
              (node.type !== 'aggr_func' &&
                !(node.type === 'function' && name === 'GROUP_CONCAT')) ||
              !['COUNT', 'SUM', 'AVG', 'TOTAL', 'MIN', 'MAX', 'GROUP_CONCAT'].includes(name)
            )
              return fail('数値RANGEの窓関数を正確に評価できません: ' + name);
            if (node.args?.distinct) return fail('窓関数のDISTINCTはSQLiteでサポートされません。');
            const following = node.over.orderby[node.over.orderby.indexOf(ordered[0]) + 1];
            const explicitNulls = nullMarkers.find(
              (item) => functionName(following?.expr) === key(item.marker),
            )?.placement;
            const descending = key(ordered[0]!.type) === 'DESC';
            const value =
              name === 'COUNT' && (!args.length || args[0]?.type === 'star') ? integer(1) : args[0];
            if (!value) return fail('RANGE集約の引数が不正です。');
            const collector = expression('xtea_range_collect', [
              value,
              numericOrder,
              args[1] ?? { type: 'single_quote_string', value: ',' },
            ]);
            collector.over = node.over;
            // Both windows use the same partition/order/frame. ROW_NUMBER gives
            // each tied row an identity within the collected partition so SQL's
            // EXCLUDE CURRENT ROW and EXCLUDE TIES remain distinct from GROUP.
            const ordinal = expression('row_number', []);
            ordinal.over = node.over;
            frame.text = 'ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING';
            Object.assign(
              node,
              expression('xtea_range_eval', [
                collector,
                numericOrder,
                { type: 'single_quote_string', value: bounds[0] },
                { type: 'single_quote_string', value: bounds[1] },
                { type: 'single_quote_string', value: name },
                {
                  type: 'single_quote_string',
                  value: descending ? 'DESC' : 'ASC',
                },
                integer(kinds.includes('decimal') ? 1 : 0),
                { type: 'single_quote_string', value: bounds[2] },
                ordinal,
                {
                  type: 'single_quote_string',
                  value: explicitNulls ?? (descending ? 'LAST' : 'FIRST'),
                },
              ]),
            );
            // The decimal ORDER BY changes frame membership, not the
            // output type of an aggregate over an integer or string input.
            return kinds.includes('decimal') && ['SUM', 'AVG', 'TOTAL', 'MIN', 'MAX'].includes(name)
              ? 'decimal'
              : 'other';
          }
        }
      }
      // Already typed/lowered by the shared Derby catalog. Never send their
      // UTF-16 or exact-number carriers through another SQLite conversion.
      if (nativeFunctions.has(name)) return 'other';
      if (['XTEA_DERBY_INTEGER', 'XTEA_DERBY_DECIMAL'].includes(name))
        return name === 'XTEA_DERBY_DECIMAL' ? 'decimal' : 'other';
      if (
        [
          'XTEA_DERBY_DOUBLE',
          'XTEA_DERBY_DOUBLE_KEY',
          'XTEA_DERBY_LENGTH',
          'XTEA_DECIMAL_CMP',
          'XTEA_DECIMAL_IS',
          'XTEA_SQL_COMPARE',
          'XTEA_SQL_LIKE',
        ].includes(name)
      )
        return 'other';
      if (name === 'XTEA_DECIMAL_CANONICAL') return 'decimal';
      if (node.type === 'aggr_func' && name === 'COUNT' && node.args?.distinct && !node.over) {
        if (kinds.includes('decimal'))
          node.args.expr = expression('xtea_decimal_canonical', [
            exactOperand(args[0]!),
            integer(-1),
          ]);
        // SQLite still applies DISTINCT using the existing equality/collation;
        // the aggregate only counts non-NULL distinct inputs and enforces the cap.
        node.name = 'xtea_query_distinct_count';
        return 'other';
      }
      if (!kinds.includes('decimal')) return 'other';
      // Evaluator diagnostics already render a typed comparison as a sortable
      // fixed-scale key. It returns text, not a DECIMAL expression to recast.
      if (
        (name === 'XTEA_FIXED_UNIQUE' && args.length === 2) ||
        (name === 'XTEA_FIXED_UNIQUE_VALUE' && args.length === 1)
      )
        return kinds[0]!;
      if (name === 'XTEA_NUMBER_KEY' && args.length === 2) {
        node.args.value[0] = exactOperand(args[0]!);
        return 'other';
      }
      if (
        node.type === 'aggr_func' &&
        node.args?.distinct &&
        ['COUNT', 'SUM', 'AVG', 'TOTAL', 'MIN', 'MAX'].includes(name)
      )
        node.args.expr = expression('xtea_decimal_canonical', [
          exactOperand(args[0]!),
          integer(-1),
        ]);
      if (node.type === 'aggr_func' && name === 'COUNT') return 'other';
      if (node.type === 'aggr_func' && ['SUM', 'AVG', 'TOTAL', 'MIN', 'MAX'].includes(name)) {
        if (args.length !== 1) return fail('DECIMAL集約には一つの式を指定してください。');
        node.name = 'xtea_decimal_' + name.toLowerCase();
        return 'decimal';
      }
      if (name === 'NULLIF' && args.length === 2) {
        const left = exactOperand(args[0]!);
        const right = exactOperand(args[1]!);
        Object.assign(node, {
          type: 'case',
          expr: null,
          args: [
            {
              type: 'when',
              cond: {
                type: 'binary_expr',
                operator: '=',
                left: decimalComparison(left, right),
                right: integer(0),
              },
              result: { type: 'null', value: null },
            },
            { type: 'else', result: left },
          ],
        });
        return 'decimal';
      }
      if ((name === 'MIN' || name === 'MAX') && node.type === 'function' && args.length >= 2) {
        let result = exactOperand(args[0]!);
        for (const arg of args.slice(1))
          result = expression('xtea_decimal_scalar_' + name.toLowerCase(), [
            result,
            exactOperand(arg),
          ]);
        Object.assign(node, result);
        return 'decimal';
      }
      if (name === 'ABS' && args.length === 1) {
        Object.assign(node, expression('xtea_decimal_abs', args));
        return 'decimal';
      }
      if (name === 'ROUND' && args.length >= 1 && args.length <= 2) {
        Object.assign(node, expression('xtea_decimal_round', args));
        return 'decimal';
      }
      if (['COALESCE', 'IFNULL', 'IIF'].includes(name)) {
        node.args.value = args.map((arg, i) =>
          name === 'IIF' && i === 0
            ? kinds[0] === 'decimal'
              ? decimalTruthy(arg)
              : arg
            : exactOperand(arg),
        );
        return 'decimal';
      }
      if (
        [
          'GROUP_CONCAT',
          'STRING_AGG',
          'LENGTH',
          'SUBSTR',
          'SUBSTRING',
          'TRIM',
          'LTRIM',
          'RTRIM',
          'UPPER',
          'LOWER',
          'REPLACE',
          'INSTR',
          'XTEA_UPPER',
        ].includes(name)
      )
        return 'other';
      return fail('DECIMAL関数の精度を保証できません: ' + name);
    }
    case 'cast': {
      const kind = visitExpr(node.expr, scope, visitQuery);
      const target = key(node.target?.[0]?.dataType);
      if (['DECIMAL', 'NUMERIC'].includes(target)) {
        const scale = node.target?.[0]?.scale;
        Object.assign(
          node,
          expression('xtea_decimal_canonical', [
            exactOperand(node.expr),
            integer(Number.isInteger(scale) ? scale : -1),
          ]),
        );
        return 'decimal';
      }
      if (kind === 'decimal' && !['TEXT', 'CHAR', 'VARCHAR'].includes(target))
        return fail('DECIMALを浮動小数点/整数へCASTすると精度を失います。');
      return 'other';
    }
    case 'case': {
      const selector = node.expr;
      const selectorType = selector ? visitExpr(selector, scope, visitQuery) : 'other';
      let decimal = false;
      for (const arm of node.args ?? []) {
        if (arm.cond) {
          const conditionType = visitExpr(arm.cond, scope, visitQuery);
          if (selector && (selectorType === 'decimal' || conditionType === 'decimal')) {
            arm.cond = {
              type: 'binary_expr',
              operator: '=',
              left: decimalComparison(selector, arm.cond),
              right: integer(0),
            };
            node.expr = null;
          } else if (!selector && conditionType === 'decimal') arm.cond = decimalTruthy(arm.cond);
        }
        if (arm.result && visitExpr(arm.result, scope, visitQuery) === 'decimal') decimal = true;
      }
      if (decimal)
        for (const arm of node.args ?? []) if (arm.result) arm.result = exactOperand(arm.result);
      return decimal ? 'decimal' : 'other';
    }
    case 'exists':
      if (node.expr) visitExpr(node.expr, scope, visitQuery);
      return 'other';
    default: {
      // Inspect parsed children using resolved bindings, not a token/name match.
      // Unknown syntax may run in SQLite only when it cannot touch a DECIMAL.
      const pending: unknown[] = [node];
      while (pending.length) {
        const part = pending.pop();
        if (!part || typeof part !== 'object') continue;
        const child = part as Node;
        if (
          child.type === 'column_ref' &&
          fieldType(scope, child.column, child.table) === 'decimal'
        )
          return fail('式の型を解決できません: ' + node.type);
        if (child.type === 'double_quote_string' && fieldType(scope, child.value) === 'decimal')
          return fail('式の型を解決できません: ' + node.type);
        pending.push(...Object.values(child));
      }
      return 'other';
    }
  }
}

/** Return validated typed SQL. Physical table rewriting and authorizer follow this stage. */
export function transformTypedOperatorSql(
  document: ModelDocument,
  text: string,
  resolvedTables: ReadonlyMap<string, ModelTable> = new Map(
    document.tables.map((table) => [key(table.id), table]),
  ),
  /** The assignment target is DECIMAL even when the RHS mentions no DECIMAL column. */
  decimalAssignment = false,
  /** Capture types for the JDBC result adapter before SQLite erases expression metadata. */
  onProjection?: (
    named: ReadonlyMap<string, ValueType>,
    ordinal: readonly ValueType[] | undefined,
  ) => void,
): string {
  let ast: Node;
  const original = labelProjections(text);
  const distinct = encodeAggregateDistinct(original.sql);
  const nullOrder = encodeNullOrdering(distinct.sql);
  const window = encodeWindowFrames(nullOrder.sql);
  const bounds = encodeRowBounds(window.sql);
  try {
    ast = parser.astify(bounds.sql, {
      database: 'sqlite',
    }) as unknown as Node;
  } catch (error) {
    return fail('SQL式を解析できません: ' + String(error));
  }
  if (Array.isArray(ast) || ast.type !== 'select') return fail('SELECT読取のみ対応します。');
  const projections = new WeakMap<Node, { label: string; original: string; column?: string }>();
  const quotedColumns = new WeakSet<Node>();
  const walk = (node: unknown, visit: (node: Node) => void) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) walk(child, visit);
    } else {
      visit(node);
      for (const child of Object.values(node)) walk(child, visit);
    }
  };
  walk(ast, (query) => {
    if (query.type !== 'select' || !Array.isArray(query.columns)) return;
    const parts = original.lists.get(query.columns[0]?.as);
    if (!parts || parts.length !== query.columns.length - 1)
      return fail('SQL式を解析できません: 取得式の範囲を特定できません。');
    query.columns.shift();
    query.columns.forEach((entry: Node, i: number) => {
      if (!entry.as) {
        const expr = entry.expr;
        const column = expr.type === 'column_ref' && !expr.collate ? expr.column : undefined;
        projections.set(entry, { label: parts[i]!.join('').trim(), original: '', column });
        if (expr.type === 'double_quote_string') quotedColumns.add(entry);
      }
    });
  });
  if (distinct.names.size) {
    // Undo the DISTINCT grammar bridge before taking any projection snapshot.
    // The typed visitor must compare against SUM(DISTINCT ...) rather than
    // COUNT(DISTINCT marker(...)); only actual lowering should add an alias.
    walk(ast, (node) => {
      if (node.type !== 'aggr_func' || functionName(node) !== 'COUNT' || !node.args?.distinct)
        return;
      const wrapper = node.args.expr;
      if (wrapper?.type !== 'function') return;
      const name = distinct.names.get(functionName(wrapper));
      if (!name) return;
      node.name = name;
      node.args.expr = wrapper.args.value[0];
    });
  }
  // Projection sentinels are gone too. Frame, NULLS and row-bound markers
  // remain unchanged in both trees and are restored after serialization.
  walk(ast, (entry) => {
    const source = projections.get(entry);
    if (source) source.original = JSON.stringify(entry.expr);
  });
  const retainProjectionLabel = (entry: Node) => {
    const source = projections.get(entry);
    if (entry.as || !source?.label || source.original === JSON.stringify(entry.expr)) return;
    entry.as = source.column ?? source.label;
    entry.xteaProjectionLabel = true;
  };
  const tables = resolvedTables;
  const relationScales = new WeakMap<Relation, Map<string, number>>();
  const queryKinds = new WeakMap<Node, ValueType[]>();
  function scaleOf(node: Node, scope: Scope): number | undefined {
    if (node.type !== 'column_ref') return undefined;
    const name = key(node.column);
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      if (node.table) {
        const source = current.bindings.get(key(node.table));
        if (source) return relationScales.get(source)?.get(name);
      } else {
        const matches = [...current.bindings.values()].filter((source) => source.has(name));
        if (matches.length > 1) return undefined;
        if (matches.length) return relationScales.get(matches[0]!)?.get(name);
      }
    }
    return undefined;
  }
  function visitQuery(
    query: Node,
    outer?: Scope,
    projection?: (result: Relation) => void,
    compoundChild = false,
    declaredNames?: string[],
  ): Relation {
    if (query.type !== 'select') return fail('SELECT読取のみ対応します。');
    const ctes = new Map<string, Relation>();
    const inherited: Scope = { bindings: new Map(), ctes, parent: outer, aliases: new Map() };
    for (const item of query.with ?? []) {
      const name = key(item.name?.value);
      const declared: Relation = new Map();
      ctes.set(name, declared);
      const body = item.stmt?.ast as Node;
      if (!body) return fail('CTEの問合せが不正です。');
      const projected = visitQuery(
        body,
        inherited,
        (columns) => {
          const aliases = item.columns as Node[] | null;
          const names = [...columns];
          const scales = new Map<string, number>();
          if (aliases?.length) {
            const kinds = queryKinds.get(body) ?? [];
            for (let index = 0; index < aliases.length; index++) {
              const id = key(aliases[index]!.column);
              declared.set(
                id,
                names.length === aliases.length ? names[index]![1] : (kinds[index] ?? 'unknown'),
              );
              const scale = names[index] && relationScales.get(columns)?.get(names[index]![0]);
              if (scale !== undefined) scales.set(id, scale);
            }
          } else
            for (const [column, kind] of names) {
              declared.set(column, kind);
              const scale = relationScales.get(columns)?.get(column);
              if (scale !== undefined) scales.set(column, scale);
            }
          relationScales.set(declared, scales);
        },
        false,
        (item.columns as Node[] | null)?.map((column) => key(column.column)),
      );
      if (!declared.size) for (const [field, kind] of projected) declared.set(field, kind);
    }
    const scope: Scope = {
      bindings: new Map(),
      parent: inherited,
      aliases: new Map(),
      using: new Map(),
    };
    for (const source of query.from ?? []) {
      if (source.db) return fail('外部DBは接続されていません。');
      let fields: Relation;
      if (source.expr?.ast) fields = visitQuery(source.expr.ast, scope);
      else {
        const name = key(source.table);
        const binding = ctes.get(name) ?? findCte(outer, name);
        const table = binding ? undefined : tables.get(name);
        fields =
          binding ??
          (table
            ? new Map(
                table.fields
                  .filter((field) => !field.virtual)
                  .map((field) => [
                    key(field.id),
                    ['DECIMAL', 'NUMERIC'].includes(field.type) ? 'decimal' : 'other',
                  ]),
              )
            : new Map());
        if (table && !binding) {
          const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
          if (counter !== '*NONE' && !fields.has(key(counter))) fields.set(key(counter), 'other');
        }
        if (table && !binding)
          relationScales.set(
            fields,
            new Map(
              table.fields
                .filter((field) => ['DECIMAL', 'NUMERIC'].includes(field.type))
                .map((field) => [key(field.id), field.scale]),
            ),
          );
      }
      const previous = [...scope.bindings] as [string, Relation][];
      const alias = key(source.as ?? source.table);
      if (source.table || source.as) scope.bindings.set(alias, fields);
      if (source.on && visitExpr(source.on, scope, visitQuery) === 'decimal')
        source.on = decimalTruthy(source.on);
      if (source.using?.length) {
        const names = (source.using as Node[]).map((column) => key(column.value));
        const leftOf = (name: string) => previous.filter(([, relation]) => relation.has(name));
        const decimal = names.some(
          (name: string) =>
            fields.get(name) === 'decimal' ||
            leftOf(name).some(([, relation]) => relation.get(name) === 'decimal'),
        );
        if (decimal) {
          for (const name of names) {
            const left = leftOf(name);
            if (left.length !== 1 || !fields.has(name))
              return fail('DECIMAL JOIN USINGの列を一意に解決できません: ' + name);
            const lhs = scope.using?.get(name)?.left ?? left[0]![0];
            const lhsRef = { type: 'column_ref', table: lhs, column: name };
            const rhsRef = { type: 'column_ref', table: alias, column: name };
            const kind: ValueType =
              fields.get(name) === 'decimal' || left[0]![1].get(name) === 'decimal'
                ? 'decimal'
                : 'other';
            const condition: Node =
              kind === 'decimal'
                ? {
                    type: 'binary_expr',
                    operator: '=',
                    left: decimalComparison(lhsRef, rhsRef),
                    right: integer(0),
                  }
                : { type: 'binary_expr', operator: '=', left: lhsRef, right: rhsRef };
            source.on = source.on
              ? { type: 'binary_expr', operator: 'AND', left: source.on, right: condition }
              : condition;
            scope.using?.set(name, { left: lhs, right: alias, join: key(source.join), type: kind });
          }
          source.using = null;
        } else
          for (const name of names) {
            const left = leftOf(name);
            if (left.length === 1 && fields.has(name))
              scope.using?.set(name, {
                left: left[0]![0],
                right: alias,
                join: key(source.join),
                type: 'other',
              });
          }
      }
    }
    const decimalUsing = [...scope.using!.values()].some((binding) => binding.type === 'decimal');
    if (
      (query.distinct || decimalUsing) &&
      query.columns?.some((entry: Node) => entry.expr?.column === '*')
    ) {
      query.columns = query.columns.flatMap((entry: Node) => {
        if (entry.expr?.column !== '*') return [entry];
        const unqualified = !entry.expr.table;
        const sources: [string, Relation | undefined][] = entry.expr.table
          ? [[key(entry.expr.table), scope.bindings.get(key(entry.expr.table))]]
          : [...scope.bindings];
        const hasDecimal = sources.some(
          ([, fields]) => fields && [...fields.values()].includes('decimal'),
        );
        if (!(unqualified && decimalUsing) && !(query.distinct && hasDecimal)) return [entry];
        if (sources.some(([, fields]) => !fields?.size))
          return fail('DECIMALの*取得列を解決できません。');
        return sources.flatMap(([alias, fields]) =>
          [...fields!.keys()].flatMap((name) => {
            const merged = unqualified ? scope.using?.get(name) : undefined;
            if (merged?.right === alias) return [];
            return [
              {
                expr: { type: 'column_ref', table: merged ? null : alias, column: name },
                as: merged ? name : null,
              },
            ];
          }),
        );
      });
    }
    const output: Relation = new Map();
    const outputScales = new Map<string, number>();
    const projectedKinds: ValueType[] = [];
    let wildcard = false;
    for (const [columnIndex, entry] of (query.columns ?? []).entries()) {
      let expr = entry.expr as Node;
      if (
        !entry.as &&
        expr.type === 'column_ref' &&
        !expr.table &&
        scope.using?.has(key(expr.column))
      )
        entry.as = expr.column;
      let kind = visitExpr(expr, scope, visitQuery);
      // The RHS may have no DECIMAL source column (constant or INTEGER
      // arithmetic). Its destination still requires exact decimal evaluation.
      // Leave already transformed DECIMAL expressions alone: re-visiting a
      // generated xtea_decimal_* function would transform it a second time.
      if (query === ast && decimalAssignment && columnIndex === 0 && kind !== 'decimal') {
        entry.expr = exactOperand(expr);
        expr = entry.expr;
        kind = 'decimal';
      }
      if (
        outer &&
        kind === 'decimal' &&
        !entry.as &&
        expr.type !== 'column_ref' &&
        !declaredNames?.[columnIndex]
      )
        return fail('CTE/副問合せのDECIMAL計算列にはAS別名を指定してください。');
      // A quoted identifier may be reclassified by the parser bridge, but is
      // still the same direct column as far as SQLite naming is concerned.
      const source = projections.get(entry);
      if (source && expr.type === 'column_ref' && !expr.collate && quotedColumns.has(entry)) {
        source.original = JSON.stringify(expr);
        source.column = expr.column;
      }
      projectedKinds.push(kind);
      const scale = scaleOf(expr, scope);
      if (query.distinct && kind === 'decimal') {
        // A column expanded from * has no original projection of its own.
        if (!entry.as && !source && expr.type === 'column_ref') entry.as = expr.column;
        entry.expr = expression('xtea_decimal_canonical', [expr, integer(scale ?? -1)]);
      }
      retainProjectionLabel(entry);
      if (expr.type === 'column_ref' && expr.column === '*') {
        wildcard = true;
        const selected = expr.table ? scope.bindings.get(key(expr.table)) : null;
        for (const fields of selected ? [selected] : scope.bindings.values())
          for (const [name, type] of fields) output.set(name, type);
      } else {
        const name = entry.as ?? (expr.type === 'column_ref' ? expr.column : null);
        if (name) {
          output.set(key(name), kind);
          scope.aliases.set(key(name), kind);
          if (scale !== undefined) outputScales.set(key(name), scale);
        }
      }
    }
    relationScales.set(output, outputScales);
    queryKinds.set(query, projectedKinds);
    projection?.(output);
    if (query.where && visitExpr(query.where, scope, visitQuery) === 'decimal')
      query.where = decimalTruthy(query.where);
    const ordinalDecimal = (expr: Node): Node | null => {
      if (expr.type !== 'number' || !Number.isInteger(Number(expr.value))) return null;
      if (wildcard) {
        if ([...scope.bindings.values()].some((fields) => [...fields.values()].includes('decimal')))
          return fail('DECIMALを含む*と並べ替え/グループ化の位置指定は併用できません。');
        return null;
      }
      const index = Number(expr.value) - 1;
      return projectedKinds[index] === 'decimal' ? (query.columns[index]?.expr as Node) : null;
    };
    if (query.groupby)
      for (const group of query.groupby.columns ?? query.groupby) {
        const ordinal = ordinalDecimal(group);
        if (ordinal) Object.assign(group, decimalKey(structuredClone(ordinal)));
        else if (visitExpr(group, scope, visitQuery) === 'decimal')
          Object.assign(group, decimalKey(structuredClone(group)));
      }
    if (query.having && visitExpr(query.having, scope, visitQuery) === 'decimal')
      query.having = decimalTruthy(query.having);
    scope.preferAlias = true; // ORDER BY resolves output aliases before source fields.
    if (query.orderby)
      for (const order of query.orderby) {
        const ordinal = ordinalDecimal(order.expr);
        const alias =
          order.expr?.type === 'column_ref' && !order.expr.table ? key(order.expr.column) : null;
        const projected =
          alias && scope.aliases.get(alias) === 'decimal'
            ? (query.columns as Node[]).find(
                (entry) =>
                  key(entry.as ?? (entry.expr?.type === 'column_ref' ? entry.expr.column : '')) ===
                  alias,
              )
            : null;
        if (ordinal) order.expr = decimalKey(structuredClone(ordinal));
        else if (projected) order.expr = decimalKey(structuredClone(projected.expr));
        else if (visitExpr(order.expr, scope, visitQuery) === 'decimal')
          order.expr = decimalKey(order.expr);
      }
    scope.preferAlias = false;
    if (query._next) {
      const following = query._next as Node;
      visitQuery(following, inherited, undefined, true);
      const nextKinds = queryKinds.get(following) ?? [];
      const first = query.columns as Node[];
      const second = following.columns as Node[];
      const last = (() => {
        let part = following;
        while (part._next) part = part._next;
        return part;
      })();
      let keyedOrder = false;
      if (
        first.length !== second.length ||
        wildcard ||
        second.some((entry) => entry.expr?.column === '*')
      ) {
        if ([...projectedKinds, ...nextKinds].includes('decimal'))
          return fail('DECIMALの集合演算は同じ数の明示的な列を指定してください。');
      } else
        for (let index = 0; index < first.length; index++) {
          if (projectedKinds[index] !== 'decimal' && nextKinds[index] !== 'decimal') continue;
          if (projectedKinds[index] !== 'decimal')
            first[index]!.expr = exactOperand(first[index]!.expr);
          if (nextKinds[index] !== 'decimal')
            second[index]!.expr = exactOperand(second[index]!.expr);
          projectedKinds[index] = 'decimal';
          if (key(query.set_op) !== 'UNION ALL') {
            first[index]!.expr = expression('xtea_decimal_canonical', [
              first[index]!.expr,
              integer(-1),
            ]);
            second[index]!.expr = expression('xtea_decimal_canonical', [
              second[index]!.expr,
              integer(-1),
            ]);
          }
          retainProjectionLabel(first[index]!);
          retainProjectionLabel(second[index]!);
          const name = first[index]!.as ?? projections.get(first[index]!)?.column;
          if (name) output.set(key(name), 'decimal');
          for (const order of last.orderby ?? []) {
            if (
              (order.expr?.type === 'number' && Number(order.expr.value) === index + 1) ||
              (name &&
                order.expr?.type === 'column_ref' &&
                !order.expr.table &&
                key(order.expr.column) === key(name))
            ) {
              // A compound SELECT only permits projected terms in ORDER BY. Move
              // the order to a surrounding SELECT to use an exact numeric key.
              order.expr = decimalKey(
                order.expr?.type === 'number'
                  ? structuredClone(last.columns[index]!.expr)
                  : order.expr,
              );
              keyedOrder = true;
            }
          }
        }
      if (keyedOrder && !compoundChild) {
        const order = structuredClone(last.orderby);
        const limit = structuredClone(last.limit);
        const inner = { ...query };
        let innerLast = inner;
        while (innerLast._next) innerLast = innerLast._next;
        innerLast.orderby = null;
        innerLast.limit = null;
        const wrapper = parser.astify('SELECT * FROM (SELECT 1) AS xtea_result', {
          database: 'sqlite',
        }) as unknown as Node;
        wrapper.from[0].expr.ast = inner;
        wrapper.orderby = order;
        wrapper.limit = limit;
        for (const property of Object.keys(query)) delete query[property];
        Object.assign(query, wrapper);
      }
    }
    return output;
  }
  function findCte(scope: Scope | undefined, name: string): Relation | undefined {
    for (let parent = scope; parent; parent = parent.parent) {
      const relation = parent.ctes?.get(name);
      if (relation) return relation;
    }
    return undefined;
  }
  Object.assign(visitQuery, { frames: window.frames, nullOrder: nullOrder.markers });
  const result = visitQuery(ast);
  // A wildcard can expand to multiple physical columns, so do not apply
  // its AST positions to SQLite's expanded output. Named/physical types
  // cover that form without guessing offsets.
  const kinds = queryKinds.get(ast);
  onProjection?.(
    result,
    kinds && !ast.columns?.some((entry: Node) => entry.expr?.column === '*') ? kinds : undefined,
  );
  // sqlify quotes the alias but does not double embedded double quotes.
  // Escape only at serialization, after the visitor has resolved alias names.
  walk(ast, (entry) => {
    if (entry.xteaProjectionLabel) entry.as = entry.as.replaceAll('"', '""');
    const source = projections.get(entry);
    if (!entry.as && source && !source.column && source.original === JSON.stringify(entry.expr)) {
      const expression = restoreBareProjectionIdentifiers(entry.expr, source.label);
      if (expression !== undefined) entry.expr = { type: 'origin', value: expression };
    }
  });
  return restoreNullOrdering(
    restoreWindowFrames(
      restoreRowBounds(
        parser.sqlify(ast as Parameters<typeof parser.sqlify>[0], { database: 'sqlite' }),
        bounds.calls,
      ),
      window.frames,
    ),
    nullOrder.markers,
  );
}
