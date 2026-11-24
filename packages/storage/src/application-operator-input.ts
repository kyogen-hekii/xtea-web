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
export type OperatorRefusalKind = 'quota' | 'authorization' | 'd16' | 'rewrite-gap';
const operatorRefusals = new WeakMap<Error, OperatorRefusalKind>();
export function operatorRefusalKind(error: unknown): OperatorRefusalKind | undefined {
  return error instanceof Error ? operatorRefusals.get(error) : undefined;
}
export function operatorRefusal(kind: OperatorRefusalKind, message: string): never {
  const error = terminalHostError(new Error(message));
  operatorRefusals.set(error, kind);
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
      throw positioned;
    }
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

/** Public reads reject ambiguous IDs, while the legacy write pre-scan takes
 * the last definition. Inspection leaves a collision unresolved without
 * losing independent type proofs. */
export function operatorDefinitionTables(
  document: ModelDocument,
  duplicates: 'reject' | 'last' | 'unresolved',
): Map<string, ModelTable> {
  const tables = new Map<string, ModelTable>();
  const ambiguous = new Set<string>();
  for (const table of document.tables) {
    const name = operatorRelationKey(table.id);
    if (ambiguous.has(name)) continue;
    if (tables.has(name)) {
      if (duplicates === 'reject')
        throw new Error('TableOperator SQL: テーブルIDが重複しています: ' + table.id);
      if (duplicates === 'unresolved') {
        ambiguous.add(name);
        tables.delete(name);
        continue;
      }
    }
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
export function visitOperatorStatement(
  statement: SqlNode,
  relation: (source: SqlNode, cte: boolean) => void,
  expression: (node: SqlNode) => void,
) {
  function walk(value: unknown, scope?: OperatorCteScope<true>) {
    if (!value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const child of value) walk(child, scope);
      return;
    }
    const node = value as SqlNode;
    let inner = scope;
    if (node.type === 'select' || ['insert', 'update', 'delete'].includes(node.type)) {
      const ctes = new Map<string, true>();
      for (const item of node.with ?? []) ctes.set(operatorCteName(item), true);
      inner = { ctes, parent: scope };
      for (const item of node.with ?? []) walk(item.stmt, inner);
      for (const source of node.table ?? []) if (source.table != null) relation(source, false); // A write target is not a CTE.
      for (const source of node.from ?? [])
        if (source.table != null)
          relation(source, operatorCte(inner, operatorRelationKey(source.table)) === true);
    }
    expression(node);
    for (const [name, child] of Object.entries(node))
      if (name !== 'with' || inner === scope) walk(child, inner);
  }
  walk(statement);
}
