import sqlParser from 'node-sql-parser';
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
/** FIX-1124b 1a (review r1): resource-limit refusals carry a structural marker so
 * the private construction classifier can keep their quota origin distinct from
 * D16/authorization refusals. The thrown error is otherwise unchanged. */
const operatorResourceLimits = new WeakSet<Error>();
export function isOperatorResourceLimit(error: unknown): boolean {
  return error instanceof Error && operatorResourceLimits.has(error);
}
export function operatorLimit(message: string, offset: number): never {
  const error = terminalHostError(
    new Error(`TableOperator SQL: ${message}（位置 ${offset + 1}）。`),
  );
  operatorResourceLimits.add(error);
  throw error;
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
    throw terminalHostError(
      new Error(
        `TableOperatorの更新定義がリソース制限を超えました。${label}（位置 ${limit + 1}）。`,
      ),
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
      throw terminalHostError(
        new Error(
          error.message.replace(
            /（位置 (\d+)）/,
            (_, position) =>
              `（位置 ${Math.min(input.text.length + 1, Math.max(1, Number(position) - delta))}）`,
          ),
          { cause: error },
        ),
      );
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
