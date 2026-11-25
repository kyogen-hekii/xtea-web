import {
  operatorParser as parser,
  operatorRefusal,
  operatorSqlTokens,
  rejectOperatorSyntax,
  rethrowOperatorStack,
  parseOperatorSql,
  withGuestOperatorSql,
  legalUnsupported,
  markOperatorStatementRefusal,
  positiveD16,
  sourceIllegal,
  undecided,
  type SqlInput,
  type SqlToken,
  type StatementLocation,
  type StatementRefusalProof,
} from './application-operator-input';
import {
  forwardsOperatorBinary,
  generatesOperatorBinaryFunction,
  operatorPredicateComparisons as predicateComparisons,
  scanOperatorBinary,
} from './application-operator-binary-scan';
import { sqlTypeBinary, sqlTypeFamily, type ModelDocument, type ModelTable } from '@xtea/model';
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
import { locateReadExpressions } from './application-operator-write-locations';
import {
  authoredOrderOrdinal,
  bindDerbyOrder,
  bindSourceExpression,
  BoundOperatorRead,
  extremaCandidates,
  hasBoundAggregate,
  verifyBoundOperatorRead,
  type BoundBlock,
  type BoundColumn,
  type BoundExpression,
  type BoundOrder,
  type BoundSlot,
  type BoundSpan,
} from './application-operator-bound';
import {
  derbyJoinSlots,
  fromSpelling,
  layoutSpan,
  type OperatorFromRoute,
  type OperatorLayoutDiagnostic,
  type OperatorReadDiagnostic,
  type OperatorLayoutHost,
  type OperatorRenderScope,
} from './application-operator-layout';
import {
  derbyByteComparisonRefusal,
  derbyCompoundPair,
  derbyComputedByteRefusal,
  derbyDecimalCastRefusal,
  derbyDeduplicatingSetOp,
  derbyHexType,
  derbyLikeRefusal,
  derbyNonComparableRefusal,
  derbySetComparisonRefusal,
  derbyStringType,
} from './application-derby-compare';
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
// Derby OrderByColumn recognizes a NumericConstantNode backed by Integer,
// not the PEG's integral-valued DECIMALs or out-of-range BIGINT literals.
const derbyOrderOrdinal = (node: Node) =>
  node.type === 'number' &&
  typeof node.value === 'number' &&
  Number.isInteger(node.value) &&
  node.value > 0 &&
  node.value <= 0x7fffffff;
function declaredValueType(type: string): ValueType {
  if (sqlTypeBinary(type) && !operatorComparisonRefusal(type, '=')) return 'binary';
  if (operatorComparisonRefusal(type, 'SELECT DISTINCT')) return 'nonComparable';
  if (['DECIMAL', 'NUMERIC'].includes(type)) return 'decimal';
  return characterDeduplicationType(type) ? 'character' : 'other';
}
type ProjectedColumn = {
  /** Ordinal identity within this ordered schema, independent of its name. */
  slot: number;
  name?: string;
  publicName?: string;
  /** Name exposed to Derby ORDER binding, separate from the Web key. */
  derbyName?: string;
  kind: ValueType;
  /** A compound can carry bytes without having a comparable binary type. */
  byteProvenance?: true;
  scale?: number;
  unresolved?: Node;
  derbyType?: string;
};
const slotCarriesBytes = (slot: ProjectedColumn) =>
  slot.byteProvenance === true || isBinaryValue(slot.kind);
const unresolvedOrigin = new WeakMap<Node, Node>();

// Only a successfully lowered AST node can satisfy the write grammar's
// CAST exception. User helper names and other nested functions cannot.
const loweredDecimalRealCasts = new WeakSet<Node>();
export const isLoweredDecimalRealCast = (node: Node) => loweredDecimalRealCasts.has(node);
export type DecimalRealAssignment =
  | { family: 'real' }
  | {
      family: 'decimal';
      precision: number;
      scale: number;
    };
type PreparedTypedWrite = {
  query: Node;
  clause: 'WHERE' | 'SET' | 'VALUES';
  decimalRealAssignment?: DecimalRealAssignment;
};
// The legacy value kinds are not Derby descriptors (e.g. binary includes LOBs).
// Retain positive evidence separately, without changing the lowering decisions.
const resolvedDerbyTypes = new WeakMap<Node, string>();
function derbyTypeOf(node: Node | undefined): string | undefined {
  if (!node) return undefined;
  switch (node.type) {
    case 'number':
    case 'bigint':
      return 'DECIMAL'; // Sufficient here to prove numeric, not its exact width.
    case 'hex_string':
      return derbyHexType(node.value, node.prefix);
    case 'string':
    case 'single_quote_string':
      return 'CHAR';
    case 'bool':
      return 'BOOLEAN';
    default:
      return resolvedDerbyTypes.get(node);
  }
}
function unresolvedIn(node: Node): Node | undefined {
  return unresolvedOrigin.get(node);
}
// Name lookup addresses columns, but scalar/compound/declared CTE projections
// are ordered even when a value has no name (or names are duplicated).
type Relation = Map<string, ValueType> & {
  positions?: ProjectedColumn[];
  derbyTypes?: ReadonlyMap<string, string>;
  laidOut?: boolean;
};
const scalarOperands = new WeakMap<
  Node,
  { query: Node; kind: ValueType; location: StatementLocation }
>();
const positionsOf = (relation: Relation): ProjectedColumn[] =>
  relation.positions ??
  [...relation].map(([name, kind], slot) => ({
    slot,
    name,
    kind,
    derbyType: relation.derbyTypes?.get(name),
  }));
type FromOccurrence = {
  id: number;
  block: number;
  qualifier: string;
  relation: Relation;
  route?: OperatorFromRoute;
  render?: ReturnType<typeof fromSpelling>;
};
type VisibleColumn = ProjectedColumn & { occurrence: FromOccurrence; merged?: boolean };
type JoinLayout = { output: VisibleColumn[]; stars: Map<FromOccurrence, VisibleColumn[]> };
type SubqueryConsumer = 'scalar' | 'set' | 'exists';
type LayoutCompilation = {
  host: OperatorLayoutHost;
  input: SqlInput;
  findings: OperatorReadDiagnostic[];
  statement?: { verifyAll: boolean; extremaBlocks?: ReadonlySet<number> };
  names: ReadonlyMap<string, string>;
  ordinals: { block: number; position: number; name?: string; span: StatementLocation }[];
  shapes: number;
  missingName?: boolean;
  incompleteReadSet?: boolean;
  inspection?: BoundOperatorRead;
};
type Scope = {
  bindings: Map<string, Relation>;
  block?: number;
  occurrences?: FromOccurrence[];
  parent?: Scope;
  aliases: Relation;
  ctes?: Map<string, Relation>;
  using?: Map<string, { left: string; right: string; join: string; type: ValueType }>;
  layout?: JoinLayout;
  read?: OperatorLayoutHost['read'];
  legacyScopes?: OperatorRenderScope[];
  capturedColumns?: WeakMap<Node, VisibleColumn[]>;
  byteOrigins?: WeakSet<Node>;
  preferAlias?: boolean;
};
const key = (name: unknown) => String(name).toUpperCase();
const derbyIdentifier = (name: string, spelling: string) =>
  /^['"`[]/.test(spelling) ? name : key(name);

/** node-sql-parser omits SQLite LIMIT/OFFSET scalar expressions. The predicate
 * compiler emits only this private five-literal bound ABI. Mask that finite
 * grammar, not arbitrary expressions/reads; resolved authorization still sees
 * the restored call. Markers avoid original numeric values and quoted data. */
function encodeRowBounds(source: SqlSource) {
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
    source.keepCall(tokens[i]!, start);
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

type AuthoredProjection = { label: string; original: string; column?: string };
function retainedProjectionLabel(entry: Node, authored?: AuthoredProjection): string | undefined {
  if (entry.as || !authored?.label || authored.original === sqlShape(entry.expr)) return;
  return authored.column ?? authored.label;
}

function bareProjection(entry: Node, authored?: AuthoredProjection): string | undefined {
  if (
    entry.as ||
    !authored ||
    authored.column ||
    !['binary_expr', 'aggr_func', 'function'].includes(entry.expr.type) ||
    authored.original !== sqlShape(entry.expr)
  )
    return undefined;
  return restoreBareProjectionIdentifiers(entry.expr, authored.label);
}

function serializeProjection(expr: Node): string {
  return parser.exprToSQL(expr as Parameters<typeof parser.exprToSQL>[0], { database: 'sqlite' });
}

function deduplicationProjectionName(expr: Node): string {
  return expr.type === 'column_ref' ? expr.column : serializeProjection(expr);
}

/** Collect original SELECT lists without inserting AST sentinels. An added
 * projection changes the parser's scalar-subquery grammar. */
function projectionLists(text: string) {
  const tokens = sqlTokens(text);
  const offsets = tokenOffsets(tokens);
  const lists: { parts: string[][]; offset: number }[] = [];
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
      lists.push({ parts, offset: offsets[i]! });
      active.set(depth, { parts, start: at });
    }
  }
  finish(tokens.length, false);
  return lists;
}
export type AuthoredOperatorCall = { name: string; offset: number };
export type AuthoredOperatorQuery = { text: string; offset: number };
type AuthoredJoin = { offset: number; natural?: string; right: boolean };
type AuthoredBlock = {
  joins: AuthoredJoin[];
  projections: number[];
  order: number[];
  group: number[];
  on: number[];
  where?: number;
  having?: number;
};

/** The SQLite PEG treats NATURAL as an alias and accepts only INNER/LEFT.
 * Bridge the two Derby join operators, not arbitrary unsupported grammar.
 * Keep the original join site and its legacy alias for the name view. */
function annotateDerbyLayout(source: SqlSource) {
  const parts = sqlTokens(source.sql);
  const offsets = tokenOffsets(parts);
  const words = parts.flatMap((text, i) => (/^\s+$/.test(text) ? [] : [{ text, at: offsets[i]! }]));
  const active = new Map<number, { block: AuthoredBlock; clause: string; term: boolean }>();
  const edits: { at: number; text: string; replacement: string }[] = [];
  let depth = 0;
  for (let i = 0; i < words.length; i++) {
    const { text, at } = words[i]!;
    const token = key(text);
    if (token === 'SELECT') {
      const block: AuthoredBlock = { joins: [], projections: [], order: [], group: [], on: [] };
      source.layoutBlocks.set(source.original(at), block);
      active.set(depth, { block, clause: 'SELECT', term: true });
      continue;
    }
    const current = active.get(depth);
    if (current) {
      if (
        [
          'FROM',
          'WHERE',
          'GROUP',
          'HAVING',
          'LIMIT',
          'OFFSET',
          'UNION',
          'INTERSECT',
          'EXCEPT',
        ].includes(token)
      )
        current.clause = token;
      if (['ORDER', 'GROUP'].includes(token) && key(words[i + 1]?.text) === 'BY') {
        current.clause = token;
        current.term = true;
        i++;
        continue;
      }
      const next = words[i + 1]?.at;
      if (next !== undefined) {
        if (token === 'WHERE') current.block.where = source.original(next);
        if (token === 'HAVING') current.block.having = source.original(next);
        if (current.clause === 'FROM' && token === 'ON')
          current.block.on.push(source.original(next));
      }
      if (current.clause === 'FROM' && token === 'JOIN') {
        const previous = (n: number) => key(words[i - n]?.text);
        const style = previous(1) === 'OUTER' ? 2 : 1;
        const outer = ['LEFT', 'RIGHT', 'INNER'].includes(previous(style));
        const naturalAt = i - (outer ? style + 1 : 1);
        const natural =
          key(words[naturalAt]?.text) === 'NATURAL' && key(words[naturalAt - 1]?.text) !== 'AS'
            ? words[naturalAt]
            : undefined;
        const right = previous(style) === 'RIGHT' && previous(style + 1) !== 'AS';
        current.block.joins.push({
          offset: source.original(natural?.at ?? (right ? words[i - style]!.at : at)),
          right,
          natural: natural?.text,
        });
        if (natural) edits.push({ ...natural, replacement: ' '.repeat(natural.text.length) });
        if (right) edits.push({ ...words[i - style]!, replacement: 'LEFT ' });
      }
      if (['SELECT', 'ORDER', 'GROUP'].includes(current.clause)) {
        if (token === ',') current.term = true;
        else if (current.term && !['DISTINCT', 'ALL', ')'].includes(token)) {
          (current.clause === 'SELECT'
            ? current.block.projections
            : current.clause === 'ORDER'
              ? current.block.order
              : current.block.group
          ).push(source.original(at));
          current.term = false;
        }
      }
    }
    if (token === '(') depth++;
    if (token === ')') {
      active.delete(depth);
      depth--;
    }
  }
  for (const edit of edits.sort((a, b) => b.at - a.at))
    source.replace(edit.at, edit.at + edit.text.length, edit.replacement);
}

class SqlSource {
  private offsets: number[];
  private readonly authored: string;
  /** First public pre-PEG refusal, saved only to allow the authorization parse. */
  windowRefusal?: { message: string; proof: StatementRefusalProof; location: StatementLocation };
  /** Authorization can follow a nested frame fragment even if the public
   * normalizer's overlapping edits cannot establish a usable typed tree. */
  overlappingFrames = false;
  // False only when typing sees every potential authored expression read.
  erasesReadOperands = false;
  readonly derbyAliases = new WeakMap<Node, string>();
  readonly maskedAggregateNodes?: WeakSet<Node>;
  readonly maskedFrameQueries?: Map<string, AuthoredOperatorQuery[]>;
  readonly selectOffsets = new WeakMap<Node, number>();
  readonly layoutBlocks = new Map<number, AuthoredBlock>();
  readonly slotSites = new WeakMap<Node, { id: string; offset: number }>();
  readonly joins = new WeakMap<Node, AuthoredJoin>();
  readonly orderOffsets = new WeakMap<Node, number>();
  constructor(
    public sql: string,
    readonly maskedCalls?: AuthoredOperatorCall[],
    readonly statementSource: 'raw-sql' | 'generated-sql' = 'raw-sql',
  ) {
    this.authored = sql;
    this.offsets = Array.from({ length: sql.length + 1 }, (_, i) => i);
    if (maskedCalls) {
      this.maskedAggregateNodes = new WeakSet();
      this.maskedFrameQueries = new Map();
    }
  }
  original(offset: number): number {
    return this.offsets[offset] ?? this.offsets.at(-1)!;
  }
  keepCall(spelling: string, offset: number) {
    if (!this.maskedCalls || !spelling) return;
    const start = this.original(offset);
    // The earlier edit already recorded any authored name it replaced.
    if (!this.authoredRange(offset, spelling.length)) return;
    const name = /^['"`[]/.test(spelling)
      ? spelling.slice(1, -1).replaceAll(spelling[0]! + spelling[0]!, spelling[0]!)
      : spelling;
    this.maskedCalls.push({ name, offset: start });
  }
  authoredRange(offset: number, length: number): boolean {
    return this.original(offset + length - 1) === this.original(offset) + length - 1;
  }
  authoredQuery(open: number, close: number): AuthoredOperatorQuery {
    const offset = this.original(open) + 1;
    return { text: this.authored.slice(offset, this.original(close)), offset };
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
function parseDialectAggregateDistinct(source: SqlSource) {
  const tokens = sqlTokens(source.sql);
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
      if (depth === 1 && tokens[end] === ',') source.erasesReadOperands = true;
      if (tokens[end] === '(') depth++;
      if (tokens[end] === ')') depth--;
    }
    if (depth) return normalizationSyntax(source, 'DISTINCT集約の括弧が不正です。');
    change.set(i, 'COUNT');
    before.set(arg, `xtea_marker_${name}(` + (before.get(arg) ?? ''));
    before.set(end - 1, ')' + (before.get(end - 1) ?? ''));
  }
  const offsets = tokenOffsets(tokens);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const offset = offsets[i]!;
    if (change.has(i)) {
      source.keepCall(tokens[i]!, offset);
      source.replace(offset, offset + tokens[i]!.length, change.get(i)!);
    }
    if (before.has(i)) source.replace(offset, offset, before.get(i)!);
  }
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
  partial = false,
) {
  let result = text;
  for (const { marker, placement } of markers) {
    const pattern = new RegExp(String.raw`,\s*${marker}\s*\(\s*\)(?:\s+(?:ASC|DESC))?`, 'gi');
    if (!pattern.test(result) && !partial) return fail('NULLS順序指定を復元できません。');
    result = result.replace(pattern, ` NULLS ${placement}`);
  }
  return result;
}

