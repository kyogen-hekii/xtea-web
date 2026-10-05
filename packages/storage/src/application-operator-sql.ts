import { constants, type DatabaseSync } from 'node:sqlite';
import type { ModelDocument } from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { transformTypedOperatorSql } from './application-operator-typed-sql';

/** Lex and transform a SELECT relation graph; SQLite validates expressions and resolves columns. */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const token =
    /\s+|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[(?:[^\]]|\]\])*\]|[\p{L}_][\p{L}\p{N}_]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|<=|>=|<>|!=|\|\||[-+*/%<>=(),.]|./gu;
  for (const part of text.matchAll(token)) {
    const value = part[0];
    if (/^\s+$/.test(value)) continue;
    if (
      /^(?:;|\?|:|@|\$|\\|!|#|\{|\})$/.test(value) ||
      value === '--' ||
      value === '/*' ||
      value === '*/'
    )
      throw new Error('TableOperator SQL: 複数文・コメント・外部パラメータは使用できません。');
    tokens.push(value);
  }
  if (
    tokens.join('').includes('--') ||
    tokens.join('').includes('/*') ||
    tokens.join('').includes('*/')
  ) {
    // Check syntax tokens only: quoted string values may contain these characters.
    if (
      tokens.some(
        (value, i) =>
          !value.startsWith("'") &&
          ((value === '-' && tokens[i + 1] === '-') || (value === '/' && tokens[i + 1] === '*')),
      )
    )
      throw new Error('TableOperator SQL: コメントは使用できません。');
  }
  return tokens;
}
const word = (token: string | undefined) => token?.toUpperCase() ?? '';
const identifier = (token: string | undefined) =>
  token &&
  (/^[\p{L}_][\p{L}\p{N}_]*$/u.test(token) ||
    /^"(?:[^"]|"")*"$/.test(token) ||
    /^`(?:[^`]|``)*`$/.test(token) ||
    /^\[.*\]$/.test(token));
const idText = (token: string) =>
  /^["`[]/.test(token) ? token.slice(1, -1).replaceAll(token[0]! + token[0]!, token[0]!) : token;

