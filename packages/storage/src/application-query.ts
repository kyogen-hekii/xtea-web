import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import {
  sourceField,
  primaryKey,
  optionTokens,
  filterInitialValue,
  type ModelDocument,
  type ModelTable,
  type ModelField,
  type ModelFunction,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { sqlValue } from './legacy-data';
import { StorageError } from './errors';
import { resolveSessionValue } from './application-session';

export type RuntimeQuery = {
  search?: string;
  offset?: number;
  sort?: string;
  direction?: 'asc' | 'desc';
  filters?: string;
};
function fail(message: string): never {
  throw new StorageError(message, 422);
}
const numeric = (field: ModelField) =>
  ['DECIMAL', 'NUMERIC', 'SMALLINT', 'INTEGER', 'BIGINT'].includes(field.type);
const decimal = (field: ModelField) => ['DECIMAL', 'NUMERIC'].includes(field.type);
function numberKey(value: string, scale: number): string {
  const [whole = '', fraction = ''] = value.replace(/^-/, '').split('.');
  const digits = whole.replace(/^0+/, '') || '0';
  if (!/^-?\d+(\.\d+)?$/.test(value) || fraction.length > scale)
    throw new Error('数値の保存形式を確認してください。');
  if (/^0+$/.test(digits + fraction)) return '1';
  const magnitude = String(digits.length).padStart(7, '0') + digits + fraction.padEnd(scale, '0');
  return value.startsWith('-')
    ? '0' + magnitude.replace(/\d/g, (digit) => String(9 - Number(digit)))
    : '2' + magnitude;
}
function bind(field: ModelField, input: string): SQLInputValue {
  let value = input;
  if (decimal(field) && /^-?\d+(\.\d+)?$/.test(value)) {
    const [whole, fraction = ''] = value.split('.');
    if (fraction.length <= field.scale)
      value = whole + (field.scale ? '.' + fraction.padEnd(field.scale, '0') : '');
  }
  return sqlValue(
    {
      name: field.id,
      type: field.type as Parameters<typeof sqlValue>[0]['type'],
      size: field.size,
      scale: field.scale,
      nullable: field.nullable,
    },
    field.type === 'CHAR' ? value.padEnd(field.size) : value,
  );
}

/** Compile only validated identifiers and operators; every supplied value remains a bound parameter. */
export function compileQuery(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  query: RuntimeQuery,
  parent?: { sql: string; params: SQLInputValue[] },
) {
  db.function('xtea_number_key', { deterministic: true }, (value, scale) =>
    value === null ? null : numberKey(String(value), Number(scale)),
  );
  db.function('xtea_upper', { deterministic: true }, (value) =>
    value === null ? null : String(value).toUpperCase(),
  );
  const base = quote('xtea_base');
  let aliasIndex = 0;
  function expression(source: string, path: string[] = []): { sql: string; field: ModelField } {
    if (path.includes(source) || path.length > 20) fail('結合の循環を確認してください: ' + source);
    const resolved = sourceField(document, table, source);
    if (!resolved || resolved.field.virtual)
      fail('検索・並べ替えに使える物理項目がありません: ' + source);
    if (!resolved.reference)
      return { sql: base + '.' + quote(resolved.field.id), field: resolved.field };
    const ref = resolved.reference;
    const target = resolved.table;
    if (target.attributes.ActiveWhere || target.attributes.RangeKey || ref.attributes.FixedWhere)
      fail('結合先の固定条件・範囲キーは未対応です: ' + ref.target);
    const keys = ref.targetFields.length ? ref.targetFields : primaryKey(target);
    if (
      !keys.length ||
      keys.length !== ref.fields.length ||
      !target.keys.some(
        (key) =>
          ['PK', 'SK'].includes(key.type) &&
          key.fields.length === keys.length &&
          key.fields.every((field) => keys.includes(field)),
      )
    )
      fail('検索用の結合は一意のキーに対応させてください: ' + ref.id);
    const alias = quote('xtea_ref_' + aliasIndex++);
    const conditions = keys.map((key, index) => {
      const column = target.fields.find((field) => field.id === key && !field.virtual);
      if (!column) fail('結合キーがありません: ' + key);
      const local = expression(ref.fields[index]!, [...path, source]);
      const remote = alias + '.' + quote(key);
      return column.type === 'CHAR' || local.field.type === 'CHAR'
        ? 'rtrim(' + remote + ') = rtrim(' + local.sql + ')'
        : remote + ' = ' + local.sql;
    });
    return {
      field: resolved.field,
      sql:
        '(SELECT ' +
        alias +
        '.' +
        quote(resolved.field.id) +
        ' FROM ' +
        quote(physicalTable(db, document.id, target.id)) +
        ' AS ' +
        alias +
        ' WHERE ' +
        conditions.join(' AND ') +
        ')',
    };
  }
  let supplied: Record<string, string | null> = {};
  if (query.filters) {
    try {
      supplied = z
        .record(z.string().regex(/^(0|[1-9]\d*)$/), z.string().max(1000).nullable())
        .parse(JSON.parse(query.filters));
    } catch {
      fail('検索条件の形式を確認してください。');
    }
    if (Object.keys(supplied).some((key) => Number(key) >= fn.filters.length))
      fail('定義にない検索条件です。');
  }
  const groups: { id: string; clauses: string[]; params: SQLInputValue[] }[] = [];
  const filterDefaults: Record<string, string> = {};
  fn.filters.forEach((filter, index) => {
    const tokens = optionTokens(filter.options);
    const allowed =
      /^(?:EQ|SCAN|GENERIC|GE|GT|LE|LT|PROMPT_LIST[012]?|HORIZONTAL|VERTICAL|HIDDEN|NON_EDITABLE|NO_EDIT|NO_CAPTION|CAPTION\([^)]*\)|VALUE\([^)]*\)|WIDTH\(\d+\)|MARGIN\(\d+\))$/;
    const unsupported = tokens.find((token) => !allowed.test(token));
    if (unsupported) fail('未対応の検索オプションです: ' + unsupported);
    const operand =
      tokens.find((token) => ['EQ', 'SCAN', 'GENERIC', 'GE', 'GT', 'LE', 'LT'].includes(token)) ??
      'EQ';
    const id = filter.source + ':' + operand;
    let group = groups.at(-1);
    if (!group || group.id !== id) {
      group = { id, clauses: [], params: [] };
      groups.push(group);
    }
    const hasValue = Object.hasOwn(supplied, String(index));
    const locked = tokens.some((token) => ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(token));
    const initial =
      !hasValue || locked ? resolveSessionValue(db, filterInitialValue(filter.options)) : '';
    if (!hasValue || locked) filterDefaults[String(index)] = initial;
    const value = hasValue ? (supplied[String(index)] ?? '') : initial;
    if (locked) {
      if (hasValue && value !== initial) fail('変更不可の検索条件です: ' + filter.source);
      if (!value) fail('必須の検索条件が指定されていません: ' + filter.source);
    }
    if (!value) return;
    const source = expression(filter.source);
    if (operand === 'SCAN' || operand === 'GENERIC') {
      group.clauses.push(
        'instr(xtea_upper(CAST(' +
          source.sql +
          ' AS TEXT)), xtea_upper(?)) ' +
          (operand === 'GENERIC' ? '= 1' : '> 0'),
      );
      group.params.push(value);
    } else if (operand === 'EQ' && ["''", '""', "'", '"'].includes(value))
      group.clauses.push(
        '(' + source.sql + ' IS NULL OR rtrim(CAST(' + source.sql + " AS TEXT)) = '')",
      );
    else {
      const operator = { EQ: '=', GE: '>=', GT: '>', LE: '<=', LT: '<' }[
        operand as 'EQ' | 'GE' | 'GT' | 'LE' | 'LT'
      ];
      const bound = bind(source.field, value);
      group.clauses.push(
        decimal(source.field)
          ? 'xtea_number_key(' +
              source.sql +
              ', ' +
              source.field.scale +
              ') ' +
              operator +
              ' xtea_number_key(?, ' +
              source.field.scale +
              ')'
          : source.sql + ' ' + operator + ' ?',
      );
      group.params.push(bound);
    }
  });
  const conditions = [
    ...(parent ? [parent.sql] : []),
    ...groups
      .filter((group) => group.clauses.length)
      .map((group) => '(' + group.clauses.join(' OR ') + ')'),
  ];
  const params = [...(parent?.params ?? []), ...groups.flatMap((group) => group.params)];
  if (query.search) {
    const sources = fn.filters.length
      ? fn.filters.map((filter) => filter.source)
      : table.fields.filter((field) => !field.virtual).map((field) => field.id);
    conditions.push(
      '(' +
        sources
          .map(
            (source) =>
              'instr(xtea_upper(CAST(' + expression(source).sql + ' AS TEXT)), xtea_upper(?)) > 0',
          )
          .join(' OR ') +
        ')',
    );
    params.push(...sources.map(() => query.search!));
  }
  const order = (source: string, descending: boolean) => {
    const resolved = expression(source);
    const sql =
      numeric(resolved.field) && decimal(resolved.field)
        ? 'xtea_number_key(' + resolved.sql + ', ' + resolved.field.scale + ')'
        : resolved.sql;
    return sql + (descending ? ' DESC' : ' ASC');
  };
  const ordering = query.sort
    ? [order(query.sort, query.direction === 'desc')]
    : (fn.attributes.OrderBy ?? '')
        .split(';')
        .filter(Boolean)
        .map((entry) => {
          const match = /^(.*?)(?:\((A|D)\)|\s+(ASC|DESC))?$/.exec(entry.trim())!;
          return order(match[1]!, match[2] === 'D' || match[3] === 'DESC');
        });
  ordering.push(...primaryKey(table).map((id) => base + '.' + quote(id)));
  return {
    from: quote(physicalTable(db, document.id, table.id)) + ' AS ' + base,
    where: conditions.length
      ? ' WHERE ' + conditions.map((part) => '(' + part + ')').join(' AND ')
      : '',
    params,
    ordering: ordering.join(', '),
    filterDefaults,
  };
}
