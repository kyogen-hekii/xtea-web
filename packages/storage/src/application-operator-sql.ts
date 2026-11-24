import { constants, type DatabaseSync } from 'node:sqlite';
import { withSqlPolicy } from './connection-sql-policy';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { resolveSubDbTable, subDbSchema } from './subdb';
import {
  transformGeneratedOperatorRead,
  transformTypedOperatorSql,
} from './application-operator-typed-sql';
import type { SqlInput } from './application-operator-input';
import { assertGuestOperatorFunctions } from './application-sql';
import { sqlNativeFunctionNames } from './sql-native-functions';
import { sqlQueryAggregateNames } from './sql-query-aggregates';
import { terminalHostError } from './errors';

/** Lex and transform a SELECT relation graph; SQLite validates expressions and resolves columns. */
function tokenize(text: string): string[] {
  const tokens: string[] = [];
  const token =
    /\s+|[xX]'[0-9a-fA-F]*'|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[(?:[^\]]|\]\])*\]|[\p{L}_][\p{L}\p{N}_]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|<=|>=|<>|!=|\|\||[-+*/%<>=(),.]|./gu;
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

/** The named APIs deliberately accept a column list, not SQL expressions.
 * Parse the guest fragment for limits and byte provenance before applying
 * that legacy grammar. Legacy (A)/(D) suffixes are length-preserving edits. */
export function preflightOperatorOrder(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  text: string,
  checkComparability = false,
) {
  const prefix = `SELECT 1 FROM ${quote(table.id)} ORDER BY `;
  transformTypedOperatorSql(document, prefix + text, undefined, false, undefined, {
    input: { kind: 'order', text, statementOffset: prefix.length },
    normalize: (tokens) => {
      const parts = text.split('');
      for (const [i, token] of tokens.entries()) {
        const offset = token.offset - prefix.length;
        if (token.text === ';') parts[offset] = ',';
        if (
          token.text === '(' &&
          /^[AD]$/i.test(tokens[i + 1]?.text ?? '') &&
          tokens[i + 2]?.text === ')' &&
          (!tokens[i + 3] || [',', ';'].includes(tokens[i + 3]!.text))
        )
          parts.fill(' ', offset, tokens[i + 2]!.offset - prefix.length + 1);
      }
      return prefix + parts.join('');
    },
    validate: (sql) => {
      assertGuestOperatorFunctions(db, prefix + text);
      tokenize(sql);
    },
    scanOnly: !checkComparability,
    syntax: () => {
      throw new Error('TableOperator SQL: 並べ替えには物理項目を指定してください。');
    },
  });
}

/** Only the shared type translator can produce this plan input. */
class TranslatedReadSql {
  private constructor(
    readonly text: string,
    readonly decimalByName: Set<string>,
    readonly decimalByPosition: boolean[],
  ) {}

  private static compile(
    transform: (
      projection: (named: ReadonlyMap<string, string>, ordinal: string[]) => void,
    ) => string,
  ) {
    const names = new Set<string>();
    const positions: boolean[] = [];
    const text = transform((named, ordinal) => {
      for (const [name, kind] of named) if (kind === 'decimal') names.add(name);
      for (const kind of ordinal) positions.push(kind === 'decimal');
    });
    return new TranslatedReadSql(text, names, positions);
  }

  static guest(
    db: DatabaseSync,
    document: ModelDocument,
    tables: ReadonlyMap<string, ModelTable>,
    text: string,
    input: SqlInput,
  ) {
    return TranslatedReadSql.compile((projection) =>
      transformTypedOperatorSql(document, text, tables, false, undefined, {
        input,
        projection,
        validate: () => {
          assertGuestOperatorFunctions(db, text);
          const tokens = tokenize(text.trim());
          if (!['SELECT', 'WITH'].includes(word(tokens[0])))
            throw new Error('TableOperator SQL: SELECT読取のみ対応します。');
        },
      }),
    );
  }

  static generated(text: string, tables: ReadonlyMap<string, ModelTable>, fixedWhere?: string) {
    return TranslatedReadSql.compile((projection) => {
      const typed = transformGeneratedOperatorRead(text, tables, projection);
      // The reference FixedWhere independently passed the Derby predicate compiler.
      return fixedWhere ? typed + ' AND (' + fixedWhere + ')' : typed;
    });
  }
}

export type OperatorRemoteRead = { schema: string; physical: string; fields: string[] };
type ResolvedRemoteRead = OperatorRemoteRead & { table: ModelTable };

/** Definition + binding metadata for guest SQL typing (FIX-1124b 1a: also the
 * classifier's read of already-verified policy information; no physical
 * resolution and no attach). */
export function operatorTables(
  db: DatabaseSync,
  document: ModelDocument,
): ReadonlyMap<string, ModelTable> {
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
  return tables;
}

