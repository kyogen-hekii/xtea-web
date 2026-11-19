import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  autoNumberId,
  primaryKey,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { resolveSubDbTable } from './subdb';
import { runtimeTableFields, assertRuntimeReadFields } from './application-reference-table';
import { boundValue } from './application-record-values';
import { evaluatorDetailRowNoID } from './application-evaluator-definition';
import { compileFixedWhere } from './application-fixed-where';
import { compileGeneratedOperatorRead, preflightOperatorOrder } from './application-operator-sql';
import { bindQueryValue, orderedExpression, registerQueryFunctions } from './application-sql';

/** Render validated diagnostics for public Evaluator SQL APIs. Remote relations use
 * logical IDs so TableOperator can route them to the declared connection. Never
 * interpolate unvalidated field identifiers or raw script-supplied values. */
export function evaluatorDiagnostic(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  input: {
    kind: 'select' | 'detail' | 'unique' | 'reference';
    keys?: { prefix: string; field: string; value: string | number | null; postfix: string }[];
    order?: string;
    fields?: string[];
    values?: RecordValues;
    index?: number;
    isToUpdate?: boolean;
  },
) {
  let fixedWhere: string | undefined;
  const text = renderEvaluatorDiagnostic(db, document, table, input, (sql) => {
    fixedWhere = sql;
  });
  if (!text) return { text: '', query: null };
  const compiled = compileGeneratedOperatorRead(db, document, text, fixedWhere);
  // Keep the readable diagnostic projection/identifiers; replay always uses
  // the resolved translated query. Explicit ordering must also be reflected
  // in the display, so direct diagnostic readers see the same ordering.
  const order =
    input.kind === 'select' && input.order ? compiled.typedText.lastIndexOf(' ORDER BY ') : -1;
  return {
    text:
      order >= 0
        ? text.slice(0, text.lastIndexOf(' ORDER BY ')) + compiled.typedText.slice(order)
        : fixedWhere
          ? text + ' AND (' + fixedWhere + ')'
          : text,
    query: compiled.query,
  };
}