function encodeDerbyWindows(source: SqlSource) {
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
  let authoredTokens: Set<number> | undefined;
  const authored = (i: number) =>
    (authoredTokens ??= new Set(operatorSqlTokens(source.sql).map(({ offset }) => offset))).has(
      offsets[i]!,
    );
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
      const callName = previous(argumentOpen);
      const aggregate = key(tokens[callName]);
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
        const offset = source.original(offsets[i]!);
        const message = `D16(3) この窓関数は対応していません（ROW_NUMBER() OVER () は使用可能、位置 ${offset + 1}）。`;
        // A derived table can legally end in `) OVER (column)`. Only claim a
        // recognized window production, not a bare token pattern or comment.
        // Derby WindowDefinitionNode and AggregateWindowFunctionNode reject
        // ORDER BY and aggregate windows; overClause has no PARTITION BY.
        const aggregateWindow = ['SUM', 'AVG', 'COUNT', 'MIN', 'MAX'].includes(aggregate);
        const windowBody =
          (['ORDER', 'PARTITION'].includes(key(tokens[end])) && key(tokens[next(end)]) === 'BY') ||
          (aggregateWindow && tokens[end] === ')');
        const provenWindow =
          (aggregateWindow || (aggregate === 'ROW_NUMBER' && callOpen === argumentOpen)) &&
          tokens[previous(callName)] !== '.' &&
          tokens[open] === '(' &&
          windowBody &&
          [callName, argumentOpen, close, i, open, end].every(authored);
        const proof = provenWindow
          ? sourceIllegal('derby-window-form')
          : undecided('window-or-alias');
        const location = { source: source.statementSource, offset };
        if (!source.maskedCalls) return typeRefusal(message, proof, location);
        // Get relation/function evidence even if public normalization would
        // stop here. The saved first refusal still prevents any typed compile.
        source.windowRefusal ??= { message, proof, location };
      }
      continue;
    }
    source.keepCall(tokens[name]!, offsets[name]!);
    edits.push([offsets[name]!, offsets[end]! + 1]);
  }
  for (const [start, end] of edits.reverse()) source.replace(start, end, `${marker}()`);
  return { marker, used: edits.length !== 0 };
}
/** Separate subquery operands from frame grammar that SQLite PEG cannot read.
 * The token walk only groups balanced spans. Relation names and CTE visibility
 * will come from the same scoped AST visitor as the rest of the statement. */
