import {
  operatorCte,
  operatorCteName,
  operatorDefinitionTables,
  operatorParser as parser,
  operatorRefusal,
  operatorRelationKey,
  operatorSqlTokens,
  rejectOperatorSyntax,
  rethrowOperatorStack,
  parseOperatorSql,
  withGuestOperatorSql,
  type SqlInput,
  type SqlToken,
} from './application-operator-input';
import {
  generatesOperatorBinaryFunction,
  operatorPredicateComparisons as predicateComparisons,
  scanOperatorBinary,
} from './application-operator-binary-scan';
import { sqlTypeBinary, type ModelDocument, type ModelTable } from '@xtea/model';
import { terminalHostError } from './errors';
import {
  characterDeduplicationCollation,
  characterDeduplicationType,
  operatorComparisonRefusal,
  derbyCharacterOrder,
  derbyNullOrder,
} from './application-sql';
import { sqlNativeFunctionNames } from './sql-native-functions';
import { sqlQueryAggregateNames } from './sql-query-aggregates';
import { exactDecimalOperation } from './application-decimal';
const nativeFunctions = new Set(
  [...sqlNativeFunctionNames(), ...sqlQueryAggregateNames].map((name) => name.toUpperCase()),
);

// Work on parsed expression trees, never SQL token adjacency: decimal types
// follow resolved relation bindings through aliases, correlated queries and CTEs.
// node-sql-parser retains decimal literals as strings; JS Number must never
// touch a numeric literal in an expression involving a DECIMAL column.
type Node = Record<string, any>;
type ValueType =
  | 'decimal'
  | 'character'
  | 'binary'
  | 'computedBinary'
  | 'nonComparable'
  | 'null'
  | 'other'
  | 'unknown';
const isBinaryValue = (kind: ValueType) => kind === 'binary' || kind === 'computedBinary';
function declaredValueType(type: string): ValueType {
  if (sqlTypeBinary(type) && !operatorComparisonRefusal(type, '=')) return 'binary';
  if (operatorComparisonRefusal(type, 'SELECT DISTINCT')) return 'nonComparable';
  if (['DECIMAL', 'NUMERIC'].includes(type)) return 'decimal';
  return characterDeduplicationType(type) ? 'character' : 'other';
}
type ProjectedColumn = { name?: string; kind: ValueType; scale?: number; unresolved?: Node };
const unresolvedOrigin = new WeakMap<Node, Node>();
function unresolvedIn(node: Node): Node | undefined {
  return unresolvedOrigin.get(node);
}
// Name lookup addresses columns, but scalar/compound/declared CTE projections
// are ordered even when a value has no name (or names are duplicated).
type Relation = Map<string, ValueType> & {
  positions?: ProjectedColumn[];
  /** Inspection only: the ordered projection cannot be used in the next comparison. */
  incomplete?: DeferredOrigin;
};
const scalarOperands = new WeakMap<Node, { query: Node; kind: ValueType }>();
const positionsOf = (relation: Relation): ProjectedColumn[] =>
  relation.positions ?? [...relation].map(([name, kind]) => ({ name, kind }));
type Scope = {
  bindings: Map<string, Relation>;
  parent?: Scope;
  aliases: Relation;
  ctes?: Map<string, Relation>;
  using?: Map<
    string,
    { left: string; right: string; join: string; type: ValueType; members?: Set<string> }
  >;
  preferAlias?: boolean;
};
const key = operatorRelationKey;

/** node-sql-parser omits SQLite LIMIT/OFFSET scalar expressions. The predicate
 * compiler emits only this private five-literal bound ABI. Mask that finite
 * grammar, not arbitrary expressions/reads; resolved authorization still sees
 * the restored call. Markers avoid original numeric values and quoted data. */
function encodeRowBounds(source: SqlSource, inspection?: OperatorTypeInspection) {
  const text = source.sql;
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
    const start = tokens.slice(0, i).join('').length;
    if (inspection) source.rememberMaskedCall(tokens[i]!, start);
    source.replace(start, start + calls.get(id)!.length, id);
    tokens.splice(i, end - i + 1, id);
  }
  return calls;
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
      /[xX]'[0-9a-fA-F]*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[(?:[^\]]|\]\])*\]|[\p{L}_][\p{L}\p{N}_]*|\s+|./gu,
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

/** Collect original SELECT lists without inserting AST sentinels. An added
 * projection changes the parser's scalar-subquery grammar. */
function projectionLists(text: string) {
  const tokens = sqlTokens(text);
  const lists: string[][][] = [];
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
      const parts: string[][] = [];
      lists.push(parts);
      active.set(depth, { parts, start: at });
    }
  }
  finish(tokens.length, false);
  return lists;
}
export type MaskedOperatorCall = { name: string; offset: number };
class SqlSource {
  private offsets: number[];
  private readonly authored: string;
  readonly maskedCalls: MaskedOperatorCall[] = [];
  constructor(public sql: string) {
    this.authored = sql;
    this.offsets = Array.from({ length: sql.length + 1 }, (_, i) => i);
  }
  original(offset: number): number {
    return this.offsets[offset] ?? this.offsets.at(-1)!;
  }
  rememberMaskedCall(spelling: string, offset: number) {
    const start = this.original(offset);
    if (
      this.original(offset + spelling.length - 1) !== start + spelling.length - 1 ||
      !this.authored.startsWith(spelling, start)
    )
      return;
    const name = /^["`[]/.test(spelling)
      ? spelling.slice(1, -1).replaceAll(spelling[0]! + spelling[0]!, spelling[0]!)
      : spelling;
    this.maskedCalls.push({ name, offset: start });
  }
  replace(start: number, end: number, replacement: string, origin = this.original(start)) {
    this.sql = this.sql.slice(0, start) + replacement + this.sql.slice(end);
    this.offsets = [
      ...this.offsets.slice(0, start),
      ...Array<number>(replacement.length).fill(origin),
      ...this.offsets.slice(end),
    ];
  }
}
function tokenOffsets(tokens: string[]) {
  let offset = 0;
  return tokens.map((token) => {
    const start = offset;
    offset += token.length;
    return start;
  });
}
function parseDialectAggregateDistinct(source: SqlSource, inspection?: OperatorTypeInspection) {
  const tokens = sqlTokens(source.sql);
  const next = (at: number) => {
    let i = at + 1;
    while (i < tokens.length && /^\s+$/.test(tokens[i]!)) i++;
    return i;
  };
  const change = new Map<number, string>();
  const before = new Map<number, string>();
  // On inspection reserve a fresh marker so a genuine helper call in the
  // authored AST cannot be mistaken for a compiler wrapper and stripped.
  let markerPrefix = 'xtea_marker_';
  if (inspection) {
    const upper = key(source.sql);
    while (upper.includes(key(markerPrefix))) markerPrefix += '_';
  }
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
    if (depth) return malformed('DISTINCT集約の括弧が不正です。', inspection);
    change.set(i, 'COUNT');
    before.set(arg, `${markerPrefix}${name}(` + (before.get(arg) ?? ''));
    before.set(end - 1, ')' + (before.get(end - 1) ?? ''));
  }
  const offsets = tokenOffsets(tokens);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const offset = offsets[i]!;
    if (change.has(i)) source.replace(offset, offset + tokens[i]!.length, change.get(i)!);
    if (before.has(i)) source.replace(offset, offset, before.get(i)!);
  }
  return new RegExp(`^${key(markerPrefix)}(SUM|AVG|TOTAL|MIN|MAX)$`);
}

// node-sql-parser also omits SQLite's NULLS FIRST/LAST order suffix. Encode
// only the grammar as an adjacent ORDER BY marker; expression types still come
// from the scoped AST, and the suffix is restored after SQL generation.
function encodeNullOrdering(source: SqlSource) {
  const tokens = sqlTokens(source.sql);
  const offsets = tokenOffsets(tokens);
  const edits: { start: number; end: number; marker: string }[] = [];
  const markers: { marker: string; placement: 'FIRST' | 'LAST' }[] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (key(tokens[i]) !== 'NULLS') continue;
    let end = i + 1;
    while (end < tokens.length && /^\s+$/.test(tokens[end]!)) end++;
    const placement = key(tokens[end]);
    if (placement !== 'FIRST' && placement !== 'LAST') continue;
    let marker = `xtea_null_order_marker_${markers.length}`;
    while (source.sql.toUpperCase().includes(key(marker))) marker += '_';
    markers.push({ marker, placement });
    edits.push({ start: offsets[i]!, end: offsets[end]! + tokens[end]!.length, marker });
    i = end;
  }
  for (const { start, end, marker } of edits.reverse()) source.replace(start, end, `, ${marker}()`);
  return { markers };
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

