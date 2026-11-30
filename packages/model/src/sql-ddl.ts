import {
  modelTableSchema,
  newField,
  newTable,
  type ModelDocument,
  type ModelTable,
} from './application';

/** Shared parse-only SQL entry points; predicate/value profile is separate from DDL quoting. */
export * from './sql-predicate';
import { sqlTypeFamily, sqlTypeBinary, sqlBinaryPlanRefusal } from './sql-predicate';

export class SqlLexicalError extends Error {
  constructor(public readonly offset: number) {
    super('SQL: 閉じていない引用符・コメントです。');
  }
}
// Keep the scanner and its wrappers in one serializable lexical scope. The SQL
// console child uses the same lexer without loading the model module at runtime.
function createSqlLexer(LexicalError: typeof SqlLexicalError) {
  /** Shared scanner, including statement delimiters (never delimiters inside literals/comments). */
  function scanSqlTokens(sql: string): { text: string; start: number; end: number }[] {
    if (sql.length > 100_000) throw new Error('SQL: 1〜100000文字で指定してください。');
    const result: { text: string; start: number; end: number }[] = [];
    for (let at = 0; at < sql.length;) {
      const rest = sql.slice(at);
      const space = /^(?:\s+|--[^\r\n]*|\/\*[\s\S]*?\*\/)/.exec(rest);
      if (space) {
        at += space[0].length;
        continue;
      }
      const match =
        /^(?:'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[^\s'"`[])/u.exec(
          rest,
        );
      if (!match || rest.startsWith('/*')) throw new LexicalError(at);
      result.push({ text: match[0], start: at, end: at + match[0].length });
      at += match[0].length;
    }
    return result;
  }
  /** Source spans for one statement, keeping the existing E18 single-statement boundary. */
  function sqlTokenSpans(sql: string) {
    if (!sql.trim()) throw new Error('SQL: 1〜100000文字で指定してください。');
    const result = scanSqlTokens(sql);
    if (result.at(-1)?.text === ';') result.pop();
    if (!result.length || result.some((token) => token.text === ';'))
      throw new Error('SQL: 一度に1文だけ指定してください。');
    return result;
  }
  /** Parse-only SQL lexical adapter. No connection, evaluation, or schema mutation. */
  function sqlTokens(sql: string): string[] {
    return sqlTokenSpans(sql).map((token) => token.text);
  }
  return { scanSqlTokens, sqlTokenSpans, sqlTokens };
}
export const { scanSqlTokens, sqlTokenSpans, sqlTokens } = createSqlLexer(SqlLexicalError);

/** Expression for the single-statement tokenizer and all of its lexical dependencies. */
export function sqlTokensSource(): string {
  return `(${createSqlLexer.toString()})(${SqlLexicalError.toString()}).sqlTokens`;
}
const upper = (value: string | undefined) => value?.toUpperCase();
const identifier = (value: string | undefined) =>
  !!value && /^(?:[\p{L}_][\p{L}\p{N}_$]*|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])$/u.test(value);
