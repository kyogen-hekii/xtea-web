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
export function operatorLimit(message: string, offset: number): never {
  throw terminalHostError(new Error(`TableOperator SQL: ${message}（位置 ${offset + 1}）。`));
}

function* lexOperatorSql(text: string) {
  yield* text.matchAll(
    /[xX]'[0-9a-fA-F]*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|--[^\r\n]*|\/\*[\s\S]*?\*\/|\|\||<=|>=|<>|!=|[\p{L}_][\p{L}\p{N}_$]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[^\s]/gu,
  );
}

export function operatorSqlTokens(text: string): SqlToken[] {
  return Array.from(lexOperatorSql(text), (match) => ({ text: match[0], offset: match.index }));
}

function preflight(input: SqlInput) {
  const { text, kind } = input;
  const limit = kind === 'where' || kind === 'order' ? 100_000 : 1_000_000;
  if (text.length > limit)
    operatorLimit(
      '更新定義がリソース制限を超えました: ' +
        (kind === 'where' ? 'addWhere' : kind === 'order' ? 'setOrderBy' : 'SQL'),
      limit,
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