export function compileOperatorRead(db: DatabaseSync, document: ModelDocument, text: string) {
  tokenize(text.trim()); // Reject comments, parameters and multiple statements before AST normalization.
  // Bind installed physical names to the same definition as logical table IDs.
  // Evaluator diagnostic SQL uses the physical name; both routes must receive
  // identical DECIMAL typing before either SQLite preparation or execution.
  const tables = new Map(document.tables.map((table) => [table.id.toUpperCase(), table]));
  for (const row of db
    .prepare('SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?')
    .all(document.id) as { table_id: string; physical: string }[]) {
    const table = document.tables.find((item) => item.id === row.table_id);
    if (!table) continue;
    const name = row.physical.toUpperCase();
    const existing = tables.get(name);
    if (existing && existing !== table)
      throw new Error('TableOperator SQL: 物理名とテーブルIDが競合しています: ' + row.physical);
    tables.set(name, table);
  }
  let normalized: string;
  let parserFallback = false;
  try {
    normalized = transformTypedOperatorSql(document, text.trim(), tables);
  } catch (error) {
    if (!String(error).includes('SQL式を解析できません:')) throw error;
    // Keep the previously supported SQLite syntax when it reads no DECIMAL
    // column. The authorizer's resolved-column callback verifies this before
    // any statement can run. Never fall back to SQLite REAL for a DECIMAL read.
    normalized = text.trim();
    parserFallback = true;
  }
  const tokens = tokenize(normalized);
  if (
    parserFallback &&
    tokens.some(
      (token, i) => word(token) === 'AS' && ['DECIMAL', 'NUMERIC'].includes(word(tokens[i + 1])),
    )
  )
    throw new Error('TableOperator SQL: 型付きDECIMAL CASTを解析できないため実行しません。');
  if (!['SELECT', 'WITH'].includes(word(tokens[0])))
    throw new Error('TableOperator SQL: SELECT読取のみ対応します。');
  const ctes = new Set<string>();
  // A WITH item is name [(output columns)] AS [NOT MATERIALIZED] (query).
  // Collect names per lexical query scope, before visiting the item bodies:
  // nested WITH may shadow an outer CTE or a physical table without leaking out.
  function cteNames(at: number): Set<string> {
    const names = new Set<string>();
    let i = word(tokens[at + 1]) === 'RECURSIVE' ? at + 2 : at + 1;
    while (i < tokens.length) {
      if (!identifier(tokens[i])) throw new Error('TableOperator SQL: CTE名が不正です。');
      names.add(idText(tokens[i]!).toUpperCase());
      i++;
      if (tokens[i] === '(') {
        let depth = 1;
        for (i++; i < tokens.length && depth; i++) {
          if (tokens[i] === '(') depth++;
          if (tokens[i] === ')') depth--;
        }
        if (depth) throw new Error('TableOperator SQL: CTEの列リストが不正です。');
      }
      if (word(tokens[i++]) !== 'AS') throw new Error('TableOperator SQL: CTEにASが必要です。');
      if (word(tokens[i]) === 'NOT') i++;
      if (word(tokens[i]) === 'MATERIALIZED') i++;
      if (tokens[i++] !== '(') throw new Error('TableOperator SQL: CTEの問合せが不正です。');
      let depth = 1;
      for (; i < tokens.length && depth; i++) {
        if (tokens[i] === '(') depth++;
        if (tokens[i] === ')') depth--;
      }
      if (depth) throw new Error('TableOperator SQL: CTEの問合せが不正です。');
      if (tokens[i] !== ',') break;
      i++;
    }
    return names;
  }
  const sources: string[] = [];
  const scopes: {
    from: boolean;
    expect: boolean;
    names: Map<string, string | null>;
    ctes: Set<string>;
  }[] = [{ from: false, expect: false, names: new Map(), ctes: new Set() }];
  const qualifiers: { index: number; scopes: typeof scopes }[] = [];
  const ends = new Set([
    'WHERE',
    'GROUP',
    'HAVING',
    'ORDER',
    'LIMIT',
    'OFFSET',
    'UNION',
    'INTERSECT',
    'EXCEPT',
    'WINDOW',
    'RETURNING',
  ]);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const scope = scopes.at(-1)!;
    if (t === '(') {
      if (scope.expect) {
        scope.expect = false;
        let depth = 1;
        let end = i + 1;
        for (; end < tokens.length && depth; end++) {
          if (tokens[end] === '(') depth++;
          if (tokens[end] === ')') depth--;
        }
        let aliasAt = end;
        if (word(tokens[aliasAt]) === 'AS') aliasAt++;
        if (identifier(tokens[aliasAt]))
          scope.names.set(idText(tokens[aliasAt]!).toUpperCase(), null);
      }
      scopes.push({ from: false, expect: false, names: new Map(), ctes: new Set() });
      continue;
    }
    if (t === ')') {
      if (scopes.length === 1) throw new Error('TableOperator SQL: 括弧が不正です。');
      scopes.pop();
      continue;
    }
    if (word(t) === 'WITH') {
      for (const name of cteNames(i)) {
        scope.ctes.add(name);
        ctes.add(name);
      }
      continue;
    }
    if (word(t) === 'FROM' || word(t) === 'JOIN') {
      scope.from = true;
      scope.expect = true;
      continue;
    }
    if (scope.from && ends.has(word(t))) {
      scope.from = false;
      scope.expect = false;
    }
    if (scope.from && t === ',') {
      scope.expect = true;
      continue;
    }
    if (tokens[i + 1] === '.' && identifier(t)) qualifiers.push({ index: i, scopes: [...scopes] });
    if (!scope.expect) continue;
    if (!identifier(t) || tokens[i + 1] === '.')
      throw new Error('TableOperator SQL: 定義された単一DBのテーブルIDのみ指定できます。');
    const name = idText(t).toUpperCase();
    let replacement: string | null = null;
    if (!scopes.some((query) => query.ctes.has(name))) {
      const table = tables.get(name);
      if (!table)
        throw new Error('TableOperator SQL: 定義されていないテーブル/外部依存です: ' + idText(t));
      if (table.attributes.DB)
        throw new Error('TableOperator SQL: 外部DBは接続されていません: ' + table.id);
      sources.push(table.id);
      replacement = quote(physicalTable(db, document.id, table.id));
      tokens[i] = replacement;
    }
    // SQLite hides the original table name when an alias is supplied. A CTE or
    // alias with the same name must mask a physical table, including in subqueries.
    let aliasAt = i + 1;
    if (word(tokens[aliasAt]) === 'AS') aliasAt++;
    const next = word(tokens[aliasAt]);
    const alias =
      identifier(tokens[aliasAt]) &&
      ![
        'ON',
        'USING',
        'JOIN',
        'LEFT',
        'RIGHT',
        'FULL',
        'INNER',
        'CROSS',
        'NATURAL',
        ...ends,
      ].includes(next)
        ? idText(tokens[aliasAt]!).toUpperCase()
        : null;
    scope.names.set(alias ?? name, alias ? null : replacement);
    scope.expect = false;
  }
  if (scopes.length !== 1 || scopes[0]!.expect)
    throw new Error('TableOperator SQL: FROM/括弧が不正です。');
  for (const { index, scopes: chain } of qualifiers) {
    const name = idText(tokens[index]!).toUpperCase();
    // The innermost relation binding wins. Unbound qualifiers are left for
    // SQLite's normal column diagnostics (not mapped to an unrelated table).
    for (let depth = chain.length - 1; depth >= 0; depth--) {
      const names = chain[depth]!.names;
      if (names.has(name)) {
        const replacement = names.get(name);
        if (replacement) tokens[index] = replacement;
        break;
      }
    }
  }
  const main = tokens.find((t) => word(t) === 'SELECT');
  if (!main) throw new Error('TableOperator SQL: SELECTが必要です。');
  if (!sources.length) throw new Error('TableOperator SQL: 定義された参照テーブルが必要です。');
  const sql = tokens.join(' ');
  return { sql, sources, ctes: [...ctes], parserFallback };
}

