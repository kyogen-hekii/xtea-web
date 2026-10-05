import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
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
  values?: Record<string, string | number | boolean | null>;
};

export function executeTableOperator(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
  functionId = '',
  options: {
    literalValues?: boolean;
    rawRows?: boolean;
    /** Already validated and bound by compileFixedWhere; used only by Evaluator selects. */
    selectPredicate?: { sql: string; params: SQLInputValue[] };
  } = {},
) {
  const operation = input.operation.toLowerCase();
  if (!['select', 'count', 'insert', 'update', 'delete'].includes(operation))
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
    if (!options.literalValues && value && /^'(?:[^']|'')*'$/.test(value))
      value = value.slice(1, -1).replaceAll("''", "'");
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
  if (options.selectPredicate?.sql && operation !== 'select')
    throw new Error('追加条件は検索だけに指定できます。');
  const selectWhere = options.selectPredicate?.sql
    ? ' WHERE ' +
      (conditions.length ? '(' + conditions.join(' ') + ') AND ' : '') +
      '(' +
      options.selectPredicate.sql +
      ')'
    : where;
  const selectParams = options.selectPredicate?.sql
    ? [...params, ...options.selectPredicate.params]
    : params;
  if (['insert', 'update', 'delete'].includes(operation)) {
    if (!db.isTransaction)
      throw new Error('TableOperatorの更新には実行中のトランザクションが必要です。');
    if (table.attributes.DB) throw new Error('サブDBへの更新はできません。');
    if (input.fields || input.order || input.distinct)
      throw new Error('更新操作に取得列や並べ替えは指定できません。');
    const entries = Object.entries(input.values ?? {});
    if (operation === 'insert' && input.keys.length)
      throw new Error('Insertには検索キーではなくsetValueOfで値を指定してください。');
    if (operation === 'delete' && entries.length)
      throw new Error('Deleteには更新値を指定できません。');
    if (operation !== 'delete' && !entries.length)
      throw new Error('登録・更新する値を指定してください。');
    const bound = entries.map(([id, raw]) => {
      const column = field(id);
      let value = raw === null ? null : String(raw);
      if (!options.literalValues && value && /^'(?:[^']|'')*'$/.test(value))
        value = value.slice(1, -1).replaceAll("''", "'");
      if (['DATE', 'TIME', 'TIMESTAMP'].includes(column.type) && value?.trim() === '') value = null;
      if (!options.literalValues && value === 'CURRENT_TIMESTAMP' && column.type === 'TIMESTAMP')
        value = new Date().toISOString().replace('T', ' ').replace('Z', '');
      return value === null ? null : bindQueryValue(column, value);
    });
    const wire = (row: Record<string, unknown>) =>
      Object.fromEntries(
        Object.entries(row).map(([id, value]) => [
          id,
          value == null
            ? null
            : value instanceof Uint8Array
              ? Buffer.from(value).toString('base64')
              : String(value),
        ]),
      );
    const read = db.prepare('SELECT * FROM ' + from + where + ' LIMIT 1001');
    read.setReadBigInts(true);
    const before = operation === 'insert' ? [] : read.all(...params).map(wire);
    if (before.length > 1000)
      throw new Error('TableOperatorの更新対象が1000件を超えています。条件を絞ってください。');
    const sql =
      operation === 'insert'
        ? 'INSERT INTO ' +
          from +
          ' (' +
          entries.map(([id]) => quote(id)).join(',') +
          ') VALUES (' +
          entries.map(() => '?').join(',') +
          ')'
        : operation === 'update'
          ? 'UPDATE ' + from + ' SET ' + entries.map(([id]) => quote(id) + ' = ?').join(',') + where
          : 'DELETE FROM ' + from + where;
    // A caught statement failure must not leave a partial history/version update behind.
    db.exec('SAVEPOINT xtea_operator');
    try {
      const statement = db.prepare(sql + ' RETURNING *');
      statement.setReadBigInts(true);
      const rows = statement.all(...bound, ...(operation === 'insert' ? [] : params)).map(wire);
      const after = operation === 'delete' ? [] : rows;
      for (const row of [...before, ...after]) {
        const key = JSON.stringify(
          primaryKey(table).map((id) =>
            field(id).type === 'CHAR' ? (row[id]?.trimEnd() ?? null) : (row[id] ?? null),
          ),
        );
        db.prepare(
          'INSERT INTO xtea_app_versions VALUES (?, ?, ?, ?) ON CONFLICT(document,table_id,record_key) DO UPDATE SET token=excluded.token',
        ).run(document.id, table.id, key, randomUUID());
      }
      if (rows.length)
        db.prepare('INSERT INTO xtea_app_history VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          randomUUID(),
          document.id,
          functionId,
          'operator-' + operation,
          new Date().toISOString(),
          JSON.stringify({ table: table.id, rows: before }),
          JSON.stringify({ table: table.id, rows: after }),
        );
      db.exec('RELEASE xtea_operator');
      return rows.length;
    } catch (error) {
      db.exec('ROLLBACK TO xtea_operator; RELEASE xtea_operator');
      throw error;
    }
  }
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
      selectWhere +
      (order.length ? ' ORDER BY ' + order.join(', ') : '') +
      ' LIMIT 1001',
  );
  statement.setReadBigInts(true);
  const rows = statement.all(...selectParams);
  if (rows.length > 1000)
    throw new Error('TableOperatorの検索結果が1000件を超えています。条件を絞ってください。');
  if (options.rawRows)
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
          key,
          value === null
            ? null
            : value instanceof Uint8Array
              ? Buffer.from(value).toString('base64')
              : String(value),
        ]),
      ),
    );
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
