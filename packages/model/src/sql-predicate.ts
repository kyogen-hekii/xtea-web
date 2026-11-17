import { newField, type ModelTable } from './application';
import {
  bindSqlCompatibilityContext,
  sqlConnectionRegister,
  type SqlCompatibilityContext,
} from './sql-compatibility-context';
import {
  parseSqlTemporal,
  sqlCastConstantText,
  parseSqlTemporalConstructor,
  type SqlTemporalFamily,
} from './sql-temporal';
import {
  readSqlValueTokens,
  sqlDefaultClob,
  sqlDefaultLongCharacter,
  sqlComputedBinaryRefusal,
  sqlDefaultBinaryDescriptor,
  sqlBinaryPredicateRefusal,
  sqlDefaultNondeterministic,
  validateSqlDefaultCacheSafety,
  validateSqlVolatileEvaluation,
  validateSqlRegeneratedOperand,
  validateSqlDefaultArguments,
  type SqlDefault,
} from './sql-ddl';

/** Canonical saved/imported SQL names and internal descriptor aliases share
 * one family. Do not infer comparison legality from an unnormalized spelling. */
function createSqlTypeHelpers() {
  function sqlTypeFamily(type: string): string {
    const name = type.trim().replace(/\s+/g, ' ').toUpperCase();
    if (name === 'CHAR FOR BIT DATA') return 'BINARY';
    if (name === 'VARCHAR FOR BIT DATA') return 'VARBINARY';
    if (name === 'LONG VARCHAR FOR BIT DATA') return 'LONGVARBINARY';
    if (name === 'LONG VARCHAR') return 'LONGVARCHAR';
    return name;
  }
  /** Transport classification is deliberately separate from comparability. */
  function sqlTypeBinary(type: string): boolean {
    return ['BINARY', 'VARBINARY', 'LONGVARBINARY', 'BLOB', 'BYTEA'].includes(sqlTypeFamily(type));
  }

  /** D16(a) category 1: declared fixed width does not guarantee padded storage.
   * Only equality/null/count/raw selection can consume every byte family. */
  function sqlBinaryPlanRefusal(type: string, operation: string): string | undefined {
    if (
      sqlTypeBinary(type) &&
      ![
        '=',
        '<>',
        '!=',
        'IN',
        'NOT IN',
        'IS NULL',
        'IS NOT NULL',
        'COUNT',
        'COUNT ALL',
        'COUNT(*)',
        'SELECT',
        'UNION ALL',
      ].includes(operation.toUpperCase())
    )
      return (
        operation +
        ': binary（固定/可変 FOR BIT DATA・LONG・BLOB）の順序・代表byte選択/重複削減はD16(a)区分1として拒否します。宣言幅や保存carrier幅を安全性の根拠にしません。定義は編集可能です。'
      );
    return undefined;
  }

  /** Derby TypeId:1169–1187 / DataTypeDescriptor:1336–1344. Shared by
   * parse-time checks and resolved runtime descriptors; NULL does not make a
   * non-comparable declared family comparable. IS NULL and COUNT ALL need none. */
  const sqlPredicateComparable = (type: string): boolean =>
    !['BLOB', 'CLOB', 'LONGVARBINARY', 'LONGVARCHAR', 'XML'].includes(sqlTypeFamily(type));
  return { sqlTypeFamily, sqlTypeBinary, sqlBinaryPlanRefusal, sqlPredicateComparable };
}
export const { sqlTypeFamily, sqlTypeBinary, sqlBinaryPlanRefusal, sqlPredicateComparable } =
  createSqlTypeHelpers();
/** Same closed family/comparability graph in packaged SQL readers. */
export function sqlTypeFunctionSource(): string {
  return (
    'const {sqlTypeFamily,sqlTypeBinary,sqlBinaryPlanRefusal,sqlPredicateComparable}=(' +
    createSqlTypeHelpers.toString() +
    ')();'
  );
}

/** Grammar aggregates plus AggregateNode:74–103's built-in modern catalog. */
export const sqlAggregateNames = [
  'COUNT',
  'SUM',
  'AVG',
  'MIN',
  'MAX',
  'VAR_POP',
  'VAR_SAMP',
  'STDDEV_POP',
  'STDDEV_SAMP',
] as const;
const statisticalAggregate = (name: string) =>
  name.startsWith('VAR_') || name.startsWith('STDDEV_');

export type SqlPosition = { start: number; end: number };
export class SqlParseError extends Error {
  constructor(
    message: string,
    public readonly position: SqlPosition,
    public readonly category: 'syntax' | 'reference' | 'unsupported' = 'syntax',
  ) {
    super(`SQL ${category}: ${message}（位置 ${position.start + 1}）`);
  }
}
export type SqlExpression = SqlPosition &
  (
    | {
        kind: 'field';
        table: string;
        field: string;
        type: string;
        binding?: number;
        query?: SqlSelect;
        queryIndex?: number;
      }
    | {
        kind: 'literal';
        value: string | null;
        valueType?: 'number' | 'string' | 'boolean' | 'null';
      }
    | { kind: 'computed'; expression: SqlDefault; inputs: SqlExpression[]; type: string }
    | { kind: 'subquery'; query: SqlSelect }
    | {
        kind: 'aggregate';
        name: (typeof sqlAggregateNames)[number];
        distinct: boolean;
        operand: SqlExpression | null;
        type: string;
      }
    | { kind: 'attribute'; source: 'SESSION_ATTRIBUTE' | 'USER_ATTRIBUTE'; name: string }
    | { kind: 'parameter'; name: string }
  );
export type SqlFrom = {
  table: string;
  alias: string;
  binding: number;
  derived?: SqlSelect;
  derivedColumn?: string;
  derivedColumns?: string[];
  groupedFrom?: { first: SqlFrom; joins: SqlJoin[] };
};
export type SqlJoin = SqlFrom & {
  type: string;
  on: SqlPredicate | null;
  /** Logical USING order (NATURAL uses the left output's common-column order). */
  joinColumns?: string[];
};
export type SqlSelect = SqlPosition &
  SqlFrom & {
    distinct?: boolean;
    /** Sole wildcard projection, expanded until all shared checks finish. */
    wildcard?: boolean;
    value: SqlExpression;
    where: SqlPredicate | null;
    joins?: SqlJoin[];
    values?: SqlExpression[];
    set?: {
      operator: 'UNION' | 'INTERSECT' | 'EXCEPT';
      all: boolean;
      left: SqlSelect;
      right: SqlSelect;
    };
    group?: SqlExpression[];
    having?: SqlPredicate | null;
    order?: {
      value: SqlExpression;
      descending: boolean;
      nulls: 'FIRST' | 'LAST';
      ordinal: boolean;
      column?: number;
    }[];
    output?: string;
    outputs?: { name: string; value: SqlExpression }[];
    wrapped?: SqlSelect;
    offset?: SqlExpression;
    fetch?: SqlExpression;
    jdbcLimit?: boolean;
  };
export type SqlPredicate = SqlPosition &
  (
    | { kind: 'and' | 'or'; operands: SqlPredicate[] }
    | { kind: 'not'; operand: SqlPredicate }
    | { kind: 'exists'; query: SqlSelect }
    | {
        kind: 'quantified';
        operator: string;
        quantifier: 'ANY' | 'SOME' | 'ALL';
        left: SqlExpression;
        query: SqlSelect;
      }
    | { kind: 'comparison'; operator: string; left: SqlExpression; right: SqlExpression }
    | { kind: 'null'; not: boolean; left: SqlExpression }
    | {
        kind: 'in' | 'between' | 'like';
        not: boolean;
        left: SqlExpression;
        values: SqlExpression[];
      }
  );
export type SqlParseScope = {
  sqlContext?: SqlCompatibilityContext | null;
  table: Pick<ModelTable, 'id' | 'fields'>;
  /** Tables in this definition only. No schemas, physical storage or other projects. */
  tables?: readonly Pick<ModelTable, 'id' | 'fields'>[];
  /** Explicit aliases of this same table, not joins to other tables. */
  aliases?: readonly string[];
  /** General parse-only callers may bind these later. FixedWhere does not support them. */
  parameters?: boolean;
};
type Token = SqlPosition & {
  kind: 'word' | 'string' | 'number' | 'attribute' | 'parameter' | 'symbol';
  value: string;
};
const numeric = (field: { type: string }) =>
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC', 'REAL', 'DOUBLE'].includes(field.type);
const reserved = new Set(
  'SELECT FROM WHERE AS AND OR NOT NULL TRUE FALSE IN EXISTS BETWEEN LIKE ESCAPE IS GROUP ORDER UNION INTERSECT EXCEPT HAVING FETCH OFFSET JOIN NATURAL OUTER INNER LEFT RIGHT FULL CROSS ON USING CASE WHEN THEN ELSE END DISTINCT ALL VALUES'.split(
    ' ',
  ),
);
const binary = (field: { type: string }) => sqlTypeBinary(field.type);
const textual = (field: { type: string }) =>
  ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'CLOB'].includes(sqlTypeFamily(field.type));

/** The fixed-WHERE lexical profile intentionally differs from DDL: double quotes are values,
 * comments/multiple statements/exponents are unsupported. Offsets are original UTF-16 units. */
