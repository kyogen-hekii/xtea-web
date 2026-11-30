import { constants, type DatabaseSync } from 'node:sqlite';
import { withSqlPolicy } from './connection-sql-policy';
import type { ModelDocument, ModelTable } from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { terminalHostError } from './errors';
import { resolveSubDbTable, subDbSchema } from './subdb';
import { sqliteIdentifierKey, subDbPhysicalColumn } from './subdb-column-mapping';
import {
  operatorReadRelationOffsets,
  compileTypedOperatorLayout,
  parseTypedOperatorTree,
  transformGeneratedOperatorRead,
  transformTypedOperatorSql,
  type AdmittedOperatorRead,
  type AuthoredOperatorCall,
  type AuthoredOperatorQuery,
} from './application-operator-typed-sql';
import {
  operatorDefinitionTables,
  operatorRefusal,
  operatorRefusalKind,
  operatorRelationKey,
  operatorStatementRefusal,
  OperatorSqlSyntax,
  rejectOperatorSyntax,
  visitOperatorStatement,
  withGuestOperatorSql,
  type SqlInput,
  type SqlNode,
  type SqlToken,
} from './application-operator-input';
import {
  assertGuestOperatorFunctions,
  guestOperatorFunctionNames,
  guestOperatorFunctionRefusal,
} from './application-sql';
import {
  compileDefinitionOperatorWrite,
  parseOperatorWrite,
  preflightWriteExpressions,
} from './application-operator-write-sql';
import { sqlNativeFunctionNames } from './sql-native-functions';
import { sqlQueryAggregateNames } from './sql-query-aggregates';
import { credentialSqlColumns, probeCredentialRead } from './connection-sql-policy';
import type { BoundOperatorRead } from './application-operator-bound';
import {
  fromSpelling,
  type OperatorFromRoute,
  type OperatorRenderScope,
} from './application-operator-layout';

function rejectReadText(message: string): never {
  throw new Error(message);
}