function encodeDerbyWindows(source: SqlSource, inspection?: OperatorTypeInspection) {
  const tokens = sqlTokens(source.sql);
  const offsets = tokenOffsets(tokens);
  const previous = (i: number) => {
    while (--i >= 0 && /^\s+$/.test(tokens[i]!)) {}
    return i;
  };
  const next = (i: number) => {
    while (++i < tokens.length && /^\s+$/.test(tokens[i]!)) {}
    return i;
  };
  let marker = 'xtea_derby_rn';
  while (source.sql.toUpperCase().includes(key(marker))) marker += '_';
  const edits: [number, number][] = [];
  for (let i = 0; i < tokens.length; i++) {
    if (key(tokens[i]) !== 'OVER' || tokens[previous(i)] !== ')') continue;
    const close = previous(i),
      callOpen = previous(close),
      name = previous(callOpen);
    const open = next(i),
      end = next(open);
    if (
      key(tokens[name]) !== 'ROW_NUMBER' ||
      tokens[callOpen] !== '(' ||
      tokens[previous(name)] === '.' ||
      tokens[open] !== '(' ||
      tokens[end] !== ')'
    ) {
      // The frame bridge handles aggregates. Keep the finite ranking/offset
      // boundary and report the location in the original guest text.
      let depth = 1;
      let argumentOpen = close - 1;
      for (; argumentOpen >= 0; argumentOpen--) {
        if (tokens[argumentOpen] === ')') depth++;
        if (tokens[argumentOpen] === '(' && --depth === 0) break;
      }
      const aggregate = key(tokens[previous(argumentOpen)]);
      let nesting = 0;
      let hasFrame = false;
      for (let j = open; tokens[j] !== undefined; j++) {
        if (tokens[j] === '(') nesting++;
        if (tokens[j] === ')' && --nesting === 0) break;
        if (nesting === 1 && ['ROWS', 'RANGE', 'GROUPS'].includes(key(tokens[j]))) hasFrame = true;
      }
      if (
        !['SUM', 'AVG', 'COUNT', 'TOTAL', 'MIN', 'MAX', 'GROUP_CONCAT'].includes(aggregate) ||
        tokens[open] !== '(' ||
        tokens[end] === ')' ||
        (!hasFrame && !(aggregate === 'COUNT' && key(tokens[end]) === 'PARTITION'))
      ) {
        const message = `D16(3) この窓関数は対応していません（ROW_NUMBER() OVER () は使用可能、位置 ${source.original(offsets[i]!) + 1}）。`;
        if (!inspection) return typeRefusal(message);
        recordDeferred(inspection, 'undecided', message);
      }
      continue;
    }
    edits.push([offsets[name]!, offsets[end]! + 1]);
  }
  for (const [start, end] of edits.reverse()) source.replace(start, end, `${marker}()`);
  return { marker, used: edits.length !== 0 };
}
function encodeWindowFrames(source: SqlSource, inspection?: OperatorTypeInspection) {
  const tokens = sqlTokens(source.sql);
  const offsets = tokenOffsets(tokens);
  const edits: { start: number; end: number; text: string }[] = [];
  let prefix = 'xtea_window_frame_marker_';
  while (source.sql.toLowerCase().includes(prefix)) prefix += '_';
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
      hasOrder = false,
      previous = open;
    for (; close < tokens.length && depth; close++) {
      const token = tokens[close]!;
      if (token === '(') {
        depth++;
        // The frame grammar is replaced wholesale after this scan. Retain
        // call names in its masked bound expressions as authorization input.
        if (inspection && frame >= 0) {
          const spelling = tokens[previous]!;
          if (
            /^["`[]/.test(spelling) ||
            (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(spelling) &&
              !['ROWS', 'RANGE', 'GROUPS', 'BETWEEN', 'AND'].includes(key(spelling)))
          )
            source.rememberMaskedCall(spelling, offsets[previous]!);
        }
      } else if (token === ')') depth--;
      else if (depth === 1 && key(token) === 'ORDER') hasOrder = true;
      else if (depth === 1 && ['ROWS', 'RANGE', 'GROUPS'].includes(key(token)) && frame < 0)
        frame = close;
      if (!/^\s+$/.test(token)) previous = close;
    }
    if (depth) return malformed('窓関数の括弧が不正です。', inspection);
    const start = next(open);
    const missingPartition = key(tokens[start]) !== 'PARTITION';
    if (frame >= 0) {
      const marker = prefix + frames.length;
      const original = tokens
        .slice(frame, close - 1)
        .join('')
        .trim();
      frames.push({ marker, text: original, hadOrder: hasOrder });
      edits.push({
        start: offsets[frame]!,
        end: offsets[close - 1]!,
        text:
          (missingPartition && start === frame ? 'PARTITION BY 1 ' : '') +
          (hasOrder ? `, ${marker}()` : ` ORDER BY ${marker}()`),
      });
    }
    if (missingPartition && start !== frame)
      edits.push({ start: offsets[start]!, end: offsets[start]!, text: 'PARTITION BY 1 ' });
  }
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start))
    source.replace(start, end, text);
  return frames;
}