export function observeUnparsedDecimalReads(db: DatabaseSync, document: ModelDocument) {
  const fields = new Map(
    document.tables.map((table) => [
      physicalTable(db, document.id, table.id).toLowerCase(),
      new Set(
        table.fields
          .filter((field) => ['DECIMAL', 'NUMERIC'].includes(field.type))
          .map((field) => field.id.toLowerCase()),
      ),
    ]),
  );
  let decimal = false;
  return {
    onRead: (table: string, column: string) => {
      if (fields.get(table.toLowerCase())?.has(column.toLowerCase())) decimal = true;
    },
    assert: () => {
      if (decimal)
        throw new Error(
          'TableOperator SQL: このSQLite方言のDECIMAL式を解析できません。精度を失う実行は拒否しました。',
        );
    },
  };
}

/** Enforce a relational read at SQLite's resolved-column layer, including subqueries and views. */
export function withOperatorReadAuthorization<T>(
  db: DatabaseSync,
  document: ModelDocument,
  run: () => T,
  ctes: readonly string[] = [],
  onRead?: (physicalTable: string, field: string) => void,
): T {
  const allowed = new Map(
    document.tables
      .filter((t) => !t.attributes.DB)
      .map((t) => [
        physicalTable(db, document.id, t.id).toLowerCase(),
        new Set(t.fields.filter((f) => !f.virtual).map((f) => f.id.toLowerCase())),
      ]),
  );
  const counter = (table: (typeof document.tables)[number]) =>
    table.attributes.UpdateCounter || 'UPDCOUNTER';
  for (const table of document.tables) {
    const cols = allowed.get(physicalTable(db, document.id, table.id).toLowerCase());
    if (cols && counter(table) !== '*NONE') cols.add(counter(table).toLowerCase());
  }
  const safeFunctions = new Set([
    'count',
    'glob',
    'like',
    'sum',
    'avg',
    'min',
    'max',
    'total',
    'group_concat',
    'string_agg',
    'row_number',
    'coalesce',
    'ifnull',
    'nullif',
    'iif',
    'abs',
    'round',
    'length',
    'substr',
    'substring',
    'trim',
    'ltrim',
    'rtrim',
    'upper',
    'lower',
    'replace',
    'instr',
    'printf',
    'cast',
    'date',
    'time',
    'datetime',
    'strftime',
    'julianday',
    'unixepoch',
    'xtea_number_key',
    'xtea_upper',
    'xtea_decimal_add',
    'xtea_decimal_sub',
    'xtea_decimal_mul',
    'xtea_decimal_div',
    'xtea_decimal_mod',
    'xtea_decimal_cmp',
    'xtea_decimal_is',
    'xtea_range_collect',
    'xtea_range_eval',
    'xtea_decimal_key',
    'xtea_decimal_canonical',
    'xtea_decimal_neg',
    'xtea_decimal_abs',
    'xtea_decimal_round',
    'xtea_decimal_sum',
    'xtea_decimal_avg',
    'xtea_decimal_total',
    'xtea_decimal_min',
    'xtea_decimal_max',
    'xtea_decimal_scalar_min',
    'xtea_decimal_scalar_max',
  ]);
  const permittedCtes = new Set(ctes.map((name) => name.toLowerCase()));
  db.setAuthorizer((code, arg1, arg2, schema) => {
    if (code === constants.SQLITE_SELECT || code === constants.SQLITE_RECURSIVE)
      return constants.SQLITE_OK;
    if (
      code === constants.SQLITE_READ &&
      schema === null &&
      arg1 &&
      permittedCtes.has(arg1.toLowerCase())
    )
      return constants.SQLITE_OK;
    if (
      code === constants.SQLITE_READ &&
      (schema === 'main' || (schema === null && !arg2)) &&
      arg1 &&
      allowed.has(arg1.toLowerCase())
    ) {
      const cols = allowed.get(arg1.toLowerCase())!;
      if (!arg2 || cols.has(arg2.toLowerCase())) {
        if (arg2) onRead?.(arg1, arg2);
        return constants.SQLITE_OK;
      }
      return constants.SQLITE_DENY;
    }
    if (code === constants.SQLITE_FUNCTION && safeFunctions.has((arg2 ?? arg1 ?? '').toLowerCase()))
      return constants.SQLITE_OK;
    return constants.SQLITE_DENY;
  });
  try {
    return run();
  } finally {
    db.setAuthorizer(null);
  }
}
