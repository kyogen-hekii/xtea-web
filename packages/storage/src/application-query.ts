import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { z } from 'zod';
import {
  fieldOptionDefinition,
  sourceField,
  primaryKey,
  optionTokens,
  filterInitialValue,
  functionFixedWhere,
  promptCall,
  promptTarget,
  type ModelDocument,
  type ModelTable,
  type ModelField,
  type ModelFunction,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  bindQueryValue as bind,
  orderedExpression,
  registerQueryFunctions,
} from './application-sql';
import { StorageError } from './errors';
import { resolveSessionValue } from './application-session';
import { compileFixedWhere } from './application-fixed-where';

export type RuntimeQuery = {
  search?: string;
  offset?: number;
  sort?: string;
  direction?: 'asc' | 'desc';
  filters?: string;
  parameters?: string;
  more?: boolean;
  /** Explicit user refresh nonce; repeating the same nonce is an idempotent replay. */
  refresh?: string;
};
export type EvaluatedQuery = {
  columns: { source: string; name: string; field: ModelField }[];
  where: string;
  params: SQLInputValue[];
  ordering: string;
  /** Predicates whose every operand is ready at the given read stage. */
  matchesAt: (
    aliases: readonly string[],
    lateVirtuals: readonly string[],
  ) => Pick<EvaluatedQuery, 'columns' | 'where' | 'params' | 'ordering'>;
};
function fail(message: string): never {
  throw new StorageError(message, 422);
}
type Clause = {
  before: string;
  after: string;
  params: SQLInputValue[];
  afterRead: boolean;
  alias: string;
  source: string;
  virtual: boolean;
};