function lex(text: string, profile?: SqlCompatibilityContext['formatProfile']): Token[] {
  const tokens: Token[] = [];
  const error = (
    message: string,
    start: number,
    end: number,
    category: SqlParseError['category'] = 'syntax',
  ): never => {
    throw new SqlParseError(message, { start, end }, category);
  };
  if (text.length > 16000) error('条件は16000文字までです。', 16000, text.length, 'unsupported');
  for (let at = 0; at < text.length;) {
    if (/\s/.test(text[at]!)) {
      at++;
      continue;
    }
    const start = at;
    const char = text[at]!;
    if (char === "'" || char === '"') {
      at++;
      let value = '',
        closed = false;
      while (at < text.length) {
        const next = text[at++]!;
        if (next !== char) value += next;
        else if (text[at] === char) {
          value += char;
          at++;
        } else {
          closed = true;
          break;
        }
      }
      if (!closed) error('文字列の引用符が閉じられていません。', start, at);
      tokens.push({ kind: 'string', value, start, end: at });
    } else {
      const rest = text.slice(at);
      const attribute = /^(?:SESSION_ATTRIBUTE|USER_ATTRIBUTE):[\p{L}\p{N}_.-]+/u.exec(rest);
      const parameter = /^(?:\?|[:@$][\p{L}_][\p{L}\p{N}_]*)/u.exec(rest);
      const number = /^\d+(?:\.\d+)?/.exec(rest);
      const word = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
      const symbol = /^(?:<=|>=|<>|!=|\|\||[=<>(),.*{}+\-/|])/.exec(rest);
      const match = attribute ?? parameter ?? number ?? word ?? symbol;
      if (!match || /^(?:--|\/\*)/.test(rest))
        error('未対応の文字・SQL構文です。', start, start + 1, 'unsupported');
      const value = match![0];
      if (number) {
        const [whole, fraction = ''] = value.split('.');
        const precision = Math.max(fraction.length, (whole! + fraction).replace(/^0+/, '').length);
        if (precision > 31)
          error(
            '31桁を超える数値定数のSQL adapterは未対応です。',
            start,
            start + value.length,
            'unsupported',
          );
      }
      at += value.length;
      tokens.push({
        kind: attribute
          ? 'attribute'
          : parameter
            ? 'parameter'
            : number
              ? 'number'
              : word
                ? 'word'
                : 'symbol',
        value,
        start,
        end: at,
      });
    }
    if (tokens.length > 512) error('条件式の要素が512個を超えています。', start, at, 'unsupported');
  }
  // Known temporal literal profiles share the DEFAULT adapter's D15 boundary.
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    if (token.kind !== 'word') continue;
    const name = token.value.toUpperCase(),
      next = tokens[i + 1];
    const type =
      ['DATE', 'TIME', 'TIMESTAMP'].includes(name) &&
      (next?.value === '(' || next?.kind === 'string')
        ? name
        : tokens[i - 1]?.value === '{'
          ? ({ D: 'DATE', T: 'TIME', TS: 'TIMESTAMP' } as const)[name as 'D' | 'T' | 'TS']
          : undefined;
    const value = type ? tokens[i + (next?.value === '(' ? 2 : 1)] : undefined;
    if (type && value?.kind === 'string' && (next?.value !== '(' || tokens[i + 3]?.value === ')')) {
      try {
        if (next?.value === '(')
          parseSqlTemporalConstructor(
            type as SqlTemporalFamily,
            type === 'TIME' ? sqlCastConstantText('TIME', value.value)! : value.value,
            undefined,
            profile,
          );
        else parseSqlTemporal(type as SqlTemporalFamily, value.value, undefined, profile, true);
      } catch (failure) {
        error(
          failure instanceof Error ? failure.message : String(failure),
          value.start,
          value.end,
          'unsupported',
        );
      }
    }
  }
  return tokens;
}

