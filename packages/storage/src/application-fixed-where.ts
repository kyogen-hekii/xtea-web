import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ModelField, ModelTable } from '@xtea/model';
import { quoteIdentifier as quote } from './application-store';
import { bindQueryValue, orderedExpression, registerQueryFunctions } from './application-sql';
import { resolveSessionValue } from './application-session';
import { StorageError } from './errors';

type Token = { kind: 'word' | 'string' | 'number' | 'attribute' | 'symbol'; value: string };
const numeric = (field: ModelField) =>
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC'].includes(field.type);
function fail(message: string): never {
  throw new StorageError('固定検索条件: ' + message, 422);
}

function tokenize(text: string): Token[] {
  if (text.length > 16000) fail('条件は16000文字までです。');
  const tokens: Token[] = [];
  let index = 0;
  while (index < text.length) {
    if (/\s/.test(text[index]!)) {
      index++;
      continue;
    }
    const char = text[index]!;
    if (char === "'" || char === '"') {
      index++;
      let value = '',
        closed = false;
      while (index < text.length) {
        const next = text[index++]!;
        if (next !== char) value += next;
        else if (text[index] === char) {
          value += char;
          index++;
        } else {
          closed = true;
          break;
        }
      }
      if (!closed) fail('文字列の引用符が閉じられていません。');
      tokens.push({ kind: 'string', value });
    } else {
      const rest = text.slice(index);
      const attribute = /^(?:SESSION_ATTRIBUTE|USER_ATTRIBUTE):[\p{L}\p{N}_.-]+/u.exec(rest);
      const number = /^[+-]?\d+(?:\.\d+)?/.exec(rest);
      const word = /^[\p{L}_][\p{L}\p{N}_]*/u.exec(rest);
      const symbol = /^(?:<=|>=|<>|!=|[=<>(),.])/.exec(rest);
      const found = attribute ?? number ?? word ?? symbol;
      if (!found) fail('未対応の文字・SQL構文です（位置 ' + (index + 1) + '）。');
      tokens.push({
        kind: attribute ? 'attribute' : number ? 'number' : word ? 'word' : 'symbol',
        value: found[0],
      });
      index += found[0].length;
    }
    if (tokens.length > 512) fail('条件式の要素が512個を超えています。');
  }
  return tokens;
}