const unquote = (value: string) =>
  /^["`[]/.test(value) ? value.slice(1, -1).replaceAll(value[0]! + value[0]!, value[0]!) : value;

const qualifiedSqlName = (tokens: readonly string[], start: number) =>
  identifier(tokens[start]) && tokens[start + 1] === '.' && identifier(tokens[start + 2])
    ? tokens.slice(start, start + 3).join('')
    : undefined;

/** The native model keeps the original type text. Never map a Java object or
 * a catalog-defined UDT to text/blob or infer its Derby binding from its name. */
export function sqlCatalogTypeRefusal(text: string): string | undefined {
  let tokens: string[];
  try {
    tokens = sqlTokens(text);
  } catch {
    return;
  }
  const name = qualifiedSqlName(tokens, 0);
  const first = upper(tokens[0]);
  if (tokens.length === 1 && (first === 'XML' || first === 'SQLXML'))
    return 'D16(a)区分3: SQL XMLの値adapterは対象外です: ' + text;
  const delimitedName = tokens.length === 1 && tokens[0]?.startsWith('"');
  if (first === 'JAVA_OBJECT' || delimitedName || (name && tokens.length === 3))
    return (
      'D16(a)区分3: Java SQL UDTの型catalog・値adapterは対象外です: ' +
      text +
      '。使用が確認された型はcatalogと型定義を確認して対応します。'
    );
}

/** DataDictionaryImpl:231–255. Unqualified calls fall back here only after
 * ordinary builtins; StaticMethodCallNode:270–279. No user-routine catalog is
 * currently published by this platform, so no current-schema routine is hidden. */
export const sqlSysfunNames = [
  'PI',
  'SIGN',
  'CEIL',
  'CEILING',
  'FLOOR',
  'DEGREES',
  'RADIANS',
  'RAND',
  'EXP',
  'LN',
  'LOG',
  'LOG10',
  'ACOS',
  'ASIN',
  'ATAN',
  'ATAN2',
  'SINH',
  'COSH',
  'TANH',
  'SIN',
  'COS',
  'TAN',
  'COT',
  'RANDOM',
] as const;
/** Explicit reliability for every catalog entry: adding a routine requires a
 * classification, rather than silently treating a new routine as immutable.
 * CURRENT_* / registers are statement-stable, not order-varying calls. */
export const sqlSysfunVolatility: Record<
  (typeof sqlSysfunNames)[number],
  'immutable' | 'volatile'
> = {
  PI: 'immutable',
  SIGN: 'immutable',
  CEIL: 'immutable',
  CEILING: 'immutable',
  FLOOR: 'immutable',
  DEGREES: 'immutable',
  RADIANS: 'immutable',
  RAND: 'volatile',
  EXP: 'immutable',
  LN: 'immutable',
  LOG: 'immutable',
  LOG10: 'immutable',
  ACOS: 'immutable',
  ASIN: 'immutable',
  ATAN: 'immutable',
  ATAN2: 'immutable',
  SINH: 'immutable',
  COSH: 'immutable',
  TANH: 'immutable',
  SIN: 'immutable',
  COS: 'immutable',
  TAN: 'immutable',
  COT: 'immutable',
  RANDOM: 'volatile',
};
export type SqlTemporalType = 'DATE' | 'TIME' | 'TIMESTAMP';
export type SqlDefaultType = SqlTemporalType | 'number' | 'string' | 'binary' | 'boolean' | 'null';
export const sqlTimestampIntervals = [
  'FRAC_SECOND',
  'SECOND',
  'MINUTE',
  'HOUR',
  'DAY',
  'WEEK',
  'MONTH',
  'QUARTER',
  'YEAR',
] as const;
/** Compiler-only execution inputs. Never inferred from host/session identity,
 * persisted in authored SQL, or accepted as an authored SQL fragment. */
export type SqlNativeContext = {
  calendarProfile: { kind: 'fixed-offset'; offsetMilliseconds: number };
  currentDateSQL: string;
};
export type SqlDefault = {
  sql: string;
  sqlContext?: import('./sql-compatibility-context').SqlCompatibilityContext;
  nativeContext?: SqlNativeContext;
} & (
  | { kind: 'atom'; valueKind: 'number'; numericKind: 'exact' | 'approximate' }
  | { kind: 'atom'; valueKind: 'string' | 'binary' | 'boolean' | 'null' }
  | { kind: 'atom'; valueKind: 'temporal'; type: SqlTemporalType }
  | {
      kind: 'sysfun';
      name: (typeof sqlSysfunNames)[number];
      args: SqlDefault[];
    }
  | { kind: 'current'; name: string }
  | { kind: 'register'; connection?: 'IDENTITY_VAL_LOCAL' | 'CURRENT ISOLATION' }
  /** Typed row input; only the predicate reader supplies these, never DEFAULT text. */
  | {
      kind: 'input';
      slot: number;
      target: string;
      size: number;
      scale: number;
      nondeterministic?: true;
      /** Parser-only derived projection placeholder; the native binder resolves it. */
      provisional?: true;
    }
  | { kind: 'temporal'; type: SqlTemporalType; args: SqlDefault[] }
  | {
      kind: 'calendar';
      operator: 'TIMESTAMPADD' | 'TIMESTAMPDIFF';
      interval: (typeof sqlTimestampIntervals)[number];
      args: SqlDefault[];
    }
  | {
      kind: 'numeric';
      operator: '+' | '-' | '*' | '/' | 'ABS' | 'NEGATE' | 'POSITIVE' | 'SQRT' | 'MOD';
      args: SqlDefault[];
    }
  | { kind: 'concat'; args: SqlDefault[] }
  | {
      kind: 'cast';
      target: string;
      size: number;
      scale: number;
      datatypeFunction?: boolean;
      args: SqlDefault[];
    }
  | {
      kind: 'extract';
      field: 'YEAR' | 'MONTH' | 'DAY' | 'HOUR' | 'MINUTE' | 'SECOND';
      args: SqlDefault[];
    }
  | { kind: 'case'; args: SqlDefault[]; simpleCase?: true; selector?: SqlDefault }
  | {
      kind: 'predicate';
      operator: string;
      args: SqlDefault[];
      between?: 'BETWEEN' | 'NOT BETWEEN';
      betweenLeft?: SqlDefault;
    }
  | { kind: 'scalar'; name: 'COALESCE' | 'NULLIF'; args: SqlDefault[] }
  | {
      kind: 'builtin';
      name: 'LENGTH' | 'SUBSTR' | 'LOCATE' | 'TRIM' | 'UPPER' | 'LOWER';
      mode?: 'BOTH' | 'LEADING' | 'TRAILING';
      args: SqlDefault[];
    }
);
/** Original catalog reliability, shared by DEFAULT and row-expression consumers. */
export const sqlDefaultNondeterministic = (node: SqlDefault): boolean =>
  (node.kind === 'sysfun' && sqlSysfunVolatility[node.name] === 'volatile') ||
  (node.kind === 'input' && !!node.nondeterministic) ||
  ('args' in node && node.args.some(sqlDefaultNondeterministic));
/** D16(a), RV06: do not emulate operand order. Count the complete validated
 * AST graph, not SQL text. Query outputs/selectors/BETWEEN may share nodes;
 * provenance-only aliases are not additional calls. Annotated inputs denote
 * at least one volatile call; predicate roots also inspect their actual inputs.
 * Every invocation owns fresh state, so independent statements stay independent. */
export function validateSqlVolatileEvaluation(root: unknown): void {
  let calls = 0;
  const seen = new WeakSet<object>();
  const visit = (value: unknown): void => {
    if (calls > 1 || !value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    if (
      (node.kind === 'sysfun' &&
        sqlSysfunVolatility[node.name as keyof typeof sqlSysfunVolatility] === 'volatile') ||
      (node.kind === 'input' && node.nondeterministic === true)
    )
      calls++;
    for (const [key, child] of Object.entries(node))
      if (!['selector', 'betweenLeft', 'nativeContext'].includes(key)) visit(child);
  };
  visit(root);
  if (calls > 1)
    throw new Error(
      'DEFAULT/predicate: 複数volatile呼出しの評価順序はD16(a)区分1（ADR 0008）の仕様差として拒否します。1つの式に2個以上のvolatile呼出しを含められません。原本の呼出し順序/内部状態は模倣せず、原本の構文拒否とも主張しません。定義/旧データを変更せず拒否します。',
    );
}
/** Constants and typed NULLs are receivers too (CoalesceFunctionNode:157–165).
 * This pure choice is shared by the D16 check and both value emitters. */
export function sqlDefaultCoalesceReceiver(
  node: Extract<SqlDefault, { kind: 'scalar' }>,
): SqlDefault {
  return node.args.find((arg) => validateSqlDefaultArguments(arg) !== 'null')!;
}
/** CachedValueNode has two grammar users: simple CASE clears its selector
 * (ConditionalNode:570–575); NULLIF retains its left cache. Re-emission reads
 * that retained DVD without entering its left subtree, but enters the right. */
function clearedCacheOnRegeneration(node: SqlDefault, input?: (slot: number) => void): boolean {
  if (node.kind === 'case' && node.selector) return true;
  if (node.kind === 'input') input?.(node.slot);
  if (node.kind === 'scalar' && node.name === 'NULLIF')
    return clearedCacheOnRegeneration(node.args[1]!, input);
  return 'args' in node && node.args.some((arg) => clearedCacheOnRegeneration(arg, input));
}
export function validateSqlRegeneratedOperand(
  node: SqlDefault,
  caller: string,
  input?: (slot: number) => void,
): void {
  if (clearedCacheOnRegeneration(node, input))
    throw new Error(
      'DEFAULT/predicate: ' +
        caller +
        ': simple CASE selectorのclear/再生成に依存しうる形はD16(a)区分1（ADR 0008）の仕様差として拒否します。原本の内部cacheや実行計画は模倣しません。原本の構文拒否ではありません。定義/旧データを変更せず拒否します。式: ' +
        node.sql,
    );
}
/** One pure D16(a)/ADR 0008 boundary for inspection and DEFAULT/row emitters.
 * Always descend through NOT/AND/OR and dead arms; never infer polarity or
 * eliminateNots reach. Harmless over-refusal is intentional, not open emulation.
 * Volatility comes from the catalog, including constant seeds/annotated inputs. */
export function validateSqlDefaultCacheSafety(node: SqlDefault): void {
  const computedBinary = sqlComputedBinaryRefusal(node) ?? sqlBinaryPredicateRefusal(node);
  if (computedBinary) throw new Error(computedBinary);
  let construct: string | undefined;
  let operands: SqlDefault[] = [];
  if (node.kind === 'scalar') {
    construct = node.name === 'COALESCE' ? 'COALESCE/VALUE' : 'NULLIF';
    operands = node.args;
  } else if (node.kind === 'predicate' && node.between) {
    construct = node.between;
    operands = node.args;
  } else if (node.kind === 'predicate' && node.operator === 'IN') {
    construct = 'IN/NOT IN left operand';
    operands = [node.args[0]!];
  } else if (node.kind === 'case' && node.selector) {
    construct = 'simple CASE selector';
    operands = [node.selector];
  }
  if (construct && operands.some(sqlDefaultNondeterministic))
    throw new Error(
      'DEFAULT: ' +
        construct +
        ': nondeterministic関数を含むcache-sensitive operandはD16(a)区分1（ADR 0008）の仕様差として拒否します。呼出し回数/順序や内部cacheは模倣しません。原本の構文拒否ではありません。定義/旧データを変更せず拒否します。式: ' +
        node.sql,
    );
  if (node.kind === 'scalar' && node.name === 'COALESCE')
    validateSqlRegeneratedOperand(sqlDefaultCoalesceReceiver(node), 'COALESCE/VALUE receiver');
  if (node.kind === 'predicate' && node.between) {
    if (node.betweenLeft)
      validateSqlRegeneratedOperand(node.betweenLeft, 'BETWEEN/NOT BETWEEN left operand');
    node.args.forEach((arg) => validateSqlRegeneratedOperand(arg, 'BETWEEN/NOT BETWEEN bound'));
  }
  if (node.kind === 'predicate' && node.operator === 'IN') {
    // Outer NOT/De Morgan can turn positive IN into repeated comparisons.
    // Singleton IN also rewrites to comparison/key generation. Refuse every
    // arity/polarity, even in a value/DEFAULT context (RV08/RV07).
    validateSqlRegeneratedOperand(node.args[0]!, 'IN/NOT IN left operand');
    node.args
      .slice(1)
      .forEach((arg) => validateSqlRegeneratedOperand(arg, 'IN/NOT IN list operand'));
  }
  if ('args' in node) node.args.forEach(validateSqlDefaultCacheSafety);
  validateSqlVolatileEvaluation(node);
}
export const sqlDefaultCastType = (target: string): SqlDefaultType =>
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC', 'REAL', 'DOUBLE'].includes(target)
    ? 'number'
    : ['CHAR', 'VARCHAR', 'CLOB', 'LONGVARCHAR'].includes(sqlTypeFamily(target))
      ? 'string'
      : sqlTypeBinary(target)
        ? 'binary'
        : target === 'BOOLEAN'
          ? 'boolean'
          : (target as SqlTemporalType);
/** BLOB is binary transport but a distinct compiler family. In particular,
 * LOBTypeCompiler:44–57 forbids BLOB→bit/string even for typed NULL. */
export function sqlDefaultBlob(node: SqlDefault): boolean {
  if (node.kind === 'input' || node.kind === 'cast') return node.target === 'BLOB';
  if (node.kind === 'concat') return node.args.some(sqlDefaultBlob);
  if (node.kind === 'case')
    return node.args.some(
      (arg, i) => (i % 2 === 1 || i === node.args.length - 1) && sqlDefaultBlob(arg),
    );
  if (node.kind === 'scalar')
    return node.name === 'NULLIF' ? sqlDefaultBlob(node.args[0]!) : node.args.some(sqlDefaultBlob);
  return false;
}
/** Structural result provenance, not value evaluation or a width heuristic.
 * Only columns/parameters and binary literals are admitted binary sources. */
function binaryResult(node: SqlDefault): boolean {
  if (node.kind === 'atom') return node.valueKind === 'binary';
  if (node.kind === 'input' || node.kind === 'cast') return sqlTypeBinary(node.target);
  if (node.kind === 'concat' || node.kind === 'scalar') return node.args.some(binaryResult);
  if (node.kind === 'case')
    return node.args.some(
      (arg, i) => (i % 2 === 1 || i === node.args.length - 1) && binaryResult(arg),
    );
  return false;
}
export function sqlComputedBinaryRefusal(node: SqlDefault): string | undefined {
  if (node.kind !== 'atom' && node.kind !== 'input' && binaryResult(node))
    return 'D16(a)区分3: computed binary（BLOB/bit）の連結・CAST/変換・CASE/COALESCE/VALUE/NULLIFは共有policyで拒否します。column/binary literal/NULL/parameter以外のbyte生成と内部carrier/幅の推測は行いません。定義は編集可能です。';
  const children = 'args' in node ? [...node.args] : [];
  if (node.kind === 'case' && node.selector) children.push(node.selector);
  if (node.kind === 'predicate' && node.betweenLeft) children.push(node.betweenLeft);
  for (const child of children) {
    const refusal = sqlComputedBinaryRefusal(child);
    if (refusal) return refusal;
  }
  return undefined;
}
/** Same operand boundary for DEFAULT and resolved predicate input graphs. */
export function sqlBinaryPredicateRefusal(node: SqlDefault): string | undefined {
  if (node.kind === 'builtin' && node.args.some(binaryResult))
    return (
      'D16(a)区分3: binary operandのscalar ' +
      node.name +
      'は最終allow-list（NULL/equality/IN/COUNT ALL/plain selection）外として拒否します。定義は編集可能です。'
    );
  if (node.kind === 'predicate' && node.args.some(binaryResult)) {
    const refusal = sqlBinaryPlanRefusal('BINARY', node.between ?? node.operator);
    if (refusal) return refusal;
  }
  const children = 'args' in node ? [...node.args] : [];
  if (node.kind === 'case' && node.selector) children.push(node.selector);
  if (node.kind === 'predicate' && node.betweenLeft) children.push(node.betweenLeft);
  for (const child of children) {
    const refusal = sqlBinaryPredicateRefusal(child);
    if (refusal) return refusal;
  }
  return undefined;
}
/** Same plain-source descriptor in parser and resolved binder. Computed
 * binary carriers are refused instead of predicting width promotion or CASE. */
export function sqlDefaultBinaryDescriptor(node: SqlDefault): {
  width: number;
  varying: boolean;
  target: string;
} {
  const refusal = sqlComputedBinaryRefusal(node);
  if (refusal) throw new Error(refusal);
  if (node.kind === 'input') {
    const family = sqlTypeFamily(node.target);
    const target =
      family === 'BLOB'
        ? 'BLOB'
        : family === 'LONGVARBINARY'
          ? 'LONG VARCHAR FOR BIT DATA'
          : family === 'BINARY'
            ? 'CHAR FOR BIT DATA'
            : 'VARCHAR FOR BIT DATA';
    return { width: node.size, varying: target !== 'CHAR FOR BIT DATA', target };
  }
  if (node.kind === 'atom' && node.valueKind === 'binary')
    return { width: (node.sql.length - 3) / 2, varying: true, target: 'VARCHAR FOR BIT DATA' };
  throw new Error(
    sqlComputedBinaryRefusal(node) ?? 'binary descriptorにはplain column/literalが必要です。',
  );
}

/** LONG VARCHAR shares character transport, not CHAR's numeric/temporal or
 * comparison eligibility (CharTypeCompiler:50–57; DataTypeDescriptor:1336). */
export function sqlDefaultLongCharacter(node: SqlDefault): boolean {
  if (node.kind === 'cast' || node.kind === 'input')
    return sqlTypeFamily(node.target) === 'LONGVARCHAR';
  if (node.kind === 'concat')
    return !sqlDefaultClob(node) && node.args.some(sqlDefaultLongCharacter);
  if (node.kind === 'case')
    return node.args.some(
      (arg, i) => (i % 2 === 1 || i === node.args.length - 1) && sqlDefaultLongCharacter(arg),
    );
  if (node.kind === 'scalar')
    return node.name === 'NULLIF'
      ? sqlDefaultLongCharacter(node.args[0]!)
      : node.args.some(sqlDefaultLongCharacter);
  return false;
}
/** Preserve long-character result lineage without erasing its original
 * binder restrictions. Conditions/NULLIF comparison arms are not results. */
export function sqlDefaultClob(node: SqlDefault): boolean {
  if (node.kind === 'input' || node.kind === 'cast') return node.target === 'CLOB';
  if (node.kind === 'builtin')
    return (
      ['SUBSTR', 'TRIM', 'UPPER', 'LOWER'].includes(node.name) && sqlDefaultClob(node.args[0]!)
    );
  if (node.kind === 'concat') return node.args.some(sqlDefaultClob);
  if (node.kind === 'case')
    return node.args.some(
      (arg, i) => (i % 2 === 1 || i === node.args.length - 1) && sqlDefaultClob(arg),
    );
  if (node.kind === 'scalar')
    return node.name === 'NULLIF' ? sqlDefaultClob(node.args[0]!) : node.args.some(sqlDefaultClob);
  return false;
}
/** BinaryArithmeticOperatorNode:141–196 binds an ordinary implicit CAST,
 * not a datatype function. Call again after provisional inputs are resolved. */
export function validateSqlImplicitNumericCast(character: SqlDefault, floating: boolean): void {
  if (sqlDefaultClob(character) || sqlDefaultLongCharacter(character))
    throw new Error(
      'DEFAULT: CLOBTypeCompiler:46–58: CLOBから数値への暗黙変換は原本で許可されません。',
    );
  if (floating)
    throw new Error(
      'DEFAULT: CharTypeCompiler:54–65: 文字からREAL/DOUBLEへの暗黙変換は原本で許可されません。DOUBLE(文字)を明示してください。',
    );
}
/** TernaryOperatorNode:730–740. One source legality rule, called on known
 * model types and again after resolving provisional derived inputs. */
export function validateSqlLocateOffsetType(type: string): void {
  if (type !== 'INTEGER')
    throw new Error(
      'TernaryOperatorNode:730–740: LOCATEのoffsetはINTEGER引数だけです。SMALLINT/BIGINT/DECIMAL/REAL/DOUBLEは明示的にINTEGERへCASTしてください。',
    );
}
const defaultCommonType = (types: SqlDefaultType[]): SqlDefaultType => {
  const typed = types.filter((type) => type !== 'null');
  if (!typed.length) throw new Error('DEFAULT: CASE/COALESCEの結果には型付きの値が必要です。');
  if (typed.some((type) => type !== typed[0]))
    throw new Error('DEFAULT: 式の結果の型が互換ではありません。');
  return typed[0]!;
};
/** Preserve the original floating numeric family for explicit CAST legality.
 * CASE conditions and NULLIF's comparison operand do not determine its result. */
function defaultFloatingNumber(node: SqlDefault): boolean {
  if (node.kind === 'input') return ['DOUBLE', 'REAL'].includes(node.target);
  if (node.kind === 'atom')
    return node.valueKind === 'number' && node.numericKind === 'approximate';
  if (node.kind === 'cast') return ['REAL', 'DOUBLE'].includes(node.target);
  if (node.kind === 'builtin') return false;
  if (node.kind === 'sysfun') return node.name !== 'SIGN';
  if (node.kind === 'extract')
    return node.field === 'SECOND' && validateSqlDefaultArguments(node.args[0]!) === 'TIMESTAMP';
  if (node.kind === 'numeric' && node.operator === 'SQRT') return true;
  const args =
    node.kind === 'case'
      ? node.args.filter((_arg, i) => i % 2 === 1 || i === node.args.length - 1)
      : node.kind === 'scalar' && node.name === 'NULLIF'
        ? [node.args[0]!]
        : 'args' in node
          ? node.args
          : [];
  return args.some(defaultFloatingNumber);
}
/** Resolve and validate static types before evaluation, including typed NULLs.
 * Numeric unary TIMESTAMP is retained as the explicitly reviewed RV04
 * compatibility path; other slots follow the original binding restrictions. */
export function validateSqlDefaultArguments(node: SqlDefault): SqlDefaultType {
  const computedBinary = sqlComputedBinaryRefusal(node) ?? sqlBinaryPredicateRefusal(node);
  if (computedBinary) throw new Error(computedBinary);
  if (node.kind === 'atom') return node.valueKind === 'temporal' ? node.type : node.valueKind;
  if (node.kind === 'input') {
    if (['CHAR', 'VARCHAR', 'TEXT', 'CLOB', 'LONGVARCHAR'].includes(sqlTypeFamily(node.target)))
      return 'string';
    if (sqlTypeBinary(node.target)) return 'binary';
    if (node.target === 'REAL') return 'number';
    return sqlDefaultCastType(node.target);
  }
  if (node.kind === 'register')
    return node.connection === 'IDENTITY_VAL_LOCAL' ? 'number' : 'string';
  if (node.kind === 'current') {
    if (node.name === 'CURRENT_DATE') return 'DATE';
    if (node.name === 'CURRENT_TIME') return 'TIME';
    if (node.name === 'CURRENT_TIMESTAMP') return 'TIMESTAMP';
    throw new Error('DEFAULT: 不明なcurrent日時型です。');
  }
  if (node.kind === 'calendar') {
    const types = node.args.map(validateSqlDefaultArguments);
    if (
      !['DATE', 'TIME', 'TIMESTAMP', 'null'].includes(types[0]!) ||
      !(
        node.operator === 'TIMESTAMPADD'
          ? ['number', 'null']
          : ['DATE', 'TIME', 'TIMESTAMP', 'null']
      ).includes(types[1]!)
    )
      throw new Error('DEFAULT: TernaryOperatorNode:886–937: JDBC日時演算の引数型が不正です。');
    return node.operator === 'TIMESTAMPADD' ? 'TIMESTAMP' : 'number';
  }
  if (node.kind === 'sysfun') {
    const types = node.args.map(validateSqlDefaultArguments);
    if (types.some((type) => type !== 'number' && type !== 'null'))
      throw new Error('DEFAULT: SYSFUNのDOUBLE引数に原本で代入できない型です。');
    return 'number';
  }
  if (node.kind === 'numeric') {
    const types = node.args.map(validateSqlDefaultArguments);
    const binary = ['+', '-', '*', '/', 'MOD'].includes(node.operator);
    for (const [index, arg] of node.args.entries())
      if (types[index] === 'string')
        validateSqlImplicitNumericCast(arg, node.args.some(defaultFloatingNumber));
    if (
      types.some(
        (type) => type !== 'number' && type !== 'null' && !(binary && type === 'string'),
      ) ||
      (types.includes('string') && !types.includes('number'))
    )
      throw new Error(
        'DEFAULT: E18: 数値式の引数の型が不正です。文字列は数値の相手とだけ暗黙変換できます。',
      );
    return 'number';
  }
  if (node.kind === 'concat') {
    const types = node.args.map(validateSqlDefaultArguments).filter((type) => type !== 'null');
    if (types.some((type) => !['string', 'binary'].includes(type)) || new Set(types).size > 1)
      throw new Error('DEFAULT: 連結の引数の型は同じ文字/バイナリ系列だけです。');
    return types[0] ?? 'string';
  }
  if (node.kind === 'builtin') {
    const types = node.args.map(validateSqlDefaultArguments);
    if (node.name === 'LENGTH') return 'number';
    const offset = node.name === 'LOCATE' ? node.args[2] : undefined;
    if (offset?.kind === 'cast' || (offset?.kind === 'input' && !offset.provisional))
      validateSqlLocateOffsetType(offset.target);
    if (offset?.kind === 'atom' && offset.valueKind === 'number' && /[.e]/i.test(offset.sql))
      validateSqlLocateOffsetType('DECIMAL/DOUBLE');
    if (['UPPER', 'LOWER'].includes(node.name) && types[0] !== 'string' && types[0] !== 'null') {
      // SimpleStringOperatorNode:79–110 binds an ordinary implicit VARCHAR
      // CAST; use the same CAST legality, not an invented numeric formatter.
      validateSqlDefaultArguments({
        kind: 'cast',
        target: 'VARCHAR',
        size: 1,
        scale: 0,
        args: [node.args[0]!],
        sql: '',
      });
      return 'string';
    }
    const stringSlots = node.name === 'LOCATE' || node.name === 'TRIM' ? 2 : 1;
    const argumentTypes =
      node.name === 'TRIM' ? sqlDefaultTrimArguments(node).map(validateSqlDefaultArguments) : types;
    if (
      argumentTypes.some(
        (type, i) => type !== 'null' && type !== (i < stringSlots ? 'string' : 'number'),
      )
    )
      throw new Error('DEFAULT: scalar関数の引数の型が不正です。');
    return node.name === 'LOCATE' ? 'number' : 'string';
  }
  if (node.kind === 'extract') {
    const source = validateSqlDefaultArguments(node.args[0]!);
    if (sqlDefaultClob(node.args[0]!) || sqlDefaultLongCharacter(node.args[0]!))
      throw new Error(
        'DEFAULT: CLOB/CharTypeCompiler: LONG/CLOBの日時EXTRACT変換は原本で許可されません。',
      );
    const date = ['YEAR', 'MONTH', 'DAY'].includes(node.field);
    if (!['string', 'TIMESTAMP', date ? 'DATE' : 'TIME'].includes(source))
      throw new Error(
        'DEFAULT: ExtractOperatorNode:102–145: EXTRACTの引数の型が原本で許可されません。',
      );
    return 'number';
  }
  if (node.kind === 'cast') {
    const source = validateSqlDefaultArguments(node.args[0]!);
    const target = sqlDefaultCastType(node.target);
    if (
      (sqlDefaultLongCharacter(node.args[0]!) && !['string', 'boolean'].includes(target)) ||
      (node.target === 'LONG VARCHAR' && !['string', 'boolean', 'null'].includes(source))
    )
      throw new Error(
        'DEFAULT: CharTypeCompiler:50–57: LONG VARCHAR CASTの型が原本で許可されません。',
      );
    if (sqlDefaultBlob(node.args[0]!) && node.target !== 'BLOB')
      throw new Error(
        'DEFAULT: LOBTypeCompiler:44–57: BLOBからこの型へのCASTは原本で許可されません。',
      );
    if (
      (sqlDefaultClob(node.args[0]!) && !['string', 'boolean'].includes(target)) ||
      (node.target === 'CLOB' && !['string', 'boolean', 'null'].includes(source))
    )
      throw new Error(
        'DEFAULT: CLOBTypeCompiler/temporal type compiler: このCLOB CAST系列は原本で許可されません。',
      );
    if (node.datatypeFunction && source === 'null')
      throw new Error(
        'DEFAULT: datatype関数のadditiveExpressionはbare NULLを許可しません。CAST(NULL AS type)を指定してください。',
      );
    const allowed =
      source === 'null' ||
      source === target ||
      // CharTypeCompiler:54–65: DOUBLE(string) is not explicit CAST.
      (source === 'string' &&
        target !== 'binary' &&
        (!['REAL', 'DOUBLE'].includes(node.target) || node.datatypeFunction)) ||
      // BaseTypeCompiler:263–289: explicit numeric -> CHAR only, never
      // VARCHAR, and floating numeric -> character requires datatype functions.
      (target === 'string' &&
        source !== 'binary' &&
        (source !== 'number' ||
          (node.target === 'CHAR' &&
            (node.datatypeFunction || !defaultFloatingNumber(node.args[0]!))))) ||
      (source === 'TIMESTAMP' && ['DATE', 'TIME'].includes(target)) ||
      (source === 'DATE' && target === 'TIMESTAMP');
    if (!allowed) throw new Error('DEFAULT: CASTの引数の型が原本で許可されません。');
    return target;
  }
  if (node.kind === 'predicate') {
    const types = node.args.map(validateSqlDefaultArguments);
    if (node.operator === 'LIKE') {
      if (types.some((type) => type !== 'string' && type !== 'null'))
        throw new Error(
          'DEFAULT: LikeEscapeOperatorNode:145–159,251–255: LIKEの引数の型は文字列です。',
        );
    } else if (['AND', 'OR', 'NOT'].includes(node.operator)) {
      if (types.some((type) => type !== 'boolean' && type !== 'null'))
        throw new Error('DEFAULT: 条件の引数の型はBOOLEANです。');
    } else if (
      (node.args.some(sqlDefaultClob) || node.args.some(sqlDefaultLongCharacter)) &&
      !node.operator.startsWith('IS ')
    )
      throw new Error('DEFAULT: DataTypeDescriptor:1336–1344: CLOBの比較は原本で許可されません。');
    else if (
      types.includes('binary') &&
      !node.operator.startsWith('IS ') &&
      types.some((type) => type !== 'binary' && type !== 'null')
    )
      throw new Error('DEFAULT: binary比較にはbinaryまたはNULL operandが必要です。');
    else if (
      !node.operator.startsWith('IS ') &&
      new Set(types.filter((type) => type !== 'null')).size > 1
    )
      throw new Error('DEFAULT: 比較の引数の型が互換ではありません。');
    return 'boolean';
  }
  if (node.kind === 'case') {
    const types = node.args.map(validateSqlDefaultArguments);
    for (let i = 0; i < types.length - 1; i += 2)
      if (types[i] !== 'boolean' && types[i] !== 'null')
        throw new Error('DEFAULT: CASE WHEN条件の引数の型はBOOLEANです。');
    const results = node.args.filter(
      (_arg, i) => (i % 2 === 1 || i === node.args.length - 1) && types[i] !== 'null',
    );
    if (results.some(sqlDefaultClob) && results.some((arg) => !sqlDefaultClob(arg)))
      throw new Error(
        'DEFAULT: ConditionalNode:251–262: CLOBと別Java系列のCASE結果は原本で互換ではありません。',
      );
    if (
      results.some(sqlDefaultLongCharacter) &&
      results.some((arg) => validateSqlDefaultArguments(arg) !== 'string')
    )
      throw new Error(
        'DEFAULT: ConditionalNode:251–277: LONG VARCHARと別Java系列のCASE結果は原本で型互換ではありません。',
      );
    if (results.some(sqlDefaultBlob) && results.some((arg) => !sqlDefaultBlob(arg)))
      throw new Error(
        'DEFAULT: ConditionalNode:251–277 / TypeId:910–924: BLOB(java.sql.Blob)とbit(byte[])のCASE結果は原本で型互換ではありません。',
      );
    const resultTypes = types.filter(
      (type, i) => (i % 2 === 1 || i === types.length - 1) && type !== 'null',
    );
    const distinct = [...new Set(resultTypes)];
    if (distinct.length === 2 && distinct.includes('string')) {
      const target = distinct.find((type) => type !== 'string')!;
      if (['boolean', 'DATE', 'TIME', 'TIMESTAMP'].includes(target)) return target;
    }
    return defaultCommonType(resultTypes);
  }
  if (node.kind === 'scalar') {
    const types = node.args.map(validateSqlDefaultArguments);
    if (node.name === 'NULLIF') {
      if (
        node.args.some(sqlDefaultClob) ||
        node.args.some(sqlDefaultBlob) ||
        node.args.some(sqlDefaultLongCharacter)
      )
        throw new Error(
          'DEFAULT: ' +
            (node.args.some(sqlDefaultBlob) ? 'BLOB' : 'CLOB') +
            'のNULLIF比較は原本で許可されません。',
        );
      if (types[0] === 'null') throw new Error('DEFAULT: NULLIFの左辺は型付きにしてください。');
      defaultCommonType(types);
      return types[0]!;
    }
    if (
      node.args.some(sqlDefaultBlob) &&
      node.args.some((arg, i) => types[i] !== 'null' && !sqlDefaultBlob(arg))
    )
      throw new Error(
        'DEFAULT: CoalesceFunctionNode:172–180: BLOBとbitの系列はCOALESCE互換ではありません。',
      );
    return defaultCommonType(types);
  }
  if (node.args.length !== 1 && !(node.type === 'TIMESTAMP' && node.args.length === 2))
    throw new Error('DEFAULT: 日時constructorの引数数が不正です。');
  const types = node.args.map(validateSqlDefaultArguments);
  if (node.args.some(sqlDefaultClob) || node.args.some(sqlDefaultLongCharacter))
    throw new Error(
      'DEFAULT: UnaryDateTimestampOperatorNode/TimeTypeCompiler: CLOBの日時constructor変換は原本で許可されません。',
    );
  const allowed: readonly (readonly SqlDefaultType[])[] =
    node.type === 'DATE'
      ? [['number', 'string', 'DATE', 'TIMESTAMP', 'null']]
      : node.type === 'TIME'
        ? [['string', 'TIME', 'TIMESTAMP', 'null']]
        : types.length === 1
          ? [['number', 'string', 'TIMESTAMP', 'null']]
          : [
              ['string', 'DATE', 'null'],
              ['string', 'TIME', 'null'],
            ];
  for (const [index, type] of types.entries())
    if (!allowed[index]!.includes(type)) {
      const signature = types.length === 1 ? node.type + '(' + type + ')' : 'TIMESTAMP(date,time)';
      throw new Error(
        'DEFAULT: E18: ' +
          signature +
          ': 第' +
          (index + 1) +
          '引数の型 ' +
          type +
          ' は原本で許可されません。',
      );
    }
  return node.type;
}
/** TernaryOperatorNode:590–625,750–766: TRIM implicitly casts non-string
 * builtins to VARCHAR. Use the existing CAST legality/execution, not String().
 * TypeCompiler/Date/Time/Timestamp/Boolean widths are 10/8/29/5 respectively. */
export function sqlDefaultTrimArguments(
  node: Extract<SqlDefault, { kind: 'builtin' }>,
): SqlDefault[] {
  return node.args.map((arg): SqlDefault => {
    const type = validateSqlDefaultArguments(arg);
    if (type === 'string' || type === 'null') return arg;
    const size =
      type === 'DATE'
        ? 10
        : type === 'TIME'
          ? 8
          : type === 'TIMESTAMP'
            ? 29
            : type === 'boolean'
              ? 5
              : 1;
    return {
      kind: 'cast',
      target: 'VARCHAR',
      size,
      scale: 0,
      args: [arg],
      ...((arg.sqlContext ?? node.sqlContext)
        ? { sqlContext: arg.sqlContext ?? node.sqlContext }
        : {}),
      ...(arg.nativeContext || node.nativeContext
        ? { nativeContext: arg.nativeContext ?? node.nativeContext }
        : {}),
      sql: 'CAST(' + arg.sql + ' AS VARCHAR(' + size + '))',
    };
  });
}

/** The bundled Derby DEFAULT productions, not a general SQL expression grammar.
 * This one reader is shared by CREATE TABLE and standalone native defaults. */
type SqlValueTokens = string[] & {
  resolveInput?: (at: number) => { node: SqlDefault; end: number } | undefined;
};
function readDefault(
  tokens: SqlValueTokens,
  start: number,
  depth = 0,
  argument = false,
  condition = false,
): { node: SqlDefault; end: number } {
  let at = start;
  const fail = (reason: string): never => {
    throw new Error('DEFAULT: ' + reason + '（位置 ' + (at + 1) + '）');
  };
  const need = (token: string) => {
    if (upper(tokens[at++]) !== token) fail(token + ' が必要です。');
  };
  if (depth > 32) fail('括弧・関数は32段までです。');
  if (tokens[at] === '(') {
    const inner = argument
      ? readDefaultArgument(tokens, at + 1, depth + 1, condition)
      : readDefault(tokens, at + 1, depth + 1);
    at = inner.end;
    need(')');
    return { node: inner.node, end: at };
  }
  let value = tokens[at++] ?? '';
  if (argument && identifier(value) && tokens[at] === '(' && tokens.resolveInput) {
    const input = tokens.resolveInput(start);
    if (input) return input;
  }
  if (argument && (value === '+' || value === '-') && !/^(?:\d|\.)/.test(tokens[at] ?? '')) {
    const operand = readDefault(tokens, at, depth + 1, true);
    return {
      node: {
        kind: 'numeric',
        operator: value === '+' ? 'POSITIVE' : 'NEGATE',
        args: [operand.node],
        sql: value + '(' + operand.node.sql + ')',
      },
      end: operand.end,
    };
  }
  if (argument && upper(value) === 'NOT' && condition) {
    const operand = readDefaultArgument(tokens, at, depth + 1, true, 3);
    return {
      node: {
        kind: 'predicate',
        operator: 'NOT',
        args: [operand.node],
        sql: 'NOT (' + operand.node.sql + ')',
      },
      end: operand.end,
    };
  }
  if (argument && upper(value) === 'CASE') {
    const selector =
      upper(tokens[at]) === 'WHEN' ? undefined : readDefaultArgument(tokens, at, depth + 1);
    if (selector) {
      at = selector.end;
      if (sqlDefaultNondeterministic(selector.node))
        fail(
          'simple CASE selector: nondeterministic関数のcache-sensitive DEFAULTは未対応です。CompilerContext.CASE_OPERAND_RESTRICTION: NON_DETERMINISTIC_ILLEGAL。',
        );
    }
    const args: SqlDefault[] = [];
    while (upper(tokens[at]) === 'WHEN') {
      at++;
      const shorthand =
        !!selector &&
        (['IN', 'BETWEEN', 'LIKE', 'IS'].includes(upper(tokens[at]) ?? '') ||
          (upper(tokens[at]) === 'NOT' &&
            ['IN', 'BETWEEN', 'LIKE'].includes(upper(tokens[at + 1]) ?? '')));
      const when = shorthand
        ? readDefaultArgument(tokens, at, depth + 1, true, 1, selector!.node)
        : readDefaultArgument(tokens, at, depth + 1, !selector);
      at = when.end;
      let condition: SqlDefault =
        selector && !shorthand
          ? {
              kind: 'predicate',
              operator: '=',
              args: [selector.node, when.node],
              sql: '(' + selector.node.sql + ' = ' + when.node.sql + ')',
            }
          : when.node;
      let whenValues = 1;
      while (selector && tokens[at] === ',') {
        if (++whenValues > 32) fail('WHENは32値までです。');
        const item = readDefaultArgument(tokens, at + 1, depth + 1);
        at = item.end;
        const equal: SqlDefault = {
          kind: 'predicate',
          operator: '=',
          args: [selector.node, item.node],
          sql: '(' + selector.node.sql + ' = ' + item.node.sql + ')',
        };
        condition = {
          kind: 'predicate',
          operator: 'OR',
          args: [condition, equal],
          sql: '(' + condition.sql + ' OR ' + equal.sql + ')',
        };
      }
      need('THEN');
      const then = readDefaultArgument(tokens, at, depth + 1);
      at = then.end;
      args.push(condition, then.node);
      if (args.length > 64) fail('CASEは32分岐までです。');
    }
    if (!args.length) fail('CASEにはWHENが必要です。');
    let otherwise: SqlDefault = { kind: 'atom', valueKind: 'null', sql: 'NULL' };
    if (upper(tokens[at]) === 'ELSE') {
      const parsed = readDefaultArgument(tokens, at + 1, depth + 1);
      at = parsed.end;
      otherwise = parsed.node;
    }
    need('END');
    args.push(otherwise);
    return {
      node: {
        kind: 'case',
        args,
        ...(selector ? { simpleCase: true as const, selector: selector.node } : {}),
        sql: selector
          ? tokens.slice(start, at).join(' ')
          : 'CASE ' +
            args
              .slice(0, -1)
              .map((arg, i) => (i % 2 === 0 ? 'WHEN ' : 'THEN ') + arg.sql)
              .join(' ') +
            ' ELSE ' +
            otherwise.sql +
            ' END',
      },
      end: at,
    };
  }
  if (
    argument &&
    ['YEAR', 'MONTH', 'DAY', 'HOUR', 'MINUTE', 'SECOND'].includes(upper(value) ?? '') &&
    tokens[at] === '('
  ) {
    const field = upper(value) as Extract<SqlDefault, { kind: 'extract' }>['field'];
    const operand = readDefaultArgument(tokens, at + 1, depth + 1);
    at = operand.end;
    need(')');
    return {
      node: {
        kind: 'extract',
        field,
        args: [operand.node],
        sql: field + '(' + operand.node.sql + ')',
      },
      end: at,
    };
  }
  if (
    argument &&
    ['CHAR', 'VARCHAR', 'INTEGER', 'INT', 'SMALLINT', 'BIGINT', 'DOUBLE'].includes(
      upper(value) ?? '',
    ) &&
    tokens[at] === '('
  ) {
    const target = upper(value) === 'INT' ? 'INTEGER' : upper(value)!;
    const operand = readDefaultArgument(tokens, at + 1, depth + 1);
    at = operand.end;
    let size = -1;
    if (tokens[at] === ',') {
      if (!['CHAR', 'VARCHAR'].includes(target))
        fail('datatype関数の引数数が原本で許可されません。');
      at++;
      if (!/^\d+$/.test(tokens[at] ?? '')) fail('datatype関数の長さは整数定数です。');
      size = Number(tokens[at++]);
      if (size < 1 || size > (target === 'CHAR' ? 254 : 32672))
        fail('datatype関数の長さが範囲外です。');
    }
    need(')');
    return {
      node: {
        kind: 'cast',
        datatypeFunction: true,
        target,
        size,
        scale: 0,
        args: [operand.node],
        sql: target + '(' + operand.node.sql + (size < 0 ? '' : ',' + size) + ')',
      },
      end: at,
    };
  }
  if (argument && upper(value) === 'CAST' && tokens[at] === '(') {
    const operand = readDefaultArgument(tokens, at + 1, depth + 1);
    at = operand.end;
    need('AS');
    const targetName = qualifiedSqlName(tokens, at) ?? tokens[at] ?? '';
    const catalogRefusal = sqlCatalogTypeRefusal(targetName);
    if (catalogRefusal) fail(catalogRefusal);
    let target = upper(tokens[at++]) ?? '';
    if (target === 'LONG') {
      need('VARCHAR');
      target = 'LONG VARCHAR';
    }
    if (target === 'INT') target = 'INTEGER';
    if (target === 'DOUBLE' && upper(tokens[at]) === 'PRECISION') at++;
    if (target === 'FLOAT') {
      // G:4468–4499, TypeId:78–89: binary precision, not decimal digits.
      let precision = 52;
      if (tokens[at] === '(') {
        at++;
        if (!/^\d+$/.test(tokens[at] ?? '')) fail('FLOATの精度が不正です。');
        precision = Number(tokens[at++]);
        need(')');
      }
      if (precision < 1 || precision > 52) fail('FLOATの精度は1〜52です。');
      target = precision <= 23 ? 'REAL' : 'DOUBLE';
    }
    if (
      ![
        'SMALLINT',
        'INTEGER',
        'BIGINT',
        'DECIMAL',
        'NUMERIC',
        'REAL',
        'DOUBLE',
        'CHAR',
        'VARCHAR',
        'CLOB',
        'BLOB',
        'LONG VARCHAR',
        'DATE',
        'TIME',
        'TIMESTAMP',
        'BOOLEAN',
      ].includes(target)
    )
      fail('このCAST先のSQL変換adapterは未実装です: ' + target);
    let size = ['DECIMAL', 'NUMERIC'].includes(target)
        ? 5
        : target === 'CHAR'
          ? 1
          : ['CLOB', 'BLOB'].includes(target)
            ? 2147483647
            : target === 'LONG VARCHAR'
              ? 32700
              : 0,
      scale = 0;
    if (tokens[at] === '(') {
      if (!['CHAR', 'VARCHAR', 'CLOB', 'BLOB', 'DECIMAL', 'NUMERIC'].includes(target))
        fail('このCAST先には桁数を指定できません。');
      at++;
      if (!/^\d+$/.test(tokens[at] ?? '')) fail('CASTの桁数が不正です。');
      size = Number(tokens[at++]);
      if (['CLOB', 'BLOB'].includes(target) && ['K', 'M', 'G'].includes(upper(tokens[at]) ?? '')) {
        size *= 1024 ** ({ K: 1, M: 2, G: 3 } as Record<string, number>)[upper(tokens[at++])!]!;
      }
      if (tokens[at] === ',') {
        if (!['DECIMAL', 'NUMERIC'].includes(target))
          fail('このCAST先には小数桁を指定できません。');
        at++;
        if (!/^\d+$/.test(tokens[at] ?? '')) fail('CASTの小数桁が不正です。');
        scale = Number(tokens[at++]);
      }
      need(')');
    }
    if (
      ['CHAR', 'VARCHAR', 'CLOB', 'BLOB', 'DECIMAL', 'NUMERIC'].includes(target) &&
      (!size ||
        size >
          (target === 'CHAR'
            ? 254
            : target === 'VARCHAR'
              ? 32672
              : ['CLOB', 'BLOB'].includes(target)
                ? 2147483647
                : 31) ||
        scale > size)
    )
      fail('CASTの精度が範囲外です。');
    let bitData = false;
    if (upper(tokens[at]) === 'FOR') {
      if (!['CHAR', 'VARCHAR', 'LONG VARCHAR'].includes(target))
        fail('FOR BIT DATAはCHAR/VARCHAR/LONG VARCHARだけに指定できます。');
      at++;
      need('BIT');
      need('DATA');
      bitData = true;
    }
    need(')');
    const typeSQL =
      target +
      (size && !target.startsWith('LONG VARCHAR')
        ? '(' + size + (scale ? ',' + scale : '') + ')'
        : '') +
      (bitData ? ' FOR BIT DATA' : '');
    if (bitData) target += ' FOR BIT DATA';
    return {
      node: {
        kind: 'cast',
        target,
        size,
        scale,
        args: [operand.node],
        sql: 'CAST(' + operand.node.sql + ' AS ' + typeSQL + ')',
      },
      end: at,
    };
  }
  if (
    argument &&
    ['ABS', 'ABSVAL', 'SQRT', 'MOD', 'COALESCE', 'VALUE', 'NULLIF'].includes(upper(value) ?? '') &&
    tokens[at] === '('
  ) {
    at++;
    const args: SqlDefault[] = [];
    do {
      const operand = readDefaultArgument(tokens, at, depth + 1);
      at = operand.end;
      args.push(operand.node);
      if (args.length > 32) fail('関数の引数は32個までです。');
    } while (tokens[at] === ',' && ++at > 0);
    need(')');
    const name =
      upper(value) === 'ABSVAL' ? 'ABS' : upper(value) === 'VALUE' ? 'COALESCE' : upper(value)!;
    if (
      (['ABS', 'SQRT'].includes(name) && args.length !== 1) ||
      (['MOD', 'NULLIF'].includes(name) && args.length !== 2) ||
      (name === 'COALESCE' && args.length < 2)
    )
      fail('関数の引数数が不正です。');
    const sql = name + '(' + args.map((arg) => arg.sql).join(', ') + ')';
    return {
      node: ['COALESCE', 'NULLIF'].includes(name)
        ? { kind: 'scalar', name: name as 'COALESCE' | 'NULLIF', args, sql }
        : { kind: 'numeric', operator: name as 'ABS' | 'SQRT' | 'MOD', args, sql },
      end: at,
    };
  }
  if (
    argument &&
    [
      'LENGTH',
      'SUBSTR',
      'LOCATE',
      'TRIM',
      'LTRIM',
      'RTRIM',
      'UPPER',
      'LOWER',
      'UCASE',
      'LCASE',
    ].includes(upper(value) ?? '') &&
    tokens[at] === '('
  ) {
    at++;
    const args: SqlDefault[] = [];
    const alias = upper(value)!;
    let name =
      alias === 'SUBSTRING'
        ? 'SUBSTR'
        : alias === 'UCASE'
          ? 'UPPER'
          : alias === 'LCASE'
            ? 'LOWER'
            : ['LTRIM', 'RTRIM'].includes(alias)
              ? 'TRIM'
              : alias;
    let mode: 'BOTH' | 'LEADING' | 'TRAILING' =
      alias === 'LTRIM' ? 'LEADING' : alias === 'RTRIM' ? 'TRAILING' : 'BOTH';
    if (alias === 'TRIM') {
      const specified = ['BOTH', 'LEADING', 'TRAILING'].includes(upper(tokens[at]) ?? '');
      if (specified) mode = upper(tokens[at++]) as typeof mode;
      let character: SqlDefault = { kind: 'atom', valueKind: 'string', sql: "' '" };
      if (upper(tokens[at]) === 'FROM') {
        at++;
        const source = readDefaultArgument(tokens, at, depth + 1);
        at = source.end;
        args.push(source.node, character);
      } else {
        const first = readDefaultArgument(tokens, at, depth + 1);
        at = first.end;
        if (upper(tokens[at]) === 'FROM') {
          character = first.node;
          at++;
          const source = readDefaultArgument(tokens, at, depth + 1);
          at = source.end;
          args.push(source.node, character);
        } else {
          if (specified) fail('TRIMのFROMが必要です。');
          args.push(first.node, character);
        }
      }
    } else {
      do {
        const operand = readDefaultArgument(tokens, at, depth + 1);
        at = operand.end;
        args.push(operand.node);
        if (args.length > 3) fail('関数の引数数が不正です。');
      } while (tokens[at] === ',' && ++at > 0);
      if (name === 'TRIM') args.push({ kind: 'atom', valueKind: 'string', sql: "' '" });
    }
    need(')');
    if (
      (['LENGTH', 'UPPER', 'LOWER'].includes(name) && args.length !== 1) ||
      (['SUBSTR', 'LOCATE'].includes(name) && ![2, 3].includes(args.length)) ||
      (name === 'TRIM' && args.length !== 2)
    )
      fail('関数の引数数が不正です。');
    const sql =
      name === 'TRIM'
        ? 'TRIM(' + mode + ' ' + args[1]!.sql + ' FROM ' + args[0]!.sql + ')'
        : name + '(' + args.map((arg) => arg.sql).join(', ') + ')';
    return {
      node: {
        kind: 'builtin',
        name: name as 'LENGTH' | 'SUBSTR' | 'LOCATE' | 'TRIM' | 'UPPER' | 'LOWER',
        ...(name === 'TRIM' ? { mode } : {}),
        args,
        sql,
      },
      end: at,
    };
  }
  if (argument && identifier(value) && tokens[at] !== '(' && tokens.resolveInput) {
    const input = tokens.resolveInput(start);
    if (input) return input;
  }
  const qualifiedSysfun =
    (upper(value) === 'SYSFUN' || value === '"SYSFUN"') &&
    tokens[at] === '.' &&
    tokens[at + 2] === '(';
  const routine = qualifiedSysfun ? (tokens[at + 1] ?? '') : value;
  const sysfunName = routine.startsWith('"') ? unquote(routine) : upper(routine)!;
  const knownSysfun = (sqlSysfunNames as readonly string[]).includes(sysfunName);
  if (argument && (qualifiedSysfun || (tokens[at] === '(' && knownSysfun))) {
    const name = sysfunName;
    if (knownSysfun) {
      at += qualifiedSysfun ? 3 : 1;
      const args: SqlDefault[] = [];
      if (tokens[at] !== ')') {
        while (true) {
          const operand = readDefaultArgument(tokens, at, depth + 1);
          args.push(operand.node);
          at = operand.end;
          if (tokens[at] !== ',') break;
          at++;
        }
      }
      need(')');
      if (args.length !== (name === 'PI' || name === 'RANDOM' ? 0 : name === 'ATAN2' ? 2 : 1))
        fail('SYSFUNの引数数が原本のcatalogと一致しません。');
      return {
        node: {
          kind: 'sysfun',
          name: name as Extract<SqlDefault, { kind: 'sysfun' }>['name'],
          args,
          sql: 'SYSFUN.' + name + '(' + args.map((arg) => arg.sql).join(',') + ')',
        },
        end: at,
      };
    }
    if (
      [
        'ACOS',
        'ASIN',
        'ATAN',
        'ATAN2',
        'COS',
        'SIN',
        'TAN',
        'LN',
        'LOG',
        'LOG10',
        'EXP',
        'RANDOM',
        'RAND',
        'COT',
        'COSH',
        'SINH',
        'TANH',
      ].includes(name)
    )
      fail(
        'Derby SYSFUN catalog/bodyは原典にありますが、このStrictMath/shared adapterは未実装です: ' +
          name,
      );
    fail('Derby DataDictionaryImpl:231–255: SYSFUN catalogにこの関数はありません: ' + name);
  }
  if (
    argument &&
    !['DATE', 'TIME', 'TIMESTAMP'].includes(upper(value) ?? '') &&
    identifier(value) &&
    (tokens[at] === '(' || tokens[at] === '.')
  ) {
    if (upper(value) === 'IDENTITY_VAL_LOCAL') {
      need('(');
      need(')');
      return {
        node: { kind: 'register', connection: 'IDENTITY_VAL_LOCAL', sql: 'IDENTITY_VAL_LOCAL()' },
        end: at,
      };
    }
    if (upper(value) === 'SUBSTRING')
      fail(
        'Derby 10.12 sqlgrammar.jj:6189–6196: SUBSTRINGはJDBC {fn SUBSTRING(...)}の形だけです。裸の名前を組込みとして代用しません。',
      );
    if (upper(value) === 'GETCURRENTCONNECTION')
      fail('DEFAULT_RESTRICTIONのINTERNAL_SQL_ILLEGALで禁止される関数です。');
    if (['UPPER', 'LOWER', 'UCASE', 'LCASE'].includes(upper(value)!))
      fail(
        'DB territory/case-mapping contextが未設定です（D15と同じlocale選択）。SQLChar:2613–2659,3075–3104はDB LocaleFinderを使います。JVM/host locale・SQLite ASCII・別Unicode versionでは代用せず、共有mapping/profile adapterも未実装です。',
      );
    if (['XMLPARSE', 'XMLSERIALIZE', 'XMLEXISTS', 'XMLQUERY'].includes(upper(value)!))
      fail(
        'D16(a)区分3（ADR 0008）の仕様差: nested SQL XMLは拒否します（XML_DOC_ANY/sequence carrier・XPath・JAXP parser/DTD/serializer、SqlXmlUtil:145–215,262–290）。原本で許可される形ですが、ヘルプ・サンプル・取込projectで使用が分かれば実装対象へ戻します。定義のXML形式とは別で、近似文字列や外部DTD取得で代用しません。',
      );
    if (
      [
        'IDENTITY_VAL_LOCAL',
        'LENGTH',
        'SUBSTR',
        'SUBSTRING',
        'UPPER',
        'LOWER',
        'UCASE',
        'LCASE',
        'LTRIM',
        'RTRIM',
        'TRIM',
        'LOCATE',
        'YEAR',
        'MONTH',
        'DAY',
        'HOUR',
        'MINUTE',
        'SECOND',
        'CHAR',
        'VARCHAR',
        'INTEGER',
        'INT',
        'SMALLINT',
        'BIGINT',
        'DOUBLE',
        'XMLPARSE',
        'XMLSERIALIZE',
        'XMLEXISTS',
        'XMLQUERY',
      ].includes(upper(value)!)
    )
      fail('native scalar builtinの共有adapterは未実装です: ' + value);
    const name = qualifiedSqlName(tokens, at - 1);
    if (name && tokens[at + 2] === '(')
      fail(
        'D16(a)区分3（ADR 0008）の仕様差: schema/Java routineの実行ABI/catalog未提供の関数は拒否します: ' +
          name +
          '。標準関数は別の共有catalogで扱います。ヘルプ・サンプル・取込projectで使用が分かれば実装対象へ戻します。',
      );
    // Unqualified calls may resolve through SYSFUN (StaticMethodCallNode:270–279).
    // Their unresolved alias/catalog binding is not proof of a rare Java routine.
    fail(
      'schema/Java routineの実行ABI/catalog adapterは未対応です（標準SYSFUNへの無修飾名解決を含む）: ' +
        value,
    );
  }
  if (value === '{' && argument && upper(tokens[at]) === 'FN') {
    // Derby escapedValueFunction admits userNode(), not currentRoleNode().
    if (upper(tokens[at + 1]) === 'CURRENT_ROLE')
      fail('CURRENT_ROLEはJDBC USER escapeの対象ではありません。');
    if (['USER', 'CURRENT_USER', 'SESSION_USER'].includes(upper(tokens[at + 1]) ?? '')) {
      const name = upper(tokens[at + 1])!;
      at += 2;
      need('(');
      need(')');
      need('}');
      return { node: { kind: 'register', sql: name }, end: at };
    }
    if (['CURDATE', 'CURTIME'].includes(upper(tokens[at + 1]) ?? '')) {
      const name = upper(tokens[at + 1]) === 'CURDATE' ? 'CURRENT_DATE' : 'CURRENT_TIME';
      at += 2;
      need('(');
      need(')');
      need('}');
      return { node: { kind: 'current', name, sql: name }, end: at };
    }
    if (upper(tokens[at + 1]) === 'CONCAT') {
      at += 2;
      need('(');
      const left = readDefaultArgument(tokens, at, depth + 1);
      at = left.end;
      need(',');
      const right = readDefaultArgument(tokens, at, depth + 1);
      at = right.end;
      need(')');
      need('}');
      return {
        node: {
          kind: 'concat',
          args: [left.node, right.node],
          sql: '(' + left.node.sql + ' || ' + right.node.sql + ')',
        },
        end: at,
      };
    }
    if (
      [
        'PI',
        'SIGN',
        'CEILING',
        'FLOOR',
        'DEGREES',
        'RADIANS',
        'RAND',
        'EXP',
        'LOG',
        'LOG10',
        'ACOS',
        'ASIN',
        'ATAN',
        'ATAN2',
        'SIN',
        'COS',
        'TAN',
        'COT',
      ].includes(upper(tokens[at + 1]) ?? '')
    ) {
      const rewritten: SqlValueTokens = ['SYSFUN', '.', ...tokens.slice(at + 1)];
      if (tokens.resolveInput)
        rewritten.resolveInput = (index) => {
          const input = tokens.resolveInput!(index + at - 1);
          return input ? { ...input, end: input.end - at + 1 } : undefined;
        };
      const parsed = readDefault(rewritten, 0, depth + 1, true);
      at += parsed.end - 1;
      need('}');
      return { node: parsed.node, end: at };
    }
    if (
      [
        'ACOS',
        'ASIN',
        'ATAN',
        'ATAN2',
        'COS',
        'SIN',
        'TAN',
        'EXP',
        'LOG',
        'LOG10',
        'RAND',
        'COT',
      ].includes(upper(tokens[at + 1]) ?? '')
    )
      fail(
        'Derby SYSFUN catalog/bodyは原典にありますが、このStrictMath/shared adapterは未実装です: ' +
          tokens[at + 1],
      );
    if (upper(tokens[at + 1]) === 'LENGTH') {
      at += 2;
      need('(');
      const operand = readDefaultArgument(tokens, at, depth + 1);
      at = operand.end;
      need(')');
      need('}');
      const trim: SqlDefault = {
        kind: 'builtin',
        name: 'TRIM',
        mode: 'TRAILING',
        args: [operand.node, { kind: 'atom', valueKind: 'string', sql: "' '" }],
        sql: 'RTRIM(' + operand.node.sql + ')',
      };
      return {
        node: {
          kind: 'builtin',
          name: 'LENGTH',
          args: [trim],
          sql: '{fn LENGTH(' + operand.node.sql + ')}',
        },
        end: at,
      };
    }
    if (['TIMESTAMPADD', 'TIMESTAMPDIFF'].includes(upper(tokens[at + 1]) ?? '')) {
      const operator = upper(tokens[at + 1]) as 'TIMESTAMPADD' | 'TIMESTAMPDIFF';
      at += 2;
      need('(');
      const interval = upper(tokens[at++])?.replace(/^SQL_TSI_/, '');
      if (
        !(sqlTimestampIntervals as readonly string[]).includes(interval ?? '') ||
        !(upper(tokens[at - 1]) ?? '').startsWith('SQL_TSI_')
      )
        fail('JDBC intervalはSQL_TSI_*定数です。');
      need(',');
      const first = readDefaultArgument(tokens, at, depth + 1);
      at = first.end;
      need(',');
      const receiver = readDefaultArgument(tokens, at, depth + 1);
      at = receiver.end;
      need(')');
      need('}');
      return {
        node: {
          kind: 'calendar',
          operator,
          interval: interval as (typeof sqlTimestampIntervals)[number],
          // Receiver is generated first (TernaryOperatorNode:325–382), although
          // the SQL spelling puts it last. Preserve that order in the value AST.
          args: [receiver.node, first.node],
          sql:
            '{fn ' +
            operator +
            '(SQL_TSI_' +
            interval +
            ',' +
            first.node.sql +
            ',' +
            receiver.node.sql +
            ')}',
        },
        end: at,
      };
    }
    const escaped = upper(tokens[at + 1]) ?? '';
    if (
      ![
        'GETCURRENTCONNECTION',
        'ABS',
        'ABSVAL',
        'SQRT',
        'MOD',
        'IDENTITY_VAL_LOCAL',
        'SUBSTR',
        'SUBSTRING',
        'UPPER',
        'LOWER',
        'UCASE',
        'LCASE',
        'LTRIM',
        'RTRIM',
        'TRIM',
        'LOCATE',
        'COALESCE',
        'VALUE',
        'DATE',
        'TIME',
        'TIMESTAMP',
        'DOUBLE',
        'CHAR',
        'VARCHAR',
        'INTEGER',
        'INT',
        'SMALLINT',
        'BIGINT',
        'YEAR',
        'MONTH',
        'DAY',
        'HOUR',
        'MINUTE',
        'SECOND',
        'XMLPARSE',
        'XMLSERIALIZE',
        'XMLEXISTS',
        'XMLQUERY',
        'TIMESTAMPADD',
        'TIMESTAMPDIFF',
        'CONCAT',
        'ACOS',
        'ASIN',
        'ATAN',
        'ATAN2',
        'COS',
        'SIN',
        'TAN',
        'PI',
        'DEGREES',
        'RADIANS',
        'EXP',
        'LOG',
        'LOG10',
        'CEILING',
        'FLOOR',
        'SIGN',
        'RAND',
        'COT',
      ].includes(escaped)
    )
      fail(
        'Derby escapedValueFunction (sqlgrammar.jj:6176–6250) はこのJDBC関数形式を許可しません。',
      );
    // G:6189–6196: SUBSTRING is an escaped-only alias, not a bare builtin.
    // Keep input-slot offsets unchanged and never mutate the caller's tokens.
    const rewritten: SqlValueTokens =
      escaped === 'SUBSTRING'
        ? Object.assign([...tokens], { resolveInput: tokens.resolveInput })
        : tokens;
    if (escaped === 'SUBSTRING') rewritten[at + 1] = 'SUBSTR';
    const operand = readDefault(rewritten, at + 1, depth + 1, true);
    at = operand.end;
    need('}');
    return { node: operand.node, end: at };
  }
  if (value === '{') {
    const type = ({ D: 'DATE', T: 'TIME', TS: 'TIMESTAMP' } as Record<string, SqlTemporalType>)[
      upper(tokens[at++]) ?? ''
    ];
    const literal = tokens[at++];
    if (!type || !literal || !/^'(?:[^']|'')*'$/.test(literal))
      fail('JDBC日時リテラルが不正です。');
    need('}');
    return {
      node: { kind: 'atom', valueKind: 'temporal', type: type!, sql: type + ' ' + literal },
      end: at,
    };
  }
  if (upper(value) === 'CURRENT') {
    const part = upper(tokens[at++]);
    if (part === 'ISOLATION') {
      if (!argument) fail('CURRENT ISOLATIONは原本のDEFAULT rootでは許可されません。');
      return {
        node: { kind: 'register', connection: 'CURRENT ISOLATION', sql: 'CURRENT ISOLATION' },
        end: at,
      };
    }
    if (!part || !['DATE', 'TIME', 'TIMESTAMP', 'SCHEMA', 'SQLID'].includes(part))
      fail('未対応のCURRENT registerです。');
    return {
      node: ['SCHEMA', 'SQLID'].includes(part!)
        ? { kind: 'register', sql: 'CURRENT ' + part }
        : { kind: 'current', sql: 'CURRENT ' + part, name: 'CURRENT_' + part },
      end: at,
    };
  }
  if (['CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP'].includes(upper(value) ?? ''))
    return {
      node: { kind: 'current', sql: value.toUpperCase(), name: value.toUpperCase() },
      end: at,
    };
  if (['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE'].includes(upper(value) ?? ''))
    return { node: { kind: 'register', sql: value.toUpperCase() }, end: at };
  if (['DATE', 'TIME', 'TIMESTAMP'].includes(upper(value) ?? '') && tokens[at] === '(') {
    const type = value.toUpperCase() as 'DATE' | 'TIME' | 'TIMESTAMP';
    at++;
    const argument = () => {
      try {
        return readDefaultArgument(tokens, at, depth + 1);
      } catch (error) {
        throw new Error(
          'DEFAULT: E18: 日時constructorの式引数には共有SQL adapterが必要です: ' + String(error),
        );
      }
    };
    const first = argument();
    at = first.end;
    const args = [first.node];
    if (tokens[at] === ',') {
      at++;
      const second = argument();
      at = second.end;
      args.push(second.node);
    }
    if (tokens[at] !== ')')
      fail('E18: 日時constructorの非定数引数には共有SQL式adapterが必要です。');
    at++;
    if ((type !== 'TIMESTAMP' && args.length !== 1) || args.length > 2)
      fail('日時constructorの引数数が不正です。');
    return {
      node: {
        kind: 'temporal',
        type,
        args,
        sql: type + '(' + args.map((arg) => arg.sql).join(', ') + ')',
      },
      end: at,
    };
  }
  if (!argument && identifier(value) && (tokens[at] === '(' || tokens[at] === '.'))
    fail(
      'Derby DEFAULT文法: DB2DefaultOption (sqlgrammar.jj:11609–11691) は日時以外の関数をDEFAULTのrootに許可しません。',
    );
  if (value === '+' || value === '-') value += tokens[at++] ?? '';
  if (['N', 'X', 'DATE', 'TIME', 'TIMESTAMP'].includes(upper(value) ?? ''))
    value =
      value.toUpperCase() +
      (['N', 'X'].includes(upper(value) ?? '') ? '' : ' ') +
      (tokens[at++] ?? '');
  if (
    !/^(?:X'(?:[0-9a-f]{2})*'|(?:N|DATE\s+|TIME\s+|TIMESTAMP\s+)?'(?:[^']|'')*'|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|NULL|TRUE|FALSE)$/i.test(
      value,
    )
  )
    fail('原本のDEFAULTでは使えない式です。定数・日時constructor/registerのみ指定できます。');
  if (/^[+-]?(?:\d|\.)/.test(value))
    return {
      node: {
        kind: 'atom',
        valueKind: 'number',
        numericKind: /e/i.test(value) ? 'approximate' : 'exact',
        sql: value,
      },
      end: at,
    };
  const valueKind = /^X'/i.test(value)
    ? 'binary'
    : /^(?:N)?'/i.test(value)
      ? 'string'
      : /^NULL$/i.test(value)
        ? 'null'
        : /^(?:TRUE|FALSE)$/i.test(value)
          ? 'boolean'
          : 'temporal';
  if (valueKind === 'temporal')
    return {
      node: {
        kind: 'atom',
        valueKind,
        type: value.split(' ')[0]!.toUpperCase() as SqlTemporalType,
        sql: value,
      },
      end: at,
    };
  return { node: { kind: 'atom', valueKind, sql: value }, end: at };
}
/** Constructor arguments use the same DEFAULT reader plus the original
 * additive/multiplicative precedence (sqlgrammar.jj:7517–7537). Root DEFAULT
 * arithmetic/functions remain invalid Derby productions. No SQL is executed. */
