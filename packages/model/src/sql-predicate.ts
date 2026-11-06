import type { ModelTable } from './application';
import { parseSqlTemporal, type SqlTemporalFamily } from './sql-temporal';
import { readSqlValueTokens, validateSqlDefaultArguments, type SqlDefault } from './sql-ddl';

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
    | { kind: 'field'; table: string; field: string; type: string; binding?: number }
    | {
        kind: 'literal';
        value: string | null;
        valueType?: 'number' | 'string' | 'boolean' | 'null';
      }
    | { kind: 'computed'; expression: SqlDefault; inputs: SqlExpression[]; type: 'DECIMAL' }
    | { kind: 'subquery'; query: SqlSelect }
    | { kind: 'attribute'; source: 'SESSION_ATTRIBUTE' | 'USER_ATTRIBUTE'; name: string }
    | { kind: 'parameter'; name: string }
  );
export type SqlSelect = SqlPosition & {
  table: string;
  alias: string;
  binding: number;
  distinct?: boolean;
  value: SqlExpression;
  where: SqlPredicate | null;
};
export type SqlPredicate = SqlPosition &
  (
    | { kind: 'and' | 'or'; operands: SqlPredicate[] }
    | { kind: 'not'; operand: SqlPredicate }
    | { kind: 'exists'; query: SqlSelect }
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
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC', 'DOUBLE'].includes(field.type);
const reserved = new Set(
  'SELECT FROM WHERE AS AND OR NOT NULL TRUE FALSE IN EXISTS BETWEEN LIKE ESCAPE IS GROUP ORDER UNION INTERSECT EXCEPT HAVING FETCH OFFSET JOIN INNER LEFT RIGHT FULL CROSS ON USING CASE WHEN THEN ELSE END DISTINCT ALL VALUES'.split(
    ' ',
  ),
);
const textual = (field: { type: string }) =>
  ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(field.type);

/** The fixed-WHERE lexical profile intentionally differs from DDL: double quotes are values,
 * comments/multiple statements/exponents are unsupported. Offsets are original UTF-16 units. */
function lex(text: string): Token[] {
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
      const symbol = /^(?:<=|>=|<>|!=|[=<>(),.*{}+\-/|])/.exec(rest);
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
    if (type && value?.kind === 'string') {
      try {
        parseSqlTemporal(type as SqlTemporalFamily, value.value);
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
  private readonly bindings: {
    table: Pick<ModelTable, 'id' | 'fields'>;
    aliases: readonly string[];
    id: number;
  }[];
  constructor(
    private readonly text: string,
    private readonly scope: SqlParseScope,
  ) {
    this.tokens = lex(text);
    this.bindings = [
      { table: scope.table, aliases: [scope.table.id, ...(scope.aliases ?? [])], id: 0 },
    ];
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
    if (schema || ['USER', 'CURRENT_USER', 'SESSION_USER', 'CURRENT_ROLE'].includes(name))
      this.fail(
        'D15: SQL接続identity/schema/roleの明示的なcontextが未設定です。Web利用者やSQLiteのmainを代用しません。',
        'unsupported',
        { start: token.start, end: schema ? next!.end : token.end },
      );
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
      const next = this.tokens[this.at++];
      if (!next || next.kind !== 'word') this.fail('項目名が必要です。', 'syntax', next);
      id = next.value;
    }
    if (this.is('(')) this.fail('SQL関数は未対応です。', 'unsupported', first);
    binding ??= [...this.bindings]
      .reverse()
      .find((scope) =>
        scope.table.fields.some((field) => field.id.toUpperCase() === id.toUpperCase()),
      );
    const fields =
      binding?.table.fields.filter((field) => field.id.toUpperCase() === id.toUpperCase()) ?? [];
    if (fields.length !== 1 || fields[0]!.virtual)
      this.fail('物理項目を特定できません: ' + id, 'reference', first);
    return {
      kind: 'field',
      table: binding!.table.id,
      field: fields[0]!.id,
      type: fields[0]!.type,
      ...(binding!.id ? { binding: binding!.id } : {}),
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
  /** Single-table SELECT scope; aliases are SQL-local, never implicit Driver joins. */
  private select(existence = false): SqlSelect {
    const start = this.position().start;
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
    const afterFrom = this.at,
      binding = this.nextBinding++;
    this.bindings.push({ table: tables[0]!, aliases: [alias], id: binding });
    this.at = projection;
    let value: SqlExpression =
      existence && this.take('*')
        ? { kind: 'literal', value: '1', start, end: this.end() }
        : this.expression();
    if (this.at !== from) this.fail('副問合せは1個の値を選択してください。', 'unsupported');
    if (!existence && value.kind === 'literal' && value.valueType === 'number')
      value = {
        kind: 'computed',
        type: 'DECIMAL',
        inputs: [],
        expression: { kind: 'atom', valueKind: 'number', numericKind: 'exact', sql: value.value! },
        start: value.start,
        end: value.end,
      };
    if (
      !existence &&
      value.kind !== 'field' &&
      value.kind !== 'subquery' &&
      value.kind !== 'computed' &&
      !(value.kind === 'literal' && value.valueType === 'boolean')
    )
      this.fail(
        '値副問合せの定数・式には型付きSQL adapterが必要です。物理項目を選択してください。',
        'unsupported',
        value,
      );
    this.at = afterFrom;
    const where = this.take('WHERE') ? this.disjunction() : null;
    this.bindings.pop();
    return {
      table: tables[0]!.id,
      alias,
      binding,
      ...(distinct ? { distinct: true } : {}),
      value,
      where,
      start,
      end: this.end(),
    };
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
        const saved = this.at;
        this.at = at;
        try {
          const field = this.field();
          const scope = this.bindings.find((scope) => scope.id === (field.binding ?? 0))!;
          const definition = scope.table.fields.find((item) => item.id === field.field)!;
          const slot = inputs.push(field) - 1;
          return {
            node: {
              kind: 'input',
              slot,
              target: field.type,
              size: definition.size,
              scale: definition.scale,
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
        const type = validateSqlDefaultArguments(node);
        if (node.kind === 'input' || node.kind === 'atom') return;
        if (node.kind === 'numeric') {
          const integral = (arg: SqlDefault): boolean =>
            arg.kind === 'input'
              ? ['SMALLINT', 'INTEGER', 'BIGINT'].includes(arg.target)
              : arg.kind === 'atom'
                ? arg.valueKind === 'null' ||
                  (arg.valueKind === 'number' &&
                    !arg.sql.includes('.') &&
                    arg.numericKind === 'exact' &&
                    /^[-+]?\d+$/.test(arg.sql) &&
                    BigInt(arg.sql) >= -9223372036854775808n &&
                    BigInt(arg.sql) <= 9223372036854775807n)
                : arg.kind === 'numeric'
                  ? arg.operator !== 'SQRT' && arg.args.every(integral)
                  : arg.kind === 'builtin' && arg.name === 'LENGTH';
          if (node.args.some((arg) => arg.kind === 'input' && arg.target === 'REAL'))
            throw new Error('REALの算術結果丸めprofileは未対応です。');
          if (node.operator === 'MOD' && !node.args.every(integral))
            throw new Error('MODの引数の型は整数だけです。');
          if (
            !['ABS', 'SQRT'].includes(node.operator) &&
            node.args.every((arg) => validateSqlDefaultArguments(arg) === 'null')
          )
            throw new Error('NULLだけの数値式には型付きCAST adapterが必要です。');
          if (node.args.some((arg) => validateSqlDefaultArguments(arg) === 'string'))
            throw new Error('文字数値の暗黙変換には共通CAST adapterが必要です。');
          node.args.forEach(check);
          return;
        }
        if (node.kind === 'builtin' && node.name === 'LENGTH' && type === 'number') {
          node.args.forEach(check);
          return;
        }
        throw new Error('この型付きSQL式の実行adapterは未対応です: ' + node.kind);
      };
      check(parsed.node);
      if (parsed.node.kind === 'input' && parsed.node.target === 'REAL')
        throw new Error('REALの型付き演算profileは未対応です。');
      if (validateSqlDefaultArguments(parsed.node) !== 'number')
        throw new Error('数値式を指定してください。');
      this.at = parsed.end;
      return {
        kind: 'computed',
        expression: parsed.node,
        inputs,
        type: 'DECIMAL',
        start: this.tokens[start]!.start,
        end: this.end(),
      };
    } catch (error) {
      if (error instanceof SqlParseError) throw error;
      this.fail(
        error instanceof Error ? error.message : String(error),
        'unsupported',
        this.tokens[start],
      );
    }
  }
  expression(): SqlExpression {
    const start = this.at;
    const token = this.tokens[this.at];
    if (
      (token?.kind === 'word' && this.tokens[this.at + 1]?.value === '(') ||
      ['+', '-', '{'].includes(token?.value ?? '') ||
      (token?.value === '(' && this.tokens[this.at + 1]?.value.toUpperCase() !== 'SELECT')
    )
      return this.computed();
    if (this.take('(')) {
      if (!this.is('SELECT'))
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
    if (left.kind !== 'field' && left.kind !== 'computed')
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
      const values: SqlExpression[] = this.is('SELECT')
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
    const right = this.expression();
    this.compatible(left, right);
    return { kind: 'comparison', operator: operator.value, left, right, start, end: this.end() };
  }
  private compatible(left: SqlExpression & { type: string }, right: SqlExpression): void {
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
        parseSqlTemporal(left.type as SqlTemporalFamily, right.value);
      } catch (error) {
        this.fail(error instanceof Error ? error.message : String(error), 'unsupported', right);
      }
    }
    if (right.kind === 'subquery') return this.compatible(left, right.query.value);
    if (
      (right.kind === 'field' || right.kind === 'computed') &&
      !(numeric(left) && numeric(right)) &&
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
/** Shared finite editor/runtime grammar. Empty predicates mean no restriction.
 * Subqueries bind only explicitly supplied definition tables (or the root table). */
export function parseSqlPredicate(text: string, scope: SqlParseScope): SqlPredicate | null {
  const parser = new PredicateParser(text, scope);
  if (!text.trim()) return null;
  const result = parser.disjunction();
  parser.finish();
  return result;
}
/** Value-expression grammar; arithmetic/functions remain explicitly unsupported. */
export function parseSqlExpression(text: string, scope: SqlParseScope): SqlExpression {
  const parser = new PredicateParser(text, scope);
  const result = parser.expression();
  parser.finish();
  return result;
}