/** Parse a documented SQL-predicate subset. Original SQL and substituted attributes never reach SQLite. */
export function compileFixedWhere(
  db: DatabaseSync,
  table: ModelTable,
  text: string,
  alias?: string,
  options?: { inspectAttribute: (name: string) => void },
) {
  const tokens = tokenize(text);
  const params: SQLInputValue[] = [];
  if (!tokens.length) return { sql: '', params };
  registerQueryFunctions(db);
  let at = 0,
    depth = 0;
  const is = (value: string) => {
    const token = tokens[at];
    return (
      !!token && ['word', 'symbol'].includes(token.kind) && token.value.toUpperCase() === value
    );
  };
  const take = (value: string) => {
    if (!is(value)) return false;
    at++;
    return true;
  };
  const require = (value: string) => {
    if (!take(value)) fail(value + ' が必要です（要素 ' + (at + 1) + '）。');
  };
  function column() {
    const first = tokens[at++];
    if (!first || first.kind !== 'word') fail('一次テーブルの物理項目を指定してください。');
    let id = first.value;
    if (take('.')) {
      if (id.toUpperCase() !== table.id.toUpperCase())
        fail('他テーブルの項目は指定できません: ' + id);
      const next = tokens[at++];
      if (!next || next.kind !== 'word') fail('項目名が必要です。');
      id = next.value;
    }
    const matches = table.fields.filter((field) => field.id.toUpperCase() === id.toUpperCase());
    if (matches.length !== 1 || matches[0]!.virtual) fail('物理項目を特定できません: ' + id);
    return { field: matches[0]!, sql: (alias ? quote(alias) + '.' : '') + quote(matches[0]!.id) };
  }
  let dynamicLiteral = false;
  function literal(): string | null {
    dynamicLiteral = false;
    if (take('NULL')) return null;
    if (take('TRUE')) return 'true';
    if (take('FALSE')) return 'false';
    const token = tokens[at++];
    if (!token || !['string', 'number', 'attribute'].includes(token.kind))
      fail('定数または属性値を指定してください。');
    // XFUtility.getFixedWhereValue resolves both prefixes through getAttribute,
    // unlike VALUE(USER_ATTRIBUTE:...), which uses the three login properties.
    const value = token.value.startsWith('USER_ATTRIBUTE:')
      ? 'SESSION_ATTRIBUTE:' + token.value.slice('USER_ATTRIBUTE:'.length)
      : token.value;
    if (value.startsWith('SESSION_ATTRIBUTE:') && options) {
      if (!/^SESSION_ATTRIBUTE:[\p{L}\p{N}_.-]+$/u.test(value)) fail('属性名を確認してください。');
      dynamicLiteral = true;
      options.inspectAttribute(value.slice('SESSION_ATTRIBUTE:'.length));
      // Parse/compile only. NULL is a bound placeholder, not a guessed identity;
      // this query must never be evaluated to validate a stored relationship.
      return null;
    }
    return resolveSessionValue(db, value);
  }
  function bound(field: ModelField) {
    let value = literal();
    if (value !== null && numeric(field) && /^[+-]?\d+(\.\d+)?$/.test(value)) {
      value = value.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1');
      if (value === '-0') value = '0';
    }
    try {
      params.push(value === null ? null : bindQueryValue(field, value));
    } catch (error) {
      fail(field.id + ': ' + (error instanceof Error ? error.message : String(error)));
    }
    return orderedExpression(field, '?');
  }
  function predicate(): string {
    const left = column();
    const lhs = orderedExpression(left.field, left.sql);
    if (take('IS')) {
      const not = take('NOT');
      require('NULL');
      return '(' + left.sql + (not ? ' IS NOT NULL)' : ' IS NULL)');
    }
    const not = take('NOT');
    let result: string;
    if (take('IN')) {
      require('(');
      const values = [bound(left.field)];
      while (take(',')) values.push(bound(left.field));
      require(')');
      result = lhs + ' IN (' + values.join(', ') + ')';
    } else if (take('BETWEEN')) {
      const low = bound(left.field);
      require('AND');
      result = lhs + ' BETWEEN ' + low + ' AND ' + bound(left.field);
    } else if (take('LIKE')) {
      if (
        !['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(
          left.field.type,
        )
      )
        fail('LIKEは文字項目に指定してください。');
      const pattern = literal();
      let escape: string | null = null;
      if (take('ESCAPE')) {
        escape = literal();
        // Syntax-only publication cannot assert an attribute's runtime length.
        // Runtime compilation still enforces the one-character value contract.
        if (!(options && dynamicLiteral) && (escape === null || [...escape].length !== 1))
          fail('ESCAPEは1文字で指定してください。');
      }
      const chars = [...(pattern ?? '')];
      const globLiteral = (char: string) => ({ '*': '[*]', '?': '[?]', '[': '[[]' })[char] ?? char;
      let glob = '';
      for (let index = 0; index < chars.length; index++) {
        const char = chars[index]!;
        if (char === escape) {
          const escaped = chars[++index];
          if (escaped === undefined) fail('LIKEの末尾のエスケープ文字を確認してください。');
          glob += globLiteral(escaped);
        } else glob += char === '%' ? '*' : char === '_' ? '?' : globLiteral(char);
      }
      params.push(pattern === null ? null : glob);
      result = left.sql + ' GLOB ?';
    } else {
      if (not) fail('NOTの後にはIN、BETWEEN、LIKEを指定してください。');
      const operator = tokens[at++];
      if (
        !operator ||
        operator.kind !== 'symbol' ||
        !['=', '<>', '!=', '<', '>', '<=', '>='].includes(operator.value)
      )
        fail('未対応の比較演算子です。');
      if (tokens[at]?.kind === 'word' && !['NULL', 'TRUE', 'FALSE'].some(is)) {
        const right = column();
        const bothNumeric = numeric(left.field) && numeric(right.field);
        if (!bothNumeric && left.field.type !== right.field.type)
          fail('項目間の比較には同じ型を指定してください。');
        const common = bothNumeric
          ? { ...left.field, type: 'DECIMAL', scale: Math.max(left.field.scale, right.field.scale) }
          : left.field;
        result =
          orderedExpression(common, left.sql) +
          ' ' +
          operator.value +
          ' ' +
          orderedExpression(common, right.sql);
      } else result = lhs + ' ' + operator.value + ' ' + bound(left.field);
    }
    return '(' + (not ? 'NOT (' + result + ')' : result) + ')';
  }
  function unary(): string {
    if (++depth > 32) fail('条件の入れ子は32段までです。');
    let result: string;
    if (take('NOT')) result = '(NOT ' + unary() + ')';
    else if (take('(')) {
      result = disjunction();
      require(')');
    } else result = predicate();
    depth--;
    return result;
  }
  function conjunction(): string {
    const parts = [unary()];
    while (take('AND')) parts.push(unary());
    return '(' + parts.join(' AND ') + ')';
  }
  function disjunction(): string {
    const parts = [conjunction()];
    while (take('OR')) parts.push(conjunction());
    return '(' + parts.join(' OR ') + ')';
  }
  const sql = disjunction();
  if (at !== tokens.length) fail('未対応または余分なSQL構文です（要素 ' + (at + 1) + '）。');
  return { sql, params };
}