function readDefaultArgument(
  tokens: SqlValueTokens,
  start: number,
  depth: number,
  condition = false,
  minimum = condition ? 1 : 4,
  seed?: SqlDefault,
): { node: SqlDefault; end: number } {
  const precedence = (operator: string | undefined) =>
    operator === 'OR'
      ? 1
      : operator === 'AND'
        ? 2
        : [
              '=',
              '<>',
              '<',
              '>',
              '<=',
              '>=',
              'IS NULL',
              'IS NOT NULL',
              'IN',
              'NOT IN',
              'BETWEEN',
              'NOT BETWEEN',
              'LIKE',
              'NOT LIKE',
            ].includes(operator ?? '')
          ? 3
          : operator === '+' || operator === '-'
            ? 5
            : operator === '||' || operator === '*' || operator === '/'
              ? 6
              : 0;
  const operation = (at: number): [string, number] => {
    const one = upper(tokens[at]) ?? '',
      two = one + (tokens[at + 1] ?? '');
    if (['||', '<=', '>=', '<>'].includes(two)) return [two, 2];
    if (
      condition &&
      one === 'NOT' &&
      ['IN', 'BETWEEN', 'LIKE'].includes(upper(tokens[at + 1]) ?? '')
    )
      return ['NOT ' + upper(tokens[at + 1]), 2];
    if (condition && one === 'IS') {
      if (upper(tokens[at + 1]) === 'NULL') return ['IS NULL', 2];
      if (upper(tokens[at + 1]) === 'NOT' && upper(tokens[at + 2]) === 'NULL')
        return ['IS NOT NULL', 3];
    }
    return [one, 1];
  };
  let operations = 0;
  const binary = (
    at: number,
    minimum: number,
    nesting: number,
    initial?: SqlDefault,
  ): { node: SqlDefault; end: number } => {
    if (nesting > 32) throw new Error('DEFAULT: 式は32段までです。');
    let left = initial
      ? { node: initial, end: at }
      : readDefault(tokens, at, nesting, true, condition);
    while (precedence(operation(left.end)[0]) >= minimum) {
      if (++operations > 32) throw new Error('DEFAULT: 数値式は32演算までです。');
      const [operator, width] = operation(left.end);
      if (operator.endsWith('LIKE')) {
        const pattern = binary(left.end + width, 4, nesting + 1);
        const args = [left.node, pattern.node];
        let cursor = pattern.end;
        if (upper(tokens[cursor]) === 'ESCAPE') {
          const escape = binary(cursor + 1, 4, nesting + 1);
          args.push(escape.node);
          cursor = escape.end;
        }
        let node: SqlDefault = {
          kind: 'predicate',
          operator: 'LIKE',
          args,
          sql:
            '(' +
            left.node.sql +
            ' LIKE ' +
            pattern.node.sql +
            (args[2] ? ' ESCAPE ' + args[2].sql : '') +
            ')',
        };
        if (operator === 'NOT LIKE')
          node = {
            kind: 'predicate',
            operator: 'NOT',
            args: [node],
            sql: 'NOT (' + node.sql + ')',
          };
        left = { node, end: cursor };
        continue;
      }
      if (operator.endsWith('IN') || operator.endsWith('BETWEEN')) {
        const negate = operator.startsWith('NOT ');
        let cursor = left.end + width;
        let predicate: SqlDefault;
        if (operator.endsWith('IN')) {
          if (tokens[cursor++] !== '(') throw new Error('DEFAULT: INの括弧が必要です。');
          const args: SqlDefault[] = [left.node];
          do {
            const item = binary(cursor, 4, nesting + 1);
            args.push(item.node);
            cursor = item.end;
            if (args.length > 33) throw new Error('DEFAULT: INは32値までです。');
          } while (tokens[cursor] === ',' && ++cursor > 0);
          if (tokens[cursor++] !== ')') throw new Error('DEFAULT: INの閉じ括弧が必要です。');
          predicate = {
            kind: 'predicate',
            operator: 'IN',
            args,
            sql:
              '(' +
              left.node.sql +
              ' IN (' +
              args
                .slice(1)
                .map((arg) => arg.sql)
                .join(',') +
              '))',
          };
        } else {
          const lower = binary(cursor, 4, nesting + 1);
          cursor = lower.end;
          if (upper(tokens[cursor++]) !== 'AND')
            throw new Error('DEFAULT: BETWEENのANDが必要です。');
          const higher = binary(cursor, 4, nesting + 1);
          cursor = higher.end;
          const compare = (operator: string, arg: SqlDefault): SqlDefault => ({
            kind: 'predicate',
            operator,
            args: [left.node, arg],
            sql: '(' + left.node.sql + ' ' + operator + ' ' + arg.sql + ')',
          });
          const lo = compare('>=', lower.node),
            hi = compare('<=', higher.node);
          predicate = {
            kind: 'predicate',
            operator: 'AND',
            args: [lo, hi],
            between: negate ? 'NOT BETWEEN' : 'BETWEEN',
            betweenLeft: left.node,
            // Retain original construct provenance through SQLTools persistence;
            // ordinary AND must not erase the DEFAULT cache-safety boundary.
            sql:
              '(' + left.node.sql + ' BETWEEN ' + lower.node.sql + ' AND ' + higher.node.sql + ')',
          };
        }
        if (negate)
          predicate = {
            kind: 'predicate',
            operator: 'NOT',
            args: [predicate],
            sql: 'NOT (' + predicate.sql + ')',
          };
        left = { node: predicate, end: cursor };
        continue;
      }
      const right = operator.startsWith('IS ')
        ? undefined
        : binary(left.end + width, precedence(operator) + 1, nesting + 1);
      const args = right ? [left.node, right.node] : [left.node];
      const sql = '(' + left.node.sql + ' ' + operator + (right ? ' ' + right.node.sql : '') + ')';
      left = {
        node:
          operator === '||'
            ? { kind: 'concat', args, sql }
            : precedence(operator) <= 3
              ? { kind: 'predicate', operator, args, sql }
              : { kind: 'numeric', operator: operator as '+' | '-' | '*' | '/', args, sql },
        end: right?.end ?? left.end + width,
      };
    }
    return left;
  };
  return binary(start, minimum, depth, seed);
}
/** The SAME value reader as DEFAULT, with explicit typed row bindings. No SQL executes. */
export function readSqlValueTokens(
  values: string[],
  start: number,
  resolveInput: NonNullable<SqlValueTokens['resolveInput']>,
): { node: SqlDefault; end: number } {
  const tokens: SqlValueTokens = Object.assign(values, { resolveInput });
  return readDefaultArgument(tokens, start, 0);
}
export function parseSqlDefault(text: string): SqlDefault {
  // The newline prevents a line comment from swallowing the guard. Keeping the
  // closing guard also makes a fragment's trailing semicolon an internal error.
  const tokens = sqlTokens('(' + text + '\n)');
  const parsed = (() => {
    try {
      return readDefault(tokens, 0);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.includes('binary') &&
        !error.message.includes('位置')
      )
        throw new Error(error.message + '（位置 1）');
      throw error;
    }
  })();
  if (parsed.end !== tokens.length) throw new Error('DEFAULT: 既定値以外の構文です。');
  // Check every arm/intermediate, including binary hidden by an outer LENGTH
  // or VARCHAR cast. This does not broaden the original DEFAULT root grammar.
  const inspect = (node: SqlDefault): void => {
    const refusal = sqlComputedBinaryRefusal(node) ?? sqlBinaryPredicateRefusal(node);
    if (refusal)
      throw new Error(refusal + '（位置 ' + (Math.max(0, text.indexOf(node.sql)) + 1) + '）');
    if ('args' in node) node.args.forEach(inspect);
  };
  inspect(parsed.node);
  return parsed.node;
}
/** A type expression must not smuggle a Derby identity declaration into a
 * normal managed column. Tokenize so comments/literal words are not declarations. */
