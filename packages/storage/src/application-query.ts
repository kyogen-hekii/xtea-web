import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import type { ListReadSnapshot } from './application-list-read-snapshot';
import { z } from 'zod';
import {
  fieldOptionDefinition,
  sourceField,
  primaryKey,
  optionTokens,
  filterOperand,
  filterOperandProblem,
  temporalFilterField,
  temporalFilterValue,
  functionFixedWhere,
  promptCall,
  type ModelDocument,
  type ModelReference,
  type ModelTable,
  type ModelField,
  type ModelFunction,
  type RecordValues,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import {
  referenceTable,
  runtimeTableFields,
  assertRuntimeReadFields,
} from './application-reference-table';
import {
  bindQueryValue as bind,
  orderedExpression,
  registerQueryFunctions,
} from './application-sql';
import { StorageError } from './errors';
import {
  filterDefault,
  getFilterValueMap,
  historyEligible,
  validateFilterDefault,
} from './application-filter-history';
import { compileFixedWhere } from './application-fixed-where';
import { normalizeFieldValue } from './application-record-values';
import { filterPromptLists, promptListValue } from './application-prompt-list';

export type { ListReadSnapshot } from './application-list-read-snapshot';
export type RuntimeQuery = {
  search?: string;
  offset?: number;
  sort?: string;
  direction?: 'asc' | 'desc';
  reverseOrder?: boolean | 'true' | 'false';
  filters?: string;
  parameters?: string;
  more?: boolean;
  readAll?: boolean | 'true' | 'false';
  /** Server-owned D13 policy; never accepted directly from HTTP. */
  pagedRead?: boolean;
  /** Private retained-owner cursor; never accepted from HTTP or returned in a page. */
  readSnapshot?: ListReadSnapshot;
  /** Explicit user refresh nonce; repeating the same nonce is an idempotent replay. */
  refresh?: string;
  remember?: boolean | 'true' | 'false';
  /** Server-owned invocation snapshot; not accepted from HTTP query schemas. */
  initialFilters?: Record<string, string | null>;
};
export type EvaluatedQuery = {
  columns: { source: string; name: string; field: ModelField }[];
  where: string;
  params: SQLInputValue[];
  ordering: string;
};
export type FilterSelectionStep =
  | { reflection: RecordValues }
  | Pick<EvaluatedQuery, 'columns' | 'where' | 'params' | 'ordering'>;
export function referenceKeyFields(reference: ModelReference, target: ModelTable) {
  return reference.targetFields.length ? reference.targetFields : primaryKey(target);
}
function fail(message: string): never {
  throw new StorageError(message, 422);
}
/** Validate a submitted filter against an already offered prompt list, without SQL or rules. */
export function validateOfferedFilterValue(
  field: ModelField,
  options: string,
  value: string | null,
  list: Parameters<typeof promptListValue>[0],
) {
  if (value !== null && value.length > 1000) fail('検索条件の形式を確認してください。');
  const entered = promptListValue(list, value ?? '', true);
  if (!entered) return;
  const operand = filterOperand(options);
  if (operand === 'REFLECT') normalizeFieldValue(field, entered);
  else if (temporalFilterField(field)) temporalFilterValue(field, entered, operand);
  else if (operand !== 'SCAN' && operand !== 'GENERIC' && !emptyFilterLiteral(operand, entered))
    bind(field, entered);
}

function emptyFilterLiteral(operand: ReturnType<typeof filterOperand>, value: string) {
  return (
    (operand === 'EQ' || operand === 'NE') &&
    ["''", '""', "'", '"', '’', '’’', '”', '””'].includes(value)
  );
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
type FilterGroup = { id: string; clauses: Clause[]; reflection?: RecordValues };

/** Physical predicates narrow candidates; computed predicates run on complete read-event results. */
export function compileQuery(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  query: RuntimeQuery,
  parent?: { sql: string; params: SQLInputValue[] },
  nativeHeaderRead = false,
) {
  registerQueryFunctions(db);
  const base = quote('xtea_base');
  const columns = new Map<string, EvaluatedQuery['columns'][number]>();
  function expression(source: string, path: string[] = []) {
    if (path.includes(source) || path.length > 20) fail('結合の循環を確認してください: ' + source);
    const resolved = sourceField(document, table, source);
    if (!resolved) fail('検索・並べ替えに使える項目がありません: ' + source);
    const { reference: ref, table: target, field } = resolved;
    assertRuntimeReadFields(db, document, target, [field.id]);
    if (ref) {
      const keys = referenceKeyFields(ref, target);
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
      canonical,
      alias: ref ? ref.alias || ref.target : table.id,
      before: base + '.' + quote(field.id),
      after: quote(column.name),
      afterRead:
        field.virtual ||
        !!ref ||
        fn.filters.some(
          (filter) =>
            filterOperand(filter.options) === 'REFLECT' &&
            (filter.source.includes('.') ? filter.source : table.id + '.' + filter.source) ===
              canonical,
        ),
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
  // XF100:1550–1573/5750–5771, XF300:3941–3962/8405–8424,
  // and XF110:1378–1400/5341–5370
  // scan native SQL and evaluated filters independently. A specified filter on
  // the other path must not split this path's consecutive same-ID OR group.
  const groups: { sql: FilterGroup[]; evaluated: FilterGroup[] } = { sql: [], evaluated: [] };
  let parameters: Record<string, string | null> = {};
  if (query.parameters) {
    try {
      parameters = z
        .record(
          z.string().max(256),
          z.union([
            z.string().max(1000),
            z.number().finite().transform(String),
            z.boolean().transform(String),
            z.null(),
          ]),
        )
        .parse(JSON.parse(query.parameters));
    } catch {
      fail('呼び出し引数の形式を確認してください。');
    }
    for (const key of Object.keys(parameters))
      if (!fn.filters.some((filter) => filter.source === key))
        fail('検索条件以外への引数の受け渡しは未対応です: ' + key);
  }
  const filterDefaults: Record<string, string> = {};
  const reflections: RecordValues = {};
  const saved = fn.type === 'XF100' ? getFilterValueMap(db, document, fn.id) : {};
  const filterLists = filterPromptLists(db, document, table, fn);
  let unavailableRequired = false;
  fn.filters.forEach((filter, index) => {
    const tokens = optionTokens(filter.options);
    validateFilterDefault(filter.options);
    const allowed =
      /^(?:EQ|NE|SCAN|GENERIC|GE|GT|LE|LT|REFLECT|IGNORE_IF_ZERO|PROMPT_LIST[012]?|(?:HORIZONTAL|VERTICAL)(?:\([+-]?\d+\))?|HIDDEN|NON_EDITABLE|NO_EDIT|NO_CAPTION|CAPTION\([^)]*\)|VALUE\([^)]*\)|WIDTH\(\d+\)|MARGIN\(\d+\))$/;
    let prompt;
    try {
      // Validate exchange syntax here; target dispatch belongs to the retained caller.
      // Unsupported owning runtimes disable only the prompt, not direct filter searching.
      prompt = promptCall(filter.options);
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error));
    }
    const unsupported = tokens.find(
      (token) => !allowed.test(token) && !token.startsWith('PROMPT_CALL'),
    );
    if (unsupported) fail('未対応の検索オプションです: ' + unsupported);
    const operand = filterOperand(filter.options);
    const hasValue = Object.hasOwn(supplied, String(index));
    const locked = tokens.some((token) => ['NON_EDITABLE', 'NO_EDIT', 'HIDDEN'].includes(token));
    const source = expression(filter.source);
    // HIDDEN is locked against HTTP edits, but remains native-editable. Its initial
    // value (including restored history) belongs to the server-owned invocation snapshot.
    const nativeEditable = !tokens.some((token) => ['NON_EDITABLE', 'NO_EDIT'].includes(token));
    let rawInitial =
      !hasValue || locked
        ? nativeEditable && Object.hasOwn(query.initialFilters ?? {}, String(index))
          ? (query.initialFilters![String(index)] ?? '')
          : Object.hasOwn(parameters, filter.source)
            ? (parameters[filter.source] ?? '')
            : filterDefault(db, source.field, filter.options)
        : '';
    // Native order: default, invocation parameter, then saved STRING when still empty.
    // A submitted search value (including blank) is current UI state, not initialization.
    if (
      (!hasValue || locked) &&
      !Object.hasOwn(query.initialFilters ?? {}, String(index)) &&
      rawInitial === '' &&
      historyEligible(document, table, fn, index)
    )
      rawInitial = saved[filter.source] ?? '';
    const list = filterLists[String(index)];
    const initial = promptListValue(
      list,
      rawInitial,
      rawInitial !== '' || ((!hasValue || locked) && Object.hasOwn(parameters, filter.source)),
    );
    if (!hasValue || locked) filterDefaults[String(index)] = initial;
    const value = hasValue ? promptListValue(list, supplied[String(index)] ?? '', true) : initial;
    // Empty required lists are usable metadata, but must never broaden a search to all rows.
    if (list?.mode === 'required' && !list.items.length) {
      unavailableRequired = true;
      return;
    }
    const fieldOption = fieldOptionDefinition(source.field);
    const explicitEmptyBoolean =
      value === '' &&
      (!hasValue || supplied[String(index)] === '') &&
      ((list?.mode === 'boolean' && list.items.some((item) => item.value === '')) ||
        (fieldOption?.kind === 'boolean' && fieldOption.values.includes('')));
    if (locked) {
      if (hasValue && value !== initial) fail('変更不可の検索条件です: ' + filter.source);
      if (!value && !explicitEmptyBoolean)
        fail('必須の検索条件が指定されていません: ' + filter.source);
    }
    const problem = filterOperandProblem(source.field, filter.options);
    if (problem) fail(problem);
    // IGNORE_IF_ZERO is intentionally inert, matching the commented checks in
    // pinned XF100:4418/4491, XF300:6293/6363 and XF110:3936/4128.
    // See docs/filter-groups-runtime.md.
    if (!value && !explicitEmptyBoolean) return;
    // Native group identity uses resolved alias/field, not its XML spelling.
    const id = source.canonical + ':' + operand;
    const pathGroups = source.afterRead || operand === 'REFLECT' ? groups.evaluated : groups.sql;
    let group = pathGroups.at(-1);
    if (!group || group.id !== id) {
      group = { id, clauses: [] };
      pathGroups.push(group);
    }
    if (operand === 'REFLECT') {
      const normalized = normalizeFieldValue(source.field, value);
      reflections[source.canonical] = normalized;
      (group.reflection ??= {})[source.canonical] = normalized;
      return;
    }
    let predicate: (sql: string, afterRead?: boolean) => string;
    let params: SQLInputValue[];
    const temporal = temporalFilterField(source.field);
    const timeExpression = (sql: string) =>
      'xtea_filter_time(' + sql + ", '" + source.field.type + "')";
    let timeValue = value;
    if (temporal) {
      try {
        timeValue = temporalFilterValue(source.field, value, operand);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
    const empty = ["''", '""', "'", '"', '’', '’’', '”', '””'].includes(value);
    const xf100Prompt = fn.type === 'XF100' && !!prompt && !list && fieldOption?.kind !== 'boolean';
    const promptText = ['CHAR', 'VARCHAR', 'LONG VARCHAR', 'CLOB'].includes(source.field.type);
    const vector = xf100Prompt && value.includes(';');
    const promptLike = operand === 'SCAN' || operand === 'GENERIC';
    if (vector && (!promptText || (!promptLike && operand !== 'EQ' && operand !== 'NE')))
      fail(
        '複数値の候補呼出検索には文字型のEQ/NE/SCAN/GENERICを指定してください: ' + filter.source,
      );
    if (xf100Prompt && promptText && (promptLike || operand === 'EQ' || operand === 'NE')) {
      // XF100 has two distinct prompt paths: exact case-sensitive Java token
      // comparisons after read, versus SQL LIKE for physical SCAN/GENERIC.
      // The native single-value LIKE wraps both sides; the vector path uses
      // each token as the pattern as-is (XF100:4219–4251, 4346–4367).
      const terms = value.split(';').filter(Boolean);
      if (!terms.length) fail('候補呼出の検索値を指定してください: ' + filter.source);
      const op = operand === 'EQ' ? '=' : '!=';
      predicate = (sql, afterRead) =>
        '(' +
        terms
          .map(() => {
            if (promptLike) {
              if (!afterRead) return `${sql} LIKE ?`;
              return `instr(xtea_java_trim(${sql}), ?) ${operand === 'GENERIC' ? '= 1' : '> 0'}`;
            }
            return `${afterRead ? `xtea_java_trim(${sql})` : sql} ${op} ?`;
          })
          .join(' OR ') +
        ')';
      params = source.afterRead
        ? terms
        : promptLike
          ? terms.map((term) => (vector ? term : `%${term}%`))
          : terms.map((term) => bind(source.field, term));
    } else if (
      fn.type === 'XF100' &&
      source.afterRead &&
      !temporal &&
      !fieldOption &&
      !list &&
      !tokens.some((option) => option.startsWith('PROMPT_')) &&
      ['CHAR', 'VARCHAR', 'LONG VARCHAR', 'CLOB'].includes(source.field.type) &&
      (operand === 'EQ' || operand === 'NE' || operand === 'SCAN' || operand === 'GENERIC')
    ) {
      predicate = (sql) => `xtea_xf100_evaluated_text(${sql}, ?, '${operand}') = 1`;
      params = [value];
    } else if (operand === 'SCAN' || operand === 'GENERIC') {
      predicate = (sql, afterRead) =>
        !temporal && !afterRead
          ? 'xtea_upper(CAST(' +
            sql +
            ' AS TEXT)) LIKE xtea_upper(xtea_filter_pattern(?, ' +
            (operand === 'GENERIC' ? '1' : '0') +
            '))'
          : 'instr(' +
            (temporal
              ? timeExpression(sql)
              : 'xtea_upper(CAST(' +
                (afterRead ? 'coalesce(trim(' + sql + "), '')" : sql) +
                ' AS TEXT))') +
            ', ' +
            (temporal ? '?' : 'xtea_upper(?)') +
            ') ' +
            (operand === 'GENERIC' ? '= 1' : '> 0');
      params = [temporal ? timeValue : empty && operand === 'SCAN' ? '' : value];
    } else if (!temporal && emptyFilterLiteral(operand, value)) {
      const blank = (sql: string) =>
        '(' + sql + ' IS NULL OR rtrim(CAST(' + sql + " AS TEXT)) = '')";
      predicate = (sql) => (operand === 'NE' ? 'NOT ' : '') + blank(sql);
      params = [];
    } else {
      const operator = { EQ: '=', NE: '!=', GE: '>=', GT: '>', LE: '<=', LT: '<' }[operand];
      predicate = (sql, afterRead) => {
        if (temporal) return timeExpression(sql) + ' ' + operator + ' ?';
        if (
          afterRead &&
          ['CHAR', 'VARCHAR', 'LONG VARCHAR', 'TEXT', 'CLOB'].includes(source.field.type)
        )
          return 'xtea_upper(coalesce(trim(' + sql + "), '')) " + operator + ' xtea_upper(trim(?))';
        return (
          orderedExpression(source.field, sql) +
          ' ' +
          operator +
          ' ' +
          orderedExpression(source.field, '?')
        );
      };
      params = [temporal ? timeValue : bind(source.field, value)];
    }
    group.clauses.push({
      before: predicate(source.before),
      after: predicate(source.after, true),
      params,
      afterRead: source.afterRead,
      alias: source.alias,
      source: source.canonical,
      virtual: source.field.virtual,
    });
  });
  const fixed = compileFixedWhere(
    db,
    table,
    functionFixedWhere(fn),
    'xtea_base',
    undefined,
    document,
  );
  const before: string[] = [
    ...(parent ? [parent.sql] : []),
    ...(fixed.sql ? [fixed.sql] : []),
    ...(unavailableRequired ? ['0=1'] : []),
  ];
  const after: string[] = [];
  // Preserve evaluated definition order: comparisons see the value at their own
  // position, not the value produced by a later REFLECT (XF110:1378–1400).
  const deferredSteps: (Clause[] | { reflection: RecordValues })[] = [];
  const params: SQLInputValue[] = [...(parent?.params ?? []), ...fixed.params];
  const afterParams: SQLInputValue[] = [];
  const addGroup = (clauses: Clause[]) => {
    if (!clauses.length) return;
    const deferred = clauses.some((clause) => clause.afterRead);
    (deferred ? after : before).push(
      '(' + clauses.map((clause) => (deferred ? clause.after : clause.before)).join(' OR ') + ')',
    );
    if (deferred) deferredSteps.push(clauses);
    (deferred ? afterParams : params).push(...clauses.flatMap((clause) => clause.params));
  };
  for (const pathGroups of Object.values(groups))
    pathGroups.forEach((group) => {
      if (group.reflection) deferredSteps.push({ reflection: group.reflection });
      else addGroup(group.clauses);
    });
  if (query.search) {
    const sources = fn.filters.length
      ? fn.filters
          .filter((filter) => filterOperand(filter.options) !== 'REFLECT')
          .map((filter) => filter.source)
      : runtimeTableFields(db, document, table)
          .filter((field) => !field.virtual)
          .map((field) => field.id);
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
          source: source.canonical,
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
      headerDeferred: value.field.virtual || value.alias !== table.id,
    };
  };
  const reverseOrder = query.reverseOrder === true || query.reverseOrder === 'true';
  const ordering = query.sort ? [order(query.sort, query.direction === 'desc')] : [];
  // XF100:1234–1275 and XF300:1787–1831 prepend the clicked column;
  // definition OrderBy still breaks ties.
  const xf100 = fn.type === 'XF100';
  if (!query.sort || nativeHeaderRead || xf100)
    ordering.push(
      ...(fn.attributes.OrderBy ?? '')
        .split(';')
        .filter(Boolean)
        .map((entry) => {
          const match = /^(.*?)(?:\((A|D)\)|\s+(ASC|DESC))?$/.exec(entry.trim())!;
          const descending = match[2] === 'D' || match[3] === 'DESC';
          return order(match[1]!, reverseOrder ? !descending : descending);
        }),
    );
  const keyOrder = primaryKey(table).map((id) => order(id, !query.sort && reverseOrder));
  ordering.push(...keyOrder);
  const where = (parts: string[]) =>
    parts.length ? ' WHERE ' + parts.map((part) => '(' + part + ')').join(' AND ') : '';
  const deferredOrder =
    (xf100 && Boolean(query.sort)) ||
    ordering.some((item) => (nativeHeaderRead || xf100 ? item.headerDeferred : item.afterRead));
  const needsEvaluation =
    after.length > 0 || deferredOrder || ordering.some((item) => item.afterRead);
  return {
    from:
      (['XF100', 'XF110', 'XF200', 'XF300', 'XF390'].includes(fn.type) && table.attributes.DB
        ? referenceTable(db, document, table)
        : quote(physicalTable(db, document.id, table.id))) +
      ' AS ' +
      base,
    where: where(before),
    params,
    // Native physical definition order precedes the read events, even when
    // filters gate rows after a Refer/AR. A working-row sort cannot drive SQL.
    ordering: ((nativeHeaderRead || xf100 ? deferredOrder : needsEvaluation) ? keyOrder : ordering)
      .map((item) => item.before)
      .join(', '),
    deferredOrder,
    filterDefaults,
    reflections,
    selectionAt: (
      aliases?: readonly string[],
      lateVirtuals: readonly string[] = [],
    ): FilterSelectionStep[] => {
      return deferredSteps.flatMap((step): FilterSelectionStep[] => {
        if (!Array.isArray(step)) return [step];
        if (
          aliases &&
          !step.every(
            (clause) =>
              aliases.includes(clause.alias) &&
              (!clause.virtual || !lateVirtuals.includes(clause.source)),
          )
        )
          return [];
        return [
          {
            columns: [...columns.values()],
            where: where(['(' + step.map((clause) => clause.after).join(' OR ') + ')']),
            params: step.flatMap((clause) => clause.params),
            ordering: ordering.map((item) => item.after).join(', '),
          },
        ];
      });
    },
    filterPromptLists: filterLists,
    retainedOrder: {
      columns: [...columns.values()],
      where: '',
      params: [] as SQLInputValue[],
      ordering: ordering.map((item) => item.after).join(', '),
    },
    evaluated: needsEvaluation
      ? ({
          columns: [...columns.values()],
          where: where(after),
          params: afterParams,
          ordering: ordering.map((item) => item.after).join(', '),
        } satisfies EvaluatedQuery)
      : undefined,
  };
}