function renderEvaluatorDiagnostic(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  input: Parameters<typeof evaluatorDiagnostic>[3],
  captureFixedWhere: (sql: string) => void,
) {
  if (input.kind === 'select' && input.order)
    preflightOperatorOrder(db, document, table, input.order, true);
  registerQueryFunctions(db);
  const from = (target: ModelTable) => {
    if (!target.attributes.DB) return quote(physicalTable(db, document.id, target.id));
    resolveSubDbTable(db, document, target);
    return quote(target.id);
  };
  const column = (target: ModelTable, id: string) => {
    assertRuntimeReadFields(db, document, target, [id]);
    if (!target.fields.some((field) => field.id === id && !field.virtual))
      throw new Error('診断SQLの物理項目がありません: ' + id);
    return quote(id);
  };
  const literal = (value: SQLInputValue) =>
    value === null
      ? 'NULL'
      : value instanceof Uint8Array
        ? "X'" + Buffer.from(value).toString('hex') + "'"
        : typeof value === 'number' || typeof value === 'bigint'
          ? String(value)
          : "'" + String(value).replaceAll("'", "''") + "'";
  const valueOf = (
    target: ModelTable,
    id: string,
    value: string | number | null,
    query = false,
  ) => {
    column(target, id);
    const field = target.fields.find((item) => item.id === id)!;
    if (
      value == null ||
      (['DATE', 'TIME', 'TIMESTAMP'].includes(field.type) && String(value).trim() === '')
    )
      return 'NULL';
    return literal(
      query ? bindQueryValue(field, String(value)) : boundValue(target, id, String(value)),
    );
  };
  const fixed = (target: ModelTable, condition: string) => {
    const compiled = compileFixedWhere(
      db,
      target,
      condition,
      target.id,
      { logicalTables: true },
      document,
    );
    let offset = 0;
    return compiled.sql.replace(/\?/g, () => {
      if (offset >= compiled.params.length) throw new Error('固定検索条件の値が不足しています。');
      return literal(compiled.params[offset++]!);
    });
  };
  if (input.kind === 'reference') {
    const ref = table.references[input.index ?? -1];
    const target = document.tables.find((item) => item.id === ref?.target);
    if (!ref || !target) throw new Error('参照定義がありません。');
    const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
    if (!keys.length || keys.length !== ref.fields.length)
      throw new Error('参照キーの対応を確認してください。');
    const fields = [
      ...ref.displayFields.filter((id) => !target.fields.find((field) => field.id === id)?.virtual),
      ...keys,
    ];
    const where = keys.map((id, index) => {
      const source = ref.fields[index]!;
      const raw = input.values?.[source.includes('.') ? source : table.id + '.' + source] ?? null;
      return column(target, id) + ' = ' + valueOf(target, id, raw);
    });
    if (ref.attributes.FixedWhere) captureFixedWhere(fixed(target, ref.attributes.FixedWhere));
    return (
      'SELECT ' +
      [...new Set(fields)].map((id) => column(target, id)).join(', ') +
      ' FROM ' +
      from(target) +
      ' AS ' +
      quote(target.id) +
      ' WHERE ' +
      where.join(' AND ')
    );
  }
  const columns = runtimeTableFields(db, document, table)
    .filter((field) => !field.virtual)
    .map((field) => column(table, field.id));
  if (input.kind === 'detail') {
    const detail = evaluatorDetailRowNoID(table);
    if (!detail) return '';
    const parents = primaryKey(table).filter((id) => id !== detail);
    return (
      'SELECT ' +
      column(table, detail) +
      ' FROM ' +
      from(table) +
      (parents.length
        ? ' WHERE ' +
          parents
            .map((id) => column(table, id) + ' = ' + valueOf(table, id, input.values?.[id] ?? null))
            .join(' AND ')
        : '') +
      ' ORDER BY ' +
      column(table, detail) +
      ' DESC'
    );
  }
  if (input.kind === 'unique') {
    if (!Array.isArray(input.fields) || !input.fields.length)
      throw new Error('副キーの項目を指定してください。');
    for (const id of input.fields) column(table, id);
    if (
      !input.isToUpdate &&
      input.fields.some((id) => autoNumberId(table.fields.find((field) => field.id === id)!))
    )
      return '';
    const matchesKey = input.fields
      .map((id) => column(table, id) + ' = ' + valueOf(table, id, input.values?.[id] ?? null))
      .join(' AND ');
    // Original XFTableEvaluator.java:960-980 excludes the current row with
    // (PK1 != currentPK1 OR PK2 != currentPK2 ...), never an AND of differences.
    const otherRow = input.isToUpdate
      ? primaryKey(table)
          .map((id) => {
            const value = input.values?.[id];
            if (value == null)
              throw new Error('副キーの更新確認には現在行の主キーが必要です: ' + id);
            return column(table, id) + ' != ' + valueOf(table, id, value);
          })
          .join(' OR ')
      : '';
    return (
      'SELECT ' +
      columns.join(', ') +
      ' FROM ' +
      from(table) +
      ' WHERE ' +
      matchesKey +
      (input.isToUpdate ? ' AND (' + otherRow + ')' : '')
    );
  }
  if (input.kind !== 'select') throw new Error('診断SQLの種類を確認してください。');
  const keys = input.keys ?? [];
  const conditions = keys.map((key) => {
    for (const fragment of [key.prefix, key.postfix])
      if (!/^(?:\s|\(|\)|\bAND\b|\bOR\b)*$/i.test(fragment))
        throw new Error('検索条件の接続を確認してください。');
    const match = /^(.+?)\s*(<=|>=|<>|!=|=|<|>|\bLIKE)$/i.exec(key.field.trim());
    const id = (match?.[1] ?? key.field).trim();
    const op = (match?.[2] ?? '=').toUpperCase();
    const field = table.fields.find((item) => item.id === id && !item.virtual);
    const name = column(table, id);
    if (op === 'LIKE') {
      if (key.value === null) throw new Error('NULLの比較を確認してください。');
      if (!['CHAR', 'VARCHAR', 'TEXT'].includes(field!.type))
        throw new Error('LIKEは文字項目で使用してください。');
      const pattern = [...String(key.value)]
        .map((char) => ({ '%': '*', _: '?', '*': '[*]', '?': '[?]', '[': '[[]' })[char] ?? char)
        .join('');
      return key.prefix + ' ' + name + ' GLOB ' + literal(pattern) + ' ' + key.postfix;
    }
    const rendered = valueOf(table, id, key.value, true);
    if (rendered === 'NULL' && !['=', '!=', '<>'].includes(op))
      throw new Error('NULLの比較を確認してください。');
    return (
      key.prefix +
      ' ' +
      (rendered === 'NULL'
        ? name + (op === '=' ? ' IS NULL' : ' IS NOT NULL')
        : orderedExpression(field!, name) + ' ' + op + ' ' + orderedExpression(field!, rendered)) +
      ' ' +
      key.postfix
    );
  });
  const where = conditions.length ? ['(' + conditions.join(' ') + ')'] : [];
  const counter = table.attributes.UpdateCounter || 'UPDCOUNTER';
  if (
    counter !== '*NONE' &&
    !columns.includes(quote(counter)) &&
    (table.attributes.DB
      ? resolveSubDbTable(db, document, table).columns.includes(counter)
      : db
          .prepare('PRAGMA table_info(' + from(table) + ')')
          .all()
          .some((row) => row.name === counter))
  )
    columns.push(quote(counter));
  const order = input.order
    ? input.order.split(/[,;]/).map((part) => {
        const match = /^(.*?)(?:\s+(ASC|DESC)|\((A|D)\))?$/i.exec(part.trim());
        if (!match) throw new Error('並べ替え項目を確認してください。');
        const id = match[1]!.trim();
        const name = column(table, id);
        return name + (/^(DESC|D)$/i.test(match[2] ?? match[3] ?? '') ? ' DESC' : ' ASC');
      })
    : [];
  return (
    'SELECT ' +
    columns.join(', ') +
    ' FROM ' +
    from(table) +
    (where.length ? ' WHERE ' + where.join(' AND ') : '') +
    (order.length ? ' ORDER BY ' + order.join(', ') : '')
  );
}