export function sqlIdentityDeclaration(text: string): boolean {
  try {
    return /\bGENERATED (?:ALWAYS|BY DEFAULT) AS IDENTITY\b/.test(
      sqlTokens(text)
        .map((token) => (/^[A-Z_]+$/i.test(token) ? token.toUpperCase() : '#'))
        .join(' '),
    );
  } catch {
    return false; // Existing type/DDL validation owns malformed SQL expressions.
  }
}
export type ParsedCreateTable = { table: ModelTable; notices: string[] };
export class CreateTableSyntaxError extends Error {
  constructor(
    message: string,
    public readonly token: number,
  ) {
    super('CREATE TABLE: ' + message + '（位置 ' + (token + 1) + '）');
  }
}
export type ParsedSqlForeignKey = {
  token: number;
  fields: string[];
  target: string;
  targetFields?: string[];
  modifiers: boolean;
  defaultModifiers: boolean;
  clause: string;
  name?: string;
};
export type CreateTableTypeReader = (
  tokens: readonly string[],
  at: number,
) => { type: string; size: number; scale: number; end: number; expression?: string } | undefined;

/** Deliberately finite CREATE TABLE grammar; unknown clauses never disappear. */
export function parseCreateTable(
  sql: string,
  onForeignKey?: (key: ParsedSqlForeignKey) => void,
  readType?: CreateTableTypeReader,
  alterForeignKey = false,
): ParsedCreateTable {
  const tokens = sqlTokens(sql);
  let at = 0;
  const notices: string[] = [];
  const fail = (message: string): never => {
    throw new CreateTableSyntaxError(message, at);
  };
  const take = (word: string) => upper(tokens[at]) === word && ++at > 0;
  const need = (word: string) => {
    if (!take(word)) fail(word + ' が必要です。');
  };
  const id = () => {
    if (!identifier(tokens[at])) return fail('識別子が必要です。');
    return unquote(tokens[at++]!);
  };
  const ids = () => {
    need('(');
    const values = [id()];
    while (take(',')) values.push(id());
    need(')');
    return values;
  };
  const number = () => {
    const text = tokens[at++];
    if (!text || !/^\d+$/.test(text)) return fail('整数の桁数が必要です。');
    return Number(text);
  };
  const foreign = (fields: string[], token: number, name?: string) => {
    const target = id();
    const targetFields = tokens[at] === '(' ? ids() : undefined;
    const modifiersStart = at;
    let defaultModifiers = true;
    if (take('MATCH') && !take('SIMPLE')) {
      if (!take('FULL') && !take('PARTIAL')) fail('未対応のMATCHです。');
      defaultModifiers = false;
    }
    const events = new Set<string>();
    while (take('ON')) {
      const event = upper(tokens[at]) ?? '';
      if (!take('DELETE') && !take('UPDATE')) fail('未対応の参照動作です。');
      if (onForeignKey && events.has(event)) fail('参照動作が重複しています: ' + event);
      events.add(event);
      if (take('NO')) need('ACTION');
      else {
        defaultModifiers = false;
        if (take('SET')) {
          if (!take('NULL') && !take('DEFAULT')) fail('未対応のSETです。');
        } else if (!take('CASCADE') && !take('RESTRICT')) fail('未対応の参照動作です。');
      }
    }
    let deferrable = false;
    if (upper(tokens[at]) === 'NOT' && upper(tokens[at + 1]) === 'DEFERRABLE') {
      at += 2;
    } else if (take('DEFERRABLE')) {
      deferrable = true;
      defaultModifiers = false;
    }
    if (take('INITIALLY') && !take('IMMEDIATE')) {
      if (!take('DEFERRED')) fail('未対応の遅延指定です。');
      if (onForeignKey && !deferrable)
        fail('INITIALLY DEFERRED には DEFERRABLE の指定が必要です。');
      defaultModifiers = false;
    }
    const clause = tokens
      .slice(modifiersStart, at)
      .map((word) => word.toUpperCase())
      .join(' ');
    if (onForeignKey)
      onForeignKey({
        token,
        fields,
        target,
        targetFields,
        modifiers: at !== modifiersStart,
        defaultModifiers,
        clause,
        name,
      });
    else notices.push('外部キー制約は無視しました（定義に参照は作成しません）。');
  };
  if (alterForeignKey) {
    // Modeler-only: reuse the same reference grammar, with no database mutation.
    if (!onForeignKey || !readType) fail('ALTER TABLE は設計インポート専用です。');
    need('ALTER');
    need('TABLE');
    const table = newTable(id(), '');
    do {
      need('ADD');
      const name = take('CONSTRAINT') ? id() : undefined;
      need('FOREIGN');
      need('KEY');
      const fields = ids();
      need('REFERENCES');
      foreign(fields, at - 1, name);
    } while (take(','));
    if (at !== tokens.length) fail('未対応の ALTER TABLE 構文です: ' + tokens[at]);
    return { table, notices };
  }
  need('CREATE');
  need('TABLE');
  if (upper(tokens[at]) === 'IF')
    fail('IF NOT EXISTS は未対応です。既存の定義への追加は重複エラーになります。');
  const table = newTable(id(), '');
  table.name = table.id;
  if (tokens[at] === '.') fail('スキーマ修飾名は未対応です。単一のテーブルIDを指定してください。');
  need('(');
  do {
    let constraintName: string | undefined;
    if (take('CONSTRAINT')) {
      constraintName = id();
      if (!['PRIMARY', 'UNIQUE', 'FOREIGN'].includes(upper(tokens[at]) ?? ''))
        fail('未対応のテーブル制約です。');
    }
    if (take('PRIMARY')) {
      need('KEY');
      table.keys.push({ type: 'PK', fields: ids() });
    } else if (take('UNIQUE')) table.keys.push({ type: 'SK', fields: ids() });
    else if (take('FOREIGN')) {
      need('KEY');
      const fields = ids();
      need('REFERENCES');
      foreign(fields, at - 1, constraintName);
    } else {
      if (
        readType &&
        ['CHECK', 'EXCLUDE', 'KEY', 'INDEX', 'PERIOD'].includes(upper(tokens[at]) ?? '')
      )
        fail('設計に表現できないテーブル制約です: ' + tokens[at]);
      const field = newField(id(), '');
      field.name = field.id;
      field.size = 0;
      const catalogRefusal = sqlCatalogTypeRefusal(
        qualifiedSqlName(tokens, at) ?? tokens[at] ?? '',
      );
      if (catalogRefusal) throw new CreateTableSyntaxError(field.id + ': ' + catalogRefusal, at);
      const extraType = readType?.(tokens, at);
      if (extraType) {
        at = extraType.end;
        field.type = extraType.type;
        field.size = extraType.size;
        field.scale = extraType.scale;
        if (extraType.expression) field.attributes.SQLExpression = extraType.expression;
      } else {
        const typeToken = at;
        let type = upper(tokens[at++]) ?? '';
        if (
          ['TIME', 'TIMESTAMP'].includes(type) &&
          (upper(tokens[at]) === 'WITH' || upper(tokens[at]) === 'WITHOUT')
        ) {
          const zoned = take('WITH');
          if (!zoned) need('WITHOUT');
          need('TIME');
          need('ZONE');
          if (zoned) type = type === 'TIME' ? 'TIMETZ' : 'TIMESTAMPTZ';
        }
        if (
          ![
            'CHAR',
            'VARCHAR',
            'TEXT',
            'INTEGER',
            'SMALLINT',
            'BIGINT',
            'DOUBLE',
            'DECIMAL',
            'NUMERIC',
            'REAL',
            'DATE',
            'TIME',
            'TIMETZ',
            'TIMESTAMP',
            'TIMESTAMPTZ',
          ].includes(type)
        )
          throw new CreateTableSyntaxError('未対応の型です: ' + type, typeToken);
        field.type = type === 'TEXT' ? 'LONG VARCHAR' : type;
        if (type === 'TEXT') field.size = 1_000_000;
        if (type === 'CHAR') field.size = 1;
        if (type === 'VARCHAR') field.size = 100;
        if (type === 'DECIMAL' || type === 'NUMERIC') field.size = 38;
        if (type === 'INTEGER') field.size = 10;
        if (type === 'SMALLINT') field.size = 5;
        if (type === 'BIGINT') field.size = 19;
        if (type === 'DOUBLE') take('PRECISION');
        if (take('(')) {
          if (!['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(type))
            fail('この型の桁数指定は未対応です。');
          field.size = number();
          if (take(',')) {
            if (!['DECIMAL', 'NUMERIC'].includes(type)) fail('小数桁は数値型のみです。');
            field.scale = number();
          }
          need(')');
        }
        if (
          field.size > 1_000_000 ||
          field.scale > 100 ||
          (['CHAR', 'VARCHAR', 'DECIMAL', 'NUMERIC'].includes(type) &&
            (!field.size || field.scale > field.size))
        )
          fail('桁数・小数桁が範囲外です。');
      }
      const seen = new Set<string>();
      while (tokens[at] !== ',' && tokens[at] !== ')' && at < tokens.length) {
        const columnConstraint = take('CONSTRAINT') ? id() : undefined;
        const clause = upper(tokens[at]) ?? '';
        if (seen.has(clause)) fail('列制約が重複しています: ' + clause);
        seen.add(clause);
        if (take('NOT')) {
          if (seen.has('NULL')) fail('NULL指定が競合しています。');
          need('NULL');
          field.nullable = false;
        } else if (take('NULL')) {
          if (seen.has('NOT')) fail('NULL指定が競合しています。');
        } else if (take('PRIMARY')) {
          need('KEY');
          table.keys.push({ type: 'PK', fields: [field.id] });
        } else if (take('UNIQUE')) table.keys.push({ type: 'SK', fields: [field.id] });
        else if (take('REFERENCES')) foreign([field.id], at - 1, columnConstraint);
        else if (take('DEFAULT')) {
          const parsed = readDefault(tokens, at);
          at = parsed.end;
          field.attributes.Default = parsed.node.sql;
        } else if (
          readType &&
          ['CHECK', 'COLLATE', 'UNSIGNED', 'ZEROFILL', 'AUTO_INCREMENT', 'IDENTITY'].includes(
            clause,
          )
        )
          fail('設計に表現できない列制約です: ' + clause);
        else if (take('GENERATED'))
          fail(
            'GENERATED列/IDENTITY列の作成は未対応です。identity宣言を無視して通常列へ変換しません。',
          );
        else fail('未対応の列制約です: ' + tokens[at]);
      }
      table.fields.push(field);
    }
  } while (take(','));
  need(')');
  if (at !== tokens.length) fail('未対応の末尾構文です: ' + tokens[at]);
  if (!table.fields.length) fail('列が必要です。');
  const names = new Map(table.fields.map((f) => [f.id.toLowerCase(), f.id]));
  if (names.size !== table.fields.length) fail('列IDが重複しています。');
  if (table.keys.filter((k) => k.type === 'PK').length > 1) fail('主キーが重複しています。');
  for (const key of table.keys) {
    key.fields = key.fields.map(
      (name) => names.get(name.toLowerCase()) ?? fail('キーの列がありません: ' + name),
    );
    if (new Set(key.fields).size !== key.fields.length) fail('キー列が重複しています。');
    if (key.type === 'PK')
      for (const name of key.fields) table.fields.find((f) => f.id === name)!.nullable = false;
  }
  const validated = modelTableSchema.safeParse(table);
  if (!validated.success)
    fail(
      '定義のID・名称・列数が共有モデルの制限を超えています: ' + validated.error.issues[0]?.message,
    );
  return { table: validated.data!, notices };
}

/** Validate exactly one DEFAULT expression with the shared E18 grammar. The
 * returned atom is canonical; callers retaining physical SQL keep their raw slice.
 * Extra constraints/columns/statements must not be mistaken for an expression. */
export function parseSqlDefaultExpression(text: string): string {
  return parseSqlDefault(text).sql;
}

export function addTableFromSQL(document: ModelDocument, subsystem: string, sql: string) {
  if (!document.groups.some((group) => group.id === subsystem))
    throw new Error('作成先サブシステムを選択してください。');
  const parsed = parseCreateTable(sql);
  if (document.tables.some((table) => table.id.toLowerCase() === parsed.table.id.toLowerCase()))
    throw new Error('テーブルIDが重複しています: ' + parsed.table.id);
  parsed.table.group = subsystem;
  return {
    document: { ...document, tables: [...document.tables, parsed.table] },
    notices: parsed.notices,
  };
}