export function compileOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  input: SqlInput = { kind: 'read', text },
) {
  const tables = operatorTables(db, document);
  // User SQL must pass the typed transformation. Unparsed SQL never reaches
  // SQLite, even when its physical tables would otherwise be authorized.
  return resolveTranslatedOperatorRead(
    db,
    document,
    TranslatedReadSql.guest(db, document, tables, text, input),
    tables,
  );
}

export function compileGeneratedOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  fixedWhere?: string,
) {
  const tables = operatorTables(db, document);
  const translated = TranslatedReadSql.generated(text, tables, fixedWhere);
  return {
    typedText: translated.text,
    query: resolveTranslatedOperatorRead(db, document, translated, tables),
  };
}

/** FIX-1124b 1a (review r2): definition-level relation references of a guest
 * statement, for the construction classifier's authorization layer. Collects
 * every FROM/JOIN/INTO relation and a leading UPDATE target, honoring CTE
 * names (including nested/shadowed WITH), quoted identifiers and subquery
 * scopes; string literals are single lexer tokens and never contribute a
 * reference. Read-only and best-effort: a statement the shared lexer refuses
 * (comments, stacked statements, parameters) yields no relations. No physical
 * resolution, no attach. */
export function guestOperatorRelations(text: string): string[] {
  let tokens: string[];
  try {
    tokens = tokenize(text);
  } catch {
    return [];
  }
  const relations: string[] = [];
  const cteScopes: Set<string>[] = [new Set()];
  const clauseEnds = new Set([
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
    'ON',
    'USING',
    'SET',
    'VALUES',
    'SELECT',
    'WITH',
    'AS',
    'JOIN',
    'LEFT',
    'RIGHT',
    'FULL',
    'INNER',
    'CROSS',
    'NATURAL',
  ]);
  // WITH [RECURSIVE] name [(columns)] AS [(NOT MATERIALIZED)] (query), ...
  const collectCteNames = (at: number) => {
    let i = word(tokens[at]) === 'RECURSIVE' ? at + 1 : at;
    while (i < tokens.length) {
      if (!identifier(tokens[i])) break;
      const name = idText(tokens[i]!).toUpperCase();
      i++;
      if (tokens[i] === '(') {
        for (let depth = 1; depth && ++i < tokens.length;) {
          if (tokens[i] === '(') depth++;
          if (tokens[i] === ')') depth--;
        }
        if (i >= tokens.length) break;
      }
      if (word(tokens[i]) !== 'AS') break;
      i++;
      if (word(tokens[i]) === 'NOT') i++;
      if (word(tokens[i]) === 'MATERIALIZED') i++;
      if (tokens[i] !== '(') break;
      cteScopes.at(-1)!.add(name);
      i++;
    }
  };
  let expect = false;
  let fromMode = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    const w = word(t);
    if (t === '(') {
      cteScopes.push(new Set());
      expect = false;
      fromMode = false;
      continue;
    }
    if (t === ')') {
      if (cteScopes.length > 1) cteScopes.pop();
      expect = false;
      fromMode = false;
      continue;
    }
    if (w === 'WITH') {
      collectCteNames(i + 1);
      continue;
    }
    if (w === 'FROM' || w === 'JOIN' || w === 'INTO') {
      expect = true;
      fromMode = w === 'FROM';
      continue;
    }
    if (i === 0 && w === 'UPDATE') {
      expect = true;
      continue;
    }
    if (fromMode && t === ',') {
      expect = true;
      continue;
    }
    if (expect) {
      if (identifier(t) && tokens[i + 1] !== '.') {
        const name = idText(t).toUpperCase();
        if (!cteScopes.some((scope) => scope.has(name))) relations.push(name);
        expect = false;
      } else if (t !== '(' || clauseEnds.has(w)) {
        expect = false;
        fromMode = false;
      }
      continue;
    }
  }
  return relations;
}

function resolveTranslatedOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  translated: TranslatedReadSql,
  tables = operatorTables(db, document),
) {
  const tokens = tokenize(translated.text);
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
  const { decimalByName, decimalByPosition } = translated;
  return { sql, sources, ctes: [...ctes], remote, decimalByName, decimalByPosition };
}

export function observeUnparsedDecimalReads(
  db: DatabaseSync,
  document: ModelDocument,
  remote: readonly ResolvedRemoteRead[] = [],
  compareCharacters = false,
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
          .filter((field) =>
            [
              'DECIMAL',
              'NUMERIC',
              ...(compareCharacters
                ? ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR']
                : []),
            ].includes(field.type),
          )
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
      if (decimal) {
        const error = new Error(
          'TableOperator SQL: このSQLite方言のDECIMAL/文字列式を解析できません。精度・空白補完比較を失う実行は拒否しました。',
        );
        throw error;
      }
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
    'xtea_operator_scalar_error',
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
