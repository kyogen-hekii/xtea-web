import sqlParser from 'node-sql-parser';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { isTerminalHostError, terminalHostError } from './errors';

// The SQLite PEG AST omits locations on most leaves. Retain the authored
// tokens for fallback diagnostics and never measure synthetic SQL as guest text.
export type SqlToken = { text: string; offset: number };
export const operatorParser = new sqlParser.Parser();
export type SqlNode = Record<string, any>;
export type SqlInput = {
  text: string;
  kind: 'read' | 'write' | 'where' | 'order';
  write?: boolean;
  statementOffset?: number;
};
const depthLimit = 256;
const nestingMessage = '式の入れ子がリソース制限を超えました';
/** The private constructor inspects only positively marked refusals, not every
 * use of terminalHostError. Public errors keep the same object shape/message. */
export type OperatorRefusalKind = 'quota' | 'authorization' | 'd16';
const operatorRefusals = new WeakMap<Error, OperatorRefusalKind>();

/** Execute-time evidence only (FIX-1124c), independent of the existing
 * terminal/constructor markers. No guest-visible error properties. */
export type StatementRefusalProof = Readonly<{
  kind:
    | 'source-illegal'
    | 'source-runtime'
    | 'legal-unsupported'
    | 'd16'
    | 'business-constraint'
    | 'undecided';
  reason: string;
}>;
export type StatementSource = 'raw-sql' | 'generated-sql' | 'verified-replay';
export type StatementLocation = Readonly<{ source: StatementSource; offset: number }>;
export type StatementRefusal = StatementRefusalProof & StatementLocation;

const statementRefusals = new WeakMap<Error, StatementRefusal>();
export function operatorStatementRefusal(error: unknown): StatementRefusal | undefined {
  return error instanceof Error ? statementRefusals.get(error) : undefined;
}

export function markOperatorStatementRefusal(
  error: Error,
  proof: StatementRefusalProof,
  location: StatementLocation,
): Error {
  statementRefusals.set(error, Object.freeze({ ...proof, ...location }));
  return error;
}

/** A synthetic SELECT/DELETE prefix isn't part of the authored fragment. */
function rebaseOperatorStatementRefusal(
  error: Error,
  positioned: Error,
  delta: number,
  length: number,
) {
  const refusal = operatorStatementRefusal(error);
  if (refusal)
    markOperatorStatementRefusal(positioned, refusal, {
      source: refusal.source,
      offset: Math.min(length, Math.max(0, refusal.offset - delta)),
    });
}

export const sourceIllegal = (reason: string): StatementRefusalProof => ({
  kind: 'source-illegal',
  reason,
});
export const legalUnsupported = (reason: string): StatementRefusalProof => ({
  kind: 'legal-unsupported',
  reason,
});
export const positiveD16 = (reason: string): StatementRefusalProof => ({ kind: 'd16', reason });
export const undecided = (reason: string): StatementRefusalProof => ({ kind: 'undecided', reason });
export function operatorRefusalKind(error: unknown): OperatorRefusalKind | undefined {
  return error instanceof Error ? operatorRefusals.get(error) : undefined;
}
export function operatorRefusal(
  kind: OperatorRefusalKind,
  message: string,
  statement?: StatementRefusal,
): never {
  const error = terminalHostError(new Error(message));
  operatorRefusals.set(error, kind);
  if (statement) markOperatorStatementRefusal(error, statement, statement);
  throw error;
}
export function isOperatorResourceLimit(error: unknown): boolean {
  return operatorRefusalKind(error) === 'quota';
}
export function operatorLimit(message: string, offset: number): never {
  return operatorRefusal('quota', `TableOperator SQL: ${message}（位置 ${offset + 1}）。`);
}

/** Classification distinguishes lexical/grammar admission failures from
 * positive policy evidence. Public callers keep their own syntax callbacks. */
export class OperatorSqlSyntax extends Error {}
export function rejectOperatorSyntax(message: string): never {
  throw new OperatorSqlSyntax(message);
}

function* lexOperatorSql(text: string) {
  yield* text.matchAll(
    /[xX]'[0-9a-fA-F]*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|\|\||<=|>=|<>|!=|[\p{L}_][\p{L}\p{N}_$]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[^\s]/gu,
  );
}

export function operatorSqlTokens(text: string): SqlToken[] {
  return Array.from(lexOperatorSql(text), (match) => ({ text: match[0], offset: match.index }));
}

/** One shared input-length preflight. The same limits and refusal guard the
 * write-side admission before table resolution and the fragment preflight
 * below, so no stage can grow a second, divergent limit. */
export type OperatorInputLabel = 'SQL' | 'addWhere' | 'setOrderBy' | 'keys' | 'values';
const operatorInputLimits = {
  SQL: 1_000_000,
  addWhere: 100_000,
  setOrderBy: 100_000,
  keys: 1_024,
  values: 1_024,
} as const;
export function operatorInputLimit(label: OperatorInputLabel, length: number) {
  const limit = operatorInputLimits[label];
  if (length > limit)
    operatorRefusal(
      'quota',
      `TableOperatorの更新定義がリソース制限を超えました。${label}（位置 ${limit + 1}）。`,
    );
}