/** Physical predicates narrow candidates; computed predicates run on complete read-event results. */
export function compileQuery(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  query: RuntimeQuery,
  parent?: { sql: string; params: SQLInputValue[] },
) {
  registerQueryFunctions(db);
  const base = quote('xtea_base');
  const columns = new Map<string, EvaluatedQuery['columns'][number]>();
  function expression(source: string, path: string[] = []) {
    if (path.includes(source) || path.length > 20) fail('結合の循環を確認してください: ' + source);
    const resolved = sourceField(document, table, source);
    if (!resolved) fail('検索・並べ替えに使える項目がありません: ' + source);
    const { reference: ref, table: target, field } = resolved;
    if (ref) {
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
            key.fields.every((id) => keys.includes(id)),
        )
      )
        fail('検索用の結合は一意のキーに対応させてください: ' + ref.id);
      keys.forEach((key, index) => {
        if (!target.fields.some((item) => item.id === key && !item.virtual))
          fail('結合キーがありません: ' + key);
        expression(ref.fields[index]!, [...path, source]);
      });
    }
    const canonical = (ref ? ref.alias || ref.target : table.id) + '.' + field.id;
    let column = columns.get(canonical);
    if (!column) {
      column = { source: canonical, name: 'c' + columns.size, field };
      columns.set(canonical, column);
    }
    return {
      field,
      alias: ref ? ref.alias || ref.target : table.id,
      before: base + '.' + quote(field.id),
      after: quote(column.name),
      afterRead: field.virtual || !!ref,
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
  const groups: { id: string; clauses: Clause[] }[] = [];
  let parameters: Record<string, string | null> = {};
  if (query.parameters) {
    try {
      parameters = z
        .record(z.string().max(256), z.string().max(1000).nullable())
        .parse(JSON.parse(query.parameters));
    } catch {
      fail('呼び出し引数の形式を確認してください。');
    }
    for (const key of Object.keys(parameters))
      if (!fn.filters.some((filter) => filter.source === key))
        fail('検索条件以外への引数の受け渡しは未対応です: ' + key);
  }
  const filterDefaults: Record<string, string> = {};
  fn.filters.forEach((filter, index) => {
    const tokens = optionTokens(filter.options);
    const allowed =
      /^(?:EQ|SCAN|GENERIC|GE|GT|LE|LT|PROMPT_LIST[012]?|HORIZONTAL|VERTICAL|HIDDEN|NON_EDITABLE|NO_EDIT|NO_CAPTION|CAPTION\([^)]*\)|VALUE\([^)]*\)|WIDTH\(\d+\)|MARGIN\(\d+\))$/;
    try {
      const call = promptCall(filter.options);
      // Validate definition exchange independently of the client-only PromptButton.
      // A legacy filter remains searchable by direct input when its multi-row button is disabled.
      if (call) promptTarget(document, call, true);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    const unsupported = tokens.find(
      (token) => !allowed.test(token) && !token.startsWith('PROMPT_CALL'),
    );
    if (unsupported) fail('未対応の検索オプションです: ' + unsupported);
    const operand =
      tokens.find((token) => ['EQ', 'SCAN', 'GENERIC', 'GE', 'GT', 'LE', 'LT'].includes(token)) ??
      'EQ';
    const id = filter.source + ':' + operand;
    let group = groups.at(-1);
    if (!group || group.id !== id) {
      group = { id, clauses: [] };
      groups.push(group);
    }
    const hasValue = Object.hasOwn(supplied, String(index));
    const locked = tokens.some((token) => ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(token));
    const initial =
      !hasValue || locked
        ? Object.hasOwn(parameters, filter.source)
          ? (parameters[filter.source] ?? '')
          : resolveSessionValue(db, filterInitialValue(filter.options))
        : '';
    if (!hasValue || locked) filterDefaults[String(index)] = initial;
    const value = hasValue ? (supplied[String(index)] ?? '') : initial;
    const source = expression(filter.source);
    const fieldOption = fieldOptionDefinition(source.field);
    const explicitEmptyBoolean =
      hasValue &&
      supplied[String(index)] === '' &&
      fieldOption?.kind === 'boolean' &&
      fieldOption.values.includes('');
    if (locked) {
      if (hasValue && value !== initial) fail('変更不可の検索条件です: ' + filter.source);
      if (!value && !explicitEmptyBoolean)
        fail('必須の検索条件が指定されていません: ' + filter.source);
    }
    if (!value && !explicitEmptyBoolean) return;
    let predicate: (sql: string) => string;
    let params: SQLInputValue[];
    if (operand === 'SCAN' || operand === 'GENERIC') {
      predicate = (sql) =>
        'instr(xtea_upper(CAST(' +
        sql +
        ' AS TEXT)), xtea_upper(?)) ' +
        (operand === 'GENERIC' ? '= 1' : '> 0');
      params = [value];
    } else if (operand === 'EQ' && ["''", '""', "'", '"'].includes(value)) {
      predicate = (sql) => '(' + sql + ' IS NULL OR rtrim(CAST(' + sql + " AS TEXT)) = '')";
      params = [];
    } else {
      const operator = { EQ: '=', GE: '>=', GT: '>', LE: '<=', LT: '<' }[
        operand as 'EQ' | 'GE' | 'GT' | 'LE' | 'LT'
      ];
      predicate = (sql) =>
        orderedExpression(source.field, sql) +
        ' ' +
        operator +
        ' ' +
        orderedExpression(source.field, '?');
      params = [bind(source.field, value)];
    }
    group.clauses.push({
      before: predicate(source.before),
      after: predicate(source.after),
      params,
      afterRead: source.afterRead,
      alias: source.alias,
      source: filter.source.includes('.') ? filter.source : table.id + '.' + filter.source,
      virtual: source.field.virtual,
    });
  });
  const fixed = compileFixedWhere(db, table, functionFixedWhere(fn), 'xtea_base');
  const before: string[] = [...(parent ? [parent.sql] : []), ...(fixed.sql ? [fixed.sql] : [])];
  const after: string[] = [];
  const deferredGroups: Clause[][] = [];
  const params: SQLInputValue[] = [...(parent?.params ?? []), ...fixed.params];
  const afterParams: SQLInputValue[] = [];
  const addGroup = (clauses: Clause[]) => {
    if (!clauses.length) return;
    const deferred = clauses.some((clause) => clause.afterRead);
    (deferred ? after : before).push(
      '(' + clauses.map((clause) => (deferred ? clause.after : clause.before)).join(' OR ') + ')',
    );
    if (deferred) deferredGroups.push(clauses);
    (deferred ? afterParams : params).push(...clauses.flatMap((clause) => clause.params));
  };
  groups.forEach((group) => addGroup(group.clauses));
  if (query.search) {
    const sources = fn.filters.length
      ? fn.filters.map((filter) => filter.source)
      : table.fields.filter((field) => !field.virtual).map((field) => field.id);
    addGroup(
      sources.map((name) => {
        const source = expression(name);
        const predicate = (sql: string) =>
          'instr(xtea_upper(CAST(' + sql + ' AS TEXT)), xtea_upper(?)) > 0';
        return {
          before: predicate(source.before),
          after: predicate(source.after),
          params: [query.search!],
          afterRead: source.afterRead,
          alias: source.alias,
          source: name.includes('.') ? name : table.id + '.' + name,
          virtual: source.field.virtual,
        };
      }),
    );
  }
  const order = (source: string, descending: boolean) => {
    const value = expression(source);
    const suffix = descending ? ' DESC' : ' ASC';
    return {
      before: orderedExpression(value.field, value.before) + suffix,
      after: orderedExpression(value.field, value.after) + suffix,
      afterRead: value.afterRead,
    };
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
  const keyOrder = primaryKey(table).map((id) => order(id, false));
  ordering.push(...keyOrder);
  const where = (parts: string[]) =>
    parts.length ? ' WHERE ' + parts.map((part) => '(' + part + ')').join(' AND ') : '';
  const needsEvaluation = after.length > 0 || ordering.some((item) => item.afterRead);
  return {
    from: quote(physicalTable(db, document.id, table.id)) + ' AS ' + base,
    where: where(before),
    params,
    ordering: (needsEvaluation ? keyOrder : ordering).map((item) => item.before).join(', '),
    filterDefaults,
    evaluated: needsEvaluation
      ? ({
          columns: [...columns.values()],
          where: where(after),
          params: afterParams,
          ordering: ordering.map((item) => item.after).join(', '),
          matchesAt: (aliases: readonly string[], lateVirtuals: readonly string[]) => {
            const ready = deferredGroups.filter((group) =>
              group.every(
                (clause) =>
                  aliases.includes(clause.alias) &&
                  (!clause.virtual || !lateVirtuals.includes(clause.source)),
              ),
            );
            return {
              columns: [...columns.values()],
              where: where(
                ready.map((group) => '(' + group.map((clause) => clause.after).join(' OR ') + ')'),
              ),
              params: ready.flatMap((group) => group.flatMap((clause) => clause.params)),
              ordering: ordering.map((item) => item.after).join(', '),
            };
          },
        } satisfies EvaluatedQuery)
      : undefined,
  };
}