function restoreWindowFrames(text: string, frames: ReturnType<typeof encodeWindowFrames>): string {
  let result = text;
  for (const frame of frames) {
    const marker = frame.marker + String.raw`\s*\(\s*\)`;
    const prefix = frame.hadOrder ? String.raw`,\s*` : String.raw`ORDER\s+BY\s+`;
    const pattern = new RegExp(prefix + marker + String.raw`\s*(?:ASC|DESC)?`, 'gi');
    if (!pattern.test(result)) return fail('窓関数のフレームを復元できません。');
    result = result.replace(pattern, () => ' ' + frame.text);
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
const characterSetRefusal =
  '文字列の集合演算は重複比較の空白補完を保証できません。UNION ALLまたは固定検索条件を使用してください。';
const characterSetMismatch =
  '集合演算の同じ位置に互換性のない文字列型があります。明示的なCASTを指定してください。';
const characterUnionProjection = '文字列UNIONの取得位置を解決できません。';
const decimalSetProjection = 'DECIMALの集合演算は同じ数の明示的な列を指定してください。';
const characterSetOrder = 'ORDER BY: 集合演算の文字列には一意のAS別名を指定してください。';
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
function binaryComparison(left: Node, right: Node): Node {
  return expression('xtea_sql_binary_compare', [left, right]);
}
function binaryKey(value: Node): Node {
  return expression('xtea_sql_binary_key', [value]);
}
function characterComparison(left: Node, right: Node): Node {
  // Same blank-padded Derby comparison as the shared FixedWhere compiler.
  // Do not trim the stored/projected value or use a per-operator SQL rewrite.
  return expression('xtea_sql_compare', [
    { type: 'single_quote_string', value: 'string' },
    left,
    right,
  ]);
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
    const source = scalarOperands.get(node);
    if (source) {
      if (source.kind !== 'decimal')
        for (let part: Node | undefined = source.query; part; part = part._next) {
          const columns = part.columns as Node[] | undefined;
          if (columns?.length !== 1 || columns[0]!.expr?.column === '*') {
            const message = 'DECIMALスカラー副問合せは明示的な一列を指定してください。';
            return source.kind === 'unknown'
              ? typeRefusal(message, 'unresolved')
              : rewriteGapRefusal(message);
          }
          columns[0]!.expr = exactOperand(columns[0]!.expr);
        }
      return node;
    }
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
type DeferredOrigin = 'unresolved' | 'undecided';
export type OperatorTypeDeferral = Readonly<{ origin: DeferredOrigin; detail: string }>;
/** Keep a bounded record of deferred work, with an optional private observer
 * for the site-level oracle. None of this is a verdict on Derby legality. */
export type OperatorTypeInspection = Partial<Record<DeferredOrigin, string>> & {
  onDeferred?: (deferral: OperatorTypeDeferral) => void;
};
function recordDeferred(
  inspection: OperatorTypeInspection,
  origin: DeferredOrigin,
  detail: string,
) {
  inspection[origin] ??= detail;
  inspection.onDeferred?.({ origin, detail });
}
// Only explicit lowering diagnostics can be deferred at an operand boundary.
// Don't catch parser internals, stack exhaustion or positive policy hits.
const deferredExpressionErrors = new WeakMap<Error, DeferredOrigin>();
function inspectConversion<T>(inspection: OperatorTypeInspection, convert: () => T): T | undefined {
  try {
    return convert();
  } catch (error) {
    const origin = error instanceof Error && deferredExpressionErrors.get(error);
    if (!origin) throw error;
    recordDeferred(inspection, origin, (error as Error).message);
    return undefined;
  }
}
function fail(message: string): never {
  const error = new Error('TableOperator SQL: ' + message);
  deferredExpressionErrors.set(error, 'undecided');
  throw error;
}
function typeRefusal(message: string, origin: DeferredOrigin = 'undecided'): never {
  const error = terminalHostError(new Error('TableOperator SQL: ' + message));
  deferredExpressionErrors.set(error, origin);
  throw error;
}
function malformed(message: string, inspection?: OperatorTypeInspection): never {
  return inspection ? rejectOperatorSyntax('TableOperator SQL: ' + message) : fail(message);
}
function positiveD16Refusal(message: string): never {
  return operatorRefusal('d16', 'TableOperator SQL: ' + message);
}
function rewriteGapRefusal(message: string): never {
  return operatorRefusal('rewrite-gap', 'TableOperator SQL: ' + message);
}
type QueryVisitor = ((query: Node, scope: Scope) => Relation) & {
  check?: (kind: ValueType | undefined, operation: string, operand: Node) => void;
  rowNumberMarker?: string;
  frames?: ReturnType<typeof encodeWindowFrames>;
  nullOrder?: ReturnType<typeof encodeNullOrdering>['markers'];
  rememberUnresolved?: (node: Node) => void;
  inspection?: OperatorTypeInspection;
  expressionKinds?: WeakMap<Node, ValueType>;
};
function checkComparison(
  visitQuery: QueryVisitor,
  kind: ValueType | undefined,
  operation: string,
  operand: Node,
) {
  visitQuery.check?.(kind, operation, operand);
}
function characterOrderKey(node: Node) {
  return derbyCharacterOrder(node, (fn, kind, width, operand) =>
    expression(fn, [{ type: 'single_quote_string', value: kind }, integer(width), operand]),
  );
}

// Give an unnamed result a fixed column name *outside* its projected query;
// do not modify names or ordering in any branch, wildcard, or inner CTE.
function wrapOperatorSubquery(
  node: Node,
  mode: 'scalar' | 'in',
  kind: ValueType,
  inspection?: OperatorTypeInspection,
) {
  const inner = node.ast as Node;
  const distinct = mode === 'scalar' && inner.distinct === 'DISTINCT' && !inner._next;
  if (inspection) {
    if (distinct && kind === 'unknown')
      recordDeferred(inspection, 'unresolved', 'DISTINCTスカラー副問合せ');
    if (mode === 'scalar') scalarOperands.set(node, { query: inner, kind });
    return kind; // No auxiliary PEG parse for a synthetic SQL wrapper.
  }
  if (distinct && kind === 'unknown')
    return typeRefusal('DISTINCTスカラー副問合せの列型を解決できません。', 'unresolved');
  const equalityKey =
    kind === 'character'
      ? 'xtea_fixed_char_key(v)'
      : kind === 'decimal'
        ? 'xtea_decimal_canonical(v, -1)'
        : 'v';
  const source =
    mode === 'in'
      ? kind === 'binary'
        ? 'xtea_sql_binary_key(v)'
        : 'xtea_fixed_char_key(v)'
      : distinct
        ? `xtea_fixed_unique_value(xtea_fixed_unique(v, ${equalityKey}))`
        : 'CASE count(*) WHEN 0 THEN NULL WHEN 1 THEN max(v) ELSE xtea_operator_scalar_error() END';
  let name = 'xtea_operator_values';
  const used = parser
    .sqlify(inner as Parameters<typeof parser.sqlify>[0], { database: 'sqlite' })
    .toLowerCase();
  while (used.includes(name)) name += '_';
  const countRows = mode === 'scalar' && !distinct;
  const select = countRows ? 'SELECT * FROM (SELECT 1) LIMIT 2' : 'SELECT 1';
  const wrapper = parser.astify(`WITH ${name}(v) AS (${select}) SELECT ${source} FROM ${name}`, {
    database: 'sqlite',
  }) as Node;
  if (countRows) wrapper.with[0].stmt.ast.from[0].expr.ast = inner;
  else wrapper.with[0].stmt.ast = inner;
  if (mode === 'scalar') scalarOperands.set(node, { query: inner, kind });
  node.ast = wrapper;
  node.parentheses = true;
  return kind;
}

// Restore a private, single-argument AST marker after sqlification. The
// parser cannot represent COLLATE on arbitrary expressions. Keep literals
// and identifiers opaque, and handle nested markers in one token pass.
function restorePaddingInputs(text: string, marker: string) {
  const tokens = sqlTokens(text);
  const padded: boolean[] = [];
  for (let index = 0; index < tokens.length; index++) {
    if (key(tokens[index]) === marker && tokens[index + 1] === '(') {
      tokens[index] = '';
      padded.push(true);
      index++;
    } else if (tokens[index] === '(') padded.push(false);
    else if (tokens[index] === ')' && padded.pop())
      tokens[index] += characterDeduplicationCollation;
  }
  return tokens.join('');
}

function fieldType(
  scope: Scope,
  name: string,
  qualifier?: string | null,
  operand?: Node,
): ValueType {
  const type = (relation: Relation) => {
    const kind = relation.get(key(name)) ?? 'unknown';
    const origin = relation.positions?.find((column) => column.name === key(name))?.unresolved;
    if (kind === 'unknown' && operand && origin) unresolvedOrigin.set(operand, origin);
    return kind;
  };
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    if (qualifier) {
      const source = current.bindings.get(key(qualifier));
      if (source) return type(source);
    } else {
      const alias = current.aliases.get(key(name));
      if (current.preferAlias && alias) return type(current.aliases);
      const found = [...current.bindings.values()].filter((source) => source.has(key(name)));
      if (found.length > 1) return 'unknown'; // SQLite reports the ambiguous column.
      if (found.length) return type(found[0]!);
      if (alias) return type(current.aliases);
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
  visitQuery: QueryVisitor,
  subqueryMode: 'scalar' | 'set' = 'scalar',
): ValueType {
  const inspection = visitQuery.inspection;
  const kind = inspection
    ? (inspectConversion(inspection, () => resolveExpr(node, scope, visitQuery, subqueryMode)) ??
      'unknown')
    : resolveExpr(node, scope, visitQuery, subqueryMode);
  if (node && typeof node === 'object') visitQuery.expressionKinds?.set(node, kind);
  if (kind === 'computedBinary') checkComparison(visitQuery, kind, 'SQL式', node);
  if (node && kind === 'unknown' && !unresolvedIn(node)) {
    const children = [
      node.left,
      node.right,
      node.expr,
      ...(node.type === 'expr_list' ? node.value : []),
      ...(node.type === 'case' ? node.args.map((arm: Node) => arm.result) : []),
      ...(node.args?.type === 'expr_list' ? node.args.value : []),
    ];
    unresolvedOrigin.set(node, children.filter(Boolean).map(unresolvedIn).find(Boolean) ?? node);
  }
  if (node && kind === 'unknown' && node.column !== '*') visitQuery.rememberUnresolved?.(node);
  return kind;
}
function resolveExpr(
  node: Node,
  scope: Scope,
  visitQuery: QueryVisitor,
  subqueryMode: 'scalar' | 'set',
): ValueType {
  if (!node || typeof node !== 'object') return 'unknown';
  const inspection = visitQuery.inspection;
  if (node.ast) {
    const expr = node.ast.columns?.[0]?.expr;
    const parenthesizedConcat =
      subqueryMode === 'scalar' &&
      node.ast.columns?.length === 1 &&
      expr?.parentheses &&
      expr.type === 'binary_expr' &&
      expr.operator === '||';
    const concatMessage =
      'D16(3) スカラー副問合せの括弧付き連結は空白補完・型付き比較を保証できません。';
    if (parenthesizedConcat && !inspection) return typeRefusal(concatMessage);
    const result = visitQuery(node.ast, scope);
    const positions = positionsOf(result);
    const single = !result.incomplete && positions.length === 1 ? positions[0] : undefined;
    if (single?.unresolved) unresolvedOrigin.set(node, single.unresolved);
    if (inspection && !single) {
      recordDeferred(
        inspection,
        result.incomplete ?? 'undecided',
        subqueryMode === 'set'
          ? '集合副問合せ: projection width'
          : 'スカラー副問合せ: projection width',
      );
      return 'unknown';
    }
    if (subqueryMode === 'set') return single?.kind ?? 'unknown';
    if (!single) {
      checkComparison(visitQuery, 'unknown', 'スカラー副問合せ', node);
      return 'unknown';
    }
    if (parenthesizedConcat && single.kind === 'character')
      return positiveD16Refusal(concatMessage);
    return wrapOperatorSubquery(node, 'scalar', single.kind, inspection);
  }
  switch (node.type) {
    case 'column_ref': {
      if (node.column === '*') return 'unknown';
      if (!node.table && scope.using?.has(key(node.column))) {
        const merged = scope.using.get(key(node.column))!;
        if (inspection) return merged.type;
        const left = { type: 'column_ref', table: merged.left, column: node.column };
        const right = { type: 'column_ref', table: merged.right, column: node.column };
        if (merged.join.includes('FULL'))
          Object.assign(node, expression('COALESCE', [left, right]));
        else node.table = merged.join.includes('RIGHT') ? merged.right : merged.left;
        return merged.type;
      }
      return fieldType(scope, node.column, node.table, node);
    }
    case 'number':
    case 'bigint':
    case 'bool':
    case 'star':
    case 'param':
      return 'other';
    case 'hex_string':
      return 'binary';
    case 'double_quote_string': {
      if (scope.using?.has(key(node.value))) {
        Object.assign(node, { type: 'column_ref', table: null, column: node.value });
        delete node.value;
        return visitExpr(node, scope, visitQuery);
      }
      // The parser emits a string for SQLite's double-quoted identifiers. SQLite
      // resolves these as columns when the binding exists (DQS otherwise).
      const kind = fieldType(scope, node.value, undefined, node);
      if (kind !== 'unknown' || unresolvedIn(node)) {
        Object.assign(node, { type: 'column_ref', table: null, column: node.value });
        delete node.value;
      }
      return !inspection && kind === 'unknown' && !unresolvedIn(node) ? 'character' : kind;
    }
    case 'string':
    case 'single_quote_string':
      return 'character';
    case 'null':
      return 'null';
    case 'expr_list': {
      const kinds = (node.value as Node[]).map((item) =>
        visitExpr(item, scope, visitQuery, subqueryMode),
      );
      return kinds.includes('unknown')
        ? 'unknown'
        : kinds.includes('nonComparable')
          ? 'nonComparable'
          : kinds.includes('computedBinary')
            ? 'computedBinary'
            : kinds.includes('binary')
              ? 'binary'
              : kinds.includes('decimal')
                ? 'decimal'
                : kinds.includes('unknown')
                  ? 'unknown'
                  : kinds.includes('character')
                    ? 'character'
                    : 'other';
    }
    case 'unary_expr': {
      const kind = visitExpr(node.expr, scope, visitQuery);
      if (isBinaryValue(kind)) return 'computedBinary';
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
      const op = key(node.operator);
      const left = visitExpr(node.left, scope, visitQuery);
      const right = visitExpr(
        node.right,
        scope,
        visitQuery,
        ['IN', 'NOT IN'].includes(op) ? 'set' : 'scalar',
      );
      if (op === '||')
        return left === 'unknown' || right === 'unknown'
          ? 'unknown'
          : [left, right].some(isBinaryValue)
            ? 'computedBinary'
            : left === 'nonComparable' || right === 'nonComparable'
              ? 'nonComparable'
              : 'character';
      const predicate =
        predicateComparisons.has(op) && !((op === 'IS' || op === 'IS NOT') && right === 'null');
      if (predicate) {
        checkComparison(visitQuery, left, op, node.left);
        checkComparison(visitQuery, right, op, node.right);
        // An unresolved IN/BETWEEN element must not mask a separately typed
        // element in the same predicate.
        if (inspection && node.right.type === 'expr_list' && right === 'unknown')
          for (const operand of node.right.value)
            checkComparison(visitQuery, visitQuery.expressionKinds?.get(operand), op, operand);
      }
      if (
        (left === 'binary' || right === 'binary') &&
        predicateComparisons.has(op) &&
        !((op === 'IS' || op === 'IS NOT') && right === 'null')
      ) {
        if (![left, right].every((kind) => kind === 'binary' || kind === 'null')) {
          if (inspection) {
            recordDeferred(
              inspection,
              [left, right].includes('unknown') ? 'unresolved' : 'undecided',
              op,
            );
            return 'unknown';
          }
          checkComparison(
            visitQuery,
            'nonComparable',
            op,
            left === 'binary' ? node.right : node.left,
          );
        }
        if (comparison.has(op)) {
          node.left = binaryComparison(node.left, node.right);
          node.right = integer(0);
        } else if (op === 'IN' || op === 'NOT IN') {
          node.left = binaryKey(node.left);
          if (node.right.type !== 'expr_list') {
            checkComparison(visitQuery, 'unknown', op, node.right);
            if (inspection) return 'unknown';
          }
          node.right.value = node.right.value.map((value: Node) => {
            if (!value.ast) return binaryKey(value);
            wrapOperatorSubquery(value, 'in', 'binary', inspection);
            return value;
          });
        }
        return 'other';
      }
      if (!predicateComparisons.has(op) && [left, right].some(isBinaryValue))
        return 'computedBinary';
      if (left !== 'decimal' && right !== 'decimal') {
        if (
          (left === 'character' && right === 'unknown') ||
          (left === 'unknown' && right === 'character')
        )
          if (comparison.has(op) || ['IN', 'NOT IN', 'BETWEEN', 'NOT BETWEEN'].includes(op))
            return typeRefusal(
              '文字列比較の列型を解決できません。副問合せの列と別名を確認してください。',
              'unresolved',
            );
        // Do not force text comparison against a known nontext value (for
        // example an INTEGER column compared to a quoted numeric literal).
        if (left === 'character' && right === 'character') {
          if (comparison.has(op)) {
            node.left = characterComparison(node.left, node.right);
            node.right = integer(0);
          } else if (op === 'IN' || op === 'NOT IN') {
            node.left = expression('xtea_fixed_char_key', [node.left]);
            if (node.right.type !== 'expr_list') return typeRefusal('文字列INの式が不正です。');
            node.right.value = node.right.value.map((value: Node) => {
              if (value.ast) {
                wrapOperatorSubquery(value, 'in', 'character', inspection);
                return value;
              }
              return expression('xtea_fixed_char_key', [value]);
            });
          } else if (op === 'BETWEEN' || op === 'NOT BETWEEN') {
            if (node.right.type !== 'expr_list' || node.right.value.length !== 2)
              return typeRefusal('文字列BETWEENの式が不正です。');
            const [lower, upper] = node.right.value;
            Object.assign(node, {
              type: 'binary_expr',
              operator: op === 'BETWEEN' ? 'AND' : 'OR',
              left: {
                type: 'binary_expr',
                operator: op === 'BETWEEN' ? '>=' : '<',
                left: characterComparison(node.left, lower),
                right: integer(0),
              },
              right: {
                type: 'binary_expr',
                operator: op === 'BETWEEN' ? '<=' : '>',
                left: characterComparison(node.left, upper),
                right: integer(0),
              },
            });
          }
        }
        return 'other';
      }
      if (inspection && (left === 'unknown' || right === 'unknown')) return 'unknown';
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
      let name = functionName(node);
      if (name === key(visitQuery.rowNumberMarker)) return 'other';
      if (name === 'ROW_NUMBER' && !node.over)
        checkComparison(visitQuery, 'unknown', 'ROW_NUMBER() OVER ()', node);
      if (
        node.type === 'aggr_func' &&
        name === 'COUNT' &&
        node.args?.distinct &&
        node.args.expr?.type === 'function'
      ) {
        const marker = functionName(node.args.expr);
        if (/^XTEA_MARKER_(SUM|AVG|TOTAL|MIN|MAX)$/.test(marker)) {
          name = marker.slice('XTEA_MARKER_'.length);
          node.name = name;
          node.args.expr = node.args.expr.args.value[0];
        }
      }
      const args =
        node.args?.type === 'expr_list'
          ? (node.args.value as Node[])
          : node.args?.expr
            ? [node.args.expr as Node]
            : [];
      const kinds = args.map((arg) =>
        visitExpr(arg, scope, visitQuery, name === 'EXISTS' ? 'set' : 'scalar'),
      );
      if (
        generatesOperatorBinaryFunction(
          name,
          node.type === 'aggr_func',
          kinds.some(isBinaryValue),
          kinds[0] === 'binary',
        )
      )
        return 'computedBinary';
      if (name === 'NULLIF' && args.length === 2) {
        for (const [i, kind] of kinds.entries()) checkComparison(visitQuery, kind, name, args[i]!);
      }
      if (node.type === 'aggr_func' && node.args?.distinct && args.length === 1) {
        checkComparison(visitQuery, kinds[0], name + ' DISTINCT', args[0]!);
        if (name === 'COUNT' && kinds[0] === 'character') {
          const { pad } = visitQuery as typeof visitQuery & { pad: (value: Node) => Node };
          if (node.over) {
            const message = '窓関数のDISTINCTはSQLiteでサポートされません。';
            if (!inspection) return typeRefusal(message);
            recordDeferred(inspection, 'undecided', message);
          } else {
            node.args.expr = pad(args[0]!);
            node.name = 'xtea_query_distinct_count';
            return 'other';
          }
        }
        if (kinds[0] === 'character') {
          if (['SUM', 'AVG', 'TOTAL'].includes(name))
            return positiveD16Refusal(
              name + ' DISTINCT: 数値集約には型付き数値式を指定してください。',
            );
          if (['MIN', 'MAX'].includes(name) && !node.over) {
            // DISTINCT does not change extrema. Use Derby ordering rather than
            // applying the equality-only RTRIM collation as a sort key.
            Object.assign(
              node,
              expression('xtea_query_result', [
                expression('xtea_query_' + name.toLowerCase(), [
                  {
                    type: 'single_quote_string',
                    value: JSON.stringify({ kind: 'string', distinct: false }),
                  },
                  args[0]!,
                ]),
              ]),
            );
            return 'character';
          }
        }
      }
      if (node.over) {
        for (const part of node.over.partitionby ?? []) {
          const kind = visitExpr(part.expr, scope, visitQuery);
          checkComparison(visitQuery, kind, 'PARTITION BY', part.expr);
          if (kind === 'decimal') {
            if (inspection) inspectConversion(inspection, () => exactOperand(part.expr));
            else part.expr = decimalKey(part.expr);
          } else if (!inspection && kind === 'character') part.expr = characterOrderKey(part.expr);
        }
        const frames = visitQuery.frames ?? [];
        const nullMarkers = visitQuery.nullOrder ?? [];
        const frame = frames.find((item) =>
          node.over.orderby?.some((order: Node) => functionName(order.expr) === key(item.marker)),
        );
        const ordered = (node.over.orderby ?? []).filter(
          (order: Node) =>
            !frames.some((item) => functionName(order.expr) === key(item.marker)) &&
            !nullMarkers.some((item) => functionName(order.expr) === key(item.marker)),
        );
        let numericOrder: Node | undefined;
        for (const order of ordered) {
          const kind = visitExpr(order.expr, scope, visitQuery);
          checkComparison(visitQuery, kind, 'ORDER BY', order.expr);
          if (kind === 'decimal') {
            numericOrder = order.expr;
            if (inspection) inspectConversion(inspection, () => exactOperand(order.expr));
            else order.expr = decimalKey(order.expr);
          } else if (!inspection && kind === 'character')
            order.expr = characterOrderKey(order.expr);
        }
        // Frame distance lowering (and its constant-expression parse) is not
        // needed to inspect the already visited arguments, partition and order.
        if (inspection && frame && numericOrder && /^RANGE\s+/i.test(frame.text))
          recordDeferred(inspection, 'undecided', 'DECIMAL RANGE bounds');
        if (!inspection && frame && numericOrder) {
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
      // Byte-producing scalar expressions must not inherit plain-byte permits.
      // Leave the existing plain MIN/MAX path unchanged (S30-F2).
      if (kinds.includes('computedBinary')) return 'computedBinary';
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
        if (kinds.includes('decimal')) {
          node.args.expr = expression('xtea_decimal_canonical', [
            exactOperand(args[0]!),
            integer(-1),
          ]);
        }
        node.name = 'xtea_query_distinct_count';
        return 'other';
      }
      if (
        inspection &&
        kinds.includes('unknown') &&
        ['COALESCE', 'IFNULL', 'NULLIF', 'IIF', 'MIN', 'MAX'].includes(name)
      )
        return 'unknown';
      if (
        !kinds.includes('decimal') &&
        kinds.includes('character') &&
        name === 'NULLIF' &&
        args.length === 2
      ) {
        Object.assign(node, {
          type: 'case',
          expr: null,
          args: [
            {
              type: 'when',
              cond: {
                type: 'binary_expr',
                operator: '=',
                left: characterComparison(args[0]!, args[1]!),
                right: integer(0),
              },
              result: { type: 'null', value: null },
            },
            { type: 'else', result: args[0]! },
          ],
        });
        return 'character';
      }
      if (
        kinds.includes('nonComparable') &&
        ['COALESCE', 'IFNULL', 'NULLIF', 'IIF', 'MIN', 'MAX'].includes(name)
      )
        return 'nonComparable';
      if (!kinds.includes('decimal')) {
        const values = name === 'IIF' ? kinds.slice(1) : kinds;
        if (['COALESCE', 'IFNULL', 'NULLIF', 'IIF', 'MIN', 'MAX'].includes(name)) {
          if (values.includes('unknown')) return 'unknown';
          if (values.includes('binary')) return 'binary';
          if (values.includes('character')) return 'character';
          return values.every((kind) => kind === 'null') ? 'null' : 'other';
        }
        if (
          [
            'TRIM',
            'LTRIM',
            'RTRIM',
            'UPPER',
            'LOWER',
            'SUBSTR',
            'SUBSTRING',
            'REPLACE',
            'XTEA_UPPER',
            'PRINTF',
            'FORMAT',
            'GROUP_CONCAT',
            'STRING_AGG',
          ].includes(name)
        )
          return 'character';
        if (
          [
            'COUNT',
            'SUM',
            'AVG',
            'TOTAL',
            'ABS',
            'ROUND',
            'LENGTH',
            'INSTR',
            'SIGN',
            'UNICODE',
            'ROW_NUMBER',
            'DENSE_RANK',
            'RANK',
            'NTILE',
            'PERCENT_RANK',
            'CUME_DIST',
            'EXISTS',
            'NOT',
            'XTEA_FIXED_CHAR_KEY',
            'XTEA_FIXED_UNIQUE',
            'XTEA_FIXED_UNIQUE_VALUE',
            'XTEA_NUMBER_KEY',
            'XTEA_QUERY_BOUND',
            'XTEA_TIMESTAMP_KEY',
            'XTEA_DECIMAL_KEY',
            'XTEA_DECIMAL_TRUTHY',
          ].includes(name)
        )
          return 'other';
        if (['LEAD', 'LAG', 'FIRST_VALUE', 'LAST_VALUE', 'NTH_VALUE'].includes(name))
          return kinds[0] ?? 'unknown';
        return 'unknown';
      }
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
      if (isBinaryValue(kind) || sqlTypeBinary(target)) return 'computedBinary';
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
      if (kind === 'decimal' && !characterDeduplicationType(target))
        return fail('DECIMALを浮動小数点/整数へCASTすると精度を失います。');
      return declaredValueType(target);
    }
    case 'case': {
      const selector = node.expr;
      const selectorType = selector ? visitExpr(selector, scope, visitQuery) : 'other';
      let decimal = false;
      let character = false;
      let nonComparable = false,
        binary = false,
        unknown = false;
      const arms = (node.args ?? []) as Node[];
      const conditions = arms.map((arm) =>
        arm.cond ? visitExpr(arm.cond, scope, visitQuery) : 'other',
      );
      if (selector) {
        checkComparison(visitQuery, selectorType, 'CASE', selector);
        for (const [i, kind] of conditions.entries())
          if (arms[i]?.cond) checkComparison(visitQuery, kind, 'CASE', arms[i]!.cond);
      }
      // In inspection, a comparison's lowering failure cannot hide any
      // THEN/ELSE checks or the other comparisons. Public lowering still
      // converts each predicate before visiting its corresponding result.
      const results =
        inspection &&
        arms.map((arm) => (arm.result ? visitExpr(arm.result, scope, visitQuery) : 'other'));
      const characterSelector =
        selector && (selectorType === 'character' || conditions.includes('character'));
      for (const [index, arm] of arms.entries()) {
        if (arm.cond) {
          const conditionType = conditions[index];
          if (inspection) {
            if (
              selectorType !== 'unknown' &&
              conditionType !== 'unknown' &&
              (selectorType === 'decimal' || conditionType === 'decimal')
            ) {
              if (selector) inspectConversion(inspection, () => exactOperand(selector));
              inspectConversion(inspection, () => exactOperand(arm.cond));
            }
          } else if (selector && (selectorType === 'decimal' || conditionType === 'decimal')) {
            arm.cond = {
              type: 'binary_expr',
              operator: '=',
              left: decimalComparison(selector, arm.cond),
              right: integer(0),
            };
            node.expr = null;
          } else if (characterSelector) {
            arm.cond = {
              type: 'binary_expr',
              operator: '=',
              left: characterComparison(selector, arm.cond),
              right: integer(0),
            };
            node.expr = null;
          } else if (!selector && conditionType === 'decimal') arm.cond = decimalTruthy(arm.cond);
        }
        if (arm.result) {
          const kind = results ? results[index]! : visitExpr(arm.result, scope, visitQuery);
          if (kind === 'decimal') decimal = true;
          if (kind === 'character') character = true;
          if (kind === 'nonComparable') nonComparable = true;
          if (isBinaryValue(kind)) binary = true;
          if (kind === 'unknown') unknown = true;
        }
      }
      if (nonComparable) return 'nonComparable';
      if (unknown) return 'unknown';
      if (binary) return 'computedBinary';
      if (decimal)
        for (const arm of arms) {
          if (!arm.result) continue;
          if (inspection) inspectConversion(inspection, () => exactOperand(arm.result));
          else arm.result = exactOperand(arm.result);
        }
      return decimal ? 'decimal' : character ? 'character' : 'other';
    }
    case 'exists':
      if (node.expr) visitExpr(node.expr, scope, visitQuery, 'set');
      return 'other';
    default: {
      if (inspection) {
        // Unknown lowering does not make nested operands/queries opaque.
        const visitChild = (value: unknown): void => {
          if (!value || typeof value !== 'object') return;
          const child = value as Node;
          if (child.ast || typeof child.type === 'string') visitExpr(child, scope, visitQuery);
          else for (const nested of Object.values(child)) visitChild(nested);
        };
        for (const child of Object.values(node)) visitChild(child);
        recordDeferred(inspection, 'undecided', String(node.type));
        return 'unknown';
      }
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
      return 'unknown';
    }
  }
}

/** Return validated typed SQL. Physical table rewriting and authorizer follow this stage. */
export function transformTypedOperatorSql(
  document: ModelDocument,
  text: string,
  resolvedTables: ReadonlyMap<string, ModelTable> = operatorDefinitionTables(document, 'last'),
  /** The assignment target is DECIMAL even when the RHS mentions no DECIMAL column. */
  decimalAssignment = false,
  /** Write expressions have already been parsed and checked in their original statement. */
  prepared?: { query: Node; clause: 'WHERE' | 'SET' | 'VALUES' },
  guest?: {
    input?: SqlInput;
    validate?: (sql: string) => void;
    normalize?: (tokens: SqlToken[]) => string;
    scanOnly?: boolean;
    syntax?: (error: Error) => never;
    projection?: ReadProjection;
  },
): string {
  if (prepared)
    return typeParsedSql(
      text,
      resolvedTables,
      decimalAssignment,
      parseTypedSql(text, prepared.query),
      prepared,
    );
  return withGuestOperatorSql(
    guest?.input ?? { kind: 'read', text },
    (tokens) => {
      const sql = guest?.normalize?.(tokens) ?? text;
      guest?.validate?.(sql);
      return parseTypedSql(sql, undefined, guest?.syntax);
    },
    ({ ast, source }, tokens) =>
      scanOperatorBinary(ast, resolvedTables, tokens, (offset) => source.original(offset)),
    (parsed) =>
      guest?.scanOnly
        ? ''
        : typeParsedSql(
            text,
            resolvedTables,
            decimalAssignment,
            parsed,
            undefined,
            guest?.projection,
          ),
  );
}

/** Generated source has already validated its operands/fragments, not yet
 * their SQL types. Never run guest checks on its host-generated helper calls. */
type ReadProjection = (named: ReadonlyMap<string, ValueType>, ordinal: ValueType[]) => void;

export function transformGeneratedOperatorRead(
  text: string,
  tables: ReadonlyMap<string, ModelTable>,
  projection?: ReadProjection,
) {
  try {
    const parsed = parseTypedSql(text);
    scanOperatorBinary(parsed.ast, tables, operatorSqlTokens(text), (offset) =>
      parsed.source.original(offset),
    );
    return typeParsedSql(text, tables, false, parsed, undefined, projection);
  } catch (error) {
    rethrowOperatorStack(error, 0);
    throw error;
  }
}

function walkSqlNodes(node: unknown, visit: (node: Node) => void) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const child of node) walkSqlNodes(child, visit);
  } else {
    visit(node as Node);
    for (const child of Object.values(node)) walkSqlNodes(child, visit);
  }
}
function sqlShape(expr: Node) {
  return JSON.stringify(expr, (name, value) => (name === 'loc' ? undefined : value));
}

export function parseTypedSql(
  text: string,
  prepared?: Node,
  syntax?: (error: Error) => never,
  inspection?: OperatorTypeInspection,
) {
  const source = new SqlSource(text);
  // node-sql-parser trims the input before reporting locations.
  source.replace(0, text.length - text.trimStart().length, '');
  const labels = prepared ? undefined : projectionLists(source.sql);
  const window = prepared ? { marker: '', used: false } : encodeDerbyWindows(source, inspection);
  const distinctMarker = prepared ? undefined : parseDialectAggregateDistinct(source, inspection);
  const nullOrder = prepared
    ? { markers: [] as ReturnType<typeof encodeNullOrdering>['markers'] }
    : encodeNullOrdering(source);
  const frames = prepared ? [] : encodeWindowFrames(source, inspection);
  const bounds = prepared ? new Map<string, string>() : encodeRowBounds(source, inspection);
  const ast =
    prepared ??
    parseOperatorSql(
      source.sql,
      syntax ??
        ((error) => {
          const offset =
            (error as Error & { location?: { start?: { offset?: number } } }).location?.start
              ?.offset ?? 0;
          return typeRefusal(
            `D16(3) SQL式を解析できません（位置 ${source.original(offset) + 1}）。空白補完・型付き比較を保証できません: ${String(error)}`,
          );
        }),
    );
  // Restore parser-only DISTINCT markers before taking the projection snapshot.
  if (distinctMarker)
    walkSqlNodes(ast, (node) => {
      if (
        node.type !== 'aggr_func' ||
        functionName(node) !== 'COUNT' ||
        !node.args?.distinct ||
        node.args.expr?.type !== 'function'
      )
        return;
      const marker = distinctMarker.exec(functionName(node.args.expr));
      if (marker) {
        node.name = marker[1];
        node.args.expr = node.args.expr.args.value[0];
      }
    });
  const projections = new WeakMap<Node, { label: string; original: string; column?: string }>();
  const quotedColumns = new WeakSet<Node>();
  if (labels) {
    const queries: Node[] = [];
    const collect = (node: unknown) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) {
        for (const child of node) collect(child);
      } else {
        const item = node as Node;
        // WITH bodies precede the owning SELECT; compound arms follow it.
        if (item.type === 'select') {
          collect(item.with);
          queries.push(item);
        }
        for (const [property, child] of Object.entries(item))
          if (item.type !== 'select' || property !== 'with') collect(child);
      }
    };
    collect(ast);
    const unmapped = () => {
      const message = 'SQL式: 取得式の範囲を特定できません（位置 1）。';
      if (!inspection) return typeRefusal(message);
      recordDeferred(inspection, 'unresolved', message);
    };
    if (queries.length !== labels.length) unmapped();
    else
      queries.forEach((query, ordinal) => {
        if (!Array.isArray(query.columns)) return;
        const parts = labels[ordinal]!;
        if (parts.length !== query.columns.length) return unmapped();
        query.columns.forEach((entry: Node, index: number) => {
          if (entry.as) return;
          const expr = entry.expr;
          projections.set(entry, {
            label: parts[index]!.join('').trim(),
            original: sqlShape(expr),
            column: expr.type === 'column_ref' && !expr.collate ? expr.column : undefined,
          });
          if (expr.type === 'double_quote_string') quotedColumns.add(entry);
        });
      });
  }
  return { ast, source, window, nullOrder, frames, bounds, projections, quotedColumns };
}

