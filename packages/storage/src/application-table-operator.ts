import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { newField, primaryKey, type ModelDocument } from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  bindQueryValue,
  decimalField,
  orderedExpression,
  registerQueryFunctions,
} from './application-sql';

export type OperatorRequest = {
  operation: string;
  table: string;
  keys: { field: string; value: string | number | null; prefix: string; postfix: string }[];
  order: string;
  fields: string;
  distinct: boolean;
};

export function readTableOperator(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
) {
  const operation = input.operation.toLowerCase();
  if (!['select', 'count'].includes(operation))
    throw new Error('TableOperatorの操作はまだ実装されていません: ' + input.operation);
  const table = document.tables.find((item) => item.id === input.table);
  if (!table) throw new Error('テーブルがありません: ' + input.table);
  const from = quote(physicalTable(db, document.id, table.id));
  const physicalFields = table.fields.filter((item) => !item.virtual);
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (
    counter !== '*NONE' &&
    !physicalFields.some((item) => item.id === counter) &&
    db
      .prepare('PRAGMA table_info(' + from + ')')
      .all()
      .some((column) => column.name === counter)
  )
    physicalFields.push({
      ...newField(counter, counter),
      type: 'INTEGER',
      size: 10,
      nullable: false,
    });
  const field = (id: string) => {
    const found = physicalFields.find((item) => item.id === id);
    if (!found) throw new Error('物理項目がありません: ' + id);
    return found;
  };
  registerQueryFunctions(db);
  const params: SQLInputValue[] = [];
  let expectingValue = true,
    depth = 0;
  function fragment(text: string) {
    if (!/^(?:\s|\(|\)|\bAND\b|\bOR\b)*$/i.test(text))
      throw new Error('TableOperatorの条件接続にはAND・OR・括弧だけを指定できます。');
    const tokens = text.toUpperCase().match(/AND|OR|[()]/g) ?? [];
    for (const token of tokens) {
      if (token === '(' && expectingValue) {
        depth++;
        continue;
      }
      if (token === ')' && !expectingValue && depth > 0) {
        depth--;
        continue;
      }
      if ((token === 'AND' || token === 'OR') && !expectingValue) {
        expectingValue = true;
        continue;
      }
      throw new Error('TableOperatorの条件式の順序・括弧を確認してください。');
    }
    return tokens.join(' ');
  }
  const conditions = input.keys.map((key) => {
    const prefix = fragment(key.prefix);
    if (!expectingValue) throw new Error('TableOperatorの条件の間にANDまたはORが必要です。');
    const match = /^(.+?)\s*(<=|>=|<>|!=|=|<|>|\bLIKE)$/i.exec(key.field.trim());
    const column = field((match?.[1] ?? key.field).trim());
    const operator = match?.[2]?.toUpperCase() ?? '=';
    const name = quote(column.id);
    let value = key.value === null ? null : String(key.value);
    // Legacy quoted literals are decoded as values, never forwarded as SQL expressions.
    if (value && /^'(?:[^']|'')*'$/.test(value)) value = value.slice(1, -1).replaceAll("''", "'");
    if (['DATE', 'TIME', 'TIMESTAMP'].includes(column.type) && value?.trim() === '') value = null;
    let condition: string;
    if (value === null) {
      if (!['=', '!=', '<>'].includes(operator))
        throw new Error('NULLの比較は等号・不等号で指定してください。');
      condition = name + (operator === '=' ? ' IS NULL' : ' IS NOT NULL');
    } else if (operator === 'LIKE') {
      if (!['CHAR', 'VARCHAR', 'TEXT'].includes(column.type))
        throw new Error('LIKEは文字項目で使用してください。');
      // GLOB keeps SQL-standard case-sensitive matching; escape its extra metacharacters.
      const pattern = [...value]
        .map((char) => ({ '%': '*', _: '?', '*': '[*]', '?': '[?]', '[': '[[]' })[char] ?? char)
        .join('');
      params.push(pattern);
      condition = name + ' GLOB ?';
    } else {
      params.push(bindQueryValue(column, value));
      condition =
        orderedExpression(column, name) + ' ' + operator + ' ' + orderedExpression(column, '?');
    }
    expectingValue = false;
    return prefix + ' ' + condition + ' ' + fragment(key.postfix);
  });
  if (depth || (conditions.length && expectingValue))
    throw new Error('TableOperatorの条件式が完結していません。');
  const where = conditions.length ? ' WHERE ' + conditions.join(' ') : '';
  if (operation === 'count')
    return Number(db.prepare('SELECT COUNT(*) AS n FROM ' + from + where).get(...params)!.n);
  const selected = input.fields
    ? input.fields.split(',').map((id) => field(id.trim()))
    : physicalFields;
  if (new Set(selected.map((item) => item.id)).size !== selected.length)
    throw new Error('取得する項目が重複しています。');
  const order = input.order
    ? input.order.split(/[,;]/).map((entry) => {
        const match = /^(.*?)(?:\s+(ASC|DESC)|\((A|D)\))?$/i.exec(entry.trim())!;
        const column = field(match[1]!.trim());
        if (input.distinct && !selected.some((item) => item.id === column.id))
          throw new Error('DISTINCTの並べ替えには取得項目を指定してください。');
        return (
          orderedExpression(column, quote(column.id)) +
          (/^(DESC|D)$/i.test(match[2] ?? match[3] ?? '') ? ' DESC' : ' ASC')
        );
      })
    : [];
  // Stable iteration for equal sort values; DISTINCT must not accidentally include primary keys.
  order.push(
    ...(input.distinct ? selected.map((item) => item.id) : primaryKey(table)).map((id) =>
      orderedExpression(field(id), quote(id)),
    ),
  );
  const statement = db.prepare(
    'SELECT ' +
      (input.distinct ? 'DISTINCT ' : '') +
      selected
        .map((item) => {
          const name = quote(item.id);
          if (!input.distinct || !decimalField(item)) return name;
          const zero = '0' + (item.scale ? '.' + '0'.repeat(item.scale) : '');
          return (
            'CASE WHEN ' +
            orderedExpression(item, name) +
            " = '1' THEN '" +
            zero +
            "' ELSE " +
            name +
            ' END AS ' +
            name
          );
        })
        .join(', ') +
      ' FROM ' +
      from +
      where +
      (order.length ? ' ORDER BY ' + order.join(', ') : '') +
      ' LIMIT 1001',
  );
  statement.setReadBigInts(true);
  const rows = statement.all(...params);
  if (rows.length > 1000)
    throw new Error('TableOperatorの検索結果が1000件を超えています。条件を絞ってください。');
  return rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([key, value]) => [
        key,
        value === null
          ? ''
          : value instanceof Uint8Array
            ? Buffer.from(value).toString('base64')
            : String(value).trim(),
      ]),
    ),
  );
}