/** Lex and transform a SELECT relation graph; SQLite validates expressions and resolves columns. */
function tokenize(text: string, refuse = rejectReadText): string[] {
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
      return refuse('TableOperator SQL: 複数文・コメント・外部パラメータは使用できません。');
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
      return refuse('TableOperator SQL: コメントは使用できません。');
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

function validateOperatorRead(text: string, refuse = rejectReadText) {
  const tokens = tokenize(text.trim(), refuse);
  if (!['SELECT', 'WITH'].includes(word(tokens[0])))
    refuse('TableOperator SQL: SELECT読取のみ対応します。');
}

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

type AdmittedReadCompilation = AdmittedOperatorRead & {
  tables: ReadonlyMap<string, ModelTable>;
  functionNames: ReadonlySet<string>;
};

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
    input: SqlInput | AdmittedReadCompilation,
    lowerDecimalReal: boolean,
    statementAdmission: boolean | 'runtime',
    selectedDatabase?: string,
  ) {
    return TranslatedReadSql.compile((projection) =>
      transformTypedOperatorSql(document, text, tables, false, undefined, {
        ...('tree' in input ? { admitted: input } : { input }),
        projection,
        lowerDecimalReal,
        inspect: statementAdmission
          ? (tree, tokens) => {
              authorizeOperatorConstruction(
                () => guestOperatorFunctionNames(db),
                tree.ast,
                tables,
                tokens,
                0,
                tree,
                { db, document, selectedDatabase, installed: statementAdmission === 'runtime' },
              );
            }
          : undefined,
        validate: () => {
          // Newly registered query helpers all use the reserved XTEA_
          // namespace. A snapshot plus that namespace gives the same check.
          assertGuestOperatorFunctions(db, text, 'tree' in input ? input.functionNames : undefined);
          validateOperatorRead(text);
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

/** Definition + installed binding aliases for public read typing. */
function operatorTables(
  db: DatabaseSync,
  document: ModelDocument,
): ReadonlyMap<string, ModelTable> {
  // Bind installed physical names to the same definition as logical table IDs.
  // Evaluator diagnostic SQL uses the physical name; both routes must receive
  // identical DECIMAL typing before either SQLite preparation or execution.
  const tables = operatorDefinitionTables(document, 'reject');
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

/** The admitted-tree caller supplies catalog snapshots and stops before physical resolution. */
export function compileOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  admitted: AdmittedReadCompilation,
): void;
export function compileOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  input?: SqlInput,
  lowerDecimalReal?: boolean,
  statementAdmission?: boolean | 'runtime',
  selectedDatabase?: string,
): ReturnType<typeof resolveTranslatedOperatorRead>;
export function compileOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  input: SqlInput | AdmittedReadCompilation = { kind: 'read', text },
  lowerDecimalReal = false,
  statementAdmission: boolean | 'runtime' = false,
  selectedDatabase?: string,
) {
  const tables = 'tree' in input ? input.tables : operatorTables(db, document);
  const translated = TranslatedReadSql.guest(
    db,
    document,
    tables,
    text,
    input,
    lowerDecimalReal,
    statementAdmission,
    selectedDatabase,
  );
  if ('tree' in input) return;
  return resolveTranslatedOperatorRead(db, document, translated, tables);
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

function protectedOperatorRoot(name: string) {
  return /^(?:sqlite|xtea)_/i.test(name);
}

export function assertOperatorDefinitionRoot(name: string, resolved: boolean, offset?: number) {
  if (!resolved && protectedOperatorRoot(name))
    operatorRefusal(
      'authorization',
      'TableOperator SQL: 保護された内部表 ' +
        name +
        ' は指定できません' +
        (offset === undefined ? '。' : `（位置 ${offset + 1}）。`),
    );
}

type AuthorizationSource = {
  original: (offset: number) => number;
  tree?: AdmittedOperatorRead['tree'];
  span?: AuthoredOperatorQuery;
  fromOffsets?: WeakMap<SqlNode, number>;
};

/** Relations and calls are proved by AST nodes/scopes or by the normalizer
 * that masked an authored call. Tokens just supply spelling and offsets for
 * the remaining AST calls; compiler-inserted markers are not authored calls. */
function authorizeOperatorConstruction(
  registeredFunctions: () => ReadonlySet<string>,
  ast: SqlNode,
  tables: ReadonlyMap<string, ModelTable>,
  tokens: readonly SqlToken[],
  leading: number,
  tree?: AdmittedOperatorRead['tree'],
  statement?: {
    db: DatabaseSync;
    document: ModelDocument;
    selectedDatabase?: string;
    installed: boolean;
    derbyLayout?: true;
  },
) {
  // Snapshot fallback evidence from the unmodified authored tree. A complete
  // Derby layout instead authorizes its occurrence-scoped physical read set.
  const inspectFields = !!statement;
  const implicitLayoutJoin =
    statement?.derbyLayout &&
    [...(tree?.source.layoutBlocks.values() ?? [])].some(({ joins }) =>
      joins.some(({ natural }) => natural),
    );
  let selected = statement?.selectedDatabase;
  const sources = new Set<ModelTable>();
  const restricted = new Set<string>();
  const fields = new Set<string>();
  let implicitJoin = !!implicitLayoutJoin;
  let layoutDatabase: string | undefined;
  const locations = new Map<string, { name: string; offset: number }[]>();
  const atOffset = new Map<number, { name: string; offset: number }>();
  for (const [i, token] of tokens.entries()) {
    if (tokens[i + 1]?.text !== '(') continue;
    const name = token.text.startsWith("'")
      ? token.text.slice(1, -1).replaceAll("''", "'")
      : idText(token.text);
    const call = { name, offset: token.offset };
    const key = operatorRelationKey(name);
    const offsets = locations.get(key);
    if (offsets) offsets.push(call);
    else locations.set(key, [call]);
    atOffset.set(token.offset, call);
  }
  const calls = new Map<number, AuthoredOperatorCall>();
  const rememberCalls = (source: AuthorizationSource) => {
    const base = source.span?.offset ?? 0;
    for (const { name, offset } of source.tree?.source.maskedCalls ?? [])
      calls.set(base + offset, { name, offset: base + offset });
  };
  const inSpan = (offset: number, span?: AuthoredOperatorQuery) =>
    !span || (offset >= span.offset && offset < span.offset + span.text.length);
  const relationOffset = (relation: SqlNode, source: AuthorizationSource) => {
    if (!source.span) return undefined; // Preserve the existing whole-statement diagnostics.
    const offset = source.fromOffsets?.get(relation);
    return offset === undefined ? source.span.offset : source.span.offset + offset;
  };
  const root: AuthorizationSource = {
    original: (offset) => (tree ? tree.source.original(offset) : leading + offset),
    tree,
  };
  rememberCalls(root);
  visitOperatorStatement(
    ast,
    root,
    (relation, cte, source) => {
      if (relation.db != null) {
        const offset = relationOffset(relation, source);
        operatorRefusal(
          'authorization',
          'TableOperator SQL: 定義された単一DBのテーブルIDのみ指定できます' +
            (offset === undefined ? '。' : `（位置 ${offset + 1}）。`),
        );
      }
      const name = operatorRelationKey(relation.table);
      if (!cte && !tables.has(name) && protectedOperatorRoot(name))
        assertOperatorDefinitionRoot(name, false, relationOffset(relation, source));
      if (!statement) return;
      if (inspectFields && typeof relation.join === 'string' && relation.join.includes('NATURAL'))
        implicitJoin = true;
      if (cte) return;
      const table = tables.get(name);
      if (!table)
        return operatorRefusal('authorization', 'TableOperator SQL: 未許可の参照テーブルです。');
      const database = table.attributes.DB ?? '';
      if (statement.derbyLayout) {
        if (layoutDatabase !== undefined && database !== layoutDatabase)
          throw crossDatabaseRead(table);
        layoutDatabase = database;
      } else if (selected !== undefined && database !== selected)
        return operatorRefusal(
          'authorization',
          statement.selectedDatabase === undefined
            ? 'TableOperator SQL: 異なるDBを含む問合せは実行できません: ' + table.id
            : 'TableOperator SQL: 構築時のDBと参照先DBが一致しません。',
        );
      if (statement.installed) selected = database;
      sources.add(table);
      if (inspectFields)
        for (const field of credentialSqlColumns(statement.db, statement.document.id, table.id))
          restricted.add(field);
    },
    (node, source, visit) => {
      if (inspectFields) {
        const field =
          node.type === 'column_ref'
            ? node.column
            : node.type === 'double_quote_string' || node.type === 'default'
              ? node.value
              : undefined;
        if (typeof field === 'string') fields.add(field.toLowerCase());
      }
      if (node.type !== 'function' && node.type !== 'aggr_func') return;
      const name = operatorRelationKey(node.name?.name?.at(-1)?.value ?? node.name);
      const normalized = source.tree?.source;
      for (const query of normalized?.maskedFrameQueries?.get(name) ?? []) {
        const offset = (source.span?.offset ?? 0) + query.offset;
        // The original statement was already byte/depth guarded. Parse only
        // this erased operand, never the complete statement a second time.
        let fragment;
        try {
          fragment = parseTypedOperatorTree(
            query.text,
            undefined,
            (error) => rejectOperatorSyntax(error.message),
            [],
          );
          if (Array.isArray(fragment.ast) || fragment.ast.type !== 'select')
            rejectOperatorSyntax('TableOperator SQL: SELECT読取のみ対応します。');
        } catch (error) {
          if (!(error instanceof OperatorSqlSyntax)) throw error;
          // Execute cannot map a typed refusal across an opaque query span.
          // Construction has no execute outcome; continue inspecting its
          // admitted outer tree and follow the first public compiler refusal.
          if (statement)
            operatorRefusal(
              'authorization',
              `TableOperator SQL: 窓枠の副問合せの参照を確認できません（位置 ${offset + 1}）。`,
            );
          continue;
        }
        const child: AuthorizationSource = {
          tree: fragment,
          span: { text: query.text, offset },
          fromOffsets: operatorReadRelationOffsets(fragment),
          original: (at) => offset + fragment.source.original(at),
        };
        rememberCalls(child);
        visit(fragment.ast, child); // Inherit the marker's CTE scope, not a new root.
      }
      if (normalized?.maskedAggregateNodes?.has(node)) return;
      const candidates = locations.get(name);
      if (!candidates) return;
      const start = node.loc?.start.offset;
      const from = source.fromOffsets?.get(node);
      const offset = Number.isInteger(start)
        ? source.original(start)
        : from === undefined
          ? undefined
          : (source.span?.offset ?? 0) + from;
      const at = offset === undefined ? undefined : atOffset.get(offset);
      const call =
        at && operatorRelationKey(at.name) === name
          ? at
          : candidates.find(({ offset }) => inSpan(offset, source.span));
      if (call) calls.set(call.offset, call);
    },
  );
  if (
    statement?.derbyLayout &&
    statement.selectedDatabase !== undefined &&
    layoutDatabase !== undefined &&
    layoutDatabase !== statement.selectedDatabase
  )
    throw new Error('TableOperator SQL: 構築時のDBと参照先DBが一致しません。');
  const refusal = guestOperatorFunctionRefusal(
    [...calls.values()].sort((a, b) => a.offset - b.offset),
    registeredFunctions,
  );
  if (refusal) operatorRefusal('authorization', refusal);
  function authorizeFields(installed: boolean) {
    if (!statement) return;
    if (
      restricted.size &&
      (implicitJoin || fields.has('*') || [...restricted].some((field) => fields.has(field)))
    )
      operatorRefusal('authorization', 'TableOperator SQL: 保護された項目は指定できません。');
    if (!installed) return;
    // A failed typed compile has no SQLite plan to prepare. Prove its base
    // grants from the installed schema instead. Check authored identifier
    // tokens too, since frame normalization can erase operands (including
    // USING names and references inside frame bounds). This is conservative
    // for ambiguous column/alias spellings, not a grant based on spelling.
    const identifiers = new Set(
      tokens.flatMap(({ text }) => (identifier(text) ? [idText(text).toLowerCase()] : [])),
    );
    if (!sources.size)
      operatorRefusal('authorization', 'TableOperator SQL: 定義された参照テーブルが必要です。');
    if ([...restricted].some((column) => identifiers.has(column)))
      operatorRefusal('authorization', 'TableOperator SQL: 保護された項目は指定できません。');
    const bindings = new Set<string>();
    for (const table of sources) {
      const { db, document } = statement;
      const remote = table.attributes.DB ? resolveSubDbTable(db, document, table) : undefined;
      const physical = remote?.physical ?? physicalTable(db, document.id, table.id);
      const schema = remote?.schema ?? 'main';
      const binding = JSON.stringify([schema, physical.toLowerCase()]);
      if (bindings.has(binding))
        operatorRefusal(
          'authorization',
          'TableOperator SQL: 同じ物理表の参照定義が重複しています。',
        );
      bindings.add(binding);
      const relation = db.prepare(`PRAGMA ${quote(schema)}.table_list(${quote(physical)})`).get();
      const columns = db.prepare(`PRAGMA ${quote(schema)}.table_xinfo(${quote(physical)})`).all();
      const visible = new Set(
        table.fields.filter((field) => !field.virtual).map((field) => field.id.toLowerCase()),
      );
      const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
      if (counter !== '*NONE') visible.add(counter.toLowerCase());
      const installed = new Set(
        remote?.mapped
          ? remote.columns.map((column) => column.toLowerCase())
          : columns.map((column) => String(column.name).toLowerCase()),
      );
      if (
        !installed.size ||
        table.fields.some((field) => !field.virtual && !installed.has(field.id.toLowerCase()))
      )
        operatorRefusal(
          'authorization',
          'TableOperator SQL: 参照テーブルの物理項目を確認できません。',
        );
      // A remote view's declared projection has already been authorized by
      // resolveSubDbTable. A main binding cannot grant a backing view's reads.
      if (relation?.type !== 'table' && !remote?.view)
        operatorRefusal(
          'authorization',
          'TableOperator SQL: 参照テーブルの物理項目を確認できません。',
        );
      for (const column of installed)
        if (!visible.has(column) && (implicitJoin || fields.has('*') || identifiers.has(column)))
          operatorRefusal('authorization', 'TableOperator SQL: 定義外の物理項目は参照できません。');
      if (
        relation?.type === 'table' &&
        !relation.wr &&
        ['rowid', '_rowid_', 'oid'].some((id) => identifiers.has(id) && !visible.has(id))
      )
        operatorRefusal(
          'authorization',
          'TableOperator SQL: 定義外の物理行識別子は参照できません。',
        );
    }
  }
  if (statement?.derbyLayout) return () => authorizeFields(true);
  authorizeFields(!!statement?.installed);
}

export class PublicOperatorConstructionError extends Error {}

/** Resource admission and scoped authorization before the native decision.
 * Only a constructor success feeds the already-parsed tree to public typing. */
export function inspectGuestOperatorConstruction<T extends { outcome: string }>(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  construct: (withSource?: { table: string }) => T,
  publicRaw = false,
): T {
  // SQL whitespace, not the Java constructor's exact space-delimited prefix.
  const write = /^\s*(INSERT|UPDATE|DELETE)\b/i.exec(text)?.[1]?.toLowerCase();
  const leading = text.length - text.trimStart().length;
  let functionNames: ReadonlySet<string> | undefined;
  const registeredFunctions = () => (functionNames ??= guestOperatorFunctionNames(db));
  let constructed: T | undefined;
  try {
    return withGuestOperatorSql(
      { kind: write ? 'write' : 'read', text },
      (tokens) => {
        if (write) return { ast: parseOperatorWrite(text, write, rejectOperatorSyntax), tokens };
        const verb = word(tokens[0]?.text);
        if (publicRaw && !['SELECT', 'WITH'].includes(verb))
          throw new PublicOperatorConstructionError(
            'TableOperator SQL: SELECT読取のみ対応します。',
          );
        validateOperatorRead(text, rejectOperatorSyntax);
        const parsed = parseTypedOperatorTree(
          text,
          undefined,
          () => rejectOperatorSyntax('TableOperator SQL: SQL式を解析できません。'),
          [],
        );
        if (Array.isArray(parsed.ast) || parsed.ast.type !== 'select')
          rejectOperatorSyntax('TableOperator SQL: SELECT読取のみ対応します。');
        return { ast: parsed.ast, parsed, tokens };
      },
      ({ ast, parsed }, tokens) => {
        if (write) preflightWriteExpressions(ast);
        authorizeOperatorConstruction(
          registeredFunctions,
          ast,
          operatorDefinitionTables(document, 'last'),
          tokens,
          leading,
          parsed,
        );
      },
      ({ ast, parsed, tokens }) => {
        const withRead = publicRaw && parsed && word(tokens[0]?.text) === 'WITH';
        const native = withRead ? undefined : construct();
        if (native && native.outcome !== 'constructed') return native;
        constructed = native;
        if (parsed) {
          // Use the public alias binding, then supply metadata only. The
          // admitted public compiler does not use the connection at all.
          const tables = operatorTables(db, document);
          compileOperatorRead(db, document, text, {
            tree: parsed,
            tokens,
            tables,
            functionNames: tokens.some((token) => token.text === '(')
              ? registeredFunctions()
              : new Set(),
          });
          if (withRead) return construct({ table: '' });
        } else compileDefinitionOperatorWrite(document, text, write!, ast, tokens);
        return native!;
      },
    );
  } catch (error) {
    if (error instanceof OperatorSqlSyntax) return construct();
    // Only a marked first refusal is constructor evidence. The shared stack
    // guard has already tagged any resource error; never search past an error.
    if (constructed && error instanceof Error && !operatorRefusalKind(error)) return constructed;
    throw error;
  }
}

type OperatorRouteResolver = (name: string) => OperatorFromRoute;

// This is the same pass used for a statement and for a render-only legacy
// expression. FROM sites and the qualifier chains never travel in SQL data.
function renderReadTokens(
  text: string,
  resolve: OperatorRouteResolver,
  outer: readonly OperatorRenderScope[],
  statement: boolean,
) {
  const tokens = tokenize(text);
  if (statement && !['SELECT', 'WITH'].includes(word(tokens[0])))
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
  const scopes: {
    from: boolean;
    expect: boolean;
    names: Map<string, string | null>;
    ctes: Set<string>;
    joinGroup?: boolean;
  }[] = [{ from: false, expect: false, names: new Map(), ctes: new Set() }];
  const qualifiers: { index: number; scopes: readonly OperatorRenderScope[] }[] = [];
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
    if (tokens[i + 1] === '.' && identifier(t))
      qualifiers.push({ index: i, scopes: [...outer, ...scopes] });
    if (!scope.expect) continue;
    if (!identifier(t) || tokens[i + 1] === '.')
      throw new Error('TableOperator SQL: 定義された単一DBのテーブルIDのみ指定できます。');
    const name = idText(t).toUpperCase();
    const route =
      scopes.some((query) => query.ctes.has(name)) || outer.some((query) => query.ctes.has(name))
        ? undefined
        : resolve(idText(t));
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
    const rendered = route && fromSpelling(route, !!alias);
    if (rendered) tokens[i] = rendered.root;
    scope.names.set(alias ?? name, rendered?.qualifier ?? null);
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
  if (statement && !tokens.some((token) => word(token) === 'SELECT'))
    throw new Error('TableOperator SQL: SELECTが必要です。');
  return { sql: tokens.join(' '), ctes: [...ctes] };
}

/** Render-only adapter. The caller supplies the enclosing FROM bindings. */
export function renderOperatorReadExpression(
  text: string,
  resolve: OperatorRouteResolver,
  outer: readonly OperatorRenderScope[],
) {
  return renderReadTokens(text, resolve, outer, false).sql;
}

function operatorReadRoutes(
  db: DatabaseSync,
  document: ModelDocument,
  tables: ReadonlyMap<string, ModelTable>,
) {
  const sources: string[] = [];
  const remote: ResolvedRemoteRead[] = [];
  const mappedRoots = new Map<string, ReturnType<typeof resolveSubDbTable>>();
  let connection: string | undefined;
  const resolve = (name: string) => {
    const table = tables.get(name.toUpperCase());
    if (!table)
      throw new Error('TableOperator SQL: 定義されていないテーブル/外部依存です: ' + name);
    const target = table.attributes.DB || '';
    if (connection !== undefined && connection !== target) throw crossDatabaseRead(table);
    connection = target;
    sources.push(table.id);
    if (!target) {
      const physical = physicalTable(db, document.id, table.id);
      return { root: quote(physical), schema: 'main', physical };
    }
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
      if (ref.mapped) mappedRoots.set(table.id, ref);
      resolved = { schema: ref.schema, physical: ref.physical, fields: ref.fields, table };
      remote.push(resolved);
    }
    const mapped = mappedRoots.get(table.id);
    return {
      root: mapped?.from ?? quote(resolved.schema) + '.' + quote(resolved.physical),
      projectedColumns: mapped?.columns,
      implicitQualifier: quote(table.id),
      schema: resolved.schema,
      physical: resolved.physical,
    };
  };
  return { resolve, sources, remote };
}

function crossDatabaseRead(table: ModelTable) {
  return new Error('TableOperator SQL: 異なるDBを含む問合せは実行できません: ' + table.id);
}

function resolveTranslatedOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  translated: TranslatedReadSql,
  tables = operatorTables(db, document),
) {
  const { resolve, sources, remote } = operatorReadRoutes(db, document, tables);
  const rendered = renderReadTokens(translated.text, resolve, [], true);
  if (!sources.length) throw new Error('TableOperator SQL: 定義された参照テーブルが必要です。');
  const { decimalByName, decimalByPosition } = translated;
  return { ...rendered, sources, remote, decimalByName, decimalByPosition };
}

/** Unexposed layout compiler. Release only an authorized plan or a
 * source-proven diagnostic, never executable SQL for a rejected layout. */
export function compileDerbyOperatorRead(
  db: DatabaseSync,
  document: ModelDocument,
  text: string,
  input: SqlInput = { kind: 'read', text },
  inspection?: BoundOperatorRead,
  statement?: { selectedDatabase?: string; lowerDecimalReal?: boolean; verifyAll?: boolean },
) {
  const tables = operatorTables(db, document);
  const routes = operatorReadRoutes(db, document, tables);
  const physical = new Map<ModelTable, OperatorFromRoute>();
  const reads = new Map<OperatorFromRoute, Set<string>>();
  const route = (name: string) => {
    const table = tables.get(name.toUpperCase());
    const known = table && physical.get(table);
    if (known) return known;
    const target = routes.resolve(name);
    const columns =
      target.projectedColumns ??
      db
        .prepare(`PRAGMA ${quote(target.schema)}.table_xinfo(${quote(target.physical)})`)
        .all()
        .filter((column) => Number(column.hidden) !== 1)
        .map((column) => String(column.name));
    if (!columns.length) throw Error('TableOperator SQL: 読取りスキーマを解決できません。');
    const installed = { ...target, columns };
    physical.set(table!, installed);
    return installed;
  };
  // The render-only legacy view can refer to a differently exposed alias;
  // it is not part of the set of reads authorized for execution.
  const legacy = operatorReadRoutes(db, document, tables);
  const legacyHost = {
    route,
    legacyRoute: legacy.resolve,
    renderName: (expr: string, scopes: readonly OperatorRenderScope[]) =>
      renderOperatorReadExpression(expr, legacy.resolve, scopes),
    read: (target: OperatorFromRoute, fields: readonly string[]) => {
      const requested = reads.get(target) ?? new Set<string>();
      for (const field of fields) requested.add(field);
      reads.set(target, requested);
    },
  };
  const authorizeReads = (hasOrdinaryPlan: boolean) => {
    // Trusted metadata-only probes check installed fields, view dependencies
    // and credentials. No target SQL is prepared, even for invalid queries.
    if (!reads.size) return;
    const credential = { denied: false };
    try {
      withOperatorReadAuthorization(
        db,
        document,
        () =>
          probeCredentialRead(db, credential, () => {
            for (const [target, fields] of reads)
              db.prepare(
                `SELECT ${[...fields].map((field) => 'source.' + quote(field)).join(', ') || '1'} FROM ${target.root} AS source`,
              );
          }),
        [],
        undefined,
        routes.remote,
      );
    } catch (error) {
      // Legacy guest code can catch a denied credential read. Keep the denial
      // itself, with no rows or −1. A failed proof for a rejected/opaque layout
      // is still terminal and cannot be replaced by a statement diagnostic.
      if (!statement || (hasOrdinaryPlan && credential.denied)) throw error;
      // Failed proof of authority outranks a bound lookup/layout diagnostic.
      throw terminalHostError(
        new Error(
          `TableOperator SQL: 列型を解決できません: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        ),
      );
    }
  };
  const names = new Set<string>();
  const positions: boolean[] = [];
  let layout;
  let authorizeIncompleteRead: (() => void) | undefined;
  try {
    layout = compileTypedOperatorLayout(
      text,
      input,
      tables,
      legacyHost,
      () => {
        assertGuestOperatorFunctions(db, text);
        validateOperatorRead(text);
      },
      (tree, tokens) => {
        authorizeIncompleteRead = authorizeOperatorConstruction(
          () => guestOperatorFunctionNames(db),
          tree.ast,
          tables,
          tokens,
          0,
          tree,
          statement && {
            db,
            document,
            selectedDatabase: statement.selectedDatabase,
            installed: false,
            derbyLayout: true,
          },
        );
        // Keep T1's fail-closed admission for an early refusal or a shape
        // whose normalization removes potential reads from the layout view.
        if (tree.source.erasesReadOperands) {
          authorizeIncompleteRead?.();
          authorizeIncompleteRead = undefined;
        }
      },
      (named, ordinal) => {
        for (const [name, kind] of named) if (kind === 'decimal') names.add(name);
        for (const kind of ordinal) positions.push(kind === 'decimal');
      },
      inspection,
      statement && {
        verifyAll: statement.verifyAll ?? true,
        lowerDecimalReal: statement.lowerDecimalReal,
      },
    );
    if (layout.incompleteReadSet) authorizeIncompleteRead?.();
  } catch (error) {
    if (operatorStatementRefusal(error)?.kind === 'source-illegal') authorizeIncompleteRead?.();
    throw error;
  } finally {
    authorizeReads(!!layout && !layout.diagnostic && !layout.incompleteReadSet);
  }
  if (!routes.sources.length)
    throw new Error('TableOperator SQL: 定義された参照テーブルが必要です。');
  if (layout.diagnostic)
    return {
      kind: 'source-illegal',
      diagnostic: layout.diagnostic,
      ordinals: layout.ordinals,
    } as const;
  const rendered = renderReadTokens(layout.text, route, [], true);
  return {
    kind: 'query',
    query: {
      ...rendered,
      sources: routes.sources,
      remote: routes.remote,
      decimalByName: names,
      decimalByPosition: positions,
    },
    ordinals: layout.ordinals,
  } as const;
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
          .map((field) =>
            (schema === 'main' ? field.id : subDbPhysicalColumn(field)).toLowerCase(),
          ),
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
        sqliteIdentifierKey(table.attributes.ModuleID || table.id) ===
          sqliteIdentifierKey(source.physical),
    );
    if (!owner) continue;
    const relations = new Map(
      db
        .prepare('PRAGMA ' + quote(source.schema) + '.table_list')
        .all()
        .map((row) => [sqliteIdentifierKey(String(row.name)), String(row.type)]),
    );
    const sameDatabase = document.tables.filter(
      (table) => table.attributes.DB === owner.attributes.DB,
    );
    for (const table of sameDatabase) {
      const physical = table.attributes.ModuleID || table.id;
      const key = sqliteIdentifierKey(physical);
      // A view cannot smuggle an internal, virtual or shadow object past the
      // resolver's ordinary-table/view boundary merely by declaring its name.
      if (
        /^sqlite_/i.test(physical) ||
        !['table', 'view'].includes(relations.get(key) ?? '') ||
        sameDatabase.filter(
          (item) => sqliteIdentifierKey(item.attributes.ModuleID || item.id) === key,
        ).length !== 1
      )
        continue;
      if (
        remotes.some(
          (item) => item.schema === source.schema && sqliteIdentifierKey(item.physical) === key,
        )
      )
        continue;
      const fields = table.fields.filter((field) => !field.virtual).map(subDbPhysicalColumn);
      const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
      if (
        counter !== '*NONE' &&
        !table.fields.some((field) => !field.virtual && field.id === counter) &&
        !fields.includes(counter)
      )
        fields.push(counter);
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
          (item) =>
            schema === item.schema &&
            sqliteIdentifierKey(arg1) === sqliteIdentifierKey(item.physical),
        );
        if (target) {
          if (
            !arg2 ||
            target.fields.some((field) => sqliteIdentifierKey(field) === sqliteIdentifierKey(arg2))
          ) {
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
