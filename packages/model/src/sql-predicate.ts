import type { ModelTable } from './application';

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
    | { kind: 'field'; table: string; field: string; type: string }
    | { kind: 'literal'; value: string | null }
    | { kind: 'attribute'; source: 'SESSION_ATTRIBUTE' | 'USER_ATTRIBUTE'; name: string }
    | { kind: 'parameter'; name: string }
  );
export type SqlPredicate = SqlPosition &
  (
    | { kind: 'and' | 'or'; operands: SqlPredicate[] }
    | { kind: 'not'; operand: SqlPredicate }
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
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(field.type);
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
      const number = /^[+-]?\d+(?:\.\d+)?/.exec(rest);
      const word = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
      const symbol = /^(?:<=|>=|<>|!=|[=<>(),.])/.exec(rest);
      const match = attribute ?? parameter ?? number ?? word ?? symbol;
      if (!match || /^(?:--|\/\*)/.test(rest))
        error('未対応の文字・SQL構文です。', start, start + 1, 'unsupported');
      const value = match![0];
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
  return tokens;
}

class PredicateParser {
  private readonly tokens: Token[];
  private at = 0;
  private depth = 0;
  constructor(
    private readonly text: string,
    private readonly scope: SqlParseScope,
  ) {
    this.tokens = lex(text);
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
  private field(): SqlExpression & { kind: 'field' } {
    const first = this.tokens[this.at++];
    if (!first || first.kind !== 'word')
      this.fail('一次テーブルの物理項目を指定してください。', 'syntax', first);
    let id = first.value;
    if (this.take('.')) {
      if (
        ![this.scope.table.id, ...(this.scope.aliases ?? [])].some(
          (alias) => alias.toUpperCase() === id.toUpperCase(),
        )
      )
        this.fail('未対応または未定義のテーブル・別名です: ' + id, 'reference', first);
      const next = this.tokens[this.at++];
      if (!next || next.kind !== 'word') this.fail('項目名が必要です。', 'syntax', next);
      id = next.value;
    }
    if (this.is('(')) this.fail('SQL関数は未対応です。', 'unsupported', first);
    const fields = this.scope.table.fields.filter(
      (field) => field.id.toUpperCase() === id.toUpperCase(),
    );
    if (fields.length !== 1 || fields[0]!.virtual)
      this.fail('物理項目を特定できません: ' + id, 'reference', first);
    return {
      kind: 'field',
      table: this.scope.table.id,
      field: fields[0]!.id,
      type: fields[0]!.type,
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
      };
    if (!['string', 'number', 'attribute'].includes(token.kind))
      this.fail(
        '定数または属性値を指定してください。SQL関数・副問合せは未対応です。',
        'unsupported',
        token,
      );
    const attribute = /^(SESSION_ATTRIBUTE|USER_ATTRIBUTE):(.+)$/.exec(token.value);
    if (attribute)
      return {
        ...pos,
        kind: 'attribute',
        source: attribute[1] as 'SESSION_ATTRIBUTE' | 'USER_ATTRIBUTE',
        name: attribute[2]!,
      };
    return { ...pos, kind: 'literal', value: token.value };
  }
  expression(): SqlExpression {
    const token = this.tokens[this.at];
    return token?.kind === 'word' && !['NULL', 'TRUE', 'FALSE'].some((word) => this.is(word))
      ? this.field()
      : this.literal();
  }
  private predicate(): SqlPredicate {
    const left = this.field(),
      start = left.start;
    if (this.take('IS')) {
      const not = this.take('NOT');
      this.need('NULL');
      return { kind: 'null', not, left, start, end: this.end() };
    }
    const not = this.take('NOT');
    if (this.take('IN')) {
      this.need('(');
      const values = [this.literal()];
      while (this.take(',')) values.push(this.literal());
      this.need(')');
      return { kind: 'in', not, left, values, start, end: this.end() };
    }
    if (this.take('BETWEEN')) {
      const low = this.literal();
      this.need('AND');
      return { kind: 'between', not, left, values: [low, this.literal()], start, end: this.end() };
    }
    if (this.take('LIKE')) {
      if (!textual(left)) this.fail('LIKEは文字項目に指定してください。', 'syntax', left);
      const pattern = this.literal(),
        values = [pattern];
      if (this.take('ESCAPE')) {
        const escape = this.literal();
        values.push(escape);
        if (escape.kind === 'literal' && (escape.value === null || [...escape.value].length !== 1))
          this.fail('ESCAPEは1文字で指定してください。', 'syntax', escape);
        if (
          pattern.kind === 'literal' &&
          escape.kind === 'literal' &&
          pattern.value !== null &&
          escape.value !== null
        ) {
          const chars = [...pattern.value];
          for (let i = 0; i < chars.length; i++)
            if (chars[i] === escape.value && ++i === chars.length)
              this.fail('LIKEの末尾のエスケープ文字を確認してください。', 'syntax', pattern);
        }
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
    if (right.kind === 'field' && !(numeric(left) && numeric(right)) && left.type !== right.type)
      this.fail('項目間の比較には同じ型を指定してください。', 'syntax', right);
    return { kind: 'comparison', operator: operator.value, left, right, start, end: this.end() };
  }
  private unary(): SqlPredicate {
    if (++this.depth > 32) this.fail('条件の入れ子は32段までです。', 'unsupported');
    const start = this.position().start;
    let result: SqlPredicate;
    if (this.take('NOT')) result = { kind: 'not', operand: this.unary(), start, end: this.end() };
    else if (this.take('(')) {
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
/** Pure, finite grammar matching compileFixedWhere. Empty predicates mean no restriction. */
export function parseSqlPredicate(text: string, scope: SqlParseScope): SqlPredicate | null {
  const parser = new PredicateParser(text, scope);
  if (!text.trim()) return null;
  const result = parser.disjunction();
  parser.finish();
  return result;
}
/** Value-expression grammar; runtime arithmetic/functions/subqueries are explicitly unsupported. */
export function parseSqlExpression(text: string, scope: SqlParseScope): SqlExpression {
  const parser = new PredicateParser(text, scope);
  const result = parser.expression();
  parser.finish();
  return result;
}
