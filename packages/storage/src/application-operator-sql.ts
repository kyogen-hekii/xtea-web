import { constants, type DatabaseSync } from 'node:sqlite';
import { withSqlPolicy } from './connection-sql-policy';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { resolveSubDbTable, subDbSchema } from './subdb';
import { transformTypedOperatorSql } from './application-operator-typed-sql';
import { sqlNativeFunctionNames } from './sql-native-functions';
import { sqlQueryAggregateNames } from './sql-query-aggregates';
import { terminalHostError } from './errors';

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

export type OperatorRemoteRead = { schema: string; physical: string; fields: string[] };
type ResolvedRemoteRead = OperatorRemoteRead & { table: ModelTable };

export function compileOperatorRead(db: DatabaseSync, document: ModelDocument, text: string) {
  tokenize(text.trim()); // Reject comments, parameters and multiple statements before AST normalization.
  // Bind installed physical names to the same definition as logical table IDs.
  // Evaluator diagnostic SQL uses the physical name; both routes must receive
  // identical DECIMAL typing before either SQLite preparation or execution.
  const tables = new Map<string, ModelTable>();
  for (const table of document.tables) {
    const key = table.id.toUpperCase();
    if (tables.has(key))
      throw new Error('TableOperator SQL: テーブルIDが重複しています: ' + table.id);
    tables.set(key, table);
  }
  for (const row of db
    .prepare('SELECT table_id, physical FROM xtea_table_bindings WHERE document = ?')
    .all(document.id) as { table_id: string; physical: string }[]) {
    const table = document.tables.find((item) => item.id === row.table_id);
    // A retained imported main copy must never become a name for a sub-DB source.
    if (!table || table.attributes.DB) continue;
    const name = row.physical.toUpperCase();
    const existing = tables.get(name);
    if (existing && existing !== table)
      throw new Error('TableOperator SQL: 物理名とテーブルIDが競合しています: ' + row.physical);
    tables.set(name, table);
  }
  let normalized: string;
  let parserFallback = false;
  let decimalByName = new Set<string>();
  let decimalByPosition: boolean[] | undefined;
  try {
    normalized = transformTypedOperatorSql(
      document,
      text.trim(),
      tables,
      false,
      (named, ordinal) => {
        decimalByName = new Set(
          [...named].filter(([, type]) => type === 'decimal').map(([name]) => name),
        );
        decimalByPosition = ordinal?.map((type) => type === 'decimal');
      },
    );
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
      (token, i) =>
        word(token) === 'DISTINCT' && tokens[i - 1] === '(' && identifier(tokens[i - 2]),
    )
  )
    throw terminalHostError(
      new Error('TableOperator SQL: DISTINCT集約を解析できないため実行しません。'),
    );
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
  const remote: ResolvedRemoteRead[] = [];
  let connection: string | undefined;
  const scopes: {
    from: boolean;
    expect: boolean;
    names: Map<string, string | null>;
    ctes: Set<string>;
    joinGroup?: boolean;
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
      let ahead = i + 1;
      while (tokens[ahead] === '(') ahead++;
      const joinGroup = scope.expect && !['SELECT', 'WITH', 'VALUES'].includes(word(tokens[ahead]));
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
      scopes.push({
        from: joinGroup,
        expect: joinGroup,
        names: new Map(),
        ctes: new Set(),
        joinGroup,
      });
      continue;
    }
    if (t === ')') {
      if (scopes.length === 1) throw new Error('TableOperator SQL: 括弧が不正です。');
      const closed = scopes.pop()!;
      if (closed.joinGroup)
        for (const [name, value] of closed.names) scopes.at(-1)!.names.set(name, value);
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
    let implicitQualifier: string | null = null;
    if (!scopes.some((query) => query.ctes.has(name))) {
      const table = tables.get(name);
      if (!table)
        throw new Error('TableOperator SQL: 定義されていないテーブル/外部依存です: ' + idText(t));
      const target = table.attributes.DB || '';
      if (connection !== undefined && connection !== target)
        throw new Error('TableOperator SQL: 異なるDBを含む問合せは実行できません: ' + table.id);
      connection = target;
      sources.push(table.id);
      if (target) {
        let resolved = remote.find((item) => item.table.id === table.id);
        if (!resolved) {
          const ref = resolveSubDbTable(db, document, table);
          if (
            remote.some(
              (item) =>
                item.schema === ref.schema &&
                item.physical.toLowerCase() === ref.physical.toLowerCase(),
            )
          )
            throw new Error(
              'TableOperator SQL: 複数のテーブル定義が同じ物理表を指定しています: ' + table.id,
            );
          const fields = table.fields.filter((field) => !field.virtual).map((field) => field.id);
          const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
          if (counter !== '*NONE' && ref.columns.includes(counter) && !fields.includes(counter))
            fields.push(counter);
          resolved = { schema: ref.schema, physical: ref.physical, fields, table };
          remote.push(resolved);
        }
        replacement = quote(resolved.schema) + '.' + quote(resolved.physical);
        implicitQualifier = quote(table.id);
      } else replacement = quote(physicalTable(db, document.id, table.id));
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
    // A schema-qualified FROM is valid, but SQLite requires table.* rather than
    // schema.table.*. Give implicit remote relations their logical table name as
    // an alias, so both wildcards and ordinary qualifiers survive physical-name
    // collisions with other relations' aliases. Explicit aliases are unchanged.
    if (!alias && implicitQualifier && replacement)
      tokens[i] = replacement + ' AS ' + implicitQualifier;
    scope.names.set(alias ?? name, alias ? null : (implicitQualifier ?? replacement));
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
  return {
    sql,
    sources,
    ctes: [...ctes],
    parserFallback,
    remote,
    decimalByName,
    decimalByPosition,
  };
}

export function observeUnparsedDecimalReads(
  db: DatabaseSync,
  document: ModelDocument,
  remote: readonly ResolvedRemoteRead[] = [],
) {
  const key = (schema: string, table: string) => schema.toLowerCase() + '\0' + table.toLowerCase();
  const sources = remote.length
    ? remote.map((item) => ({ schema: item.schema, physical: item.physical, table: item.table }))
    : document.tables
        .filter((table) => !table.attributes.DB)
        .map((table) => ({
          schema: 'main',
          physical: physicalTable(db, document.id, table.id),
          table,
        }));
  const fields = new Map(
    sources.map(({ schema, physical, table }) => [
      key(schema, physical),
      new Set(
        table.fields
          .filter((field) => ['DECIMAL', 'NUMERIC'].includes(field.type))
          .map((field) => field.id.toLowerCase()),
      ),
    ]),
  );
  let decimal = false;
  return {
    onRead: (table: string, column: string, schema = 'main') => {
      if (fields.get(key(schema, table))?.has(column.toLowerCase())) decimal = true;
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
  onRead?: (physicalTable: string, field: string, schema?: string) => void,
  remote?: OperatorRemoteRead | readonly OperatorRemoteRead[],
): T {
  const requested: readonly OperatorRemoteRead[] = remote
    ? Array.isArray(remote)
      ? remote
      : [remote as OperatorRemoteRead]
    : [];
  // SQLite authorizes expanded view reads as well as the view's projection.
  // Only declared relations/fields in the same connection may participate;
  // stored view SQL is not a grant to arbitrary snapshot tables or columns.
  const remotes = [...requested];
  for (const source of requested) {
    const owner = document.tables.find(
      (table) =>
        table.attributes.DB &&
        subDbSchema(document.id, table.attributes.DB) === source.schema &&
        (table.attributes.ModuleID || table.id) === source.physical,
    );
    if (!owner) continue;
    const relations = new Map(
      db
        .prepare('PRAGMA ' + quote(source.schema) + '.table_list')
        .all()
        .map((row) => [String(row.name).toLowerCase(), String(row.type)]),
    );
    for (const table of document.tables.filter(
      (table) => table.attributes.DB === owner.attributes.DB,
    )) {
      const physical = table.attributes.ModuleID || table.id;
      // A view cannot smuggle an internal, virtual or shadow object past the
      // resolver's ordinary-table/view boundary merely by declaring its name.
      if (
        /^sqlite_/i.test(physical) ||
        !['table', 'view'].includes(relations.get(physical.toLowerCase()) ?? '')
      )
        continue;
      if (remotes.some((item) => item.schema === source.schema && item.physical === physical))
        continue;
      const fields = table.fields
        .filter(
          (field) =>
            !field.virtual &&
            (!field.attributes.PhysicalID || field.attributes.PhysicalID === field.id),
        )
        .map((field) => field.id);
      const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
      if (counter !== '*NONE' && !fields.includes(counter)) fields.push(counter);
      remotes.push({ schema: source.schema, physical, fields });
    }
  }
  const allowed = new Map(
    (remotes.length ? [] : document.tables)
      .filter((t) => !t.attributes.DB)
      .map((t) => [
        physicalTable(db, document.id, t.id).toLowerCase(),
        new Set(t.fields.filter((f) => !f.virtual).map((f) => f.id.toLowerCase())),
      ]),
  );
  const counter = (table: (typeof document.tables)[number]) =>
    table.attributes.UpdateCounter || 'UPDCOUNTER';
  for (const table of (remotes.length ? [] : document.tables).filter(
    (item) => !item.attributes.DB,
  )) {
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
    'xtea_timestamp_key',
    ...sqlNativeFunctionNames(),
    ...sqlQueryAggregateNames,
    'xtea_fixed_char_key',
    'xtea_fixed_scalar_error',
    'xtea_fixed_unique',
    'xtea_fixed_unique_value',
    'xtea_derby_integer',
    'xtea_derby_decimal',
    'xtea_derby_double',
    'xtea_derby_double_key',
    'xtea_derby_length',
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
  return withSqlPolicy(
    db,
    (code, arg1, arg2, schema) => {
      if (code === constants.SQLITE_SELECT || code === constants.SQLITE_RECURSIVE)
        return constants.SQLITE_OK;
      if (
        code === constants.SQLITE_READ &&
        schema === null &&
        arg1 &&
        permittedCtes.has(arg1.toLowerCase())
      )
        return constants.SQLITE_OK;
      if (code === constants.SQLITE_READ && schema && arg1) {
        const target = remotes.find(
          (item) => schema === item.schema && arg1.toLowerCase() === item.physical.toLowerCase(),
        );
        if (target) {
          if (!arg2 || target.fields.some((field) => field.toLowerCase() === arg2.toLowerCase())) {
            if (arg2) onRead?.(arg1, arg2, schema);
            return constants.SQLITE_OK;
          }
          return constants.SQLITE_DENY;
        }
      }
      if (
        code === constants.SQLITE_READ &&
        (schema === 'main' || (schema === null && !arg2)) &&
        arg1 &&
        allowed.has(arg1.toLowerCase())
      ) {
        const cols = allowed.get(arg1.toLowerCase())!;
        if (!arg2 || cols.has(arg2.toLowerCase())) {
          if (arg2) onRead?.(arg1, arg2, 'main');
          return constants.SQLITE_OK;
        }
        return constants.SQLITE_DENY;
      }
      if (
        code === constants.SQLITE_FUNCTION &&
        safeFunctions.has((arg2 ?? arg1 ?? '').toLowerCase())
      )
        return constants.SQLITE_OK;
      return constants.SQLITE_DENY;
    },
    run,
  );
}