class PredicateParser {
  private readonly tokens: Token[];
  private at = 0;
  private depth = 0;
  private nextBinding = 1;
  private nextQuery = 1;
  private readonly bindings: {
    table: Pick<ModelTable, 'id' | 'fields'>;
    aliases: readonly string[];
    id: number;
    query: number;
    derived?: SqlSelect;
  }[];
  private queryDepth = 0;
  // Each member maps to its merged-column representative. Separate comma
  // operands must retain separate columns even when both use USING(K).
  private mergedColumns = new Map<number, Map<string, Map<number, number>>>();
  private onScopes = new Map<number, Set<number>>();
  private queryScopes = new WeakMap<SqlSelect, (typeof this.bindings)[number][]>();
  constructor(
    private readonly text: string,
    private readonly scope: SqlParseScope,
  ) {
    this.tokens = lex(text, scope.sqlContext?.formatProfile);
    this.bindings = [
      { table: scope.table, aliases: [scope.table.id, ...(scope.aliases ?? [])], id: 0, query: 0 },
    ];
  }
  private registerBinding(
    scopeStart: number,
    binding: (typeof this.bindings)[number],
    position: SqlPosition,
  ): void {
    if (
      this.bindings
        .slice(scopeStart)
        .some((scope) =>
          scope.aliases.some((alias) =>
            binding.aliases.some((name) => name.toUpperCase() === alias.toUpperCase()),
          ),
        )
    )
      this.fail('副問合せの別名が重複しています: ' + binding.aliases[0], 'reference', position);
    this.bindings.push(binding);
  }
  private position(): SqlPosition {
    return this.tokens[this.at] ?? { start: this.text.length, end: this.text.length };
  }
  private fail(
    message: string,
    category: SqlParseError['category'] = 'syntax',
    position = this.position(),
  ): never {
    throw new SqlParseError(message, position, category);
  }
  private is(value: string) {
    const token = this.tokens[this.at];
    return (
      !!token && ['word', 'symbol'].includes(token.kind) && token.value.toUpperCase() === value
    );
  }
  private take(value: string) {
    if (!this.is(value)) return false;
    this.at++;
    return true;
  }
  private need(value: string) {
    if (!this.take(value)) this.fail(value + ' が必要です。');
  }
  private queryStart(): boolean {
    let at = this.at;
    while (this.tokens[at]?.value === '(') at++;
    return ['SELECT', 'VALUES'].includes(this.tokens[at]?.value.toUpperCase() ?? '');
  }
  private end() {
    return this.tokens[this.at - 1]?.end ?? 0;
  }
  private refuseRegister(at: number): void {
    const token = this.tokens[at],
      next = this.tokens[at + 1];
    // This check is called only in value-expression positions, not table/alias
    // declarations. Qualified names go through field()'s identifier resolution.
    if (token?.kind !== 'word' || this.tokens[at - 1]?.value === '.' || next?.value === '.') return;
    const name = token.value.toUpperCase();
    const schema =
      name === 'CURRENT' &&
      next?.kind === 'word' &&
      ['SCHEMA', 'SQLID'].includes(next.value.toUpperCase());
    // Derby sqlgrammar.jj:6698–6704,7607–7656: these bare reserved forms
    // remain registers even if a table declares a column with the same name.
    // SQLID (nonReservedKeyword) and CURRENT_SCHEMA are ordinary identifiers.
    if (schema || ['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE'].includes(name)) {
      if (this.scope.sqlContext) {
        try {
          sqlConnectionRegister(
            schema ? 'CURRENT ' + next!.value.toUpperCase() : name,
            this.scope.sqlContext,
          );
        } catch (error) {
          this.fail(error instanceof Error ? error.message : String(error), 'unsupported', {
            start: token.start,
            end: schema ? next!.end : token.end,
          });
        }
        return;
      }
      this.fail(
        'D15: SQL接続identity/schema/roleの明示的なcontextが未設定です。Web利用者やSQLiteのmainを代用しません。',
        'unsupported',
        { start: token.start, end: schema ? next!.end : token.end },
      );
    }
  }
  private field(): SqlExpression & { kind: 'field' } {
    this.refuseRegister(this.at);
    const first = this.tokens[this.at++];
    if (!first || first.kind !== 'word')
      this.fail('一次テーブルの物理項目を指定してください。', 'syntax', first);
    let id = first.value;
    let binding: (typeof this.bindings)[number] | undefined;
    if (this.take('.')) {
      binding = [...this.bindings]
        .reverse()
        .find((scope) => scope.aliases.some((alias) => alias.toUpperCase() === id.toUpperCase()));
      if (!binding) this.fail('未対応または未定義のテーブル・別名です: ' + id, 'reference', first);
      if (this.onScopes.has(binding.query) && !this.onScopes.get(binding.query)!.has(binding.id))
        this.fail('JOIN ONの両側にないテーブル・別名です: ' + id, 'reference', first);
      const next = this.tokens[this.at++];
      if (!next || next.kind !== 'word') this.fail('項目名が必要です。', 'syntax', next);
      id = next.value;
    }
    if (this.is('('))
      this.fail('SQL関数のadapterは未対応です: ' + first.value, 'unsupported', first);
    if (!binding) {
      const matches = [...this.bindings]
        .reverse()
        .filter(
          (scope) =>
            (!this.onScopes.has(scope.query) || this.onScopes.get(scope.query)!.has(scope.id)) &&
            scope.table.fields.some((field) => field.id.toUpperCase() === id.toUpperCase()),
        );
      const local = matches.filter((scope) => scope.query === matches[0]!.query);
      const merged = matches[0] && this.mergedColumns.get(matches[0].query)?.get(id.toUpperCase());
      const representatives = new Set(local.map((scope) => merged?.get(scope.id) ?? scope.id));
      if (representatives.size > 1) this.fail('項目名が曖昧です: ' + id, 'reference', first);
      binding = local.find((scope) => representatives.has(scope.id));
    }
    const fields =
      binding?.table.fields.filter((field) => field.id.toUpperCase() === id.toUpperCase()) ?? [];
    if (fields.length !== 1 || fields[0]!.virtual)
      this.fail('物理項目を特定できません: ' + id, 'reference', first);
    return {
      kind: 'field',
      table: binding!.table.id,
      field: fields[0]!.id,
      type: sqlTypeFamily(fields[0]!.type),
      ...(binding!.id ? { binding: binding!.id } : {}),
      ...(binding!.derived
        ? {
            query: binding!.derived,
            queryIndex: binding!.table.fields.findIndex((field) => field.id === fields[0]!.id),
          }
        : {}),
      start: first.start,
      end: this.end(),
    };
  }
  private literal(): SqlExpression {
    const token = this.tokens[this.at++];
    if (!token) this.fail('定数または属性値が必要です。');
    const pos = { start: token.start, end: token.end };
    if (token.kind === 'parameter') {
      if (!this.scope.parameters)
        this.fail(
          'FixedWhereのSQLバインド変数は未対応です。SESSION_ATTRIBUTE/USER_ATTRIBUTEを指定してください。',
          'unsupported',
          token,
        );
      return { ...pos, kind: 'parameter', name: token.value };
    }
    if (token.kind === 'word' && ['NULL', 'TRUE', 'FALSE'].includes(token.value.toUpperCase()))
      return {
        ...pos,
        kind: 'literal',
        value: token.value.toUpperCase() === 'NULL' ? null : token.value.toLowerCase(),
        valueType: token.value.toUpperCase() === 'NULL' ? 'null' : 'boolean',
      };
    if (!['string', 'number', 'attribute'].includes(token.kind))
      this.fail(
        '定数または属性値を指定してください。SQL関数は未対応です。副問合せはSELECTで指定してください。',
        'unsupported',
        token,
      );
    const attribute = /^(SESSION_ATTRIBUTE|USER_ATTRIBUTE):([\p{L}\p{N}_.-]+)$/u.exec(token.value);
    if (/^(SESSION_ATTRIBUTE|USER_ATTRIBUTE):/.test(token.value) && !attribute)
      this.fail('属性名を確認してください。', 'syntax', token);
    if (attribute)
      return {
        ...pos,
        kind: 'attribute',
        source: attribute[1] as 'SESSION_ATTRIBUTE' | 'USER_ATTRIBUTE',
        name: attribute[2]!,
      };
    return {
      ...pos,
      kind: 'literal',
      value: token.value,
      valueType: token.kind === 'number' ? 'number' : 'string',
    };
  }
  private projection(value: SqlExpression, existence: boolean): SqlExpression {
    if (
      value.kind === 'computed' &&
      value.expression.kind === 'atom' &&
      value.expression.valueKind === 'null'
    )
      return {
        kind: 'literal',
        value: null,
        valueType: 'null',
        start: value.start,
        end: value.end,
      };
    if (value.kind === 'literal' && ['number', 'string'].includes(value.valueType ?? ''))
      return {
        kind: 'computed',
        type: value.valueType === 'number' ? 'DECIMAL' : 'VARCHAR',
        inputs: [],
        expression:
          value.valueType === 'number'
            ? { kind: 'atom', valueKind: 'number', numericKind: 'exact', sql: value.value! }
            : {
                kind: 'atom',
                valueKind: 'string',
                sql: "'" + value.value!.replaceAll("'", "''") + "'",
              },
        start: value.start,
        end: value.end,
      };
    if (
      !existence &&
      !['field', 'subquery', 'computed', 'aggregate'].includes(value.kind) &&
      !(value.kind === 'literal' && ['boolean', 'null'].includes(value.valueType ?? ''))
    )
      this.fail('値副問合せには型付きの値を指定してください。', 'unsupported', value);
    return value;
  }
  /** Broad expression family only. Exact numeric precision/promotion belongs
   * to the shared native binder, not these provisional parser descriptors. */
  private projectionType(value: SqlExpression): string {
    if (value.kind === 'subquery') return this.queryProjectionType(value.query);
    if (value.kind === 'field' && value.query)
      return this.queryProjectionType(value.query, value.queryIndex ?? 0);
    if (value.kind === 'literal' && value.valueType === 'null') return 'NULL';
    if ('type' in value) return value.type;
    return value.kind === 'literal' && value.valueType === 'boolean' ? 'BOOLEAN' : 'VARCHAR';
  }
  private queryProjectionType(query: SqlSelect, index = 0): string {
    if (query.wrapped) return this.queryProjectionType(query.wrapped, index);
    const types = query.set
      ? [
          this.queryProjectionType(query.set.left, index),
          this.queryProjectionType(query.set.right, index),
        ]
      : query.values
        ? query.values.map((value) => this.projectionType(value))
        : [this.projectionType(query.outputs?.[index]?.value ?? query.value)];
    // Every branch participates; never let a NULL-first provisional VARCHAR
    // hide a later binary input from the shared computed/operand guard.
    return types.find(sqlTypeBinary) ?? types.find((type) => type !== 'NULL') ?? 'VARCHAR';
  }
  /** ResultColumn/ColumnReference.isEquivalent: positions do not change a
   * selected expression, but separate relation bindings/parameters do. */
  private orderEquivalent(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false;
    const a = left as Record<string, unknown>,
      b = right as Record<string, unknown>;
    if (Array.isArray(left) !== Array.isArray(right)) return false;
    if (a.kind === 'field' || b.kind === 'field')
      return (
        a.kind === b.kind && a.binding === b.binding && a.table === b.table && a.field === b.field
      );
    if (
      ['parameter', 'subquery'].includes(String(a.kind)) ||
      ['parameter', 'subquery'].includes(String(b.kind))
    )
      return false;
    if (
      (a.kind === 'computed' && sqlDefaultNondeterministic(a.expression as SqlDefault)) ||
      (b.kind === 'computed' && sqlDefaultNondeterministic(b.expression as SqlDefault))
    )
      return false;
    const keys = (value: Record<string, unknown>) =>
      Object.keys(value)
        .filter((key) => !['start', 'end'].includes(key))
        .sort();
    const ak = keys(a),
      bk = keys(b);
    return (
      ak.length === bk.length &&
      ak.every((key, index) => key === bk[index] && this.orderEquivalent(a[key], b[key]))
    );
  }
  private paging(query: SqlSelect): void {
    if (this.take('ORDER')) {
      this.need('BY');
      query.order = [];
      do {
        const at = this.at;
        this.refuseRegister(at);
        const outputs = query.outputs ?? [{ name: query.output ?? '', value: query.value }];
        const matches =
          this.tokens[at]?.kind === 'word' && this.tokens[at + 1]?.value !== '.'
            ? outputs
                .map((output, index) => ({ output, index }))
                .filter(
                  ({ output }) =>
                    output.name.toUpperCase() === this.tokens[at]!.value.toUpperCase(),
                )
            : [];
        if (
          matches.length > 1 &&
          matches.some(
            ({ output }) => !this.orderEquivalent(output.value, matches[0]!.output.value),
          )
        )
          this.fail(
            'ORDER BYの項目名が曖昧です: ' + this.tokens[at]!.value,
            'reference',
            this.tokens[at],
          );
        const namedIndex = matches[0]?.index ?? -1;
        const named = namedIndex >= 0;
        const value = named ? (this.at++, outputs[namedIndex]!.value) : this.expression();
        const ordinal =
          named ||
          (value.kind === 'literal' && value.valueType === 'number' && /^\d+$/.test(value.value!));
        if (
          !named &&
          ordinal &&
          (value.kind !== 'literal' ||
            Number(value.value) < 1 ||
            Number(value.value) > outputs.length)
        )
          this.fail('副問合せのORDER BY列番号は1だけです。', 'reference', value);
        const descending = this.take('DESC');
        if (!descending) this.take('ASC');
        let nulls: 'FIRST' | 'LAST' = descending ? 'FIRST' : 'LAST';
        if (this.take('NULLS')) {
          if (this.take('FIRST')) nulls = 'FIRST';
          else {
            this.need('LAST');
            nulls = 'LAST';
          }
        }
        query.order.push({
          value,
          descending,
          nulls,
          ordinal,
          column: ordinal
            ? named
              ? namedIndex
              : Number((value as SqlExpression & { value: string }).value) - 1
            : undefined,
        });
        if (this.at === at) this.fail('ORDER BY式が必要です。');
      } while (this.take(','));
    }
    const integer = (): SqlExpression => {
      const token = this.tokens[this.at];
      if (token?.kind === 'parameter' || token?.kind === 'attribute') return this.literal();
      const sign = this.take('-') ? '-' : (this.take('+'), '');
      const number = this.tokens[this.at++];
      if (!number || number.kind !== 'number' || !/^\d+$/.test(number.value))
        this.fail(
          'Derby OFFSET/FETCHは整数literalまたはparameterだけです。式は指定できません。',
          'syntax',
          number,
        );
      const value = sign + number.value,
        n = BigInt(value);
      if (n < -9223372036854775808n || n > 9223372036854775807n)
        this.fail('OFFSET/FETCHの整数literalはBIGINT範囲内で指定してください。', 'syntax', number);
      return { kind: 'literal', value, valueType: 'number', start: token!.start, end: number.end };
    };
    if (this.take('OFFSET')) {
      query.offset = integer();
      if (!this.take('ROW')) this.need('ROWS');
    }
    if (this.take('FETCH')) {
      if (!this.take('FIRST')) this.need('NEXT');
      query.fetch =
        this.is('ROW') || this.is('ROWS')
          ? { ...this.position(), kind: 'literal', value: '1', valueType: 'number' }
          : integer();
      if (!this.take('ROW')) this.need('ROWS');
      this.need('ONLY');
    }
    if (this.take('{')) {
      this.need('LIMIT');
      query.jdbcLimit = true;
      query.fetch = integer();
      if (this.take('OFFSET')) query.offset = integer();
      this.need('}');
    }
  }
  /** SQL-local relation scopes, never implicit joins through Driver aliases. */
  private select(existence = false, minimum = 0, multiple = false): SqlSelect {
    let left = this.selectTerm(existence, multiple);
    while (['UNION', 'INTERSECT', 'EXCEPT'].some((name) => this.is(name))) {
      const operator = this.tokens[this.at]!.value.toUpperCase() as
        | 'UNION'
        | 'INTERSECT'
        | 'EXCEPT';
      const precedence = operator === 'INTERSECT' ? 2 : 1;
      if (precedence < minimum) break;
      this.at++;
      const all = this.take('ALL');
      if (!all) this.take('DISTINCT');
      const right = this.select(existence, precedence + 1, multiple);
      if ((left.outputs?.length ?? 1) > 1 || (right.outputs?.length ?? 1) > 1)
        this.fail('複数列の集合演算にはtuple型adapterが必要です。', 'unsupported');
      const type = (value: SqlExpression): string | undefined =>
        'type' in value
          ? value.type
          : value.kind === 'literal' && value.valueType === 'boolean'
            ? 'BOOLEAN'
            : undefined;
      const a = type(left.value),
        b = type(right.value);
      if (
        a &&
        b &&
        a !== b &&
        !(numeric({ type: a }) && numeric({ type: b })) &&
        !(binary({ type: a }) && binary({ type: b })) &&
        !(textual({ type: a }) && textual({ type: b }))
      )
        this.fail('集合演算の投影型が互換ではありません。', 'syntax', right.value);
      left = {
        table: '',
        alias: '',
        binding: this.nextBinding++,
        value: left.value,
        where: null,
        set: { operator, all, left, right },
        output: left.output,
        start: left.start,
        end: right.end,
      };
    }
    if (minimum === 0) {
      const start = this.bindings.length;
      this.bindings.push(...(this.queryScopes.get(left) ?? []));
      this.queryDepth++;
      this.paging(left);
      this.queryDepth--;
      this.bindings.length = start;
      left.end = this.end();
    }
    return left;
  }
  private selectTerm(existence = false, multiple = false): SqlSelect {
    const start = this.position().start;
    if (++this.queryDepth > 32) this.fail('副問合せの入れ子は32段までです。', 'unsupported');
    if (this.take('(')) {
      const query = this.select(existence, 0, multiple);
      this.need(')');
      this.queryDepth--;
      return {
        table: '',
        alias: '',
        binding: this.nextBinding++,
        value: query.value,
        wrapped: query,
        output: query.output,
        outputs: query.outputs,
        where: null,
        start,
        end: this.end(),
      };
    }
    if (this.take('VALUES')) {
      const values: SqlExpression[] = [];
      do {
        values.push(this.projection(this.expression(), existence));
      } while (this.take(','));
      const query: SqlSelect = {
        table: '',
        alias: '',
        binding: this.nextBinding++,
        value: values[0]!,
        values,
        where: null,
        start,
        end: this.end(),
      };
      query.end = this.end();
      this.queryDepth--;
      return query;
    }
    this.need('SELECT');
    const distinct = this.take('DISTINCT');
    if (!distinct) this.take('ALL');
    const projection = this.at;
    let from = projection,
      level = 0;
    for (; from < this.tokens.length; from++) {
      const token = this.tokens[from]!;
      if (token.kind === 'symbol' && token.value === '(') level++;
      if (token.kind === 'symbol' && token.value === ')') {
        if (!level) break;
        level--;
      }
      if (!level && token.kind === 'word' && token.value.toUpperCase() === 'FROM') break;
    }
    if (this.tokens[from]?.value.toUpperCase() !== 'FROM')
      this.fail('副問合せにはFROMテーブルが必要です。', 'unsupported');
    this.at = from + 1;
    const scopeStart = this.bindings.length,
      queryId = this.nextQuery++;
    const source = (): SqlFrom => {
      if (this.take('(')) {
        if (this.queryStart()) {
          // FromSubquery.bindExpressions:234–269 supplies an empty FromList:
          // FROM subqueries cannot correlate to the outer query or siblings.
          // Nested ordinary subqueries can still correlate inside this boundary.
          const outerBindings = this.bindings.splice(0);
          let derived: SqlSelect;
          try {
            derived = this.select(false, 0, true);
          } finally {
            this.bindings.length = 0;
            this.bindings.push(...outerBindings);
          }
          this.need(')');
          this.take('AS');
          const alias = this.tokens[this.at++];
          if (!alias || alias.kind !== 'word' || reserved.has(alias.value.toUpperCase()))
            this.fail('派生表にはSQL別名が必要です。', 'reference', alias);
          const outputs = derived.outputs ?? [
            {
              name: derived.output ?? (derived.value.kind === 'field' ? derived.value.field : '1'),
              value: derived.value,
            },
          ];
          let columns = outputs.map((output) => output.name);
          if (this.take('(')) {
            columns = [];
            do {
              const name = this.tokens[this.at++];
              if (!name || name.kind !== 'word')
                this.fail('派生表の列名が必要です。', 'reference', name);
              columns.push(name.value);
            } while (this.take(','));
            this.need(')');
          }
          if (
            columns.length !== outputs.length ||
            new Set(columns.map((name) => name.toUpperCase())).size !== columns.length
          )
            this.fail('派生表の列名の個数・重複を確認してください。', 'reference');
          const id = this.nextBinding++;
          const fields = columns.map((column, index) => ({
            ...newField(column, column),
            type: this.queryProjectionType(derived, index),
            size: 31,
            scale: 0,
          }));
          this.registerBinding(
            scopeStart,
            {
              table: { id: alias.value, fields },
              aliases: [alias.value],
              id,
              query: queryId,
              derived,
            },
            alias,
          );
          return {
            table: alias.value,
            alias: alias.value,
            binding: id,
            derived,
            derivedColumn: columns[0],
            derivedColumns: columns,
          };
        }
        const groupStart = this.bindings.length;
        const first = source(),
          at = this.at,
          joins = parseJoins(groupStart, first);
        this.need(')');
        if (
          this.tokens
            .slice(at, this.at)
            .some(
              (token) =>
                token.kind === 'word' && ['USING', 'NATURAL'].includes(token.value.toUpperCase()),
            )
        )
          this.fail('括弧付きJOINの複合USING/NATURAL scopeは未対応です。', 'unsupported');
        return { table: '', alias: '', binding: this.nextBinding++, groupedFrom: { first, joins } };
      }
      const name = this.tokens[this.at++];
      if (!name || name.kind !== 'word')
        this.fail('副問合せのテーブルが必要です。', 'reference', name);
      const tables = (this.scope.tables ?? [this.scope.table]).filter(
        (table) => table.id.toUpperCase() === name.value.toUpperCase(),
      );
      if (tables.length !== 1)
        this.fail('定義内のテーブルを特定できません: ' + name.value, 'reference', name);
      let alias = name.value;
      if (this.take('AS')) {
        const token = this.tokens[this.at++];
        if (!token || token.kind !== 'word' || reserved.has(token.value.toUpperCase()))
          this.fail('副問合せの別名が必要です。', 'syntax', token);
        alias = token.value;
      } else if (
        this.tokens[this.at]?.kind === 'word' &&
        !reserved.has(this.tokens[this.at]!.value.toUpperCase())
      )
        alias = this.tokens[this.at++]!.value;
      const binding = this.nextBinding++;
      this.registerBinding(
        scopeStart,
        { table: tables[0]!, aliases: [alias], id: binding, query: queryId },
        name,
      );
      return { table: tables[0]!.id, alias, binding };
    };
    const merged = new Map<string, Map<number, number>>();
    this.mergedColumns.set(queryId, merged);
    type WildcardColumn = { name: string; value: Extract<SqlExpression, { kind: 'field' }> };
    const relationOutputs = (
      first: SqlFrom,
      joins: SqlJoin[] = [],
      qualifier?: string,
    ): WildcardColumn[] => {
      const sourceOutputs = (source: SqlFrom): WildcardColumn[] => {
        if (source.groupedFrom)
          return relationOutputs(source.groupedFrom.first, source.groupedFrom.joins, qualifier);
        const binding = this.bindings.find((binding) => binding.id === source.binding);
        if (!binding) this.fail('wildcardのFROM bindingを特定できません。', 'unsupported');
        if (
          qualifier &&
          !binding.aliases.some((alias) => alias.toUpperCase() === qualifier.toUpperCase())
        )
          return [];
        return binding.table.fields.flatMap((field, index) =>
          field.virtual
            ? []
            : [
                {
                  name: field.id,
                  value: {
                    kind: 'field' as const,
                    table: binding.table.id,
                    field: field.id,
                    type: sqlTypeFamily(field.type),
                    binding: binding.id,
                    ...(binding.derived ? { query: binding.derived, queryIndex: index } : {}),
                    start,
                    end: this.end(),
                  },
                },
              ],
        );
      };
      let columns = sourceOutputs(first);
      for (const join of joins) {
        const right = sourceOutputs(join);
        if (!join.joinColumns) {
          columns.push(...right);
          continue;
        }
        const keys = new Set(join.joinColumns.map((name) => name.toUpperCase()));
        // JoinNode.getAllResultColumns: unqualified keys precede both sides'
        // remaining columns. Qualified stars exclude these shared join keys.
        const keySource = join.type === 'RIGHT' ? right : columns;
        const common = qualifier
          ? []
          : join.joinColumns.map((name) => {
              const matches = keySource.filter(
                (column) => column.name.toUpperCase() === name.toUpperCase(),
              );
              if (matches.length !== 1)
                this.fail('wildcardのJOIN項目を特定できません: ' + name, 'reference');
              return matches[0]!;
            });
        columns = [
          ...common,
          ...columns.filter((column) => !keys.has(column.name.toUpperCase())),
          ...right.filter((column) => !keys.has(column.name.toUpperCase())),
        ];
      }
      return columns;
    };
    const parseJoins = (groupStart: number, groupFirst: SqlFrom): SqlJoin[] => {
      const joins: SqlJoin[] = [];
      while (true) {
        let type = '';
        const natural = this.take('NATURAL');
        if (this.take('JOIN')) type = 'INNER';
        else if (['INNER', 'CROSS', 'LEFT', 'RIGHT'].some((name) => this.is(name))) {
          type = this.tokens[this.at++]!.value.toUpperCase();
          this.take('OUTER');
          this.need('JOIN');
        } else {
          if (natural) this.fail('NATURALの後にはJOINを指定してください。');
          break;
        }
        const leftBindings = this.bindings.slice(groupStart);
        const relation = source(),
          rightBinding = this.bindings.at(-1)!;
        let on: SqlPredicate | null = null;
        let joinColumns: string[] | undefined;
        const using = this.take('USING');
        if (natural && type === 'CROSS')
          this.fail('NATURAL CROSS JOINは原本の構文ではありません。');
        if (using && type === 'CROSS') this.fail('CROSS JOINにUSINGは指定できません。');
        if ((natural || using) && relation.groupedFrom)
          this.fail('括弧付きJOINの複合USING/NATURAL scopeは未対応です。', 'unsupported');
        if (natural || using) {
          const columns: string[] = [];
          if (using) {
            this.need('(');
            do {
              const token = this.tokens[this.at++];
              if (!token || token.kind !== 'word')
                this.fail('USINGの項目名が必要です。', 'reference', token);
              columns.push(token.value);
            } while (this.take(','));
            this.need(')');
          } else {
            const rightNames = new Set(
              relationOutputs(relation).map((column) => column.name.toUpperCase()),
            );
            columns.push(
              ...relationOutputs(groupFirst, joins)
                .filter((column) => rightNames.has(column.name.toUpperCase()))
                .map((column) => column.name),
            );
          }
          if (new Set(columns.map((name) => name.toUpperCase())).size !== columns.length)
            this.fail('USING/NATURALの項目名が重複しています。', 'reference');
          joinColumns = columns;
          const operands: SqlPredicate[] = columns.map((name) => {
            const key = name.toUpperCase();
            const candidates = leftBindings.filter((left) =>
              left.table.fields.some((field) => field.id.toUpperCase() === key && !field.virtual),
            );
            const members = merged.get(key) ?? new Map<number, number>();
            const representatives = new Set(
              candidates.map((left) => members.get(left.id) ?? left.id),
            );
            const chosen =
              representatives.size === 1
                ? candidates.find((left) => representatives.has(left.id))
                : undefined;
            const right = rightBinding.table.fields.find(
              (field) => field.id.toUpperCase() === key && !field.virtual,
            );
            if (!chosen || !right)
              this.fail('USINGの両側の項目を特定できません: ' + name, 'reference');
            const left = chosen.table.fields.find((field) => field.id.toUpperCase() === key)!;
            const representative = type === 'RIGHT' ? rightBinding.id : chosen.id;
            for (const candidate of [...candidates, rightBinding])
              members.set(candidate.id, representative);
            merged.set(key, members);
            const make = (
              binding: NonNullable<typeof chosen>,
              field: typeof left,
            ): SqlExpression => ({
              kind: 'field',
              table: binding.table.id,
              field: field.id,
              type: field.type,
              binding: binding.id,
              ...(binding.derived
                ? {
                    query: binding.derived,
                    queryIndex: binding.table.fields.findIndex((item) => item.id === field.id),
                  }
                : {}),
              start,
              end: this.end(),
            });
            const a = make(chosen, left),
              b = make(rightBinding, right);
            this.compatible(a as SqlExpression & { type: string }, b);
            return { kind: 'comparison', operator: '=', left: a, right: b, start, end: this.end() };
          });
          on = operands.length
            ? { kind: 'and', operands, start, end: this.end() }
            : {
                kind: 'comparison',
                operator: '=',
                left: {
                  kind: 'computed',
                  expression: { kind: 'atom', valueKind: 'number', numericKind: 'exact', sql: '1' },
                  inputs: [],
                  type: 'DECIMAL',
                  start,
                  end: this.end(),
                },
                right: { kind: 'literal', value: '1', valueType: 'number', start, end: this.end() },
                start,
                end: this.end(),
              };
        } else if (type !== 'CROSS') {
          this.need('ON');
          const previous = this.onScopes.get(queryId);
          this.onScopes.set(
            queryId,
            new Set(this.bindings.slice(groupStart).map((item) => item.id)),
          );
          try {
            on = this.disjunction();
          } finally {
            if (previous) this.onScopes.set(queryId, previous);
            else this.onScopes.delete(queryId);
          }
        }
        joins.push({ ...relation, type, on, ...(joinColumns ? { joinColumns } : {}) });
      }
      return joins;
    };
    const first = source(),
      joins = parseJoins(scopeStart, first);
    // G:8980–9135: FROM is a comma list of tableReference operands; each
    // tableReference owns its JOIN chain. A, B RIGHT JOIN C is A × (B RIGHT C).
    while (this.take(',')) {
      const groupStart = this.bindings.length;
      const relation = source(),
        groupJoins = parseJoins(groupStart, relation);
      joins.push({
        ...(groupJoins.length
          ? {
              table: '',
              alias: '',
              binding: this.nextBinding++,
              groupedFrom: { first: relation, joins: groupJoins },
            }
          : relation),
        type: 'CROSS',
        on: null,
      });
    }
    const afterFrom = this.at;
    this.at = projection;
    const outputs: { name: string; value: SqlExpression }[] = [];
    let projectionCount = 0,
      hasWildcard = false;
    do {
      projectionCount++;
      const token = this.tokens[this.at]!;
      const qualified =
        token.kind === 'word' &&
        this.tokens[this.at + 1]?.value === '.' &&
        this.tokens[this.at + 2]?.value === '*';
      if (this.is('*') || qualified) {
        if (!existence && !multiple)
          this.fail(
            '値副問合せのwildcardには1列の明示投影を指定してください。',
            'unsupported',
            token,
          );
        this.at += qualified ? 3 : 1;
        hasWildcard = true;
        const local = this.bindings.slice(scopeStart),
          bindings = qualified
            ? local.filter((binding) =>
                binding.aliases.some((alias) => alias.toUpperCase() === token.value.toUpperCase()),
              )
            : local;
        if (!bindings.length)
          this.fail('wildcardのテーブル・別名を特定できません。', 'reference', token);
        // JoinNode.getAllResultColumns orders shared keys before both sides'
        // other columns and omits shared keys from qualified stars. The retained
        // derived unqualified merged-star profile still requires its adapter.
        if (!qualified && !existence && merged.size)
          this.fail(
            'USING/NATURALの派生wildcard列順には専用adapterが必要です。',
            'unsupported',
            token,
          );
        outputs.push(
          ...relationOutputs(first, joins, qualified ? token.value : undefined).map((column) => ({
            name: column.name,
            value: { ...column.value, start: token.start, end: this.end() },
          })),
        );
        if (!outputs.length) this.fail('wildcardの物理項目を特定できません。', 'reference', token);
        continue;
      }
      const value = this.projection(this.expression(), existence);
      let name = value.kind === 'field' ? value.field : String(outputs.length + 1);
      if (this.take('AS')) {
        const token = this.tokens[this.at++];
        if (!token || token.kind !== 'word' || reserved.has(token.value.toUpperCase()))
          this.fail('投影の別名が必要です。', 'reference', token);
        name = token.value;
      } else if (
        this.at < from &&
        this.tokens[this.at]?.kind === 'word' &&
        !reserved.has(this.tokens[this.at]!.value.toUpperCase())
      )
        name = this.tokens[this.at++]!.value;
      outputs.push({ name, value });
    } while (this.take(','));
    if (outputs.length > 1 && !multiple && !existence)
      this.fail('値の副問合せは1列だけです。', 'syntax');
    const value = outputs[0]!.value,
      output = outputs[0]!.name;
    if (this.at !== from) this.fail('副問合せは1個の値を選択してください。', 'unsupported');
    this.at = afterFrom;
    const where = this.take('WHERE') ? this.disjunction() : null;
    const query: SqlSelect = {
      ...first,
      distinct,
      ...(hasWildcard && projectionCount === 1 ? { wildcard: true } : {}),
      value,
      where,
      joins,
      output,
      outputs,
      start,
      end: this.end(),
    };
    if (this.take('GROUP')) {
      this.need('BY');
      query.group = [this.expression()];
      while (this.take(',')) query.group.push(this.expression());
    }
    if (this.take('HAVING')) query.having = this.disjunction();
    this.queryScopes.set(query, this.bindings.slice(scopeStart));
    query.end = this.end();
    this.bindings.length = scopeStart;
    this.queryDepth--;
    return query;
  }
  private computed(): SqlExpression {
    const start = this.at,
      inputs: SqlExpression[] = [];
    const values = this.tokens.map((token) =>
      token.kind === 'string' ? "'" + token.value.replaceAll("'", "''") + "'" : token.value,
    );
    try {
      const parsed = readSqlValueTokens(values, start, (at) => {
        if (
          this.tokens[at]?.kind !== 'word' ||
          (this.tokens[at + 1]?.value === '(' &&
            !(sqlAggregateNames as readonly string[]).includes(
              this.tokens[at]!.value.toUpperCase(),
            )) ||
          (this.tokens[at + 1]?.value === '.' && this.tokens[at + 3]?.value === '(') ||
          (this.tokens[at + 1]?.value !== '.' &&
            ['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE'].includes(
              this.tokens[at]!.value.toUpperCase(),
            )) ||
          [
            'NULL',
            'TRUE',
            'FALSE',
            'CURRENT',
            'CURRENT_DATE',
            'CURRENT_TIME',
            'CURRENT_TIMESTAMP',
          ].includes(this.tokens[at]!.value.toUpperCase())
        )
          return undefined;
        // Literal prefixes belong to the shared value reader, not field
        // resolution (X'ff' must not become a column named X).
        if (
          ['N', 'X', 'DATE', 'TIME', 'TIMESTAMP'].includes(this.tokens[at]!.value.toUpperCase()) &&
          this.tokens[at + 1]?.kind === 'string'
        )
          return undefined;
        const saved = this.at;
        this.at = at;
        try {
          const field = this.tokens[at + 1]?.value === '(' ? this.aggregate() : this.field();
          const scope =
            field.kind === 'field'
              ? this.bindings.find((scope) => scope.id === (field.binding ?? 0))
              : undefined;
          const definition =
            field.kind === 'field'
              ? scope!.table.fields.find((item) => item.id === field.field)!
              : { size: 31, scale: 0 };
          const slot = inputs.push(field) - 1;
          return {
            node: {
              kind: 'input',
              slot,
              target: field.type,
              size: definition.size,
              scale: definition.scale,
              ...(field.kind === 'field' && field.query ? { provisional: true as const } : {}),
              sql: '',
            } as SqlDefault,
            end: this.at,
          };
        } finally {
          this.at = saved;
        }
      });
      // Includes JDBC registers and dead arms parsed by the shared value reader.
      // Restrict this to the parsed expression, never the rest of a SELECT's FROM.
      for (let at = start; at < parsed.end; at++) this.refuseRegister(at);
      const check = (node: SqlDefault): void => {
        validateSqlDefaultArguments(node);
        if (
          node.kind === 'builtin' &&
          ['UPPER', 'LOWER'].includes(node.name) &&
          !this.scope.sqlContext?.formatProfile
        )
          this.fail(
            'D15: UPPER/LOWER/UCASE/LCASEの共有adapterには明示的なDB territory/case-mapping profileが必要です。',
            'unsupported',
            this.tokens[start],
          );
        if (node.kind === 'input' || node.kind === 'atom') return;
        if (node.kind === 'numeric') {
          // Do not judge MOD integrality from provisional projection types.
          // expressionDescriptors resolves derived/aggregate inputs before the
          // shared native binder applies the INTEGER-only MOD rule.
          if (
            !['ABS', 'SQRT'].includes(node.operator) &&
            node.args.every((arg) => validateSqlDefaultArguments(arg) === 'null')
          )
            throw new Error('NULLだけの数値式には型付きCAST adapterが必要です。');
        }
        if ('args' in node) node.args.forEach(check);
      };
      check(parsed.node);
      const resultType = validateSqlDefaultArguments(parsed.node);
      this.at = parsed.end;
      return {
        kind: 'computed',
        expression: bindSqlCompatibilityContext(parsed.node, this.scope.sqlContext),
        inputs,
        type:
          resultType === 'number'
            ? 'DECIMAL'
            : resultType === 'string'
              ? sqlDefaultClob(parsed.node)
                ? 'CLOB'
                : sqlDefaultLongCharacter(parsed.node)
                  ? 'LONGVARCHAR'
                  : 'VARCHAR'
              : resultType === 'boolean'
                ? 'BOOLEAN'
                : resultType === 'binary'
                  ? sqlTypeFamily(sqlDefaultBinaryDescriptor(parsed.node).target)
                  : resultType,
        start: this.tokens[start]!.start,
        end: this.end(),
      };
    } catch (error) {
      if (error instanceof SqlParseError) throw error;
      this.fail(
        'SQL関数/式 ' +
          (this.tokens[start]?.value === '{'
            ? this.tokens[start + 2]?.value
            : this.tokens[start]?.value) +
          ': ' +
          (error instanceof Error ? error.message : String(error)),
        'unsupported',
        this.tokens[start],
      );
    }
  }
  private aggregate(): SqlExpression & { kind: 'aggregate' } {
    const token = this.tokens[this.at++]!,
      name = token.value.toUpperCase() as Extract<SqlExpression, { kind: 'aggregate' }>['name'];
    if (!this.queryDepth)
      this.fail('集約関数は副問合せの中だけで使えます: ' + name, 'unsupported', token);
    this.need('(');
    const distinct = this.take('DISTINCT');
    if (!distinct) this.take('ALL');
    const operand = this.take('*') ? null : this.expression();
    this.need(')');
    if (!operand && (name !== 'COUNT' || distinct))
      this.fail('COUNT(*)以外の*集約は使えません。', 'syntax', token);
    const nested = (value: SqlExpression): boolean =>
      value.kind === 'aggregate' || (value.kind === 'computed' && value.inputs.some(nested));
    if (operand && nested(operand)) this.fail('集約関数は入れ子にできません。', 'syntax', token);
    const type =
      operand && 'type' in operand
        ? operand.type
        : operand?.kind === 'literal' && operand.valueType === 'number'
          ? 'INTEGER'
          : '';
    if (statisticalAggregate(name) && distinct)
      this.fail(
        'AggregateNode:395–397: この標準集約のDISTINCTは原本で許可されません。',
        'unsupported',
        token,
      );
    if (
      operand &&
      (['SUM', 'AVG'].includes(name) || statisticalAggregate(name)) &&
      !numeric({ type })
    )
      this.fail('数値集約には型付き数値式を指定してください。', 'syntax', token);
    if (
      operand &&
      !sqlTypeBinary(type) &&
      (name !== 'COUNT' || distinct) &&
      !sqlPredicateComparable(type)
    )
      this.fail('この型の集約比較は原本で許可されません。', 'unsupported', token);
    return {
      kind: 'aggregate',
      name,
      distinct,
      operand,
      type: name === 'COUNT' ? 'INTEGER' : statisticalAggregate(name) ? 'DOUBLE' : type,
      start: token.start,
      end: this.end(),
    };
  }
  expression(): SqlExpression {
    const start = this.at;
    const token = this.tokens[this.at];
    if (
      token?.kind === 'word' &&
      (sqlAggregateNames as readonly string[]).includes(token.value.toUpperCase()) &&
      this.tokens[this.at + 1]?.value === '('
    ) {
      const result = this.aggregate();
      if (['+', '-', '*', '/', '||'].some((value) => this.is(value))) {
        this.at = start;
        return this.computed();
      }
      return result;
    }
    if (
      (token?.kind === 'word' &&
        (this.tokens[this.at + 1]?.value === '(' ||
          (['N', 'X', 'DATE', 'TIME', 'TIMESTAMP'].includes(token.value.toUpperCase()) &&
            this.tokens[this.at + 1]?.kind === 'string') ||
          ['CASE', 'CURRENT', 'CURRENT_DATE', 'CURRENT_TIME', 'CURRENT_TIMESTAMP'].includes(
            token.value.toUpperCase(),
          ) ||
          (this.tokens[this.at + 1]?.value !== '.' &&
            ['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE'].includes(
              token.value.toUpperCase(),
            )) ||
          (token.value.toUpperCase() === 'SYSFUN' && this.tokens[this.at + 1]?.value === '.'))) ||
      ['+', '-', '{'].includes(token?.value ?? '') ||
      (token?.value === '(' && !this.queryStart())
    )
      return this.computed();
    if (this.take('(')) {
      if (!this.queryStart())
        this.fail('値の括弧にはSELECT副問合せを指定してください。', 'unsupported');
      if (++this.depth > 32) this.fail('条件の入れ子は32段までです。', 'unsupported');
      const query = this.select();
      this.depth--;
      this.need(')');
      return { kind: 'subquery', query, start: token!.start, end: this.end() };
    }
    const result =
      token?.kind === 'word' && !['NULL', 'TRUE', 'FALSE'].some((word) => this.is(word))
        ? this.field()
        : this.literal();
    if (['+', '-', '*', '/', '||'].some((value) => this.is(value))) {
      this.at = start;
      return this.computed();
    }
    return result;
  }
  private predicate(): SqlPredicate {
    if (this.take('EXISTS')) {
      const start = this.tokens[this.at - 1]!.start;
      this.need('(');
      const query = this.select(true);
      this.need(')');
      return { kind: 'exists', query, start, end: this.end() };
    }
    let left = this.expression();
    const start = left.start;
    if (left.kind === 'literal' && left.valueType === 'number')
      left = {
        kind: 'computed',
        type: 'DECIMAL',
        inputs: [],
        expression: { kind: 'atom', valueKind: 'number', numericKind: 'exact', sql: left.value! },
        start: left.start,
        end: left.end,
      };
    if (left.kind !== 'field' && left.kind !== 'computed' && left.kind !== 'aggregate')
      this.fail('一次テーブルの物理項目または型付き式を指定してください。', 'unsupported', left);
    if (this.take('IS')) {
      const not = this.take('NOT');
      this.need('NULL');
      return { kind: 'null', not, left, start, end: this.end() };
    }
    const not = this.take('NOT');
    if (this.take('IN')) {
      this.need('(');
      const queryStart = this.position().start;
      const values: SqlExpression[] = this.queryStart()
        ? [{ kind: 'subquery', query: this.select(), start: queryStart, end: this.end() }]
        : [this.expression()];
      while (this.take(',')) values.push(this.expression());
      if (values.some((value) => value.kind === 'subquery') && values.length !== 1)
        this.fail('IN副問合せと値リストは混在できません。', 'syntax');
      this.need(')');
      for (const value of values) this.compatible(left, value);
      return { kind: 'in', not, left, values, start, end: this.end() };
    }
    if (this.take('BETWEEN')) {
      const low = this.expression();
      this.need('AND');
      const high = this.expression();
      this.compatible(left, low);
      this.compatible(left, high);
      return { kind: 'between', not, left, values: [low, high], start, end: this.end() };
    }
    if (this.take('LIKE')) {
      if (!textual(left)) this.fail('LIKEは文字項目に指定してください。', 'syntax', left);
      const pattern = this.literal(),
        values = [pattern];
      if (this.take('ESCAPE')) {
        const escape = this.literal();
        values.push(escape);
        // LikeEscapeOperatorNode binds constant width in Java UTF-16 units.
        // NULL/sequence errors belong to the shared runtime helper, including
        // its NULL precedence and pruning of unreached invalid pattern suffixes.
        if (escape.kind === 'literal' && escape.value !== null && escape.value.length !== 1)
          this.fail('ESCAPEはUTF-16で1文字を指定してください。', 'syntax', escape);
      }
      return { kind: 'like', not, left, values, start, end: this.end() };
    }
    if (not) this.fail('NOTの後にはIN、BETWEEN、LIKEを指定してください。');
    const operator = this.tokens[this.at++];
    if (
      !operator ||
      operator.kind !== 'symbol' ||
      !['=', '<>', '!=', '<', '>', '<=', '>='].includes(operator.value)
    )
      this.fail('未対応の比較演算子です。', 'unsupported', operator);
    if (['ANY', 'SOME', 'ALL'].some((name) => this.is(name))) {
      const quantifier = this.tokens[this.at++]!.value.toUpperCase() as 'ANY' | 'SOME' | 'ALL';
      this.need('(');
      const query = this.select();
      this.need(')');
      this.compatible(left, query.value);
      return {
        kind: 'quantified',
        operator: operator.value,
        quantifier,
        left,
        query,
        start,
        end: this.end(),
      };
    }
    const right = this.expression();
    this.compatible(left, right);
    return { kind: 'comparison', operator: operator.value, left, right, start, end: this.end() };
  }
  private compatible(left: SqlExpression & { type: string }, right: SqlExpression): void {
    if (
      (!sqlTypeBinary(left.type) && !sqlPredicateComparable(left.type)) ||
      ('type' in right && !sqlTypeBinary(right.type) && !sqlPredicateComparable(right.type))
    )
      this.fail(
        'DataTypeDescriptor:1336–1344: long binary/LOBは比較できません。',
        'unsupported',
        right,
      );
    if (
      right.kind === 'literal' &&
      right.value !== null &&
      right.valueType === 'number' &&
      !numeric(left)
    )
      this.fail('数値と非数値の比較には明示的な共有CAST adapterが必要です。', 'unsupported', right);
    if (right.kind === 'literal' && right.valueType === 'boolean' && left.type !== 'BOOLEAN')
      this.fail('BOOLEANと異なる型の比較はできません。', 'unsupported', right);
    if (
      right.kind === 'literal' &&
      right.value !== null &&
      right.valueType !== 'number' &&
      right.valueType !== 'boolean' &&
      ['DATE', 'TIME', 'TIMESTAMP'].includes(left.type)
    ) {
      try {
        parseSqlTemporal(
          left.type as SqlTemporalFamily,
          right.value,
          undefined,
          this.scope.sqlContext?.formatProfile,
        );
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error), 'unsupported', right);
      }
    }
    if (right.kind === 'subquery') return this.compatible(left, right.query.value);
    if (
      (right.kind === 'field' || right.kind === 'computed' || right.kind === 'aggregate') &&
      !(numeric(left) && numeric(right)) &&
      !(binary(left) && binary(right)) &&
      !(textual(left) && textual(right)) &&
      left.type !== right.type
    )
      this.fail('項目間の比較には同じ型を指定してください。', 'syntax', right);
  }
  private valueParenthesis(): boolean {
    let level = 0;
    for (let i = this.at; i < this.tokens.length; i++) {
      if (this.tokens[i]!.kind === 'symbol' && this.tokens[i]!.value === '(') level++;
      if (this.tokens[i]!.kind === 'symbol' && this.tokens[i]!.value === ')' && --level === 0)
        return [
          '+',
          '-',
          '*',
          '/',
          '||',
          '=',
          '<>',
          '!=',
          '<',
          '>',
          '<=',
          '>=',
          'IS',
          'IN',
          'BETWEEN',
          'LIKE',
          'NOT',
        ].includes(this.tokens[i + 1]?.value.toUpperCase() ?? '');
    }
    return false;
  }
  private unary(): SqlPredicate {
    if (++this.depth > 32) this.fail('条件の入れ子は32段までです。', 'unsupported');
    const start = this.position().start;
    let result: SqlPredicate;
    if (this.take('NOT')) result = { kind: 'not', operand: this.unary(), start, end: this.end() };
    else if (this.is('(') && !this.valueParenthesis()) {
      this.need('(');
      result = this.disjunction();
      this.need(')');
    } else result = this.predicate();
    this.depth--;
    return result;
  }
  private conjunction(): SqlPredicate {
    const operands = [this.unary()];
    while (this.take('AND')) operands.push(this.unary());
    return operands.length === 1
      ? operands[0]!
      : { kind: 'and', operands, start: operands[0]!.start, end: this.end() };
  }
  disjunction(): SqlPredicate {
    const operands = [this.conjunction()];
    while (this.take('OR')) operands.push(this.conjunction());
    return operands.length === 1
      ? operands[0]!
      : { kind: 'or', operands, start: operands[0]!.start, end: this.end() };
  }
  finish() {
    if (this.at !== this.tokens.length) this.fail('未対応または余分なSQL構文です。', 'unsupported');
  }
}
/** Query comparisons share scalar native legality; storage rechecks inferred widths. */
function validateQueryComparability(root: SqlPredicate | SqlExpression): void {
  const seen = new WeakSet<object>();
  const queryBinary = (query: SqlSelect, index = 0): string | undefined => {
    if (query.wrapped) return queryBinary(query.wrapped, index);
    const families = query.set
      ? [queryBinary(query.set.left, index), queryBinary(query.set.right, index)]
      : query.values
        ? query.values.map(binaryFamily)
        : [binaryFamily(query.outputs?.[index]?.value ?? query.value)];
    return families.find((family): family is string => !!family);
  };
  const binaryFamily = (expression: SqlExpression): string | undefined => {
    if (expression.kind === 'field')
      return expression.query
        ? queryBinary(expression.query, expression.queryIndex ?? 0)
        : sqlTypeBinary(expression.type)
          ? sqlTypeFamily(expression.type)
          : undefined;
    if (expression.kind === 'subquery') return queryBinary(expression.query);
    if (
      expression.kind === 'aggregate' &&
      expression.operand &&
      ['MIN', 'MAX'].includes(expression.name)
    )
      return binaryFamily(expression.operand);
    if (expression.kind === 'computed') {
      const resolve = (node: SqlDefault): SqlDefault => {
        if (node.kind === 'input') {
          const family = binaryFamily(expression.inputs[node.slot]!);
          return family ? { ...node, target: family } : node;
        }
        return 'args' in node
          ? {
              ...node,
              args: node.args.map(resolve),
              ...(node.kind === 'case' && node.selector
                ? { selector: resolve(node.selector) }
                : {}),
              ...(node.kind === 'predicate' && node.betweenLeft
                ? { betweenLeft: resolve(node.betweenLeft) }
                : {}),
            }
          : node;
      };
      const resolved = resolve(expression.expression);
      const refusal = sqlComputedBinaryRefusal(resolved) ?? sqlBinaryPredicateRefusal(resolved);
      if (refusal) throw new SqlParseError(refusal, expression, 'unsupported');
      if (resolved.kind === 'atom' && resolved.valueKind === 'binary') return 'VARBINARY';
      if (resolved.kind === 'input' && sqlTypeBinary(resolved.target))
        return sqlTypeFamily(resolved.target);
    }
    return undefined;
  };
  const check = (
    expression: SqlExpression,
    operation = 'query reduction/order',
    known?: string,
  ) => {
    const type =
      known ?? binaryFamily(expression) ?? ('type' in expression ? expression.type : undefined);
    if (type) {
      const refusal = sqlBinaryPlanRefusal(type, operation);
      if (refusal) throw new SqlParseError(refusal, expression, 'unsupported');
      if (!sqlTypeBinary(type) && !sqlPredicateComparable(type))
        throw new SqlParseError(
          'TypeId:1169–1187: long/LOBの比較は原本で許可されません。',
          expression,
          'unsupported',
        );
    }
  };
  const outputs = (query: SqlSelect) =>
    query.outputs?.map((output) => output.value) ?? [query.value];
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    if (node.kind === 'computed') binaryFamily(value as SqlExpression);
    if (node.kind === 'comparison') {
      check(node.left as SqlExpression, String(node.operator));
      check(node.right as SqlExpression, String(node.operator));
    }
    if (node.kind === 'quantified') {
      check(node.left as SqlExpression, String(node.operator));
      check(
        (node.query as SqlSelect).value,
        String(node.operator),
        queryBinary(node.query as SqlSelect),
      );
    }
    if (node.kind === 'between') {
      check(node.left as SqlExpression, 'BETWEEN');
      (node.values as SqlExpression[]).forEach((item) => check(item, 'BETWEEN'));
    }
    if (
      node.kind === 'aggregate' &&
      node.operand &&
      (node.distinct || node.name === 'MIN' || node.name === 'MAX')
    )
      check(node.operand as SqlExpression, String(node.name) + (node.distinct ? ' DISTINCT' : ''));
    if ('where' in node && 'value' in node && 'table' in node) {
      const query = value as SqlSelect;
      if (query.distinct)
        outputs(query).forEach((value, index) =>
          check(value, 'SELECT DISTINCT', queryBinary(query, index)),
        );
      query.group?.forEach((value) => check(value, 'GROUP BY'));
      query.order?.forEach((order) =>
        check(
          order.ordinal ? outputs(query)[order.column ?? 0]! : order.value,
          'ORDER BY',
          order.ordinal ? queryBinary(query, order.column ?? 0) : undefined,
        ),
      );
      if (query.set && (query.set.operator !== 'UNION' || !query.set.all)) {
        outputs(query.set.left).forEach((value, index) =>
          check(value, query.set!.operator, queryBinary(query.set!.left, index)),
        );
        outputs(query.set.right).forEach((value, index) =>
          check(value, query.set!.operator, queryBinary(query.set!.right, index)),
        );
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(root);
}
/** The same pure D16 check runs in editing/publication and every SQL reader,
 * before folding, session lookup, connection registration or child dispatch.
 * No optimizer/NOT simulation: conservatively inspect either polarity. */
function validatePredicateCacheSafety(root: SqlPredicate | SqlExpression): void {
  const volatile = (value: unknown): boolean => {
    if (!value || typeof value !== 'object') return false;
    const node = value as Record<string, unknown>;
    if (node.kind === 'computed' && sqlDefaultNondeterministic(node.expression as SqlDefault))
      return true;
    return Object.values(node).some(volatile);
  };
  const visited = new WeakSet<object>();
  const inspect = (value: unknown): void => {
    if (!value || typeof value !== 'object' || visited.has(value)) return;
    visited.add(value);
    const node = value as Record<string, unknown>;
    const regenerated = (expression: unknown, caller: string): void => {
      if (volatile(expression))
        throw new Error(
          caller +
            ': nondeterministic operandはD16(a)区分1（ADR 0008）の仕様差として拒否します。原本の内部cache/評価回数や実行計画は模倣しません。',
        );
      // A query/derived/set wrapper is not a cache barrier. Carry this
      // position through the complete validated query graph, including
      // outputs, VALUES, predicates, joins, grouping and ordering/paging.
      // Never emulate Derby's flattenability/uniqueness/access-path choices.
      const seen = new WeakSet<object>();
      const walk = (value: unknown): void => {
        if (!value || typeof value !== 'object' || seen.has(value)) return;
        seen.add(value);
        const item = value as Record<string, unknown>;
        if (item.kind === 'computed') {
          const computed = value as Extract<SqlExpression, { kind: 'computed' }>;
          validateSqlRegeneratedOperand(computed.expression, caller, (slot) => {
            const input = computed.inputs[slot];
            if (!input) throw new Error('D16(a): regenerable input bindingを特定できません。');
            walk(input);
          });
          // Only inputs reached by the expression are regenerated. In
          // particular, NULLIF's retained left DVD is a real local barrier.
          return;
        }
        Object.values(item).forEach(walk);
      };
      walk(expression);
    };
    try {
      // Even without a direct field comparison, subqueries can become a
      // join/bound or move into another query block. Treat their full body,
      // derived outputs and nested query terms as regenerable, fail-closed.
      if (node.kind === 'subquery' || node.kind === 'exists')
        regenerated(node.query, 'subquery/EXISTS regenerable output');
      if (node.derived) regenerated(node.derived, 'derived-table regenerable output');
      if (node.kind === 'field' && node.query)
        regenerated(node.query, 'derived-column regenerable output');
      if (node.kind === 'computed') {
        const computed = node as unknown as Extract<SqlExpression, { kind: 'computed' }>;
        const annotate = (expression: SqlDefault): SqlDefault =>
          expression.kind === 'input' && volatile(computed.inputs[expression.slot])
            ? { ...expression, nondeterministic: true }
            : 'args' in expression
              ? {
                  ...expression,
                  args: expression.args.map(annotate),
                  ...(expression.kind === 'case' && expression.selector
                    ? { selector: annotate(expression.selector) }
                    : {}),
                }
              : expression;
        validateSqlDefaultCacheSafety(annotate(computed.expression));
      }
      if (node.kind === 'between') {
        regenerated(node.left, 'BETWEEN/NOT BETWEEN left operand');
        (node.values as SqlExpression[]).forEach((item) =>
          regenerated(item, 'BETWEEN/NOT BETWEEN bound'),
        );
      }
      if (node.kind === 'in') {
        const values = node.values as SqlExpression[];
        // NOT can move through AND/OR and exchange IN/NOT IN. Singleton
        // comparison rewrites may also become keys; do not guess eligibility.
        regenerated(node.left, 'IN/NOT IN left operand');
        values.forEach((item) => regenerated(item, 'IN/NOT IN list operand'));
        if (volatile(node.left) || volatile(values))
          throw new Error(
            'IN/NOT IN: nondeterministic operands are refused as a D16(a) category 1 / ADR 0008 specification difference; SQLite may skip/reorder list values.',
          );
      }
      // NOT exchanges ANY/SOME and ALL. The non-nullable RV07 over-refusal
      // is intentional D16 policy; nullability/normalization reach is not emulated.
      if (node.kind === 'quantified') {
        regenerated(node.left, 'ANY/SOME/ALL nullable left null guard');
        regenerated(node.query, 'ANY/SOME/ALL subquery evaluation count');
      }
      // NOT can exchange <> and = too. Even a never-key spelling is refused
      // when its dual could regenerate a volatile/cleared-selector bound.
      if (node.kind === 'comparison') {
        for (const [field, expression] of [
          [node.left, node.right],
          [node.right, node.left],
        ])
          if ((field as Record<string, unknown>).kind === 'field')
            regenerated(expression, 'comparison bound: plan-dependent regeneration');
      }
    } catch (error) {
      throw new SqlParseError(
        error instanceof Error ? error.message : String(error),
        { start: Number(node.start ?? 0), end: Number(node.end ?? 0) },
        'unsupported',
      );
    }
    Object.values(node).forEach(inspect);
  };
  inspect(root);
  // Separate computed operands/boolean arms/query clauses belong to this one
  // statement too. Per-computed DEFAULT checks alone cannot see their total.
  try {
    validateSqlVolatileEvaluation(root);
  } catch (error) {
    throw new SqlParseError(
      error instanceof Error ? error.message : String(error),
      root,
      'unsupported',
    );
  }
}
/** Compact only EXISTS' own plain wildcard after every shared validation.
 * Set arms, DISTINCT and other reductions must retain their actual row shape. */
function compactExistsWildcards(root: SqlPredicate | SqlExpression): void {
  const seen = new WeakSet<object>();
  const compact = (query: SqlSelect): boolean => {
    if (
      query.distinct ||
      query.set ||
      query.group?.length ||
      query.having ||
      query.order?.length ||
      query.offset ||
      query.fetch ||
      query.jdbcLimit
    )
      return false;
    if (query.wrapped) {
      if (!compact(query.wrapped)) return false;
      query.value = query.wrapped.value;
      query.outputs = query.wrapped.outputs;
      query.output = query.wrapped.output;
      return true;
    }
    // Keep relation/derived output metadata too; only a plain physical FROM
    // (with ordinary joins) needs the projection-elision optimization.
    if (
      query.derived ||
      query.groupedFrom ||
      query.joins?.some((join) => join.derived || join.groupedFrom)
    )
      return false;
    if (!query.wildcard) return false;
    const value: SqlExpression = {
      kind: 'literal',
      value: '1',
      valueType: 'number',
      start: query.value.start,
      end: query.value.end,
    };
    query.value = value;
    query.output = '1';
    query.outputs = [{ name: '1', value }];
    delete query.wildcard;
    return true;
  };
  const visit = (value: unknown): void => {
    if (!value || typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    const node = value as Record<string, unknown>;
    if (node.kind === 'exists') compact(node.query as SqlSelect);
    Object.values(node).forEach(visit);
  };
  visit(root);
}
/** Shared finite editor/runtime grammar. Empty predicates mean no restriction.
 * Subqueries bind only explicitly supplied definition tables (or the root table). */
export function parseSqlPredicate(text: string, scope: SqlParseScope): SqlPredicate | null {
  const parser = new PredicateParser(text, scope);
  if (!text.trim()) return null;
  const result = parser.disjunction();
  parser.finish();
  validateQueryComparability(result);
  validatePredicateCacheSafety(result);
  compactExistsWildcards(result);
  return result;
}
/** Value-expression grammar; arithmetic/functions remain explicitly unsupported. */
export function parseSqlExpression(text: string, scope: SqlParseScope): SqlExpression {
  const parser = new PredicateParser(text, scope);
  const result = parser.expression();
  parser.finish();
  validateQueryComparability(result);
  validatePredicateCacheSafety(result);
  compactExistsWildcards(result);
  return result;
}