/** Definition-only policy inspection. Both input paths have already parsed;
 * no SQL emission or second parse of a lowered subquery/expression is needed. */
export function inspectParsedOperatorTypes(
  text: string,
  tables: ReadonlyMap<string, ModelTable>,
  parsed: ReturnType<typeof parseTypedSql>,
  inspection: OperatorTypeInspection,
) {
  typeParsedSql(text, tables, false, parsed, undefined, undefined, inspection);
}

function typeParsedSql(
  text: string,
  tables: ReadonlyMap<string, ModelTable>,
  decimalAssignment: boolean,
  parsed: ReturnType<typeof parseTypedSql>,
  prepared?: { clause: 'WHERE' | 'SET' | 'VALUES' },
  projection?: ReadProjection,
  inspection?: OperatorTypeInspection,
): string {
  const { ast, source, window, nullOrder, frames, bounds, projections, quotedColumns } = parsed;
  if (Array.isArray(ast) || (!inspection && ast.type !== 'select'))
    return fail('SELECT読取のみ対応します。');
  const retainProjectionLabel = (entry: Node) => {
    const source = projections.get(entry);
    if (entry.as || !source?.label || source.original === sqlShape(entry.expr)) return;
    entry.as = source.column ?? source.label;
    entry.xteaProjectionLabel = true;
  };
  const bareProjection = (entry: Node) => {
    const authored = projections.get(entry);
    if (
      entry.as ||
      !authored ||
      authored.column ||
      !['binary_expr', 'aggr_func', 'function'].includes(entry.expr.type) ||
      authored.original !== sqlShape(entry.expr)
    )
      return undefined;
    return restoreBareProjectionIdentifiers(entry.expr, authored.label);
  };
  let paddingMarker = 'XTEA_DEDUP_PADDING';
  const inputText = text.toUpperCase();
  const originalTokens = sqlTokens(text);
  const offsets = tokenOffsets(originalTokens);
  const usingOffsets = new WeakMap<Node, number>();
  // The SQLite parser omits locations on USING identifiers. Bind each parsed
  // list to its own lexical list before resolving scopes (which visits FROM
  // before SELECT expressions, unlike source order).
  const usingLists: { name: string; offset: number }[][] = [];
  const tokens = originalTokens.flatMap((token, i) =>
    /^\s+$/.test(token) ? [] : [{ token, offset: offsets[i]! }],
  );
  const identifier = (token: string) => key(token.replace(/^["`[]|["`\]]$/g, ''));
  for (let i = 0; i < tokens.length; i++) {
    if (key(tokens[i]!.token) !== 'USING' || tokens[i + 1]?.token !== '(') continue;
    const list: { name: string; offset: number }[] = [];
    for (let j = i + 2; j < tokens.length && tokens[j]!.token !== ')'; j += 2) {
      list.push({ name: identifier(tokens[j]!.token), offset: tokens[j]!.offset });
      if (tokens[j + 1]?.token !== ',') break;
    }
    usingLists.push(list);
  }
  let usingIndex = 0;
  function bindUsingPositions(node: unknown) {
    if (!node || typeof node !== 'object') return;
    for (const [property, child] of Object.entries(node)) {
      if (property === 'using' && Array.isArray(child) && child.length) {
        const list = usingLists[usingIndex++];
        if (
          list?.length !== child.length ||
          !child.every((column, i) => key(column.value) === list[i]!.name)
        ) {
          const message = `JOIN USING: 列の位置を解決できません（位置 ${(list?.[0]?.offset ?? 0) + 1}）。`;
          if (!inspection) return typeRefusal(message);
          recordDeferred(inspection, 'unresolved', message);
        } else child.forEach((column, i) => usingOffsets.set(column, list[i]!.offset));
      } else bindUsingPositions(child);
    }
  }
  if (usingLists.length) bindUsingPositions(ast);
  function operandOffset(operand: Node, operation: string) {
    if (Number.isInteger(operand.loc?.start.offset))
      return source.original(operand.loc.start.offset);
    if (operand.sourceOffset !== undefined) return operand.sourceOffset;
    let start = operand;
    while (true) {
      const first = start.left ?? (start.type === 'expr_list' ? start.value[0] : undefined);
      if (!first) break;
      start = first;
    }
    if (Number.isInteger(start.loc?.start.offset)) return source.original(start.loc.start.offset);
    const token =
      start.column ??
      (start.name
        ? functionName(start).split('.').at(-1)
        : ['cast', 'case'].includes(start.type)
          ? start.type
          : undefined);
    // Some SQLite AST leaves have no loc. For a concatenation, anchor the
    // unlocated left input to its operator, not to a projection or SET target
    // that happens to repeat the same column name.
    const binaryLiteral = start.type === 'hex_string' ? `X'${start.value}'` : undefined;
    const leftToken = start.column ?? binaryLiteral;
    if (operand.operator === '||' && leftToken) {
      const after = prepared
        ? (offsets[originalTokens.findIndex((value) => key(value) === prepared.clause)] ?? 0)
        : 0;
      const index = tokens.findIndex(
        ({ token, offset }, i) =>
          offset >= after &&
          identifier(token) === key(leftToken) &&
          tokens[i + 1]?.token === '|' &&
          tokens[i + 2]?.token === '|',
      );
      if (index >= 0) return tokens[tokens[index - 1]?.token === '.' ? index - 2 : index]!.offset;
    }
    const clause = prepared
      ? (offsets[originalTokens.findIndex((value) => key(value) === prepared.clause)] ?? 0)
      : ['GROUP BY', 'ORDER BY', 'SELECT DISTINCT'].includes(operation)
        ? inputText.indexOf(operation)
        : predicateComparisons.has(operation)
          ? inputText.indexOf('WHERE')
          : -1;
    const index =
      typeof token === 'string'
        ? originalTokens.findIndex(
            (value, i) =>
              offsets[i]! >= clause && key(value.replace(/^["`[]|["`\]]$/g, '')) === key(token),
          )
        : -1;
    return index >= 0 ? offsets[index]! : Math.max(0, inputText.indexOf(operation));
  }
  function check(kind: ValueType | undefined, operation: string, operand: Node) {
    if (kind === 'computedBinary')
      return positiveD16Refusal(
        `D16(a)区分3 ${operation}: computed binary の生成は許可されません（位置 ${operandOffset(operand, operation) + 1}）。`,
      );
    if (kind === 'nonComparable')
      return positiveD16Refusal(
        `${operation}: この型は原本で比較・重複比較できません（位置 ${operandOffset(operand, operation) + 1}）。`,
      );
    if (kind === 'binary') {
      const refusal = operatorComparisonRefusal(
        'VARBINARY',
        operation === 'JOIN USING' ? '=' : operation,
      );
      if (refusal)
        return positiveD16Refusal(`${refusal}（位置 ${operandOffset(operand, operation) + 1}）`);
    }
    if (kind && kind !== 'unknown') return;
    // Classification mode: record the unresolved item and continue, so an
    // independent decidable refusal elsewhere still wins. The public path
    // keeps throwing exactly as before.
    if (inspection) {
      recordDeferred(inspection, 'unresolved', operation);
      return;
    }
    const offset = operandOffset(unresolvedIn(operand) ?? operand, operation);
    return typeRefusal(
      `D16(3) ${operation}: 列型を解決できません（位置 ${Math.min(text.length, offset) + 1}）。`,
    );
  }
  function defaultNullOrder(orders: Node[], index: number) {
    if (
      nullOrder.markers.some(
        ({ marker }) => functionName(orders[index + 1]?.expr ?? {}) === key(marker),
      )
    )
      return;
    let marker = `xtea_operator_null_${nullOrder.markers.length}`;
    while (inputText.includes(key(marker))) marker += '_';
    nullOrder.markers.push({
      marker,
      placement: derbyNullOrder(key(orders[index]!.type) === 'DESC'),
    });
    orders.splice(index + 1, 0, { expr: expression(marker, []), type: 'ASC' });
  }
  while (inputText.includes(paddingMarker)) paddingMarker += '_';
  const paddingInputs = new WeakSet<Node>();
  let paddedOutput = false;
  function pad(value: Node) {
    paddedOutput = true;
    return expression(paddingMarker, [value]);
  }
  function padDeduplicationInput(entry: Node) {
    if (inspection || paddingInputs.has(entry)) return;
    const expr = entry.expr as Node;
    if (!entry.as) {
      const sql = parser.exprToSQL(expr as Parameters<typeof parser.exprToSQL>[0], {
        database: 'sqlite',
      });
      entry.as = expr.type === 'column_ref' ? expr.column : sql.replaceAll('"', '""');
    }
    // RTRIM is equality on blank-padded text without altering the selected value.
    entry.expr = pad(expr);
    paddingInputs.add(entry);
  }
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
  function inspectCompound(
    inspection: OperatorTypeInspection,
    head: Node,
    output: Relation,
    inherited: Scope,
    scope: Scope,
    deduplicatingUnion: boolean,
  ) {
    // PEG represents a flat compound as a right-linked list, not a
    // right-associated expression. Fold the parsed arms in SQL order. The
    // left input is the accumulated result; the right input is one arm.
    const positions = output.positions!;
    const hasWildcard = (arm: Node) =>
      arm.columns?.some((entry: Node) => entry.expr?.column === '*') === true;
    let wildcard = hasWildcard(head);
    let last = head;
    for (let previous = head; previous._next; previous = last) {
      last = previous._next;
      const right = visitQuery(last, inherited, undefined, true, undefined, deduplicatingUnion);
      const next = positionsOf(right);
      const operation = key(previous.set_op);
      wildcard ||= hasWildcard(last);
      const widthIssue =
        output.incomplete ??
        right.incomplete ??
        (positions.length !== next.length ? 'undecided' : undefined);
      if (widthIssue) {
        recordDeferred(inspection, widthIssue, operation + ': projection width');
        output.incomplete = widthIssue;
        continue; // Still visit the remaining arms, but don't compare invented positions.
      }
      if (operation !== 'UNION ALL')
        for (const column of [...positions, ...next])
          check(column.kind, operation, column.unresolved ?? previous);
      const exposed = new Set<string>();
      let characterGap = false;
      let decimalGap = false;
      for (const [i, first] of positions.entries()) {
        const rightColumn = next[i]!;
        const leftType = first.kind;
        const rightType = rightColumn.kind;
        let kind: ValueType;
        if (leftType === 'unknown' || rightType === 'unknown') {
          recordDeferred(inspection, 'unresolved', operation + ': projection type');
          kind = 'unknown';
        } else if (leftType === rightType || rightType === 'null') kind = leftType;
        else if (leftType === 'null') kind = rightType;
        else if (leftType === 'computedBinary' || rightType === 'computedBinary')
          kind = 'computedBinary';
        else if (
          [leftType, rightType].some((value) =>
            ['character', 'binary', 'nonComparable'].includes(value),
          )
        ) {
          const message =
            leftType === 'character' || rightType === 'character'
              ? characterSetMismatch
              : operation + ': incompatible operand types';
          recordDeferred(inspection, 'undecided', message);
          kind = 'unknown';
        } else kind = leftType === 'decimal' || rightType === 'decimal' ? 'decimal' : 'other';
        if (kind === 'character') {
          if (operation !== 'UNION' && operation !== 'UNION ALL')
            return positiveD16Refusal(characterSetRefusal);
          characterGap ||= operation === 'UNION' && wildcard;
        }
        decimalGap ||= kind === 'decimal' && wildcard;
        positions[i] = { ...first, kind, unresolved: first.unresolved ?? rightColumn.unresolved };
        if (first.name && !exposed.has(first.name)) {
          output.set(first.name, kind);
          exposed.add(first.name);
        }
      }
      if (characterGap) return rewriteGapRefusal(characterUnionProjection);
      if (decimalGap) return rewriteGapRefusal(decimalSetProjection);
    }
    for (const order of [...(last.orderby ?? [])].reverse()) {
      const expr = order.expr as Node;
      if (nullOrder.markers.some(({ marker }) => functionName(expr) === key(marker))) continue;
      const ordinal = expr.type === 'number';
      const index = ordinal
        ? Number(expr.value) - 1
        : expr.type === 'column_ref' && !expr.table
          ? positions.findIndex(({ name }) => name === key(expr.column))
          : -1;
      const column = !output.incomplete && Number.isInteger(index) ? positions[index] : undefined;
      if (column) {
        check(column.kind, 'ORDER BY', column.unresolved ?? expr);
        if (
          column.kind === 'character' &&
          (!column.name || positions.filter((item) => item.name === column.name).length !== 1)
        )
          return rewriteGapRefusal(characterSetOrder);
      } else {
        visitExpr(expr, scope, visitQuery);
        recordDeferred(
          inspection,
          output.incomplete ?? (ordinal ? 'undecided' : 'unresolved'),
          'ORDER BY: compound position',
        );
      }
    }
  }
  function visitQuery(
    query: Node,
    outer?: Scope,
    projection?: (result: Relation) => void,
    compoundChild = false,
    declaredNames?: string[],
    inheritedUnion?: boolean,
  ): Relation {
    if (query.type !== 'select') {
      if (!inspection) return fail('SELECT読取のみ対応します。');
      recordDeferred(inspection, 'undecided', 'SELECT読取のみ対応します。');
      return Object.assign(new Map<string, ValueType>(), { incomplete: 'undecided' as const });
    }
    let deduplicatingUnion = inheritedUnion ?? false;
    if (inheritedUnion === undefined)
      for (let arm = query; !deduplicatingUnion && arm._next; arm = arm._next)
        deduplicatingUnion = key(arm.set_op) === 'UNION';
    const ctes = new Map<string, Relation>();
    const inherited: Scope = { bindings: new Map(), ctes, parent: outer, aliases: new Map() };
    if (inspection)
      for (const item of query.with ?? [])
        ctes.set(
          operatorCteName(item),
          Object.assign(new Map<string, ValueType>(), { incomplete: 'unresolved' as const }),
        );
    for (const item of query.with ?? []) {
      const name = operatorCteName(item);
      // Each declaration, even a duplicate, starts with a fresh relation.
      // Inspection's placeholders shadow forward names but are never reused.
      const declared: Relation = new Map();
      if (inspection) declared.incomplete = 'unresolved';
      ctes.set(name, declared);
      const body = item.stmt?.ast as Node;
      if (!body) {
        if (!inspection) return fail('CTEの問合せが不正です。');
        recordDeferred(inspection, 'unresolved', 'CTEの問合せ');
        continue;
      }
      const projected = visitQuery(
        body,
        inherited,
        (columns) => {
          const aliases = item.columns as Node[] | null;
          const positions = positionsOf(columns);
          const scales = new Map<string, number>();
          declared.clear();
          if (inspection) {
            const wrongWidth = aliases?.length && aliases.length !== positions.length;
            declared.incomplete = columns.incomplete ?? (wrongWidth ? 'undecided' : undefined);
            if (wrongWidth && !columns.incomplete)
              recordDeferred(inspection, 'undecided', 'CTE: projection width');
          }
          declared.positions = aliases?.length
            ? aliases.map((alias, index) => ({
                kind: 'unknown',
                ...(inspection && declared.incomplete ? undefined : positions[index]),
                name: key(alias.column),
              }))
            : positions;
          for (const { name, kind, scale } of declared.positions) {
            if (name === undefined || declared.has(name)) continue;
            declared.set(name, kind);
            if (scale !== undefined) scales.set(name, scale);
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
        const binding = operatorCte(inherited, name);
        const table = binding ? undefined : tables.get(name);
        fields =
          binding ??
          (table
            ? new Map(
                table.fields
                  .filter((field) => !field.virtual)
                  .map((field) => [key(field.id), declaredValueType(field.type)]),
              )
            : new Map());
        if (inspection && !binding && !table) {
          fields.incomplete = 'unresolved';
          recordDeferred(inspection, 'unresolved', name);
        }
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
      if (source.on && visitExpr(source.on, scope, visitQuery) === 'decimal') {
        if (inspection) inspectConversion(inspection, () => exactOperand(source.on));
        else source.on = decimalTruthy(source.on);
      }
      if (source.using?.length) {
        const columns = source.using as Node[];
        const names = columns.map((column) => key(column.value));
        const leftOf = (name: string) => previous.filter(([, relation]) => relation.has(name));
        if (inspection) {
          for (const [index, name] of names.entries()) {
            const merged = scope.using!.get(name);
            const left = leftOf(name).filter(([source]) => !merged?.members?.has(source));
            const lhs = merged?.left ?? left[0]?.[0];
            const leftKind =
              merged && !left.length
                ? merged.type
                : !merged && left.length === 1
                  ? left[0]![1].get(name)
                  : undefined;
            const rightKind = fields.get(name);
            const sourceOffset = usingOffsets.get(columns[index]!);
            check(leftKind, 'JOIN USING', {
              type: 'column_ref',
              table: lhs,
              column: name,
              sourceOffset,
            });
            check(rightKind, 'JOIN USING', {
              type: 'column_ref',
              table: alias,
              column: name,
              sourceOffset,
            });
            let kind: ValueType = 'unknown';
            if (leftKind && rightKind && leftKind !== 'unknown' && rightKind !== 'unknown') {
              if (leftKind === rightKind || rightKind === 'null') kind = leftKind;
              else if (leftKind === 'null') kind = rightKind;
              else if (
                [leftKind, rightKind].every((value) => value === 'decimal' || value === 'other')
              )
                kind = 'decimal';
              else recordDeferred(inspection, 'undecided', 'JOIN USING: ' + name);
              if (merged && ['decimal', 'character', 'binary'].includes(kind))
                return rewriteGapRefusal('型付き JOIN USING の列を一意に解決できません: ' + name);
            }
            scope.using!.set(name, {
              left: lhs ?? '',
              right: alias,
              join: key(source.join),
              type: kind,
              members: new Set([
                ...(merged?.members ?? []),
                ...left.map(([source]) => source),
                alias,
              ]),
            });
          }
          continue;
        }
        const typed = names.some(
          (name: string) =>
            [
              'decimal',
              'character',
              'binary',
              'computedBinary',
              'nonComparable',
              'unknown',
            ].includes(fields.get(name) ?? '') ||
            leftOf(name).some(([, relation]) =>
              [
                'decimal',
                'character',
                'binary',
                'computedBinary',
                'nonComparable',
                'unknown',
              ].includes(relation.get(name) ?? ''),
            ),
        );
        if (typed) {
          for (const [index, name] of names.entries()) {
            const left = leftOf(name);
            if (left.length !== 1 || !fields.has(name))
              return typeRefusal('型付き JOIN USING の列を一意に解決できません: ' + name);
            const lhs = scope.using?.get(name)?.left ?? left[0]![0];
            const sourceOffset = usingOffsets.get(columns[index]!);
            const lhsRef = { type: 'column_ref', table: lhs, column: name, sourceOffset };
            const rhsRef = { type: 'column_ref', table: alias, column: name, sourceOffset };
            // Resolve through the same relation lineage as authored column refs.
            check(fieldType(scope, name, lhs, lhsRef), 'JOIN USING', lhsRef);
            check(fieldType(scope, name, alias, rhsRef), 'JOIN USING', rhsRef);
            const kind: ValueType =
              fields.get(name) === 'decimal' || left[0]![1].get(name) === 'decimal'
                ? 'decimal'
                : fields.get(name) === 'binary' || left[0]![1].get(name) === 'binary'
                  ? 'binary'
                  : fields.get(name) === 'character' || left[0]![1].get(name) === 'character'
                    ? 'character'
                    : 'other';
            const condition: Node =
              kind === 'decimal'
                ? {
                    type: 'binary_expr',
                    operator: '=',
                    left: decimalComparison(lhsRef, rhsRef),
                    right: integer(0),
                  }
                : kind === 'character'
                  ? {
                      type: 'binary_expr',
                      operator: '=',
                      left: characterComparison(lhsRef, rhsRef),
                      right: integer(0),
                    }
                  : kind === 'binary'
                    ? {
                        type: 'binary_expr',
                        operator: '=',
                        left: binaryComparison(lhsRef, rhsRef),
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
    const decimalUsing = [...scope.using!.values()].some((binding) =>
      ['decimal', 'character', 'binary'].includes(binding.type),
    );
    if (
      (query.distinct || decimalUsing || deduplicatingUnion) &&
      query.columns?.some((entry: Node) => entry.expr?.column === '*')
    ) {
      query.columns = query.columns.flatMap((entry: Node) => {
        if (entry.expr?.column !== '*') return [entry];
        const unqualified = !entry.expr.table;
        const sources: [string, Relation | undefined][] = entry.expr.table
          ? [[key(entry.expr.table), scope.bindings.get(key(entry.expr.table))]]
          : [...scope.bindings];
        const needsExpansion = sources.some(
          ([, fields]) =>
            fields &&
            positionsOf(fields).some(
              ({ kind }) =>
                (query.distinct && kind === 'decimal') ||
                (kind === 'character' && (query.distinct || deduplicatingUnion)),
            ),
        );
        if (!(unqualified && decimalUsing) && !needsExpansion) return [entry];
        if (
          sources.some(
            ([, fields]) =>
              !fields?.size || fields.incomplete || positionsOf(fields).length !== fields.size,
          )
        ) {
          const message = '型付きの重複比較に必要な*取得列を解決できません。';
          if (!inspection) return typeRefusal(message);
          recordDeferred(inspection, 'unresolved', message);
          return [entry];
        }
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
    const positions: ProjectedColumn[] = [];
    const positionExpressions: (Node | undefined)[] = [];
    output.positions = positions;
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
      const authored = projections.get(entry);
      if (authored && expr.type === 'column_ref' && !expr.collate && quotedColumns.has(entry)) {
        authored.column = expr.column;
        authored.original = sqlShape(expr);
      }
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
      ) {
        const message = 'CTE/副問合せのDECIMAL計算列にはAS別名を指定してください。';
        if (!inspection) return fail(message);
        recordDeferred(inspection, 'undecided', message);
      }
      projectedKinds.push(kind);
      const scale = scaleOf(expr, scope);
      if (query.distinct && kind === 'decimal') {
        if (!entry.as && !authored && expr.type === 'column_ref') entry.as = expr.column;
        entry.expr = expression('xtea_decimal_canonical', [expr, integer(scale ?? -1)]);
      }
      retainProjectionLabel(entry);
      if (expr.type === 'column_ref' && expr.column === '*') {
        wildcard = true;
        const sources = expr.table
          ? ([[key(expr.table), scope.bindings.get(key(expr.table))]] as const)
          : [...scope.bindings];
        if (inspection) {
          const widthIssue = !sources.length
            ? 'unresolved'
            : sources
                .map(([, fields]) => (fields ? fields.incomplete : ('unresolved' as const)))
                .find((origin) => origin !== undefined);
          if (widthIssue) {
            output.incomplete ??= widthIssue;
            recordDeferred(inspection, widthIssue, '*');
          }
        }
        for (const [alias, fields] of sources) {
          if (!fields) continue;
          const columns = positionsOf(fields);
          const names = new Set<string>(),
            ambiguous = new Set<string>();
          if (query.groupby)
            for (const { name } of columns) {
              if (!name) continue;
              if (names.has(name)) ambiguous.add(name);
              names.add(name);
            }
          for (const sourceColumn of columns) {
            const using =
              !expr.table && sourceColumn.name ? scope.using?.get(sourceColumn.name) : undefined;
            if (
              using &&
              (using.members
                ? using.members.has(alias) && using.left !== alias
                : using.right === alias)
            )
              continue;
            const column =
              inspection && using && using.left === alias
                ? { ...sourceColumn, kind: using.type }
                : sourceColumn;
            positions.push(column);
            positionExpressions.push(
              column.name && names.has(column.name) && !ambiguous.has(column.name)
                ? { type: 'column_ref', table: alias, column: column.name }
                : undefined,
            );
            if (column.name && !output.has(column.name)) output.set(column.name, column.kind);
          }
        }
      } else {
        const bare = inspection && kind === 'unknown' ? undefined : bareProjection(entry);
        const name =
          entry.as ??
          (bare
            ? sqlTokens(bare)
                .filter((token) => !/^\s+$/.test(token))
                .join(' ')
            : undefined) ??
          (expr.type === 'column_ref'
            ? expr.column
            : ['single_quote_string', 'string'].includes(expr.type)
              ? parser.exprToSQL(expr as Parameters<typeof parser.exprToSQL>[0], {
                  database: 'sqlite',
                })
              : null);
        positions.push({
          name: name ? key(name) : undefined,
          kind,
          scale,
          unresolved: kind === 'unknown' ? (unresolvedIn(expr) ?? expr) : undefined,
        });
        positionExpressions.push(expr);
        if (name && !output.has(key(name))) {
          output.set(key(name), kind);
          scope.aliases.set(key(name), kind);
          scope.aliases.positions = positions;
          if (scale !== undefined) outputScales.set(key(name), scale);
        }
      }
      if (query.distinct && kind === 'character') padDeduplicationInput(entry);
    }
    if (query.distinct)
      for (const [index, { kind }] of positions.entries())
        check(kind, 'SELECT DISTINCT', positionExpressions[index] ?? query);
    relationScales.set(output, outputScales);
    queryKinds.set(query, projectedKinds);
    projection?.(output);
    if (query.where && visitExpr(query.where, scope, visitQuery) === 'decimal') {
      if (inspection) inspectConversion(inspection, () => exactOperand(query.where));
      else query.where = decimalTruthy(query.where);
    }
    const ordinalDecimal = (expr: Node): Node | null => {
      if (expr.type !== 'number' || !Number.isInteger(Number(expr.value))) return null;
      if (wildcard) {
        if (
          [...scope.bindings.values()].some((fields) => [...fields.values()].includes('decimal'))
        ) {
          const message = 'DECIMALを含む*と並べ替え/グループ化の位置指定は併用できません。';
          if (!inspection) return fail(message);
          recordDeferred(inspection, 'undecided', message);
        }
        return null;
      }
      const index = Number(expr.value) - 1;
      return projectedKinds[index] === 'decimal' ? (query.columns[index]?.expr as Node) : null;
    };
    if (query.groupby)
      for (const group of query.groupby.columns ?? query.groupby) {
        // GROUP BY positions and output aliases must inherit the projected
        // type, but source columns take precedence over unqualified aliases.
        const position =
          group.type === 'number' && Number.isInteger(Number(group.value))
            ? Number(group.value) - 1
            : -1;
        const kind =
          position >= 0
            ? output.incomplete
              ? undefined
              : positions[position]?.kind
            : visitExpr(group, scope, visitQuery);
        check(kind, 'GROUP BY', group);
        const ordinal = ordinalDecimal(group);
        if (inspection && kind === 'decimal') {
          inspectConversion(inspection, () => exactOperand(ordinal ?? group));
          continue;
        }
        if (ordinal) Object.assign(group, decimalKey(structuredClone(ordinal)));
        else if (kind === 'decimal') Object.assign(group, decimalKey(structuredClone(group)));
        else if (kind === 'character') {
          const source = position >= 0 ? positionExpressions[position] : group;
          if (!source)
            return rewriteGapRefusal('文字列GROUP BYの位置指定に必要な列を解決できません。');
          Object.assign(group, expression('xtea_fixed_char_key', [structuredClone(source)]));
        }
      }
    if (query.having && visitExpr(query.having, scope, visitQuery) === 'decimal') {
      if (inspection) inspectConversion(inspection, () => exactOperand(query.having));
      else query.having = decimalTruthy(query.having);
    }
    scope.preferAlias = true; // ORDER BY resolves output aliases before source fields.
    if (query.orderby && !compoundChild && !query._next)
      for (let i = query.orderby.length - 1; i >= 0; i--) {
        const order = query.orderby[i]!;
        if (nullOrder.markers.some(({ marker }) => functionName(order.expr) === key(marker)))
          continue;
        const position = order.expr?.type === 'number' ? Number(order.expr.value) - 1 : -1;
        const kind =
          position >= 0
            ? output.incomplete
              ? undefined
              : positions[position]?.kind
            : visitExpr(order.expr, scope, visitQuery);
        check(kind, 'ORDER BY', order.expr);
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
        if (inspection && (ordinal || projected || kind === 'decimal')) {
          inspectConversion(inspection, () =>
            exactOperand(ordinal ?? projected?.expr ?? order.expr),
          );
          continue;
        }
        if (ordinal) order.expr = decimalKey(structuredClone(ordinal));
        else if (projected) order.expr = decimalKey(structuredClone(projected.expr));
        else if (kind === 'decimal') order.expr = decimalKey(order.expr);
        else if (kind === 'character') {
          const value = position >= 0 ? positionExpressions[position] : order.expr;
          if (!value) return rewriteGapRefusal('ORDER BY: 文字列の取得位置を解決できません。');
          if (alias) {
            const entryIndex = positions.findIndex(({ name }) => name === alias);
            order.expr = characterOrderKey(
              structuredClone(positionExpressions[entryIndex] ?? value),
            );
          } else order.expr = characterOrderKey(structuredClone(value));
        }
        if (!inspection) defaultNullOrder(query.orderby, i);
      }
    scope.preferAlias = false;
    if (inspection) {
      if (query._next && !compoundChild) {
        inspectCompound(inspection, query, output, inherited, scope, deduplicatingUnion);
        projection?.(output);
      }
      return output;
    }
    // Keep public lowering's tail-first visit and first-error order.
    if (query._next) {
      const following = query._next as Node;
      const followingPositions = positionsOf(
        visitQuery(following, inherited, undefined, true, undefined, deduplicatingUnion),
      );
      if (key(query.set_op) !== 'UNION ALL')
        for (const column of [...positions, ...followingPositions])
          check(column.kind, key(query.set_op), column.unresolved ?? query);
      if (
        !['UNION', 'UNION ALL'].includes(key(query.set_op)) &&
        [...positions, ...followingPositions].some((column) => column.kind === 'character')
      )
        return typeRefusal(characterSetRefusal);
      if (positions.length === followingPositions.length) {
        const exposed = new Set<string>();
        for (let index = 0; index < positions.length; index++) {
          const first = positions[index]!,
            next = followingPositions[index]!;
          let kind = first.kind;
          if (kind === 'unknown' || next.kind === 'unknown') kind = 'unknown';
          else if (kind === 'computedBinary' || next.kind === 'computedBinary')
            kind = 'computedBinary';
          else if (kind === 'null' || next.kind === 'nonComparable') kind = next.kind;
          else if (kind !== 'nonComparable' && next.kind === 'binary') kind = 'binary';
          else if (
            kind !== 'nonComparable' &&
            next.kind !== 'null' &&
            kind !== next.kind &&
            (kind === 'character' || next.kind === 'character')
          )
            return typeRefusal(characterSetMismatch);
          else if (kind !== 'nonComparable' && next.kind === 'decimal') kind = 'decimal';
          positions[index] = { ...first, kind, unresolved: first.unresolved ?? next.unresolved };
          if (first.name && !exposed.has(first.name)) {
            output.set(first.name, kind);
            exposed.add(first.name);
          }
        }
      }
      if (deduplicatingUnion && !compoundChild) {
        for (const [index, column] of positions.entries()) {
          if (column.kind !== 'character') continue;
          // A leftmost NULL still supplies the output column's collation.
          // Mark all arms to cover compound collation selection without
          // altering UNION ALL's row multiplicity.
          for (let arm: Node | undefined = query; arm; arm = arm._next) {
            if (
              arm.columns.length !== positions.length ||
              arm.columns.some((entry: Node) => entry.expr?.column === '*')
            )
              return typeRefusal(characterUnionProjection);
            padDeduplicationInput(arm.columns[index]!);
          }
        }
      }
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
          return fail(decimalSetProjection);
      } else
        for (let index = 0; index < first.length; index++) {
          if (
            positions[index]?.kind === 'unknown' ||
            positions[index]?.kind === 'computedBinary' ||
            (projectedKinds[index] !== 'decimal' && nextKinds[index] !== 'decimal')
          )
            continue;
          if (!first[index]!.as && first[index]!.expr?.type === 'column_ref')
            first[index]!.as = first[index]!.expr.column;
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
          const name = first[index]!.as;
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
      if (!compoundChild && last.orderby) {
        for (let i = last.orderby.length - 1; i >= 0; i--) {
          const order = last.orderby[i]!;
          const expr = order.expr as Node;
          if (nullOrder.markers.some(({ marker }) => functionName(expr) === key(marker))) continue;
          if (functionName(expr) !== 'XTEA_DECIMAL_KEY') {
            const index =
              expr.type === 'number'
                ? Number(expr.value) - 1
                : expr.type === 'column_ref' && !expr.table
                  ? positions.findIndex(({ name }) => name === key(expr.column))
                  : -1;
            if (index >= 0) {
              const column = positions[index]!;
              check(column.kind, 'ORDER BY', column.unresolved ?? expr);
              if (column.kind === 'character') {
                if (
                  !column.name ||
                  positions.filter((item) => item.name === column.name).length !== 1
                )
                  return typeRefusal(characterSetOrder);
                order.expr = characterOrderKey({ type: 'column_ref', column: column.name });
                keyedOrder = true;
              }
            } else check('unknown', 'ORDER BY', expr);
          }
          defaultNullOrder(last.orderby, i);
        }
      }
      if (keyedOrder && !compoundChild) {
        const order = structuredClone(last.orderby);
        const limit = structuredClone(last.limit);
        const inner = structuredClone(query);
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
      // Recursive CTEs need the leading arm before visiting the body; publish
      // the final compound positions again for consumers outside the CTE.
      projection?.(output);
    }
    return output;
  }
  let unresolved: Node | undefined;
  Object.assign(visitQuery, {
    rowNumberMarker: window.marker,
    frames,
    nullOrder: nullOrder.markers,
    pad,
    check,
    inspection,
    expressionKinds: inspection && new WeakMap<Node, ValueType>(),
    rememberUnresolved: (node: Node) => {
      if (!unresolved && inspection) recordDeferred(inspection, 'unresolved', 'SQL式');
      unresolved ??= node;
    },
  });
  if (inspection && ast.type !== 'select') {
    // Present the already-parsed write operands to the same typed visitor.
    // This inspects WHERE/SET/VALUES even for an unresolved target, without
    // validating write grammar, binding fields or constructing a SQL plan.
    const expressions: Node[] = [];
    if (ast.where) expressions.push(ast.where);
    for (const item of ast.set ?? []) expressions.push(item.value);
    if (ast.values?.type === 'values')
      for (const tuple of ast.values.values ?? [])
        for (const value of tuple.value) expressions.push(value);
    visitQuery({
      type: 'select',
      from: ast.from ?? ast.table,
      columns: expressions.map((expr) => ({ expr })),
    });
    if (ast.values?.type === 'select') visitQuery(ast.values);
    return '';
  }
  const relation = visitQuery(ast);
  if (inspection) return '';
  projection?.(
    relation,
    positionsOf(relation).map((column) => column.kind),
  );
  if (unresolved) check('unknown', 'SQL式', unresolved);
  walkSqlNodes(ast, (entry) => {
    if (entry.xteaProjectionLabel) entry.as = entry.as.replaceAll('"', '""');
    const expression = bareProjection(entry);
    if (expression !== undefined) entry.expr = { type: 'origin', value: expression };
  });
  const compiled = parser.sqlify(ast as Parameters<typeof parser.sqlify>[0], {
    database: 'sqlite',
  });
  const restored = restoreNullOrdering(
    restoreWindowFrames(
      restoreRowBounds(
        paddedOutput ? restorePaddingInputs(compiled, paddingMarker) : compiled,
        bounds,
      ),
      frames,
    ),
    nullOrder.markers,
  );
  if (!window.used) return restored;
  return sqlTokens(restored)
    .map((token) => (key(token) === key(window.marker) ? 'ROW_NUMBER() OVER ' : token))
    .join('');
}