function keepFrameReferences(
  source: SqlSource,
  marker: string,
  tokens: string[],
  offsets: number[],
  start: number,
  end: number,
) {
  if (!source.maskedFrameQueries) return;
  const queries: AuthoredOperatorQuery[] = [];
  let previous = start;
  for (let at = start; at < end; at++) {
    const token = tokens[at]!;
    if (/^\s+$/.test(token)) continue;
    if (token === '(') {
      let head = at + 1;
      while (head < end && /^\s+$/.test(tokens[head]!)) head++;
      if (['SELECT', 'WITH'].includes(key(tokens[head]))) {
        let close = head;
        for (let depth = 1; close < end && depth; close++) {
          if (tokens[close] === '(') depth++;
          else if (tokens[close] === ')') depth--;
        }
        // The enclosing frame scan checked balance. Keep the maximal query:
        // its own AST, not a flattened list of names, gives it lexical scope.
        queries.push(source.authoredQuery(offsets[at]!, offsets[close - 1]!));
        at = close - 1;
      }
      const spelling = tokens[previous]!;
      if (
        /^['"`[]/.test(spelling) ||
        (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(spelling) &&
          !['ROWS', 'RANGE', 'GROUPS', 'BETWEEN', 'AND'].includes(key(spelling)))
      )
        source.keepCall(spelling, offsets[previous]!);
    }
    previous = at;
  }
  if (queries.length) source.maskedFrameQueries.set(key(marker), queries);
}

function encodeWindowFrames(source: SqlSource) {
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
      hasOrder = false;
    for (; close < tokens.length && depth; close++) {
      if (tokens[close] === '(') depth++;
      else if (tokens[close] === ')') depth--;
      else if (depth === 1 && key(tokens[close]) === 'ORDER') hasOrder = true;
      else if (depth === 1 && ['ROWS', 'RANGE', 'GROUPS'].includes(key(tokens[close])) && frame < 0)
        frame = close;
    }
    if (depth) return normalizationSyntax(source, '窓関数の括弧が不正です。');
    const start = next(open);
    const missingPartition = key(tokens[start]) !== 'PARTITION';
    if (frame >= 0) {
      const marker = prefix + frames.length;
      const original = tokens
        .slice(frame, close - 1)
        .join('')
        .trim();
      frames.push({ marker, text: original, hadOrder: hasOrder });
      // Constant frames have no reads. An opaque expression/frame query is
      // admitted conservatively before any typed statement diagnostic.
      if (
        operatorSqlTokens(original).some(
          ({ text }) =>
            /^['"`[\p{L}_]/u.test(text) &&
            !/^(?:ROWS|RANGE|GROUPS|BETWEEN|AND|UNBOUNDED|PRECEDING|FOLLOWING|CURRENT|ROW|EXCLUDE|GROUP|TIES|NO|OTHERS)$/i.test(
              text,
            ),
        )
      )
        source.erasesReadOperands = true;
      keepFrameReferences(source, marker, tokens, offsets, frame, close - 1);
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
  let selected = edits;
  if (source.maskedFrameQueries) {
    // An inner edit in a masked frame belongs to its retained fragment, not
    // the main PEG tree. Don't shift the outer replacement's right boundary.
    let covered = -1;
    selected = edits
      .sort((a, b) => a.start - b.start || b.end - a.end)
      .filter((edit) => {
        if (edit.start < covered) {
          source.overlappingFrames = true;
          return false;
        }
        covered = edit.end;
        return true;
      });
  }
  for (const { start, end, text } of selected.sort((a, b) => b.start - a.start))
    source.replace(start, end, text);
  return frames;
}

function restoreWindowFrames(
  text: string,
  frames: ReturnType<typeof encodeWindowFrames>,
  partial = false,
): string {
  let result = text;
  for (const frame of frames) {
    const marker = frame.marker + String.raw`\s*\(\s*\)`;
    const prefix = frame.hadOrder ? String.raw`,\s*` : String.raw`ORDER\s+BY\s+`;
    const pattern = new RegExp(prefix + marker + String.raw`\s*(?:ASC|DESC)?`, 'gi');
    if (!pattern.test(result) && !partial) return fail('窓関数のフレームを復元できません。');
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
          if (columns?.length !== 1 || columns[0]!.expr?.column === '*')
            return typeRefusal(
              'DECIMALスカラー副問合せは明示的な一列を指定してください。',
              scalarShapeRefusal(part) ?? undecided('exact-scalar-projection'),
              source.location,
            );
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
function fail(message: string): never {
  throw new Error('TableOperator SQL: ' + message);
}
function normalizationSyntax(source: SqlSource, message: string): never {
  return source.maskedCalls ? rejectOperatorSyntax('TableOperator SQL: ' + message) : fail(message);
}
function typeRefusal(
  message: string,
  proof: StatementRefusalProof,
  location: StatementLocation,
  legacy: 'terminal' | 'd16' | 'ordinary' = 'terminal',
): never {
  const diagnostic = 'TableOperator SQL: ' + message;
  if (legacy === 'd16') return operatorRefusal('d16', diagnostic, { ...proof, ...location });
  const error = new Error(diagnostic);
  throw markOperatorStatementRefusal(
    legacy === 'terminal' ? terminalHostError(error) : error,
    proof,
    location,
  );
}

/** Derby SubqueryNode: * is limited to EXISTS/NOT EXISTS; a scalar or
 * IN operand must have exactly one column. No guesses from unresolved * width. */
function scalarShapeRefusal(query?: Node): StatementRefusalProof | undefined {
  const columns = query?.columns;
  if (!Array.isArray(columns)) return undefined;
  if (columns.length > 1) return sourceIllegal('subquery-column-count');
  if (columns[0]?.expr?.column === '*') return sourceIllegal('subquery-wildcard');
  return undefined;
}

type TypeCheckEvidence = {
  proof?: StatementRefusalProof;
  derbyType?: string;
  peer?: string;
  legacy?: 'terminal';
};
type QueryVisitor = ((
  query: Node,
  scope: Scope,
  projection?: undefined,
  compoundChild?: false,
  declaredNames?: undefined,
  inheritedUnion?: undefined,
  consumer?: SubqueryConsumer,
) => Relation) & {
  derbyLayout?: boolean;
  byteOrigins?: WeakSet<Node>;
  inferred?: (node: Node, kind: ValueType) => void;
  missingBinding?: (node: Node, scope: Scope) => boolean;
  foldedOperand?: (node: Node, operand: Node) => void;
  plainExtrema?: (node: Node, name: string, operand: Node, kind: ValueType) => boolean;
  invalidSubquery?: (query: Node, wildcard: boolean, width: number) => boolean;
  at: (operand: Node, operation: string) => StatementLocation;
  lowerDecimalReal: (cast: Node) => ValueType | undefined;
  check?: (
    kind: ValueType | undefined,
    operation: string,
    operand: Node,
    extra?: TypeCheckEvidence,
  ) => void;
  rowNumberMarker?: string;
  frames?: ReturnType<typeof encodeWindowFrames>;
  nullOrder?: ReturnType<typeof encodeNullOrdering>['markers'];
  rememberUnresolved?: (node: Node) => void;
};
function expressionCarriesBytes(visitQuery: QueryVisitor, node: Node, kind: ValueType) {
  return isBinaryValue(kind) || visitQuery.byteOrigins?.has(node) === true;
}
function checkComparison(
  visitQuery: QueryVisitor,
  kind: ValueType | undefined,
  operation: string,
  operand: Node,
  extra?: TypeCheckEvidence,
) {
  visitQuery.check?.(kind, operation, operand, extra);
}
function derbyExtrema(name: string, operand: Node) {
  return expression('xtea_query_result', [
    expression('xtea_query_' + name.toLowerCase(), [
      { type: 'single_quote_string', value: JSON.stringify({ kind: 'string', distinct: false }) },
      operand,
    ]),
  ]);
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
  at: QueryVisitor['at'],
) {
  const inner = node.ast as Node;
  const distinct = mode === 'scalar' && inner.distinct === 'DISTINCT' && !inner._next;
  if (distinct && kind === 'unknown')
    return typeRefusal(
      'DISTINCTスカラー副問合せの列型を解決できません。',
      scalarShapeRefusal(inner) ?? undecided('distinct-scalar-type'),
      at(node, 'SELECT'),
    );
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
  if (mode === 'scalar')
    scalarOperands.set(node, { query: inner, kind, location: at(node, 'SELECT') });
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

function layoutColumns(scope: Scope, name: string, qualifier?: string | null): VisibleColumn[] {
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    const layout = current.layout;
    if (!layout) continue;
    if (qualifier) {
      const matches = current.occurrences!.filter(
        (occurrence) => occurrence.qualifier === key(qualifier),
      );
      if (!matches.length) continue;
      return matches.flatMap((occurrence) =>
        positionsOf(occurrence.relation)
          .filter((slot) => slot.name === key(name))
          .map((slot) => ({ ...slot, occurrence })),
      );
    }
    const matches = layout.output.filter((slot) => slot.name === key(name));
    if (matches.length) return matches;
  }
  return [];
}

function readPhysicalColumn(scope: Scope, name: string, qualifier?: string | null) {
  if (!scope.read) return;
  for (let current: Scope | undefined = scope; current; current = current.parent) {
    const occurrences = current.occurrences ?? [];
    const found = qualifier
      ? occurrences.filter((occurrence) => occurrence.qualifier === key(qualifier))
      : occurrences;
    let local = !!qualifier && found.length > 0;
    for (const occurrence of found) {
      const physical = occurrence.route?.columns?.find((column) => key(column) === key(name));
      if (physical !== undefined) scope.read(occurrence.route!, [physical]);
      if (physical !== undefined || occurrence.relation.has(key(name))) local = true;
    }
    if (local) return;
  }
}

function fieldType(
  scope: Scope,
  name: string,
  qualifier?: string | null,
  operand?: Node,
): ValueType {
  const nameKey = key(name);
  if (qualifier || !scope.preferAlias || !scope.aliases.has(nameKey))
    readPhysicalColumn(scope, name, qualifier);
  const type = (relation: Relation) => {
    const kind = relation.get(nameKey) ?? 'unknown';
    const projected = relation.positions?.find((column) => column.name === nameKey);
    if (kind === 'unknown' && operand && projected?.unresolved)
      unresolvedOrigin.set(operand, projected.unresolved);
    if (operand && projected?.byteProvenance) scope.byteOrigins?.add(operand);
    // Keep the public first alias binding but do not use ambiguous aliases
    // as native type evidence.
    if (
      operand &&
      kind !== 'unknown' &&
      !relation.positions?.some((column) => column !== projected && column.name === nameKey)
    ) {
      const derbyType = projected?.derbyType ?? relation.derbyTypes?.get(nameKey);
      if (derbyType) resolvedDerbyTypes.set(operand, derbyType);
    }
    return kind;
  };
  if (scope.layout && (!scope.preferAlias || qualifier)) {
    const matches =
      (operand && scope.capturedColumns?.get(operand)) ?? layoutColumns(scope, name, qualifier);
    if (matches.length !== 1) return 'unknown';
    const slot = matches[0]!;
    if (operand && slot.byteProvenance) scope.byteOrigins?.add(operand);
    if (operand && slot.derbyType) resolvedDerbyTypes.set(operand, slot.derbyType);
    if (operand && slot.unresolved) unresolvedOrigin.set(operand, slot.unresolved);
    return slot.kind;
  }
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
  subqueryMode: SubqueryConsumer = 'scalar',
): ValueType {
  const kind = resolveExpr(node, scope, visitQuery, subqueryMode);
  if (node) visitQuery.inferred?.(node, kind);
  // A known missing/ambiguous reference is reported by the bound verifier.
  // Continue gathering authored reads before publishing that ordinary outcome.
  if (kind === 'unknown' && visitQuery.missingBinding?.(node, scope)) return 'other';
  if (kind === 'computedBinary')
    checkComparison(visitQuery, kind, 'SQL式', node, {
      proof: derbyComputedByteRefusal(
        node.operator ?? node.type,
        derbyTypeOf(node.left ?? node.expr),
        node.type === 'cast' ? key(node.target?.[0]?.dataType) : derbyTypeOf(node.right),
      ),
    });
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
  subqueryMode: SubqueryConsumer,
): ValueType {
  if (!node || typeof node !== 'object') return 'unknown';
  if (node.ast) {
    const expr = node.ast.columns?.[0]?.expr;
    const scalarConcat =
      subqueryMode === 'scalar' &&
      node.ast.columns?.length === 1 &&
      expr?.parentheses &&
      expr.type === 'binary_expr' &&
      expr.operator === '||';
    const refuseScalarConcat = () =>
      typeRefusal(
        'D16(3) スカラー副問合せの括弧付き連結は空白補完・型付き比較を保証できません。',
        [expr.left, expr.right].every((part) => part?.type === 'single_quote_string')
          ? legalUnsupported('parenthesized-scalar-concat')
          : undecided('scalar-concat-binding'),
        visitQuery.at(expr, '||'),
      );
    if (scalarConcat && !visitQuery.derbyLayout) return refuseScalarConcat();
    const query = node.ast;
    const authoredStar = query.columns?.some((column: Node) => column.expr?.column === '*');
    const positions = positionsOf(
      visitQuery(query, scope, undefined, false, undefined, undefined, subqueryMode),
    );
    // A private, type-proven byte expression must reach D16 before this
    // scalar-wrapper limitation. Public reads still use their original scan.
    if (scalarConcat) return refuseScalarConcat();
    if (
      subqueryMode !== 'exists' &&
      visitQuery.invalidSubquery?.(query, authoredStar, positions.length)
    )
      return 'other';
    if (positions.length === 1) {
      const column = positions[0]!;
      if (subqueryMode !== 'exists' && visitQuery.byteOrigins && slotCarriesBytes(column))
        visitQuery.byteOrigins.add(node);
      if (column.unresolved) unresolvedOrigin.set(node, column.unresolved);
      if (column.derbyType) resolvedDerbyTypes.set(node, column.derbyType);
    }
    if (subqueryMode === 'exists') return 'other';
    if (subqueryMode === 'set') return positions.length === 1 ? positions[0]!.kind : 'unknown';
    if (positions.length !== 1) {
      checkComparison(visitQuery, 'unknown', 'スカラー副問合せ', node, {
        proof: scalarShapeRefusal(node.ast),
      });
      return 'unknown';
    }
    const kind = positions[0]!.kind;
    return wrapOperatorSubquery(node, 'scalar', kind, visitQuery.at);
  }
  switch (node.type) {
    case 'column_ref': {
      if (node.column === '*') return 'unknown';
      if (
        scope.layout &&
        !node.table &&
        (!scope.preferAlias || !scope.aliases.has(key(node.column)))
      ) {
        const candidates = scope.capturedColumns?.get(node) ?? layoutColumns(scope, node.column);
        if (candidates.length === 1) {
          readPhysicalColumn(scope, node.column);
          const slot = candidates[0]!;
          // ON now owns the comparison; the unqualified merged key is the
          // representative of this join, not an SQLite name lookup.
          if (slot.merged) node.table = slot.occurrence.qualifier;
        }
      }
      if (!scope.layout && !node.table && scope.using?.has(key(node.column))) {
        const merged = scope.using.get(key(node.column))!;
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
      if (
        scope.layout &&
        (scope.capturedColumns?.get(node) ?? layoutColumns(scope, node.value)).length === 1
      ) {
        Object.assign(node, { type: 'column_ref', table: null, column: node.value });
        delete node.value;
        return visitExpr(node, scope, visitQuery);
      }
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
      return kind === 'unknown' && !unresolvedIn(node) ? 'character' : kind;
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
      if (
        visitQuery.byteOrigins &&
        kinds.some((kind, i) => expressionCarriesBytes(visitQuery, node.value[i], kind))
      )
        visitQuery.byteOrigins.add(node);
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
      const kind = visitExpr(
        node.expr,
        scope,
        visitQuery,
        visitQuery.derbyLayout && ['EXISTS', 'NOT EXISTS'].includes(key(node.operator))
          ? 'exists'
          : 'scalar',
      );
      if (expressionCarriesBytes(visitQuery, node.expr, kind)) return 'computedBinary';
      if (kind === 'decimal' && key(node.operator) === 'NOT') {
        node.expr = decimalTruthy(node.expr);
        return 'other';
      }
      if (kind === 'decimal' && ['+', '-'].includes(node.operator)) {
        if (node.operator === '-') Object.assign(node, expression('xtea_decimal_neg', [node.expr]));
        else {
          visitQuery.foldedOperand?.(node, node.expr);
          Object.assign(node, node.expr);
        }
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
      const binaryInput =
        expressionCarriesBytes(visitQuery, node.left, left) ||
        expressionCarriesBytes(visitQuery, node.right, right);
      const unresolved = left === 'unknown' || right === 'unknown';
      if (!visitQuery.derbyLayout && op === '||' && unresolved) return 'unknown';
      if (binaryInput && !predicateComparisons.has(op)) return 'computedBinary';
      if (op === '||')
        return unresolved
          ? 'unknown'
          : left === 'nonComparable' || right === 'nonComparable'
            ? 'nonComparable'
            : 'character';
      if (predicateComparisons.has(op) && !((op === 'IS' || op === 'IS NOT') && right === 'null')) {
        // Use both Derby descriptors for the first refusal without changing
        // which operand the legacy check visits or the diagnostic it emits.
        const leftType = derbyTypeOf(node.left);
        const rightType = derbyTypeOf(node.right);
        const like = op === 'LIKE' || op === 'NOT LIKE';
        const likeProof = like ? derbyLikeRefusal(leftType, rightType) : undefined;
        checkComparison(visitQuery, left, op, node.left, {
          proof: like && (left === 'binary' || left === 'nonComparable') ? likeProof : undefined,
          peer: rightType,
        });
        const subquery =
          right === 'unknown' && (op === 'IN' || op === 'NOT IN') && node.right.type === 'expr_list'
            ? node.right.value.find((value: Node) => value.ast)
            : undefined;
        checkComparison(visitQuery, right, op, node.right, {
          proof:
            like && (right === 'binary' || right === 'nonComparable')
              ? likeProof
              : scalarShapeRefusal(subquery?.ast),
          peer: leftType,
        });
      }
      if (
        (left === 'binary' || right === 'binary') &&
        predicateComparisons.has(op) &&
        !((op === 'IS' || op === 'IS NOT') && right === 'null')
      ) {
        if (![left, right].every((kind) => kind === 'binary' || kind === 'null')) {
          const operand = left === 'binary' ? node.right : node.left;
          const bytes = left === 'binary' ? node.left : node.right;
          const evidence = derbyByteComparisonRefusal(op, derbyTypeOf(bytes), derbyTypeOf(operand));
          const proof =
            evidence.kind === 'source-illegal' ? evidence : undecided('mixed-byte-binding');
          checkComparison(visitQuery, 'nonComparable', op, operand, { proof, legacy: 'terminal' });
        }
        if (comparison.has(op)) {
          node.left = binaryComparison(node.left, node.right);
          node.right = integer(0);
        } else if (op === 'IN' || op === 'NOT IN') {
          node.left = binaryKey(node.left);
          if (node.right.type !== 'expr_list')
            checkComparison(visitQuery, 'unknown', op, node.right);
          node.right.value = node.right.value.map((value: Node) => {
            if (!value.ast) return binaryKey(value);
            wrapOperatorSubquery(value, 'in', 'binary', visitQuery.at);
            return value;
          });
        }
        return 'other';
      }
      if (left !== 'decimal' && right !== 'decimal') {
        if (
          ((left === 'character' && right === 'unknown') ||
            (left === 'unknown' && right === 'character')) &&
          (comparison.has(op) || ['IN', 'NOT IN', 'BETWEEN', 'NOT BETWEEN'].includes(op))
        ) {
          const unknown = left === 'unknown' ? node.left : node.right;
          const selected =
            unknown.ast ??
            (unknown.type === 'expr_list'
              ? unknown.value.find((item: Node) => item.ast)?.ast
              : undefined);
          return typeRefusal(
            '文字列比較の列型を解決できません。副問合せの列と別名を確認してください。',
            scalarShapeRefusal(selected) ?? undecided('character-comparison-binding'),
            visitQuery.at(unresolvedIn(unknown) ?? unknown, op),
          );
        }
        // Do not force text comparison against a known nontext value (for
        // example an INTEGER column compared to a quoted numeric literal).
        if (left === 'character' && right === 'character') {
          if (comparison.has(op)) {
            node.left = characterComparison(node.left, node.right);
            node.right = integer(0);
          } else if (op === 'IN' || op === 'NOT IN') {
            node.left = expression('xtea_fixed_char_key', [node.left]);
            if (node.right.type !== 'expr_list')
              return typeRefusal(
                '文字列INの式が不正です。',
                undecided('character-in-ast-shape'),
                visitQuery.at(node.right, op),
              );
            node.right.value = node.right.value.map((value: Node) => {
              if (value.ast) {
                wrapOperatorSubquery(value, 'in', 'character', visitQuery.at);
                return value;
              }
              return expression('xtea_fixed_char_key', [value]);
            });
          } else if (op === 'BETWEEN' || op === 'NOT BETWEEN') {
            if (node.right.type !== 'expr_list' || node.right.value.length !== 2)
              return typeRefusal(
                '文字列BETWEENの式が不正です。',
                undecided('character-between-ast-shape'),
                visitQuery.at(node.right, op),
              );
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
        checkComparison(visitQuery, 'unknown', 'ROW_NUMBER() OVER ()', node, {
          proof:
            node.name?.name?.[0]?.type === 'default'
              ? sourceIllegal('derby-window-form')
              : undecided('window-or-function'),
        });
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
        visitExpr(
          arg,
          scope,
          visitQuery,
          name === 'EXISTS' ? (visitQuery.derbyLayout ? 'exists' : 'set') : 'scalar',
        ),
      );
      const byteInput = kinds.some((kind, i) => expressionCarriesBytes(visitQuery, args[i]!, kind));
      if (
        generatesOperatorBinaryFunction(
          name,
          node.type === 'aggr_func',
          byteInput,
          kinds[0] === 'binary' || (!!args[0] && visitQuery.byteOrigins?.has(args[0]) === true),
        )
      )
        return 'computedBinary';
      const forwardsBytes = visitQuery.derbyLayout && byteInput && forwardsOperatorBinary(name);
      if (forwardsBytes) visitQuery.byteOrigins?.add(node);
      if (name === 'NULLIF' && args.length === 2) {
        for (const [i, kind] of kinds.entries()) checkComparison(visitQuery, kind, name, args[i]!);
      }
      if (node.type === 'aggr_func' && node.args?.distinct && args.length === 1) {
        checkComparison(visitQuery, kinds[0], name + ' DISTINCT', args[0]!);
        if (name === 'COUNT' && kinds[0] === 'character') {
          const { pad } = visitQuery as typeof visitQuery & { pad: (value: Node) => Node };
          if (node.over)
            return typeRefusal(
              '窓関数のDISTINCTはSQLiteでサポートされません。',
              sourceIllegal('derby-window-form'),
              visitQuery.at(node, 'OVER'),
            );
          node.args.expr = pad(args[0]!);
          node.name = 'xtea_query_distinct_count';
          return 'other';
        }
        if (kinds[0] === 'character') {
          if (['SUM', 'AVG', 'TOTAL'].includes(name))
            return typeRefusal(
              name + ' DISTINCT: 数値集約には型付き数値式を指定してください。',
              name !== 'TOTAL' && derbyStringType(derbyTypeOf(args[0]!))
                ? sourceIllegal('numeric-aggregate-type')
                : undecided('aggregate-binding'),
              visitQuery.at(args[0]!, name + ' DISTINCT'),
              'd16',
            );
          if (['MIN', 'MAX'].includes(name) && !node.over) {
            // DISTINCT does not change extrema. Use Derby ordering rather than
            // applying the equality-only RTRIM collation as a sort key.
            Object.assign(node, derbyExtrema(name, args[0]!));
            return 'character';
          }
        }
      }
      if (
        node.type === 'aggr_func' &&
        !node.args?.distinct &&
        !node.over &&
        args.length === 1 &&
        ['MIN', 'MAX'].includes(name) &&
        visitQuery.plainExtrema?.(node, name, args[0]!, kinds[0]!)
      )
        return 'character';
      if (node.over) {
        for (const part of node.over.partitionby ?? []) {
          const kind = visitExpr(part.expr, scope, visitQuery);
          checkComparison(visitQuery, kind, 'PARTITION BY', part.expr);
          if (kind === 'decimal') part.expr = decimalKey(part.expr);
          else if (kind === 'character') part.expr = characterOrderKey(part.expr);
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
            order.expr = decimalKey(order.expr);
          } else if (kind === 'character') order.expr = characterOrderKey(order.expr);
        }
        if (frame && numericOrder) {
          const bounds = numericRangeBounds(frame.text);
          if (bounds) {
            // The finite-range collector has a text ABI: an extrema byte
            // value cannot pass through it and still be a byte value. Refuse
            // before emitting the helpers (COUNT does not forward its input).
            if (forwardsBytes) return 'computedBinary';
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
      // The shared legacy path still has no plain extrema policy.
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
      if (expressionCarriesBytes(visitQuery, node.expr, kind) || sqlTypeBinary(target))
        return 'computedBinary';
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
      if (kind === 'decimal' && !characterDeduplicationType(target)) {
        if (
          target === 'REAL' &&
          node.expr.type === 'column_ref' &&
          node.target[0]?.length == null
        ) {
          const lowered = visitQuery.lowerDecimalReal(node);
          if (lowered) return lowered;
        }
        return typeRefusal(
          'DECIMALを浮動小数点/整数へCASTすると精度を失います。',
          derbyDecimalCastRefusal(target, derbyTypeOf(node.expr)),
          visitQuery.at(node, 'CAST'),
          'ordinary',
        );
      }
      if (kind !== 'unknown') resolvedDerbyTypes.set(node, sqlTypeFamily(target));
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
      const characterSelector =
        selector && (selectorType === 'character' || conditions.includes('character'));
      for (const [index, arm] of arms.entries()) {
        if (arm.cond) {
          const conditionType = conditions[index];
          if (selector && (selectorType === 'decimal' || conditionType === 'decimal')) {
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
          const kind = visitExpr(arm.result, scope, visitQuery);
          if (kind === 'decimal') decimal = true;
          if (kind === 'character') character = true;
          if (kind === 'nonComparable') nonComparable = true;
          if (expressionCarriesBytes(visitQuery, arm.result, kind)) binary = true;
          if (kind === 'unknown') unknown = true;
        }
      }
      // The public scan refuses a proven byte-producing CASE even when a
      // different arm is non-comparable. Keep that proof on the bound lane.
      if (visitQuery.derbyLayout && binary) return 'computedBinary';
      if (nonComparable) return 'nonComparable';
      if (unknown) return 'unknown';
      if (binary) return 'computedBinary';
      if (decimal)
        for (const arm of node.args ?? []) if (arm.result) arm.result = exactOperand(arm.result);
      return decimal ? 'decimal' : character ? 'character' : 'other';
    }
    case 'exists':
      if (node.expr)
        visitExpr(node.expr, scope, visitQuery, visitQuery.derbyLayout ? 'exists' : 'set');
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
      return 'unknown';
    }
  }
}

export type AdmittedOperatorRead = {
  tree: ReturnType<typeof parseTypedOperatorTree>;
  tokens: SqlToken[];
};

/** Return validated typed SQL. Physical table rewriting and authorizer follow this stage. */
export function transformTypedOperatorSql(
  document: ModelDocument,
  text: string,
  resolvedTables: ReadonlyMap<string, ModelTable> = new Map(
    document.tables.map((table) => [key(table.id), table]),
  ),
  /** The assignment target is DECIMAL even when the RHS mentions no DECIMAL column. */
  decimalAssignment = false,
  /** Write expressions have already been parsed and checked in their original statement. */
  prepared?: PreparedTypedWrite,
  guest?: {
    input?: SqlInput;
    validate?: (sql: string) => void;
    inspect?: (tree: ReturnType<typeof parseTypedOperatorTree>, tokens: SqlToken[]) => void;
    normalize?: (tokens: SqlToken[]) => string;
    scanOnly?: boolean;
    syntax?: (error: Error) => never;
    projection?: ReadProjection;
    lowerDecimalReal?: boolean;
    /** Host-only: admission and authorization already ran on this tree. */
    admitted?: AdmittedOperatorRead;
  },
): string {
  if (prepared)
    return typeParsedSql(
      text,
      resolvedTables,
      decimalAssignment,
      parseTypedSql(text, prepared.query),
      prepared,
      undefined,
      prepared.decimalRealAssignment !== undefined,
    );
  const scan = ({ ast, source }: ReturnType<typeof parseTypedSql>, tokens: SqlToken[]) =>
    scanOperatorBinary(ast, resolvedTables, tokens, (offset) => source.original(offset));
  const compile = (parsed: ReturnType<typeof parseTypedSql>) =>
    guest?.scanOnly
      ? ''
      : typeParsedSql(
          text,
          resolvedTables,
          decimalAssignment,
          parsed,
          undefined,
          guest?.projection,
          guest?.lowerDecimalReal,
        );
  const parse = (tokens: SqlToken[]) => {
    const sql = guest?.normalize?.(tokens) ?? text;
    guest?.validate?.(sql);
    if (guest?.admitted) return completeTypedParse(guest.admitted.tree);
    if (!guest?.inspect) return parseTypedSql(sql, undefined, guest?.syntax);
    const tree = parseTypedOperatorTree(sql, undefined, guest.syntax, []);
    guest.inspect(tree, tokens);
    return completeTypedParse(tree);
  };
  if (guest?.admitted) {
    // Reuse the parsed tree and the resource admission, not a different
    // validation order. The public lexical refusal can precede typed D16.
    const { tokens } = guest.admitted;
    const parsed = parse(tokens);
    scan(parsed, tokens);
    return compile(parsed);
  }
  return withGuestOperatorSql(guest?.input ?? { kind: 'read', text }, parse, scan, compile);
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
    const parsed = completeTypedParse(
      parseTypedOperatorTree(text, undefined, undefined, undefined, 'generated-sql'),
    );
    scanOperatorBinary(
      parsed.ast,
      tables,
      operatorSqlTokens(text),
      (offset) => parsed.source.original(offset),
      'generated-sql',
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

function orderedSelects(ast: Node) {
  const queries: Node[] = [];
  function collect(value: unknown) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const child of value) collect(child);
    } else {
      const node = value as Node;
      // WITH bodies precede their owning SELECT; compound arms follow it.
      if (node.type === 'select') {
        collect(node.with);
        queries.push(node);
      }
      for (const [name, child] of Object.entries(node))
        if (node.type !== 'select' || name !== 'with') collect(child);
    }
  }
  collect(ast);
  return queries;
}

/** SQLite PEG leaves FROM items unlocated. Pair each parsed SELECT's FROM
 * list with its own source-token spans. This only recovers positions: all
 * reference identity and CTE binding still come from the AST. */
export function operatorReadRelationOffsets({ ast, source }: AdmittedOperatorRead['tree']) {
  const tokens = operatorSqlTokens(source.sql);
  const sources: SqlToken[][] = [];
  const scopes: { starts?: SqlToken[]; from?: boolean }[] = [{}];
  const ends = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'LIMIT', 'UNION', 'WINDOW', 'FOR']);
  for (const [index, { text }] of tokens.entries()) {
    const scope = scopes.at(-1)!;
    const word = key(text);
    if (text === '(') scopes.push({});
    else if (text === ')') scopes.pop();
    else if (word === 'SELECT') {
      scope.starts = [];
      scope.from = false;
      sources.push(scope.starts);
    } else if (ends.has(word)) scope.from = false;
    else if (scope.starts && (word === 'FROM' || (scope.from && [',', 'JOIN'].includes(word)))) {
      scope.from = true;
      scope.starts.push(tokens[index + 1]!);
    }
  }
  const offsets = new WeakMap<Node, number>();
  const queries = orderedSelects(ast);
  if (queries.length !== sources.length) return offsets;
  for (const [index, query] of queries.entries()) {
    const starts = sources[index]!;
    const relations: Node[] = query.from ?? [];
    if (relations.length !== starts.length) continue;
    for (const [ordinal, relation] of relations.entries()) {
      const start = source.original(starts[ordinal]!.offset);
      if (relation.table != null) offsets.set(relation, start);
      else if (relation.expr?.type === 'function') offsets.set(relation.expr, start);
    }
  }
  return offsets;
}

function parseTypedSql(text: string, prepared?: Node, syntax?: (error: Error) => never) {
  return completeTypedParse(parseTypedOperatorTree(text, prepared, syntax));
}

/** Shared normalized PEG tree. Construction authorizes this tree before
 * finishing the public compiler's parse annotations and type checks. */
export function parseTypedOperatorTree(
  text: string,
  prepared?: Node,
  syntax?: (error: Error) => never,
  maskedCalls?: AuthoredOperatorCall[],
  statementSource?: SqlSource['statementSource'],
  derbyLayout = false,
) {
  const source = new SqlSource(text, maskedCalls, statementSource);
  // node-sql-parser trims the input before reporting locations.
  source.replace(0, text.length - text.trimStart().length, '');
  const labels = prepared ? undefined : projectionLists(source.sql);
  if (derbyLayout) annotateDerbyLayout(source);
  const window = prepared ? { marker: '', used: false } : encodeDerbyWindows(source);
  if (!prepared) parseDialectAggregateDistinct(source);
  const nullOrder = prepared
    ? { markers: [] as ReturnType<typeof encodeNullOrdering>['markers'] }
    : encodeNullOrdering(source);
  const frames = prepared ? [] : encodeWindowFrames(source);
  const bounds = prepared ? new Map<string, string>() : encodeRowBounds(source);
  const ast =
    prepared ??
    parseOperatorSql(
      source.sql,
      syntax ??
        ((error) => {
          const offset =
            (error as Error & { location?: { start?: { offset?: number } } }).location?.start
              ?.offset ?? 0;
          const original = source.original(offset);
          return typeRefusal(
            `D16(3) SQL式を解析できません（位置 ${original + 1}）。空白補完・型付き比較を保証できません: ${String(error)}`,
            undecided('sqlite-parser-grammar'),
            { source: source.statementSource, offset: original },
          );
        }),
    );
  const maskedAggregates = source.maskedAggregateNodes;
  if (maskedAggregates)
    walkSqlNodes(ast, (node) => {
      const marker = distinctAggregateMarker(node);
      if (!marker) return;
      const start = node.args.expr.loc?.start.offset;
      if (Number.isInteger(start) && !source.authoredRange(start, marker[0].length))
        maskedAggregates.add(node); // The rename already saved its authored name.
    });
  return { ast, source, window, nullOrder, frames, bounds, labels, prepared };
}

function distinctAggregateMarker(node: Node) {
  return node.type === 'aggr_func' &&
    functionName(node) === 'COUNT' &&
    node.args?.distinct &&
    node.args.expr?.type === 'function'
    ? /^XTEA_MARKER_(SUM|AVG|TOTAL|MIN|MAX)$/.exec(functionName(node.args.expr))
    : null;
}

export function compileTypedOperatorLayout(
  text: string,
  input: SqlInput,
  tables: ReadonlyMap<string, ModelTable>,
  host: OperatorLayoutHost,
  validate: () => void,
  authorize: (tree: ReturnType<typeof parseTypedOperatorTree>, tokens: SqlToken[]) => void,
  projection: ReadProjection,
  inspection?: BoundOperatorRead,
  options?: { verifyAll: boolean; lowerDecimalReal?: boolean },
) {
  return withGuestOperatorSql(
    input,
    () => {
      validate();
      return parseTypedOperatorTree(text, undefined, undefined, [], undefined, true);
    },
    // Authored syntax and authority are checked before binding. Computed-byte
    // provenance then comes from visitExpr on the resolved Derby slots, not
    // the public byte scan's pre-expansion projection order.
    authorize,
    (tree) => {
      const names = new Map<string, string>();
      const draft = completeTypedParse(tree);
      const copy = (legacyShape: boolean) =>
        completeTypedParse(
          {
            ...tree,
            ast: structuredClone(draft.ast),
            nullOrder: structuredClone(tree.nullOrder),
            // Each view owns the mutable frame descriptors.
            frames: structuredClone(tree.frames),
          },
          legacyShape,
        );
      const shadow = copy(true);
      // Legacy typing is a naming oracle only. A legacy failure on a Derby
      // layout (e.g. ORDER BY on an unexpanded star) must never decide execution.
      let nameFailure: unknown;
      try {
        typeParsedSql(text, tables, false, shadow, undefined, undefined, false, undefined, {
          host,
          sites: new Map(),
          names,
        });
      } catch (error) {
        nameFailure = error;
      }
      const layout: LayoutCompilation = {
        host,
        input,
        findings: [],
        ordinals: [],
        shapes: 0,
        names,
        inspection: inspection ?? (options ? new BoundOperatorRead() : undefined),
        statement: options,
      };
      if (options && !options.verifyAll) {
        // Host-only U6-in-isolation oracle. Discover *typed* extrema in each
        // source block, including HAVING and pulled-up ORDER expressions,
        // without global verification changing unrelated blocks. Production
        // combines both policies and doesn't need this discovery pass.
        const probe = copy(false);
        const view = new BoundOperatorRead();
        try {
          typeParsedSql(
            text,
            tables,
            false,
            probe,
            undefined,
            undefined,
            options.lowerDecimalReal,
            {
              ...layout,
              host: { ...host, read: () => {} },
              findings: [],
              ordinals: [],
              inspection: view,
              statement: { verifyAll: true },
            },
          );
        } catch {
          // Only the actual compilation can return errors or authorize reads.
        }
        const active = new Set<number>();
        for (const query of orderedSelects(probe.ast)) {
          const block = view.blocks.get(view.id(query));
          if (block && extremaCandidates(block).character.length) {
            const offset = tree.source.selectOffsets.get(query);
            if (offset !== undefined) active.add(offset);
          }
        }
        layout.statement = { verifyAll: false, extremaBlocks: active };
      }
      const result = typeParsedSql(
        text,
        tables,
        false,
        draft,
        undefined,
        projection,
        options?.lowerDecimalReal ?? false,
        layout,
      );
      if (nameFailure && !layout.findings.length && layout.missingName) throw nameFailure;
      return {
        text: result,
        diagnostic: layout.findings[0],
        ordinals: layout.ordinals,
        incompleteReadSet: layout.incompleteReadSet,
      };
    },
  );
}

/** Pair a declared CTE column list with its own SELECT (not a nested WITH
 * body). The PEG discards the delimiter information on these names. */
function cteColumnSpellings(source: SqlSource) {
  const tokens = operatorSqlTokens(source.sql);
  const pending: number[] = [];
  const headers = new Map<number, SqlToken[]>();
  const lists = new Map<number, SqlToken[]>();
  for (const [i, token] of tokens.entries()) {
    if (token.text === '(') pending.push(i);
    else if (token.text === ')') {
      const open = pending.pop();
      if (open !== undefined && key(tokens[i + 1]?.text) === 'AS' && tokens[i + 2]?.text === '(') {
        const names = tokens.slice(open + 1, i).filter(({ text }) => text !== ',');
        // Hold the list for the opening parenthesis of `AS ( SELECT … )`.
        if (names.length && names.every(({ text }) => /^['"`[\p{L}_]/u.test(text)))
          headers.set(i + 2, names);
      }
    } else if (key(token.text) === 'SELECT') {
      const open = pending.at(-1);
      if (open === undefined) continue;
      const names = headers.get(open);
      if (names) {
        headers.delete(open);
        lists.set(source.original(token.offset), names);
      }
    }
  }
  return lists;
}

function completeTypedParse(tree: ReturnType<typeof parseTypedOperatorTree>, legacyShape = false) {
  const { ast, source, window, nullOrder, frames, bounds, labels, prepared } = tree;
  if (source.windowRefusal) {
    const { message, proof, location } = source.windowRefusal;
    return typeRefusal(message, proof, location);
  }
  if (source.overlappingFrames) return fail('窓関数のフレームを復元できません。');
  // Authorization sees all arguments, not just the first operand retained by
  // DISTINCT lowering. Public restoration still precedes the label snapshot.
  if (!prepared)
    walkSqlNodes(ast, (node) => {
      const marker = distinctAggregateMarker(node);
      if (marker) {
        node.name = marker[1];
        node.args.expr = node.args.expr.args.value[0];
      }
    });
  const projections = new WeakMap<Node, AuthoredProjection>();
  const aliasSpellings =
    source.layoutBlocks.size && source.sql.toUpperCase().includes('WITH')
      ? cteColumnSpellings(source)
      : undefined;
  const quotedColumns = new WeakSet<Node>();
  if (labels) {
    const queries = orderedSelects(ast);
    if (queries.length !== labels.length)
      return typeRefusal(
        'SQL式: 取得式の範囲を特定できません（位置 1）。',
        undecided('projection-query-map'),
        { source: source.statementSource, offset: 0 },
      );
    if (legacyShape)
      for (const [index, query] of queries.entries()) {
        const authored = source.layoutBlocks.get(source.original(labels[index]!.offset));
        let join = 0;
        for (const [index, from] of (query.from ?? []).entries()) {
          if (!from.join) continue;
          const site = authored?.joins[join++];
          const left = query.from[index - 1];
          if (site?.natural && left && !left.as) left.as = site.natural;
        }
      }
    queries.forEach((query, ordinal) => {
      const { parts, offset } = labels[ordinal]!;
      const start = source.original(offset);
      source.selectOffsets.set(query, start);
      const authored = source.layoutBlocks.get(start);
      if (authored) {
        let orderIndex = 0;
        for (const order of query.orderby ?? []) {
          if (nullOrder.markers.some(({ marker }) => functionName(order.expr) === key(marker)))
            continue;
          source.orderOffsets.set(order.expr, authored.order[orderIndex++] ?? start);
        }
      }
      let joinIndex = 0;
      for (const from of query.from ?? []) {
        if (from.join && authored?.joins[joinIndex])
          source.joins.set(from, authored.joins[joinIndex++]!);
      }
      if (!Array.isArray(query.columns)) return;
      if (parts.length !== query.columns.length)
        return typeRefusal(
          'SQL式: 取得式の範囲を特定できません（位置 1）。',
          undecided('projection-column-map'),
          { source: source.statementSource, offset: 0 },
        );
      query.columns.forEach((entry: Node, index: number) => {
        if (authored)
          source.slotSites.set(entry, {
            id: `${start}:${index}`,
            offset: authored.projections[index] ?? start,
          });
        if (entry.as) {
          const spelling = parts[index]!.findLast((token) => !/^\s+$/.test(token));
          if (spelling) source.derbyAliases.set(entry, derbyIdentifier(entry.as, spelling));
          return;
        }
        const expr = entry.expr;
        projections.set(entry, {
          label: parts[index]!.join('').trim(),
          original: sqlShape(expr),
          column: expr.type === 'column_ref' && !expr.collate ? expr.column : undefined,
        });
        if (expr.type === 'double_quote_string') quotedColumns.add(entry);
      });
    });
    if (aliasSpellings)
      for (const query of queries)
        for (const item of query.with ?? []) {
          if (!item.columns?.length) continue;
          const start = source.selectOffsets.get(item.stmt.ast);
          const spellings = start === undefined ? undefined : aliasSpellings.get(start);
          if (!spellings || spellings.length !== item.columns.length) continue;
          for (const [index, column] of item.columns.entries())
            source.derbyAliases.set(column, derbyIdentifier(column.column, spellings[index]!.text));
        }
  }
  return { ast, source, window, nullOrder, frames, bounds, projections, quotedColumns };
}

function typeParsedSql(
  text: string,
  tables: ReadonlyMap<string, ModelTable>,
  decimalAssignment: boolean,
  {
    ast,
    source,
    window,
    nullOrder,
    frames,
    bounds,
    projections,
    quotedColumns,
  }: ReturnType<typeof parseTypedSql>,
  prepared?: Pick<PreparedTypedWrite, 'clause' | 'decimalRealAssignment'>,
  projection?: ReadProjection,
  lowerDecimalReal = false,
  layout?: LayoutCompilation,
  legacy?: {
    host: OperatorLayoutHost;
    sites: Map<string, { entry: Node; scopes: OperatorRenderScope[] }>;
    names: Map<string, string>;
  },
): string {
  if (Array.isArray(ast) || ast.type !== 'select') return fail('SELECT読取のみ対応します。');
  // This slice lowers direct projected casts / SET RHS over a resolved
  // DECIMAL column, not compound, nested expression, or constant-folding rules.
  const realCasts =
    lowerDecimalReal && !ast._next && Array.isArray(ast.columns)
      ? new Set(ast.columns.map((entry: Node) => entry.expr))
      : undefined;
  function lowerIsolatedDecimalReal(cast: Node): ValueType | undefined {
    if (!realCasts?.has(cast)) return undefined;
    // This ABI uses sqlNativeNumberCast's exact DVD -> binary32 route (not
    // Math.fround(Number(text))). It is registered on main and both children.
    const real = expression('xtea_sql_real_key', [cast.expr]);
    const target = prepared?.decimalRealAssignment;
    if (target?.family === 'decimal') {
      // Derby converts the REAL back through SQLReal's native Float text
      // before applying the receiving DECIMAL's precision and scale.
      Object.assign(
        cast,
        expression('xtea_sql_number_cast', [
          {
            type: 'single_quote_string',
            value: JSON.stringify({ ...target, sourceFamily: 'real' }),
          },
          integer(0),
          real,
        ]),
      );
    } else Object.assign(cast, real);
    loweredDecimalRealCasts.add(cast);
    return target?.family === 'decimal' ? 'decimal' : 'other';
  }
  const retainProjectionLabel = (entry: Node) => {
    const label = retainedProjectionLabel(entry, projections.get(entry));
    if (label === undefined) return;
    entry.as = label;
    entry.xteaProjectionLabel = true;
  };
  let paddingMarker = 'XTEA_DEDUP_PADDING';
  const inputText = text.toUpperCase();
  const originalTokens = sqlTokens(text);
  const offsets = tokenOffsets(originalTokens);
  const usingOffsets = new WeakMap<Node, number>();
  const readLocations = new WeakMap<Node, { start: number; end: number }>();
  const locate =
    layout &&
    locateReadExpressions(text, (node, start, end) => readLocations.set(node, { start, end }));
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
        )
          return typeRefusal(
            `JOIN USING: 列の位置を解決できません（位置 ${(list?.[0]?.offset ?? 0) + 1}）。`,
            undecided('using-column-map'),
            { source: source.statementSource, offset: list?.[0]?.offset ?? 0 },
          );
        child.forEach((column, i) => usingOffsets.set(column, list[i]!.offset));
      } else bindUsingPositions(child);
    }
  }
  if (usingLists.length) bindUsingPositions(ast);
  function operandOffset(operand: Node, operation: string) {
    if (Number.isInteger(operand.loc?.start.offset))
      return source.original(operand.loc.start.offset);
    if (operand.sourceOffset !== undefined) return operand.sourceOffset;
    const located = readLocations.get(operand);
    if (located) return located.start;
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
  function at(operand: Node, operation: string): StatementLocation {
    const offset =
      source.selectOffsets.get(operand.ast ?? operand) ?? operandOffset(operand, operation);
    // The PEG omits some leaf locations; the legacy diagnostic can fall back
    // to a clause. Give the private annotation the actual literal when found.
    const literal = operand.type === 'number' ? String(operand.value) : undefined;
    const located =
      literal !== undefined &&
      !Number.isInteger(operand.loc?.start.offset) &&
      operand.sourceOffset === undefined
        ? tokens.find((part) => part.offset >= offset && part.token === literal)?.offset
        : undefined;
    return { source: source.statementSource, offset: Math.min(text.length, located ?? offset) };
  }
  function compoundAt(query: Node, following: Node): StatementLocation {
    const start = at(query, 'SELECT').offset;
    const end = source.selectOffsets.get(following);
    const word = key(query.set_op).split(' ')[0];
    const candidates = tokens.filter(
      (part) =>
        part.offset >= start &&
        (end === undefined || part.offset < end) &&
        key(part.token) === word,
    );
    return {
      source: source.statementSource,
      offset: (end === undefined ? candidates[0] : candidates.at(-1))?.offset ?? start,
    };
  }
  function check(
    kind: ValueType | undefined,
    operation: string,
    operand: Node,
    extra?: TypeCheckEvidence,
  ) {
    const family = extra?.derbyType ?? derbyTypeOf(operand);
    if (kind === 'computedBinary')
      return typeRefusal(
        `D16(a)区分3 ${operation}: computed binary の生成は許可されません（位置 ${operandOffset(operand, operation) + 1}）。`,
        extra?.proof ?? undecided('computed-binary-binding'),
        at(operand, operation),
        'd16',
      );
    if (kind === 'nonComparable')
      return typeRefusal(
        `${operation}: この型は原本で比較・重複比較できません（位置 ${operandOffset(operand, operation) + 1}）。`,
        extra?.proof ?? derbyNonComparableRefusal(operation, family),
        at(operand, operation),
        extra?.legacy ?? 'd16',
      );
    if (kind === 'binary') {
      const refusal = operatorComparisonRefusal(
        'VARBINARY',
        operation === 'JOIN USING' ? '=' : operation,
      );
      if (refusal)
        return typeRefusal(
          `${refusal}（位置 ${operandOffset(operand, operation) + 1}）`,
          extra?.proof ?? derbyByteComparisonRefusal(operation, family, extra?.peer),
          at(operand, operation),
          'd16',
        );
    }
    if (kind && kind !== 'unknown') return;
    const unbound = unresolvedIn(operand) ?? operand;
    const offset = operandOffset(unbound, operation);
    return typeRefusal(
      `D16(3) ${operation}: 列型を解決できません（位置 ${Math.min(text.length, offset) + 1}）。`,
      extra?.proof ?? undecided('unresolved-binding'),
      at(unbound, operation),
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
  const deduplicationNames = new WeakMap<Node, string>();
  let paddedOutput = false;
  function pad(value: Node) {
    paddedOutput = true;
    return expression(paddingMarker, [value]);
  }
  function padDeduplicationInput(entry: Node) {
    if (paddingInputs.has(entry)) return;
    const expr = entry.expr as Node;
    if (!entry.as) {
      const name = deduplicationProjectionName(expr);
      if (legacy) deduplicationNames.set(entry, name);
      entry.as = expr.type === 'column_ref' ? name : name.replaceAll('"', '""');
      if (expr.xteaLayoutColumn) entry.xteaProjectionLabel = true;
    }
    // RTRIM is equality on blank-padded text without altering the selected value.
    entry.expr = pad(expr);
    paddingInputs.add(entry);
  }
  const diagnostic = (
    clause: OperatorLayoutDiagnostic['clause'],
    reason: OperatorLayoutDiagnostic['reason'],
    offset: number,
  ) => {
    if (layout)
      layout.findings.push({
        clause,
        reason,
        span: layoutSpan({ source: source.statementSource, offset }, layout.input),
      });
  };
  const projectionSites = new WeakMap<Node, VisibleColumn>();
  const groupFrom = new WeakMap<Node, Node[][]>();
  const visibleRef = (slot: VisibleColumn, sourceOffset: number): Node => ({
    type: 'column_ref',
    table: slot.occurrence.qualifier,
    column: slot.publicName ?? slot.name,
    sourceOffset,
    xteaLayoutColumn: true,
  });
  const relationScales = new WeakMap<Relation, Map<string, number>>();
  const queryKinds = new WeakMap<Node, ValueType[]>();
  const materializeCompoundSlots = new WeakMap<Node, () => Node[]>();
  function scaleOf(node: Node, scope: Scope): number | undefined {
    if (node.type !== 'column_ref') return undefined;
    const name = key(node.column);
    if (scope.layout) {
      const matches = layoutColumns(scope, name, node.table);
      return matches.length === 1 ? matches[0]!.scale : undefined;
    }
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
  const inspection = layout?.inspection;
  const byteOrigins = layout && new WeakSet<Node>();
  const boundSchemas = new WeakMap<Relation, BoundSlot[]>();
  const boundValues = new WeakMap<Node, BoundExpression>();
  const orderTargets = new WeakMap<Node, { bound: BoundOrder; ordinal?: number }>();
  const foldedOperands = new WeakMap<Node, Node>();
  const statement = layout?.statement;
  const verifiedBlocks = new Set<number>();
  function moveFromGroups(from: Node, to: Node) {
    const groups = groupFrom.get(from);
    if (groups) {
      groupFrom.set(to, groups);
      groupFrom.delete(from);
    }
  }
  let privateNameIndex = 0;
  function groupName() {
    let name: string;
    do name = `xtea_group_${privateNameIndex++}`;
    while (inputText.includes(key(name)));
    return name;
  }
  // For a global group the verifier has ruled out bare local columns in
  // SELECT/HAVING/ORDER. Move the aggregate leaves only: outer correlations
  // stay in scope and scalar expressions/windows run after the HAVING filter.
  function emitHiddenGroup(query: Node, slots: readonly ProjectedColumn[]) {
    const alias = groupName();
    const aggregates = new Map<Node, string>();
    const columns: Node[] = [];
    const rewrite = (value: unknown): unknown => {
      if (!value || typeof value !== 'object') return value;
      if (Array.isArray(value)) return value.map(rewrite);
      const node = value as Node;
      if (node.ast) return node; // A subquery owns its own aggregate stage.
      const original = foldedOperands.get(node) ?? node;
      if (boundValues.get(original)?.kind === 'aggregate') {
        let name = aggregates.get(original);
        if (!name) {
          name = groupName();
          aggregates.set(original, name);
          columns.push({ expr: original, as: name });
        }
        return { type: 'column_ref', table: alias, column: name };
      }
      return Object.fromEntries(Object.entries(node).map(([key, child]) => [key, rewrite(child)]));
    };
    query.columns = (query.columns as Node[]).map((entry, index) => ({
      ...entry,
      expr: rewrite(entry.expr),
      ...(!entry.as && slots[index]?.publicName !== undefined
        ? { as: slots[index]!.publicName, xteaProjectionLabel: true }
        : {}),
    }));
    const having = rewrite(query.having);
    query.orderby = rewrite(query.orderby);
    if (!columns.length)
      columns.push({
        expr: { type: 'aggr_func', name: 'COUNT', args: { expr: { type: 'star', value: '*' } } },
        as: groupName(),
      });
    const inner = { type: 'select', columns, from: query.from, where: query.where };
    moveFromGroups(query, inner);
    query.from = [{ expr: { ast: inner, parentheses: true }, as: alias }];
    query.having = null;
    query.where = having;
    layout!.shapes++;
  }
  const span = (offset: number, end: number): BoundSpan => ({
    ...layoutSpan({ source: source.statementSource, offset }, layout!.input),
    end: layoutSpan({ source: source.statementSource, offset: end }, layout!.input).offset,
  });
  const adjustBoundName = (slot: VisibleColumn): VisibleColumn => {
    const published = boundSchemas.get(slot.occurrence.relation)?.[slot.slot];
    return published
      ? { ...slot, name: published.lookupKey, publicName: published.publicName }
      : slot;
  };
  const boundColumn = (slot: VisibleColumn): BoundColumn => ({
    block: slot.occurrence.block,
    occurrence: slot.occurrence.id,
    slot: slot.slot,
    name: slot.publicName ?? slot.name ?? '',
    kind: slot.kind,
    scale: slot.scale,
    derbyName: slot.derbyName,
  });
  function captureExpression(
    node: Node,
    scope: Scope,
    start: number,
    local = false,
    share = true,
    order = false,
  ): BoundExpression {
    locate?.(node, start);
    const position = (value: Node) => {
      const located = readLocations.get(value);
      const fallback = value.sourceOffset ?? start;
      return located ? span(located.start, located.end) : span(fallback, fallback);
    };
    return bindSourceExpression(node, {
      span: position,
      text: (value) => {
        const { offset, end } = position(value);
        const delta = layout!.input.statementOffset ?? 0;
        return text.slice(delta + offset, delta + end).trim();
      },
      id: (query) => inspection!.id(query),
      rowNumberMarker: key(window.marker),
      nullOrder: (name) => nullOrder.markers.find(({ marker }) => key(marker) === name)?.placement,
      frame: (name) => frames.find(({ marker }) => key(marker) === name)?.text,
      remember: (value, expression) => {
        boundValues.set(value, expression);
      },
      column: (value, name, qualifier) => {
        // GROUP BY only binds local inputs. Still record an authored outer
        // physical read before deciding that the correlation is illegal.
        if (local) readPhysicalColumn(scope, name, qualifier);
        const wanted = key(name);
        const located = order ? readLocations.get(value) : undefined;
        const orderName =
          located && derbyOrderName(name, located.start, located.end, !!value.collate);
        let matches: VisibleColumn[] = [];
        let problem: 'missing' | 'ambiguous' | 'uncertain' = 'missing';
        for (
          let current: Scope | undefined = scope;
          current;
          current = local ? undefined : current.parent
        ) {
          if (!current.layout) continue;
          const exposed = qualifier
            ? current.occurrences!.filter((occurrence) => occurrence.qualifier === key(qualifier))
            : [];
          const candidates = qualifier
            ? exposed.flatMap((occurrence) =>
                positionsOf(occurrence.relation).map((slot) => ({ ...slot, occurrence })),
              )
            : current.layout.output;
          const slots = candidates.map(adjustBoundName);
          matches = slots.filter(
            (slot) =>
              slot.name === wanted &&
              (!orderName || (slot.derbyName ?? slot.publicName) === orderName),
          );
          if (exposed.length > 1 || matches.length > 1) {
            problem = 'ambiguous';
            break;
          }
          if (matches.length || exposed.length) {
            if (!matches.length && slots.some((slot) => slot.name === undefined))
              problem = 'uncertain';
            break;
          }
          if (slots.some((slot) => slot.name === undefined)) {
            problem = 'uncertain';
            break;
          }
        }
        if (share) scope.capturedColumns?.set(value, problem === 'ambiguous' ? [] : matches);
        return matches.length === 1 && problem !== 'ambiguous'
          ? {
              kind: 'column',
              span: position(value),
              binding: boundColumn(matches[0]!),
              valueKind: matches[0]!.kind,
            }
          : { kind: 'lookup', span: position(value), name, problem };
      },
    });
  }
  function qualifyBoundSources(node: unknown, scope: Scope, outerOnly = false) {
    if (!node || typeof node !== 'object') return;
    const item = node as Node;
    if (item.ast) return;
    const bound = boundValues.get(item);
    if (bound?.kind === 'column' && !item.table) {
      for (let current: Scope | undefined = scope; current; current = current.parent) {
        const from = current.occurrences?.find(({ id }) => id === bound.binding.occurrence);
        if (!from) continue;
        if (outerOnly && current === scope) return;
        // Qualifying the execution reference does not narrow the authored
        // read set (an undeclared installed column may share this spelling).
        readPhysicalColumn(scope, bound.binding.name);
        Object.assign(item, {
          type: 'column_ref',
          table: from.qualifier,
          column: bound.binding.name,
          xteaLayoutColumn: true,
        });
        if (item.value !== undefined) delete item.value;
        layout!.shapes++;
        break;
      }
      return;
    }
    for (const child of Object.values(item)) qualifyBoundSources(child, scope, outerOnly);
  }
  function derbyOrderName(name: string, start: number, end: number, collate = false) {
    const words = operatorSqlTokens(text.slice(start, end)).filter(
      ({ text }) => !['(', ')'].includes(text),
    );
    const spelling = words.at(collate ? -3 : -1)?.text;
    return derbyIdentifier(name, spelling ?? name);
  }
  function captureOrder(
    block: BoundBlock,
    query: Node,
    scope: Scope,
    set: boolean,
    activated: boolean,
  ) {
    for (const order of query.orderby ?? []) {
      const expr = order.expr as Node;
      if (nullOrder.markers.some(({ marker }) => functionName(expr) === key(marker))) continue;
      const start = source.orderOffsets.get(expr) ?? at(expr, 'ORDER BY').offset;
      const expression = captureExpression(expr, scope, start, false, activated && !set, true);
      const width = expression.span.end - expression.span.offset;
      const ordinal = authoredOrderOrdinal(expr, text.slice(start, start + width));
      const name =
        expr.type === 'column_ref'
          ? expr.column
          : expr.type === 'double_quote_string'
            ? expr.value
            : undefined;
      const target = bindDerbyOrder(block, expression, {
        ordinal,
        name:
          name === undefined || expr.collate
            ? undefined
            : derbyOrderName(name, start, start + width),
        qualified: !!expr.table,
        set,
      });
      block.order.push(target);
      // A set ORDER cannot bind hidden/qualified FROM operands. Release a
      // diagnostic only with the earlier installed-scope authorization proof.
      if (activated && set && target.target.kind === 'invalid' && ordinal === undefined)
        layout!.incompleteReadSet = true;
      orderTargets.set(expr, { bound: target, ordinal });
    }
  }
  let nextBlock = 0;
  let nextOccurrence = 0;
  function visitQuery(
    query: Node,
    outer?: Scope,
    projection?: (result: Relation) => void,
    compoundChild = false,
    declaredNames?: string[],
    inheritedUnion?: boolean,
    consumer?: SubqueryConsumer,
  ): Relation {
    if (query.type !== 'select') return fail('SELECT読取のみ対応します。');
    const block = inspection?.id(query) ?? nextBlock++;
    const bound: BoundBlock | undefined = inspection && {
      id: block,
      parent: outer?.block,
      from: [],
      children: [],
      joins: [],
      visible: [],
      hidden: [],
      order: [],
      distinct: !!query.distinct,
    };
    if (bound) inspection!.blocks.set(block, bound);
    const blockStart = source.selectOffsets.get(query) ?? 0;
    const activated =
      !!statement && (statement.verifyAll || !!statement.extremaBlocks?.has(blockStart));
    if (activated) verifiedBlocks.add(block);
    const authoredBlock = source.layoutBlocks.get(blockStart);
    let deduplicatingUnion = inheritedUnion ?? false;
    if (inheritedUnion === undefined)
      for (let arm = query; !deduplicatingUnion && arm._next; arm = arm._next)
        deduplicatingUnion = key(arm.set_op) === 'UNION';
    const ctes = new Map<string, Relation>();
    const inherited: Scope = {
      bindings: new Map(),
      ctes,
      block,
      parent: outer,
      aliases: new Map(),
      legacyScopes: legacy
        ? [
            ...(outer?.legacyScopes ?? []),
            {
              names: new Map(),
              ctes: new Set((query.with ?? []).map((item: Node) => key(item.name?.value))),
            },
          ]
        : undefined,
    };
    for (const item of query.with ?? []) {
      const name = key(item.name?.value);
      const declared: Relation = new Map();
      ctes.set(name, declared);
      const body = item.stmt?.ast as Node;
      if (!body) return fail('CTEの問合せが不正です。');
      if (bound) bound.children.push(inspection!.id(body));
      const projected = visitQuery(
        body,
        inherited,
        (columns) => {
          const aliases = item.columns as Node[] | null;
          const positions = positionsOf(columns);
          const scales = new Map<string, number>();
          declared.clear();
          declared.positions = aliases?.length
            ? aliases.map((alias, index) => ({
                kind: 'unknown',
                ...positions[index],
                slot: index,
                name: key(alias.column),
                publicName: alias.column,
                derbyName: source.derbyAliases.get(alias) ?? key(alias.column),
              }))
            : positions;
          for (const { name, kind, scale } of declared.positions) {
            if (name === undefined || declared.has(name)) continue;
            declared.set(name, kind);
            if (scale !== undefined) scales.set(name, scale);
          }
          if (layout) declared.laidOut = columns.laidOut;
          const visible = boundSchemas.get(columns);
          if (visible)
            boundSchemas.set(
              declared,
              aliases?.length
                ? visible.map((slot, index) => {
                    const id = aliases[index]?.column;
                    return id
                      ? {
                          ...slot,
                          publicName: id,
                          lookupKey: key(id),
                          candidateNames: [declared.positions![index]!.derbyName!],
                        }
                      : slot;
                  })
                : visible,
            );
          relationScales.set(declared, scales);
        },
        false,
        (item.columns as Node[] | null)?.map((column) => key(column.column)),
      );
      if (item.columns?.length && item.columns.length !== positionsOf(projected).length)
        diagnostic(
          'CTE',
          'LANG_INVALID_COL_REF_COUNT',
          source.selectOffsets.get(body) ?? blockStart,
        );
      if (!declared.size) for (const [field, kind] of projected) declared.set(field, kind);
    }
    const occurrences: FromOccurrence[] = [];
    const scope: Scope = {
      bindings: new Map(),
      block,
      occurrences,
      parent: inherited,
      aliases: new Map(),
      using: new Map(),
      layout: layout && { output: [], stars: new Map() },
      read: layout?.host.read,
      capturedColumns: inspection && new WeakMap(),
      byteOrigins,
    };
    let activeOutput: VisibleColumn[] = [];
    let activeOccurrences: FromOccurrence[] = [];
    const finished: VisibleColumn[] = [];
    const fromGroups: Node[][] = [];
    let layoutChanged = false;
    let onIndex = 0;
    if (legacy) {
      const names = new Map<string, string | null>();
      for (const from of query.from ?? []) {
        if (from.as) names.set(key(from.as), null);
        else if (from.table) {
          const name = key(from.table);
          names.set(
            name,
            ctes.has(name) || findCte(outer, name)
              ? null
              : fromSpelling(legacy.host.legacyRoute(String(from.table)), false).qualifier,
          );
        }
      }
      scope.legacyScopes = [...(outer?.legacyScopes ?? []), { names, ctes: new Set(ctes.keys()) }];
      inherited.legacyScopes = scope.legacyScopes;
    }
    for (const from of query.from ?? []) {
      if (from.db) return fail('外部DBは接続されていません。');
      let fields: Relation;
      let route: OperatorFromRoute | undefined;
      if (from.expr?.ast) {
        if (bound) bound.children.push(inspection!.id(from.expr.ast));
        fields = visitQuery(from.expr.ast, scope);
      } else {
        const name = key(from.table);
        const binding = ctes.get(name) ?? findCte(outer, name);
        const table = binding ? undefined : tables.get(name);
        if (layout && !binding) {
          route = layout.host.route(String(from.table));
          layout.host.read(route, []);
        }
        fields =
          binding ??
          (table
            ? new Map(
                table.fields
                  .filter((field) => !field.virtual)
                  .map((field) => [key(field.id), declaredValueType(field.type)]),
              )
            : new Map());
        if (table && !binding) {
          const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
          if (counter !== '*NONE' && !fields.has(key(counter))) fields.set(key(counter), 'other');
          fields.derbyTypes = new Map(
            table.fields
              .filter((field) => !field.virtual)
              .map((field) => [key(field.id), sqlTypeFamily(field.type)]),
          );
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
      const alias = key(from.as ?? from.table);
      if (layout && route?.columns) {
        fields.positions = route.columns
          .flatMap((column) => {
            const name = key(column);
            const kind = fields.get(name);
            return kind === undefined
              ? []
              : [
                  {
                    slot: 0,
                    name,
                    publicName: column,
                    derbyName: /^[\p{L}_][\p{L}\p{N}_]*$/u.test(column) ? name : column,
                    kind,
                    scale: relationScales.get(fields)?.get(name),
                    derbyType: fields.derbyTypes?.get(name),
                  },
                ];
          })
          .map((column, slot) => ({ ...column, slot }));
      }
      const occurrence: FromOccurrence = {
        id: nextOccurrence++,
        block,
        qualifier: alias,
        relation: fields,
        route,
        render: route && fromSpelling(route, !!from.as),
      };
      occurrences.push(occurrence);
      if (from.table || from.as) scope.bindings.set(alias, fields);
      if (layout && scope.layout) {
        const site = source.joins.get(from);
        if (!from.join) {
          finished.push(...activeOutput);
          activeOutput = [];
          activeOccurrences = [];
          fromGroups.push([]);
        }
        fromGroups.at(-1)!.push(from);
        activeOccurrences.push(occurrence);
        const right = positionsOf(fields).map((column) => ({ ...column, occurrence }));
        scope.layout.stars.set(occurrence, right);
        const using = from.using as Node[] | undefined;
        const natural = !!site?.natural;
        const authoredOn = from.on && authoredBlock?.on[onIndex++];
        // NATURAL also reads common physical columns omitted from the model.
        // Read authorization must see those, not just the narrowed typed keys.
        if (natural && route?.columns) {
          for (const other of activeOccurrences.slice(0, -1)) {
            const common =
              other.route?.columns?.filter((column) =>
                route.columns!.some((right) => key(right) === key(column)),
              ) ?? [];
            if (common.length) {
              layout.host.read(other.route!, common);
              layout.host.read(
                route,
                route.columns.filter((column) => common.some((left) => key(left) === key(column))),
              );
            }
          }
        }
        // A USING key can be physically present but absent from the typed
        // schema. Retain both authored reads even if the join cannot bind.
        if (using?.length) {
          const requested = new Set(using.map((column) => key(column.value)));
          for (const member of activeOccurrences)
            if (member.route?.columns)
              layout.host.read(
                member.route,
                member.route.columns.filter((column) => requested.has(key(column))),
              );
        }
        const names = natural
          ? activeOutput.flatMap(({ name }) =>
              name && right.some((column) => column.name === name) ? [name] : [],
            )
          : (using ?? []).map((column) => key(column.value));
        if (site?.right) from.join = 'RIGHT JOIN';
        if (natural && (from.on || using?.length))
          diagnostic('JOIN', 'LANG_INVALID_JOIN_COLUMN', site!.offset);
        if (names.length || natural) {
          layoutChanged = true;
          layout.shapes++;
          const joined = derbyJoinSlots(activeOutput, right, names, !!site?.right);
          if (!joined) {
            diagnostic('JOIN', 'LANG_INVALID_JOIN_COLUMN', site?.offset ?? blockStart);
            activeOutput.push(...right);
          } else {
            for (const [index, pair] of joined.pairs.entries()) {
              const pos =
                (using?.[index] && usingOffsets.get(using[index]!)) ?? site?.offset ?? blockStart;
              const leftOperand = visibleRef(pair.left, pos);
              const rightOperand = visibleRef(pair.right, pos);
              if (bound) {
                const at = span(
                  pos,
                  pos + (using?.[index]?.value?.length ?? site?.natural?.length ?? 0),
                );
                bound.joins.push({
                  kind: 'scalar',
                  operator: 'binary:=',
                  span: at,
                  operands: [pair.left, pair.right].map((column) => ({
                    kind: 'column',
                    span: at,
                    binding: boundColumn(column),
                    valueKind: column.kind,
                  })),
                });
              }
              check(
                fieldType(scope, leftOperand.column, leftOperand.table, leftOperand),
                'JOIN USING',
                leftOperand,
              );
              check(
                fieldType(scope, rightOperand.column, rightOperand.table, rightOperand),
                'JOIN USING',
                rightOperand,
              );
              const exact = pair.left.kind === 'decimal' || pair.right.kind === 'decimal';
              const text = pair.left.kind === 'character' && pair.right.kind === 'character';
              const bytes = pair.left.kind === 'binary' && pair.right.kind === 'binary';
              const condition = {
                type: 'binary_expr',
                operator: '=',
                left: leftOperand,
                right: rightOperand,
              };
              if (exact || text || bytes) {
                condition.left = exact
                  ? decimalComparison(leftOperand, rightOperand)
                  : text
                    ? characterComparison(leftOperand, rightOperand)
                    : binaryComparison(leftOperand, rightOperand);
                condition.right = integer(0);
              }
              from.on = from.on
                ? { type: 'binary_expr', operator: 'AND', left: from.on, right: condition }
                : condition;
            }
            activeOutput = joined.output.map((column, index) =>
              index < names.length ? { ...column, merged: true } : column,
            );
            for (const member of activeOccurrences)
              scope.layout.stars.set(member, joined.remainder(scope.layout.stars.get(member)!));
          }
          from.using = null;
          from.on ??= { type: 'binary_expr', operator: '=', left: integer(1), right: integer(1) };
        } else activeOutput.push(...right);
        scope.layout.output = [...finished, ...activeOutput];
        if (fields.laidOut) layoutChanged = true;
        if (bound && authoredOn !== undefined && from.on)
          bound.joins.push(captureExpression(from.on, scope, authoredOn));
        if (
          from.on &&
          !using?.length &&
          !natural &&
          visitExpr(from.on, scope, visitQuery) === 'decimal'
        )
          from.on = decimalTruthy(from.on);
        continue;
      }
      {
        const source = from;
        if (source.on && visitExpr(source.on, scope, visitQuery) === 'decimal')
          source.on = decimalTruthy(source.on);
        if (source.using?.length) {
          const columns = source.using as Node[];
          const names = columns.map((column) => key(column.value));
          const leftOf = (name: string) => previous.filter(([, relation]) => relation.has(name));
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
              const sourceOffset = usingOffsets.get(columns[index]!);
              if (left.length !== 1 || !fields.has(name))
                return typeRefusal(
                  '型付き JOIN USING の列を一意に解決できません: ' + name,
                  undecided('using-column-binding'),
                  { ...at(columns[index]!, 'JOIN USING'), offset: sourceOffset ?? 0 },
                );
              const lhs = scope.using?.get(name)?.left ?? left[0]![0];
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
              scope.using?.set(name, {
                left: lhs,
                right: alias,
                join: key(source.join),
                type: kind,
              });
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
    }
    if (bound)
      bound.from = occurrences.map((from) => ({
        occurrence: from.id,
        qualifier: from.qualifier,
        root: from.render?.root,
        qualifierReplacement: from.render?.qualifier,
        columns: positionsOf(from.relation).map((slot) =>
          boundColumn(adjustBoundName({ ...slot, occurrence: from })),
        ),
      }));
    if (layout && scope.layout) {
      if (
        fromGroups.length > 1 &&
        fromGroups.some((group) => group.some((from) => from.join === 'RIGHT JOIN'))
      )
        groupFrom.set(query, fromGroups);
      const entries = query.columns as Node[];
      const stars = new Map<Node, VisibleColumn[]>();
      for (const entry of entries) {
        if (entry.expr?.column !== '*') continue;
        const qualifier = entry.expr.table;
        let matching: { scope: Scope; occurrences: FromOccurrence[] } | undefined;
        for (
          let current: Scope | undefined = scope;
          current;
          current = qualifier && consumer === 'exists' ? current.parent : undefined
        ) {
          const matches = (current.occurrences ?? []).filter(
            (occurrence) => !qualifier || occurrence.qualifier === key(qualifier),
          );
          if (matches.length) {
            matching = { scope: current, occurrences: matches };
            break;
          }
        }
        if (qualifier && (!matching || matching.occurrences.length !== 1))
          diagnostic(
            'SELECT',
            'LANG_EXPOSED_NAME_NOT_FOUND',
            source.slotSites.get(entry)?.offset ?? blockStart,
          );
        for (const occurrence of matching?.occurrences ?? [])
          if (occurrence.route) layout.host.read(occurrence.route, occurrence.route.columns ?? []);
        stars.set(
          entry,
          qualifier && matching
            ? matching.scope.layout!.stars.get(matching.occurrences[0]!)!
            : scope.layout.output,
        );
      }
      const directExistsStar =
        consumer === 'exists' && !query._next && entries[0] && stars.has(entries[0]);
      const changedShape = layoutChanged || !!directExistsStar;
      const deduplicationStar = (slots: readonly VisibleColumn[]) =>
        slots.some(
          ({ kind }) =>
            (query.distinct && kind === 'decimal') ||
            (kind === 'character' && (query.distinct || deduplicatingUnion)),
        );
      const expandStar = (entry: Node, star: VisibleColumn[]) => {
        const sourceOffset = source.slotSites.get(entry)?.offset ?? blockStart;
        return star.map((slot) => {
          if (
            slot.name === undefined ||
            positionsOf(slot.occurrence.relation).filter((column) => column.name === slot.name)
              .length !== 1
          )
            return typeRefusal(
              'JOIN: * の取得列を一意に解決できません。',
              undecided('layout-star-position'),
              at(entry.expr, 'SELECT'),
            );
          const result: Node = {
            expr: visibleRef(slot, sourceOffset),
            as: slot.merged ? (slot.publicName ?? slot.name) : null,
            xteaProjectionLabel: slot.merged,
          };
          projectionSites.set(result, slot);
          return result;
        });
      };
      if (changedShape || [...stars.values()].some(deduplicationStar)) {
        query.columns = entries.flatMap((entry, index) => {
          const star = stars.get(entry);
          if (!star || (!changedShape && !deduplicationStar(star))) return [entry];
          if (changedShape) layout.shapes++;
          if (directExistsStar && index === 0)
            return [
              {
                expr: {
                  type: 'bool',
                  value: true,
                  sourceOffset: source.slotSites.get(entry)?.offset ?? blockStart,
                },
                as: null,
              },
            ];
          return expandStar(entry, star);
        });
        if (!query.columns.length)
          diagnostic(
            'SELECT',
            'LANG_EMPTY_COLUMN_LIST',
            source.slotSites.get(stars.keys().next().value!)?.offset ?? blockStart,
          );
        layoutChanged = changedShape;
      }
      // A set can leave an unaffected star intact unless it must emit a
      // conversion for an individual slot. Keep the same bound expansion for
      // that case; do not reconstruct it from projection item indexes.
      if ((compoundChild || query._next) && stars.size)
        materializeCompoundSlots.set(query, () =>
          (query.columns as Node[]).flatMap((entry) => {
            const star = stars.get(entry);
            if (!star) return [entry];
            layout.shapes++;
            return expandStar(entry, star);
          }),
        );
    }
    const decimalUsing = [...scope.using!.values()].some((binding) =>
      ['decimal', 'character', 'binary'].includes(binding.type),
    );
    if (
      !layout &&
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
          sources.some(([, fields]) => !fields?.size || positionsOf(fields).length !== fields.size)
        )
          return typeRefusal(
            '型付きの重複比較に必要な*取得列を解決できません。',
            undecided('deduplication-wildcard-binding'),
            at(entry.expr, 'SELECT DISTINCT'),
          );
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
    if (layout) output.laidOut = layoutChanged;
    let wildcard = false;
    const publishBound = (
      expression: BoundExpression,
      publicName: string | undefined,
      provenance: BoundSlot['provenance'],
      alias?: string,
      kind?: ValueType,
      scale?: number,
    ) => {
      if (!bound) return;
      const exposed = expression.kind === 'column' ? expression.binding.derbyName : undefined;
      bound.visible.push({
        block,
        slot: bound.visible.length,
        publicName,
        lookupKey: publicName === undefined ? undefined : key(publicName),
        candidateNames: [...new Set([alias, exposed].filter((name) => name !== undefined))],
        expression,
        provenance,
        valueKind: kind ?? expression.valueKind,
        scale,
      });
    };
    for (const [columnIndex, entry] of (query.columns ?? []).entries()) {
      let expr = entry.expr as Node;
      const authoredSite = source.slotSites.get(entry);
      const projectedFrom = projectionSites.get(entry);
      const explicit = source.derbyAliases.get(entry);
      const start = authoredSite?.offset ?? expr.sourceOffset ?? blockStart;
      // Type-proven D16 must report the use, not a same-spelled CTE name.
      if (!bound) locate?.(expr, start);
      const original = bound && captureExpression(expr, scope, start);
      if (bound && original && expr.type === 'column_ref' && expr.column === '*') {
        const slots = expr.table
          ? [...scope.layout!.stars]
              .filter(([occurrence]) => occurrence.qualifier === key(expr.table))
              .flatMap(([, slots]) => slots)
          : scope.layout!.output;
        for (const raw of slots) {
          const slot = adjustBoundName(raw);
          const binding = boundColumn(slot);
          publishBound(
            { kind: 'column', span: original.span, valueKind: slot.kind, binding },
            slot.publicName ?? slot.name,
            'wildcard',
            undefined,
            slot.kind,
            slot.scale,
          );
        }
      }
      if (
        !entry.as &&
        expr.type === 'column_ref' &&
        !expr.table &&
        scope.using?.has(key(expr.column))
      )
        entry.as = expr.column;
      const before = layout?.shapes;
      let kind = visitExpr(expr, scope, visitQuery);
      const site = source.slotSites.get(entry);
      const authored = projections.get(entry);
      if (legacy && site && expr?.column !== '*')
        legacy.sites.set(site.id, { entry, scopes: scope.legacyScopes! });
      const layoutInsideExpression = layout && site && before !== layout.shapes;
      const legacyName = site && layout?.names.get(site.id);
      if (layoutInsideExpression && !entry.as && legacyName === undefined)
        layout.missingName = true;
      if (layoutInsideExpression && !entry.as && legacyName !== undefined) {
        entry.as = legacyName;
        entry.xteaProjectionLabel = true;
      }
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
      )
        return fail('CTE/副問合せのDECIMAL計算列にはAS別名を指定してください。');
      projectedKinds.push(kind);
      const scale = scaleOf(expr, scope);
      if (query.distinct && kind === 'decimal') {
        if (!entry.as && !authored && expr.type === 'column_ref') {
          entry.as = expr.column;
          if (expr.xteaLayoutColumn) entry.xteaProjectionLabel = true;
        }
        entry.expr = expression('xtea_decimal_canonical', [expr, integer(scale ?? -1)]);
      }
      retainProjectionLabel(entry);
      if (expr.type === 'column_ref' && expr.column === '*') {
        wildcard = true;
        const sources = expr.table
          ? ([[key(expr.table), scope.bindings.get(key(expr.table))]] as const)
          : [...scope.bindings];
        for (const [alias, fields] of sources) {
          if (!fields) continue;
          const columns = positionsOf(fields);
          const names = new Set<string>(),
            ambiguous = new Set<string>();
          if (activated || query.groupby)
            for (const { name } of columns) {
              if (!name) continue;
              if (names.has(name)) ambiguous.add(name);
              names.add(name);
            }
          for (const column of columns) {
            if (!expr.table && column.name && scope.using?.get(column.name)?.right === alias)
              continue;
            positions.push({ ...column, slot: positions.length });
            positionExpressions.push(
              column.name && names.has(column.name) && !ambiguous.has(column.name)
                ? {
                    type: 'column_ref',
                    table: alias,
                    column: column.publicName ?? column.name,
                    xteaLayoutColumn: !!activated,
                  }
                : undefined,
            );
            if (column.name && !output.has(column.name)) output.set(column.name, column.kind);
          }
        }
      } else {
        const bare = bareProjection(entry, authored);
        const name =
          projectionSites.get(entry)?.publicName ??
          entry.as ??
          legacyName ??
          (bare
            ? sqlTokens(bare)
                .filter((token) => !/^\s+$/.test(token))
                .join(' ')
            : undefined) ??
          (expr.type === 'column_ref'
            ? expr.column
            : ['single_quote_string', 'string'].includes(expr.type)
              ? serializeProjection(expr)
              : null) ??
          // No alias is added to the defining projection. An outer layout
          // expansion can use an otherwise unnamed slot's emitted Web key.
          (layout && site ? layout.names.get(site.id) : undefined);
        positions.push({
          slot: positions.length,
          name: name ? key(name) : undefined,
          publicName: name ?? undefined,
          derbyName:
            explicit ?? (original?.kind === 'column' ? original.binding.derbyName : undefined),
          kind,
          byteProvenance: byteOrigins?.has(expr) ? true : undefined,
          scale,
          unresolved: kind === 'unknown' ? (unresolvedIn(expr) ?? expr) : undefined,
          derbyType: derbyTypeOf(expr),
        });
        positionExpressions.push(expr);
        if (bound && original) {
          publishBound(
            original,
            name ?? undefined,
            projectedFrom ? 'wildcard' : 'projection',
            explicit,
            kind,
            scale,
          );
        }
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
      for (const [index, { kind, derbyType }] of positions.entries())
        check(kind, 'SELECT DISTINCT', positionExpressions[index] ?? query, { derbyType });
    relationScales.set(output, outputScales);
    const selectKinds = layout ? positions.map(({ kind }) => kind) : projectedKinds;
    queryKinds.set(query, selectKinds);
    if (bound) {
      boundSchemas.set(output, bound.visible);
      if (query.where)
        bound.where = captureExpression(query.where, scope, authoredBlock?.where ?? blockStart);
      if (query.groupby)
        bound.groups = (query.groupby.columns ?? query.groupby).map((expr: Node, index: number) =>
          captureExpression(
            expr,
            scope,
            authoredBlock?.group[index] ?? blockStart,
            true,
            !!activated,
          ),
        );
      if (query.having)
        bound.having = captureExpression(query.having, scope, authoredBlock?.having ?? blockStart);
      if (!query._next && !compoundChild) captureOrder(bound, query, scope, false, activated);
    }
    projection?.(output);
    const numericConstantNotOrdinal = (expr: Node) => {
      const operand =
        expr.type === 'unary_expr' && ['+', '-'].includes(expr.operator) ? expr.expr : expr;
      return ['number', 'bigint'].includes(operand.type) && Number.isInteger(Number(operand.value))
        ? { type: 'binary_expr', operator: '+', left: integer(0), right: { ...expr } }
        : undefined;
    };
    if (query.where && activated) qualifyBoundSources(query.where, scope, true);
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
        // Never let SQLite interpret a signed/unsigned constant as a slot
        // of the SELECT list. The legacy oracle still uses positional typing.
        if (activated) {
          qualifyBoundSources(group, scope);
          const constant = numericConstantNotOrdinal(group);
          if (constant) {
            Object.assign(group, constant);
            layout!.shapes++;
            continue;
          }
        }
        const position =
          !activated && group.type === 'number' && Number.isInteger(Number(group.value))
            ? Number(group.value) - 1
            : -1;
        const kind =
          position >= 0
            ? positions[position]?.kind
            : visitExpr(group, activated ? { ...scope, parent: undefined } : scope, visitQuery);
        check(kind, 'GROUP BY', group, {
          proof: position >= 0 ? undecided('group-column-position') : undefined,
        });
        const ordinal = activated ? null : ordinalDecimal(group);
        if (ordinal) Object.assign(group, decimalKey(structuredClone(ordinal)));
        else if (kind === 'decimal') Object.assign(group, decimalKey(structuredClone(group)));
        else if (kind === 'character') {
          const source = position >= 0 ? positionExpressions[position] : group;
          if (!source)
            return typeRefusal(
              '文字列GROUP BYの位置指定に必要な列を解決できません。',
              undecided('group-projection-binding'),
              at(group, 'GROUP BY'),
            );
          Object.assign(group, expression('xtea_fixed_char_key', [structuredClone(source)]));
        }
      }
    if (query.having && activated) qualifyBoundSources(query.having, scope);
    if (query.having && visitExpr(query.having, scope, visitQuery) === 'decimal')
      query.having = decimalTruthy(query.having);
    if (query.orderby && !compoundChild && !query._next)
      for (let i = query.orderby.length - 1; i >= 0; i--) {
        const order = query.orderby[i]!;
        if (nullOrder.markers.some(({ marker }) => functionName(order.expr) === key(marker)))
          continue;
        const expr = order.expr as Node;
        // Only a standalone ORDER name can denote a result alias in Derby.
        // Bind the leaves of compound expressions to FROM before collecting
        // physical reads, even when a different term has an invalid ordinal.
        scope.preferAlias =
          !layout ||
          expr.type === 'double_quote_string' ||
          (expr.type === 'column_ref' && !expr.table && !expr.collate);
        const binding = activated ? orderTargets.get(expr) : undefined;
        const ordinalExpr = binding
          ? binding.ordinal
          : layout
            ? authoredOrderOrdinal(expr, '')
            : undefined;
        const position = layout
          ? (ordinalExpr ?? 0) - 1
          : expr.type === 'number'
            ? Number(expr.value) - 1
            : -1;
        if (layout && ordinalExpr !== undefined) {
          const column = positions[position];
          const offset = source.orderOffsets.get(expr) ?? at(expr, 'ORDER BY').offset;
          expr.sourceOffset = offset;
          if (!column) {
            diagnostic('ORDER BY', 'LANG_COLUMN_OUT_OF_RANGE', offset);
            continue;
          }
          layout.ordinals.push({
            block,
            position: position + 1,
            name: column.publicName ?? column.name,
            span: layoutSpan(at(expr, 'ORDER BY'), layout.input),
          });
        }
        const target = binding?.bound.target;
        if (target && !(target.kind === 'invalid' && target.diagnostic.kind !== 'derby-invalid')) {
          // The verifier resolves selected names, source-only expressions and
          // ordinals independently of SQLite's alias preference.
          scope.preferAlias = false;
          if (target.kind === 'invalid') {
            if (ordinalExpr === undefined) visitExpr(expr, scope, visitQuery);
            continue;
          }
          if (target.kind === 'visible') {
            const index = target.slot.slot;
            const column = positions[index]!;
            check(column.kind, 'ORDER BY', expr, { derbyType: column.derbyType });
            const projected = positionExpressions[index];
            order.expr =
              column.kind === 'character' && projected
                ? characterOrderKey(projected)
                : column.kind === 'decimal' && projected
                  ? decimalKey(projected)
                  : integer(index + 1);
            if (ordinalExpr === undefined) layout!.shapes++;
          } else {
            qualifyBoundSources(expr, scope);
            const kind = visitExpr(expr, scope, visitQuery);
            check(kind, 'ORDER BY', expr);
            order.expr =
              kind === 'character'
                ? characterOrderKey(expr)
                : kind === 'decimal'
                  ? decimalKey(expr)
                  : (numericConstantNotOrdinal(expr) ?? expr);
            if (order.expr !== expr) layout!.shapes++;
          }
          defaultNullOrder(query.orderby, i);
          continue;
        }
        const kind =
          position >= 0 ? positions[position]?.kind : visitExpr(order.expr, scope, visitQuery);
        const derbyOrdinal = derbyOrderOrdinal(order.expr);
        check(kind, 'ORDER BY', order.expr, {
          derbyType: positions[position]?.derbyType,
          proof:
            position >= 0 && !derbyOrdinal
              ? undecided('order-column-position')
              : derbyOrdinal && position >= positions.length && !wildcard
                ? sourceIllegal('order-column-position')
                : undefined,
        });
        const ordinal = !layout || ordinalExpr !== undefined ? ordinalDecimal(order.expr) : null;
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
        else if (kind === 'decimal') order.expr = decimalKey(order.expr);
        else if (kind === 'character') {
          const value = position >= 0 ? positionExpressions[position] : order.expr;
          if (!value && legacy) {
            defaultNullOrder(query.orderby, i);
            continue; // Legacy refused this ORDER; still preserve its render-only shape.
          }
          if (!value)
            return typeRefusal(
              'ORDER BY: 文字列の取得位置を解決できません。',
              derbyOrdinal
                ? legalUnsupported('order-wildcard-position')
                : undecided('order-wildcard-binding'),
              at(order.expr, 'ORDER BY'),
            );
          if (alias) {
            const entryIndex = positions.findIndex(({ name }) => name === alias);
            order.expr = characterOrderKey(
              structuredClone(positionExpressions[entryIndex] ?? value),
            );
          } else order.expr = characterOrderKey(structuredClone(value));
        }
        defaultNullOrder(query.orderby, i);
      }
    scope.preferAlias = false;
    if (
      activated &&
      bound &&
      !query.groupby &&
      (query.having || bound.hidden.some(({ expression }) => hasBoundAggregate(expression)))
    )
      emitHiddenGroup(query, positions);
    if (query._next) {
      const following = query._next as Node;
      if (bound) bound.children.push(inspection!.id(following));
      const followingPositions = positionsOf(
        visitQuery(following, inherited, undefined, true, undefined, deduplicatingUnion),
      );
      const setOperator = key(query.set_op);
      const setColumns = [...positions, ...followingPositions];
      // Analyze every corresponding output before assigning provenance to an
      // existing refusal. A supported first pair says nothing about the rest.
      // Do not guess Derby's precedence for a chain or width for an opaque *.
      const twoExplicitArms =
        !compoundChild &&
        !following._next &&
        !wildcard &&
        Array.isArray(following.columns) &&
        !following.columns.some((entry: Node) => entry.expr?.column === '*');
      const pairCompatibility =
        twoExplicitArms && positions.length === followingPositions.length
          ? positions.map((column, i) =>
              derbyCompoundPair(column.derbyType, followingPositions[i]!.derbyType),
            )
          : [];
      const allCompatible =
        pairCompatibility.length > 0 && pairCompatibility.every((pair) => pair === true);
      const mismatch = pairCompatibility.includes(false)
        ? sourceIllegal('compound-column-types')
        : undefined;
      // A storable pair can still be nonorderable (e.g. BLOB with BLOB).
      // An earlier byte-policy check must not hide that within the same set.
      const setFailure =
        mismatch ??
        (allCompatible &&
        setColumns.some(
          ({ derbyType }) =>
            derbySetComparisonRefusal(setOperator, derbyType).kind === 'source-illegal',
        )
          ? sourceIllegal('noncomparable-type')
          : undefined);
      if (positions.length !== followingPositions.length)
        diagnostic('SET', 'LANG_UNION_UNMATCHED_COLUMNS', compoundAt(query, following).offset);
      if (setOperator !== 'UNION ALL')
        for (const column of setColumns) {
          const blocked = column.kind === 'binary' || column.kind === 'nonComparable';
          const proof = !blocked
            ? undefined
            : allCompatible
              ? derbySetComparisonRefusal(setOperator, column.derbyType)
              : undecided('compound-column-binding');
          check(column.kind, setOperator, column.unresolved ?? query, {
            derbyType: column.derbyType,
            proof: setFailure ?? proof,
          });
        }
      if (
        !['UNION', 'UNION ALL'].includes(setOperator) &&
        setColumns.some((column) => column.kind === 'character')
      ) {
        const policy =
          positions.length === followingPositions.length &&
          positions.some(({ kind }, i) => {
            const next = followingPositions[i]!.kind;
            return (
              (kind === 'character' && (next === 'character' || next === 'null')) ||
              (kind === 'null' && next === 'character')
            );
          });
        return typeRefusal(
          '文字列の集合演算は重複比較の空白補完を保証できません。UNION ALLまたは固定検索条件を使用してください。',
          setFailure ??
            (policy && allCompatible && derbyDeduplicatingSetOp(setOperator)
              ? positiveD16('character-set-policy')
              : undecided('character-set-binding')),
          compoundAt(query, following),
          policy ? 'd16' : 'terminal',
        );
      }
      if (positions.length === followingPositions.length) {
        const exposed = new Set<string>();
        for (let index = 0; index < positions.length; index++) {
          const first = positions[index]!,
            next = followingPositions[index]!;
          const carriesBytes = layout && (slotCarriesBytes(first) || slotCarriesBytes(next));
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
            return typeRefusal(
              '集合演算の同じ位置に互換性のない文字列型があります。明示的なCASTを指定してください。',
              mismatch ?? undecided('compound-column-types'),
              compoundAt(query, following),
            );
          else if (kind !== 'nonComparable' && next.kind === 'decimal' && !carriesBytes)
            kind = 'decimal';
          positions[index] = {
            ...first,
            kind,
            byteProvenance: carriesBytes ? true : undefined,
            unresolved: first.unresolved ?? next.unresolved,
            derbyType: first.derbyType === next.derbyType ? first.derbyType : undefined,
          };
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
              return typeRefusal(
                '文字列UNIONの取得位置を解決できません。',
                undecided('union-projection-binding'),
                compoundAt(query, following),
              );
            padDeduplicationInput(arm.columns[index]!);
          }
        }
      }
      const nextKinds = queryKinds.get(following) ?? [];
      let first = query.columns as Node[];
      let second = following.columns as Node[];
      const hasStar = (columns: Node[]) => columns.some((entry) => entry.expr?.column === '*');
      const last = (() => {
        let part = following;
        while (part._next) part = part._next;
        return part;
      })();
      if (bound) {
        for (const [index, slot] of bound.visible.entries())
          bound.visible[index] = { ...slot, valueKind: positions[index]?.kind ?? slot.valueKind };
        if (!compoundChild) captureOrder(bound, last, scope, true, activated);
      }
      let keyedOrder = false;
      const needsDecimal = (index: number) =>
        positions[index]?.kind !== 'unknown' &&
        positions[index]?.kind !== 'computedBinary' &&
        !(layout && positions[index]?.byteProvenance) &&
        (selectKinds[index] === 'decimal' || nextKinds[index] === 'decimal') &&
        (!layout || setOperator !== 'UNION ALL' || selectKinds[index] !== nextKinds[index]);
      const sameWidth = layout
        ? positions.length === followingPositions.length
        : first.length === second.length && !wildcard && !hasStar(second);
      if (!sameWidth) {
        if (!layout && [...selectKinds, ...nextKinds].includes('decimal'))
          return fail('DECIMALの集合演算は同じ数の明示的な列を指定してください。');
      } else {
        const width = layout ? positions.length : first.length;
        if (layout && positions.some((_, index) => needsDecimal(index))) {
          if (hasStar(first))
            first = query.columns = materializeCompoundSlots.get(query)?.() ?? first;
          if (hasStar(second))
            second = following.columns = materializeCompoundSlots.get(following)?.() ?? second;
          if (
            first.length !== width ||
            second.length !== width ||
            hasStar(first) ||
            hasStar(second)
          )
            return fail('DECIMALの集合演算の取得位置を解決できません。');
        }
        for (let index = 0; index < width; index++) {
          if (!needsDecimal(index)) continue;
          if (!first[index]!.as && first[index]!.expr?.type === 'column_ref') {
            first[index]!.as = first[index]!.expr.column;
            if (first[index]!.expr.xteaLayoutColumn) first[index]!.xteaProjectionLabel = true;
          }
          if (selectKinds[index] !== 'decimal')
            first[index]!.expr = exactOperand(first[index]!.expr);
          if (nextKinds[index] !== 'decimal')
            second[index]!.expr = exactOperand(second[index]!.expr);
          selectKinds[index] = 'decimal';
          if (setOperator !== 'UNION ALL') {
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
          for (const order of layout ? [] : (last.orderby ?? [])) {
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
      }
      if (!compoundChild && last.orderby) {
        const explicit = !hasStar(first);
        for (let i = last.orderby.length - 1; i >= 0; i--) {
          const order = last.orderby[i]!;
          const expr = order.expr as Node;
          if (nullOrder.markers.some(({ marker }) => functionName(expr) === key(marker))) continue;
          if (functionName(expr) !== 'XTEA_DECIMAL_KEY') {
            const binding = activated ? orderTargets.get(expr) : undefined;
            const ordinal = binding
              ? binding.ordinal
              : layout
                ? authoredOrderOrdinal(expr, '')
                : expr.type === 'number'
                  ? Number(expr.value)
                  : undefined;
            const target = binding?.bound.target;
            if (target?.kind === 'invalid' && target.diagnostic.kind === 'derby-invalid') continue;
            const index =
              target?.kind === 'visible'
                ? target.slot.slot
                : ordinal !== undefined
                  ? ordinal - 1
                  : expr.type === 'column_ref' && !expr.table
                    ? positions.findIndex(({ name }) => name === key(expr.column))
                    : -1;
            if (target?.kind === 'visible' && index >= 0 && ordinal === undefined)
              order.expr = integer(index + 1);
            if (index >= 0 && (positions[index] || !layout)) {
              const column = positions[index]!;
              if (layout && ordinal !== undefined) {
                const offset = source.orderOffsets.get(expr) ?? at(expr, 'ORDER BY').offset;
                expr.sourceOffset = offset;
                layout.ordinals.push({
                  block,
                  position: index + 1,
                  name: column.publicName ?? column.name,
                  span: layoutSpan(at(expr, 'ORDER BY'), layout.input),
                });
              }
              check(column.kind, 'ORDER BY', column.unresolved ?? expr, {
                derbyType: column.derbyType,
                proof:
                  expr.type === 'number' && !derbyOrderOrdinal(expr)
                    ? undecided('order-column-position')
                    : undefined,
              });
              if (column.kind === 'character' || (layout && column.kind === 'decimal')) {
                const name = layout
                  ? ((explicit ? first[index]?.as : undefined) ?? column.publicName ?? column.name)
                  : column.name;
                if (!name || positions.filter((item) => item.name === column.name).length !== 1)
                  return typeRefusal(
                    column.kind === 'character'
                      ? 'ORDER BY: 集合演算の文字列には一意のAS別名を指定してください。'
                      : 'ORDER BY: 集合演算のDECIMAL列には一意のAS別名を指定してください。',
                    derbyOrderOrdinal(expr)
                      ? legalUnsupported('compound-order-projection')
                      : undecided('compound-order-binding'),
                    at(expr, 'ORDER BY'),
                  );
                const ref: Node = { type: 'column_ref', column: name };
                if (layout) ref.xteaLayoutColumn = true;
                order.expr = column.kind === 'decimal' ? decimalKey(ref) : characterOrderKey(ref);
                keyedOrder = true;
              }
            } else if (layout && ordinal !== undefined) {
              diagnostic(
                'ORDER BY',
                'LANG_COLUMN_OUT_OF_RANGE',
                source.orderOffsets.get(expr) ?? at(expr, 'ORDER BY').offset,
              );
            } else check('unknown', 'ORDER BY', expr);
          }
          defaultNullOrder(last.orderby, i);
        }
      }
      if (keyedOrder && !compoundChild) {
        const order = structuredClone(last.orderby);
        const limit = structuredClone(last.limit);
        const inner = { ...query };
        moveFromGroups(query, inner);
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
  function findCte(scope: Scope | undefined, name: string): Relation | undefined {
    for (let parent = scope; parent; parent = parent.parent) {
      const relation = parent.ctes?.get(name);
      if (relation) return relation;
    }
    return undefined;
  }
  let unresolved: Node | undefined;
  visitQuery.at = at;
  if (statement) {
    visitQuery.foldedOperand = (node: Node, operand: Node) =>
      foldedOperands.set(node, foldedOperands.get(operand) ?? operand);
    visitQuery.missingBinding = (node: Node, scope: Scope) => {
      if (scope.block === undefined || !verifiedBlocks.has(scope.block)) return false;
      const value = boundValues.get(node);
      return value?.kind === 'lookup' && value.problem !== 'uncertain';
    };
    visitQuery.plainExtrema = (node: Node, name: string, operand: Node, kind: ValueType) => {
      const family = derbyTypeOf(operand);
      if (kind === 'binary' || (family && sqlTypeBinary(family))) {
        const refusal = operatorComparisonRefusal('VARBINARY', name)!;
        const location = at(operand, name);
        typeRefusal(
          `${refusal}（位置 ${location.offset + 1}）`,
          positiveD16('plain-byte-extrema'),
          location,
          'd16',
        );
      }
      if (kind !== 'character') return false;
      Object.assign(node, derbyExtrema(name, operand));
      layout!.shapes++;
      return true;
    };
  }
  if (inspection)
    visitQuery.inferred = (node: Node, kind: ValueType) => {
      const bound = boundValues.get(node);
      if (bound) bound.valueKind = kind;
    };
  if (layout)
    visitQuery.invalidSubquery = (query: Node, wildcard: boolean, width: number) => {
      if (!wildcard && width === 1) return false;
      diagnostic(
        'SELECT',
        width === 1 ? 'LANG_NO_STAR_IN_SUBQUERY' : 'LANG_NON_SINGLE_COLUMN_SUBQUERY',
        source.selectOffsets.get(query) ?? 0,
      );
      return true;
    };
  visitQuery.lowerDecimalReal = lowerIsolatedDecimalReal;
  Object.assign(visitQuery, {
    rowNumberMarker: window.marker,
    derbyLayout: !!layout,
    byteOrigins,
    frames,
    nullOrder: nullOrder.markers,
    pad,
    check,
    rememberUnresolved: (node: Node) => {
      unresolved ??= node;
    },
  });
  const relation = visitQuery(ast);
  if (statement && inspection)
    for (const problem of verifyBoundOperatorRead(inspection, (block) =>
      verifiedBlocks.has(block.id),
    ))
      if (problem.kind === 'derby-invalid') layout!.findings.push(problem);
  projection?.(
    relation,
    positionsOf(relation).map((column) => column.kind),
  );
  if (layout?.findings.length) return '';
  if (unresolved && !legacy) check('unknown', 'SQL式', unresolved);
  const serialize = (query: Node) =>
    parser.sqlify(query as Parameters<typeof parser.sqlify>[0], { database: 'sqlite' });
  const restore = (compiled: string) => {
    const restored = restoreNullOrdering(
      restoreWindowFrames(
        restoreRowBounds(
          paddedOutput ? restorePaddingInputs(compiled, paddingMarker) : compiled,
          bounds,
        ),
        frames,
        !!legacy,
      ),
      nullOrder.markers,
      !!legacy,
    );
    return !window.used
      ? restored
      : sqlTokens(restored)
          .map((token) => (key(token) === key(window.marker) ? 'ROW_NUMBER() OVER ' : token))
          .join('');
  };
  const finalizeProjection = (entry: Node) => {
    if (entry.xteaProjectionLabel) entry.as = entry.as.replaceAll('"', '""');
    const expression = bareProjection(entry, projections.get(entry));
    if (expression !== undefined) entry.expr = { type: 'origin', value: expression };
  };
  if (legacy) {
    // Compute the slot's name from an actual legacy expression and its old
    // scope, not by interpreting the authored alias as SQL.
    const entries = [...legacy.sites].map(([id, site]) => ({
      id,
      ...site,
      alias: deduplicationNames.get(site.entry) ?? site.entry.as,
    }));
    walkSqlNodes(ast, finalizeProjection);
    for (const { id, entry, scopes, alias } of entries) {
      const name =
        alias ??
        (entry.expr.type === 'column_ref'
          ? entry.expr.column
          : legacy.host.renderName(restore(serializeProjection(entry.expr)), scopes));
      legacy.names.set(id, name);
    }
    return '';
  }
  const grouped: Node[] = [];
  walkSqlNodes(ast, (entry) => {
    if (groupFrom.has(entry)) grouped.push(entry);
    finalizeProjection(entry);
    // sqlify quotes column_ref names but does not escape embedded quotes.
    // Only escape structural references introduced by the layout compiler.
    if (entry.type === 'column_ref' && entry.xteaLayoutColumn) {
      delete entry.xteaLayoutColumn;
      entry.column = entry.column.replaceAll('"', '""');
    }
  });
  for (const query of grouped.reverse()) {
    // SQLite associates comma and RIGHT JOIN left to right. Derby gives the
    // JOIN chain to the comma operand; retain that boundary in the SQL.
    query.from = groupFrom.get(query)!.flatMap((from, index) => {
      if (!index || from.length === 1) return from;
      const selected = serialize({ type: 'select', columns: '*', from });
      return [
        { expr: { type: 'origin', value: '(' + selected.slice('SELECT * FROM '.length) + ')' } },
      ];
    });
  }
  return restore(serialize(ast));
}