function preflight(input: SqlInput) {
  const { text, kind } = input;
  operatorInputLimit(
    kind === 'where' ? 'addWhere' : kind === 'order' ? 'setOrderBy' : 'SQL',
    text.length,
  );
  const tokens: SqlToken[] = [];
  let depth = 0,
    cases = 0,
    peak = 0,
    deepest = text.length - text.trimStart().length;
  let concatenations = 0;
  for (const match of lexOperatorSql(text)) {
    const spelling = match[0];
    const word = spelling.toUpperCase();
    tokens.push({ text: spelling, offset: match.index });
    if (spelling === '(') depth++;
    else if (spelling === ')') depth = Math.max(0, depth - 1);
    else if (word === 'CASE') cases++;
    else if (word === 'END') cases = Math.max(0, cases - 1);
    else if (spelling === '||' && (kind === 'write' || input.write) && ++concatenations > 2)
      operatorLimit('連結式がリソース制限を超えました', match.index);
    const nesting = depth + cases;
    if (nesting > depthLimit) operatorLimit(nestingMessage, match.index);
    if (nesting > peak) {
      peak = nesting;
      deepest = match.index;
    }
  }
  return { tokens, deepest };
}

export function rethrowOperatorStack(error: unknown, offset: number): void {
  if (error instanceof RangeError && /call stack/i.test(error.message))
    operatorLimit(nestingMessage, offset);
}

/** All guest SQL takes this path. The parse callback may normalize dialect
 * grammar, but must not type operands. The scan reads provenance without
 * converting values. The same stack guard covers both passes and regeneration. */
export function withGuestOperatorSql<S, T>(
  input: SqlInput,
  parse: (tokens: SqlToken[]) => S,
  scan: (parsed: S, tokens: SqlToken[]) => void,
  compile: (parsed: S) => T,
): T {
  const { tokens, deepest } = preflight(input);
  const delta = input.statementOffset ?? 0;
  for (const token of tokens) token.offset += delta;
  try {
    const parsed = parse(tokens);
    scan(parsed, tokens);
    return compile(parsed);
  } catch (error) {
    rethrowOperatorStack(error, deepest);
    if (delta && isTerminalHostError(error) && /（位置 \d+）/.test(error.message)) {
      const positioned = terminalHostError(
        new Error(
          error.message.replace(
            /（位置 (\d+)）/,
            (_, position) =>
              `（位置 ${Math.min(input.text.length + 1, Math.max(1, Number(position) - delta))}）`,
          ),
          { cause: error },
        ),
      );
      const kind = operatorRefusalKind(error);
      if (kind) operatorRefusals.set(positioned, kind);
      rebaseOperatorStatementRefusal(error, positioned, delta, input.text.length);
      throw positioned;
    }
    if (delta && error instanceof Error)
      rebaseOperatorStatementRefusal(error, error, delta, input.text.length);
    throw error;
  }
}

/** Catch only the parser's PEG syntax error, not internal/parser stack errors. */
export function parseOperatorSql(text: string, syntax: (error: Error) => never): SqlNode {
  try {
    return operatorParser.astify(text, {
      database: 'sqlite',
      parseOptions: { includeLocations: true },
    }) as SqlNode;
  } catch (error) {
    if (error instanceof Error && error.name === 'SyntaxError') return syntax(error);
    throw error;
  }
}

export const operatorRelationKey = (name: unknown) => String(name).toUpperCase();

/** Public reads reject ambiguous IDs; the write pre-scan takes the last
 * definition. Authorization only needs to know whether a logical ID exists. */
export function operatorDefinitionTables(
  document: ModelDocument,
  duplicates: 'reject' | 'last',
): Map<string, ModelTable> {
  const tables = new Map<string, ModelTable>();
  for (const table of document.tables) {
    const name = operatorRelationKey(table.id);
    if (duplicates === 'reject' && tables.has(name))
      throw new Error('TableOperator SQL: テーブルIDが重複しています: ' + table.id);
    tables.set(name, table);
  }
  return tables;
}

type OperatorCteScope<T> = {
  ctes?: ReadonlyMap<string, T>;
  parent?: OperatorCteScope<T>;
};

export function operatorCte<T>(
  scope: OperatorCteScope<T> | undefined,
  name: string,
): T | undefined {
  for (let current = scope; current; current = current.parent) {
    const cte = current.ctes?.get(name);
    if (cte !== undefined) return cte;
  }
  return undefined;
}

export function operatorCteName(item: SqlNode): string {
  return operatorRelationKey(item.name?.value);
}

/** Visit the admitted statement's relation nodes, not spellings resembling
 * FROM/JOIN. A query's entire WITH namespace is visible in that scope (as in
 * read relation resolution), never in its sibling or parent query. Output
 * aliases and expression qualifiers do not introduce relation references. */
export function visitOperatorStatement<Source>(
  statement: SqlNode,
  source: Source,
  relation: (node: SqlNode, cte: boolean, source: Source) => void,
  expression: (
    node: SqlNode,
    source: Source,
    visit: (fragment: SqlNode, source: Source) => void,
  ) => void,
) {
  function walk(value: unknown, source: Source, scope?: OperatorCteScope<true>) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const child of value) walk(child, source, scope);
      return;
    }
    const node = value as SqlNode;
    let inner = scope;
    if (node.type === 'select' || ['insert', 'update', 'delete'].includes(node.type)) {
      const ctes = new Map<string, true>();
      for (const item of node.with ?? []) ctes.set(operatorCteName(item), true);
      inner = { ctes, parent: scope };
      for (const item of node.with ?? []) walk(item.stmt, source, inner);
      for (const target of node.table ?? [])
        if (target.table != null) relation(target, false, source); // A write target is not a CTE.
      for (const from of node.from ?? [])
        if (from.table != null)
          relation(from, operatorCte(inner, operatorRelationKey(from.table)) === true, source);
    }
    expression(node, source, (fragment, location) => walk(fragment, location, inner));
    for (const [name, child] of Object.entries(node))
      if (name !== 'with' || inner === scope) walk(child, source, inner);
  }
  walk(statement, source);
}
