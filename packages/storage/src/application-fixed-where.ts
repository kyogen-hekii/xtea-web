import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { readSqlContext } from './sql-compatibility-context';
import { sqlDependencyCollector } from './sql-native-functions';
import {
  parseSqlPredicate,
  parseSqlExpression,
  sqlPredicateComparable,
  sqlTypeFamily,
  sqlTypeBinary,
  sqlBinaryPlanRefusal,
  SqlParseError,
  type SqlPosition,
  parseSqlTemporal,
  parseSqlDefault,
  sqlTokenSpans,
  newField,
  type SqlTemporalFamily,
  type SqlExpression,
  type SqlDefault,
  type SqlNativeContext,
  type SqlPredicate,
  type SqlSelect,
  type SqlFrom,
  type ModelDocument,
  type ModelField,
  type ModelTable,
} from '@xtea/model';
import { quoteIdentifier as quote } from './application-store';
import { bindQueryValue, orderedExpression, registerQueryFunctions } from './application-sql';
import { resolveSessionValue } from './application-session';
import { StorageError } from './errors';
import { assertRuntimeReadFields, referenceTable } from './application-reference-table';
import {
  lowerSqlNativeExpression,
  fixedNumericConstant,
  fixedNumericBinding,
  guardSqlDefaultDependencies,
} from './application-migration';
import { registerDerbyQueryAggregates } from './sql-query-aggregates';
import type { DerbyNumericType } from './application-decimal';
/** Executable single-relation readers must use this same explicit FROM alias. */
export const FIXED_WHERE_ALIAS = 'xtea_base';
const binary = (field: { type: string }) => sqlTypeBinary(field.type);
const numeric = (field: ModelField) =>
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC', 'REAL', 'DOUBLE'].includes(field.type);
function fail(message: string): never {
  throw new StorageError('固定検索条件: ' + message, 422);
}

/** The editor and runtime consume one finite AST. Neither source SQL nor expanded
 * attribute text is ever sent to SQLite. Publication inspection does not resolve
 * a session, execute SQL, or manufacture an authenticated identity. */
export function compileFixedWhere(
  db: DatabaseSync,
  table: ModelTable,
  text: string,
  alias?: string,
  options?: {
    inspectAttribute?: (name: string) => void;
    logicalTables?: boolean;
    /** Validated compiler input; never authored expression or session guesses. */
    nativeContext?: SqlNativeContext;
    parameters?: readonly SQLInputValue[] | Readonly<Record<string, SQLInputValue>>;
    sort?: { text: string; check: (node: SqlExpression) => void };
  },
  document?: ModelDocument,
) {
  const params: SQLInputValue[] = [];
  const sqlContext = readSqlContext(db).context;
  const dependencies = sqlDependencyCollector(sqlContext, true);
  let tree: SqlPredicate | null = null;
  let sort: SqlExpression | undefined;
  try {
    if (options?.sort) {
      sort = parseSqlExpression(options.sort.text, { table, sqlContext });
      options.sort.check(sort);
    } else
      tree = parseSqlPredicate(text, {
        table,
        tables: document?.tables,
        parameters: options?.parameters !== undefined,
        sqlContext,
      });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  if (!tree && !sort) return { sql: '', params };
  // parseSqlPredicate already applies the shared, positioned D16 refusal
  // before any descriptor folding, session lookup or main/child SQL execution.
  const parameterPositions = new Set<number>();
  const visitedParameters = new WeakSet<object>();
  const collect = (value: unknown): void => {
    if (!value || typeof value !== 'object' || visitedParameters.has(value)) return;
    visitedParameters.add(value);
    const node = value as Record<string, unknown>;
    if (node.kind === 'parameter') parameterPositions.add(Number(node.start));
    for (const child of Object.values(node)) if (child && typeof child === 'object') collect(child);
  };
  collect(tree);
  const parameterOrder = [...parameterPositions].sort((a, b) => a - b);
  function parameter(node: Extract<SqlExpression, { kind: 'parameter' }>): SQLInputValue {
    const supplied = options?.parameters;
    if (!supplied) fail('SQL parameterが未提供です: ' + node.name);
    const key = Array.isArray(supplied) ? parameterOrder.indexOf(node.start) : node.name;
    const value = (supplied as Record<string | number, SQLInputValue>)[key];
    if (value === undefined) fail('SQL parameterが未提供です: ' + node.name);
    return value;
  }
  registerQueryFunctions(db);
  registerDerbyQueryAggregates(db);
  const numericField = (type: DerbyNumericType): ModelField => ({
    ...newField('SQL式', 'SQL式'),
    type:
      type.family === 'decimal'
        ? 'DECIMAL'
        : type.family === 'real'
          ? 'REAL'
          : type.family === 'double'
            ? 'DOUBLE'
            : type.family === 'bigint'
              ? 'BIGINT'
              : type.bits === 16
                ? 'SMALLINT'
                : 'INTEGER',
    size: type.precision,
    scale: type.scale,
    nullable: true,
    virtual: false,
  });
  // Keep declared descriptors (notably CHAR LENGTH) separate from runtime
  // capacity. Java8 case expansion is at most three UTF-16 units per input
  // unit; computed strings may exceed their retained Derby descriptor width.
  const stringCapacities = new WeakMap<ModelField, number>();
  function fieldOf(node: SqlExpression): ModelField | undefined {
    if (node.kind === 'computed') {
      node.inputs.forEach(fieldOf); // Credential checks include unselected CASE arms.
      const bound = lowerSqlNativeExpression(
        expressionDescriptors(node),
        () => 'NULL',
        options?.nativeContext,
        false,
      );
      bound.dependencies.forEach(dependencies.add);
      const result = bound.descriptor
        ? numericField(bound.descriptor)
        : {
            ...newField('SQL式', 'SQL式'),
            type:
              bound.type === 'string'
                ? bound.string?.clob
                  ? 'CLOB'
                  : bound.string?.long
                    ? 'LONGVARCHAR'
                    : bound.string?.varying
                      ? 'VARCHAR'
                      : 'CHAR'
                : bound.type === 'boolean'
                  ? 'BOOLEAN'
                  : bound.binary
                    ? bound.binary.target === 'BLOB'
                      ? 'BLOB'
                      : bound.binary.target === 'LONG VARCHAR FOR BIT DATA'
                        ? 'LONGVARBINARY'
                        : bound.binary.varying
                          ? 'VARBINARY'
                          : 'BINARY'
                    : bound.type,
            size: bound.string?.width ?? bound.binary?.width ?? 30,
            nullable: true,
          };
      if (bound.type === 'string') stringCapacities.set(result, result.size * 3);
      return result;
    }
    if (node.kind === 'literal' && node.valueType === 'boolean')
      return { ...newField('SQL定数', 'SQL定数'), type: 'BOOLEAN', size: 5 };
    if (node.kind === 'literal' && node.valueType === 'number')
      return numericField(fixedNumericConstant(parseSqlDefault(node.value!))!);
    if (node.kind === 'aggregate') return aggregateBinding(node).field;
    if (node.kind === 'subquery') return queryField(node.query);
    if (node.kind !== 'field') return undefined;
    if (node.query)
      return (
        queryField(node.query, undefined, node.queryIndex ?? 0) ?? {
          ...newField(node.field, node.field),
          type: 'VARCHAR',
          size: 1,
        }
      );
    const owner =
      node.table === table.id ? table : document?.tables.find((item) => item.id === node.table);
    if (!owner) fail('定義内のテーブルを特定できません: ' + node.table);
    if (document) assertRuntimeReadFields(db, document, owner, [node.field]);
    const field = owner.fields.find((field) => field.id === node.field)!;
    return { ...field, type: sqlTypeFamily(field.type) };
  }
  function queryField(query: SqlSelect, fallback?: ModelField, index = 0): ModelField | undefined {
    if (query.wrapped) return queryField(query.wrapped, fallback, index);
    if (query.set) {
      const left = queryField(query.set.left, undefined, index),
        right = queryField(query.set.right, undefined, index);
      return left ? common(left, right) : (right ?? fallback);
    }
    if (query.outputs) return fieldOf(query.outputs[index]!.value) ?? fallback;
    return (
      (query.values ?? [query.value])
        .map(fieldOf)
        .filter((field): field is ModelField => !!field)
        .reduce<ModelField | undefined>(
          (left, right) => (left ? common(left, right) : right),
          undefined,
        ) ?? fallback
    );
  }
  let selectDepth = 0;
  let derivedBinding = 0;
  let rootQualifier: string | undefined;
  const aliases = new Map<number, string>();
  function root() {
    if (rootQualifier) return rootQualifier;
    rootQualifier = alias
      ? quote(alias)
      : document && !options?.inspectAttribute && !options?.logicalTables
        ? referenceTable(db, document, table)
        : quote(table.id);
    if (rootQualifier.startsWith('(')) fail('副問合せの外側SELECTに明示的な別名が必要です。');
    return rootQualifier;
  }
  function sqlAlias(binding: number) {
    let name = aliases.get(binding);
    if (!name) {
      name = quote('xtea_sq_' + binding);
      let suffix = 0;
      // sqlite3_stricmp folds ASCII only, including quoted identifiers. Unicode
      // lowercasing would not describe SQLite's identifier equivalence.
      const fold = (identifier: string) => identifier.replace(/[A-Z]/g, (c) => c.toLowerCase());
      const reserved = new Set([root(), ...aliases.values()].map(fold));
      while (reserved.has(fold(name))) name = quote('xtea_sq_' + binding + '_' + ++suffix);
      aliases.set(binding, name);
    }
    return name;
  }
  function column(node: SqlExpression) {
    if (node.kind !== 'field') fail('一次テーブルの物理項目を指定してください。');
    const field = fieldOf(node)!;
    const qualifier = node.binding ? sqlAlias(node.binding) : alias || selectDepth ? root() : '';
    return {
      field,
      sql: (qualifier ? qualifier + '.' : '') + quote(node.query ? node.field : field.id),
    };
  }
  function checkBinaryPlan(field: ModelField, position: SqlPosition, operation: string) {
    const refusal = sqlBinaryPlanRefusal(field.type, operation);
    if (refusal) throw new SqlParseError(refusal, position, 'unsupported');
  }
  function key(field: ModelField, sql: string) {
    if (!binary(field) && !sqlPredicateComparable(field.type))
      fail('DataTypeDescriptor:1336–1344: long binary/LOBは比較できません。');
    // Equality-only canonical key for GROUP/SET/IN/uniqueness. SQLBinary
    // ordering compares the original common prefix before ignoring a suffix;
    // removing pads first is NOT an order-preserving transformation.
    if (binary(field)) return 'xtea_sql_binary_key(' + sql + ')';
    if (field.type === 'TIMESTAMP') return 'xtea_timestamp_key(' + sql + ')';
    if (field.type === 'DOUBLE') return 'xtea_derby_double_key(' + sql + ')';
    if (field.type === 'REAL') return 'xtea_sql_real_key(' + sql + ')';
    if (numeric(field)) return 'xtea_decimal_canonical(' + sql + ', -1)';
    return ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(field.type)
      ? 'xtea_fixed_char_key(' + sql + ')'
      : orderedExpression(field, sql);
  }
  function comparison(field: ModelField, left: string, right: string, operator: string) {
    const refusal = sqlBinaryPlanRefusal(field.type, operator);
    if (refusal) throw new SqlParseError(refusal, { start: 0, end: 1 }, 'unsupported');
    if (!binary(field) && !sqlPredicateComparable(field.type))
      fail('DataTypeDescriptor:1336–1344: long/LOBは比較できません。');
    if (binary(field))
      return '(xtea_sql_binary_compare(' + left + ', ' + right + ') ' + operator + ' 0)';
    if (numeric(field) && !['REAL', 'DOUBLE'].includes(field.type))
      return '(xtea_decimal_cmp(' + left + ', ' + right + ') ' + operator + ' 0)';
    return ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(field.type)
      ? "(xtea_sql_compare('string', " + left + ', ' + right + ') ' + operator + ' 0)'
      : '(' + key(field, left) + ' ' + operator + ' ' + key(field, right) + ')';
  }
  function common(left: ModelField, right?: ModelField) {
    if (left.type !== sqlTypeFamily(left.type)) left = { ...left, type: sqlTypeFamily(left.type) };
    if (!right) return left;
    if (right.type !== sqlTypeFamily(right.type))
      right = { ...right, type: sqlTypeFamily(right.type) };
    // Retained byte operations never promote/pad a carrier to a common width.
    if (binary(left) && binary(right)) return left;
    if (numeric(left) && numeric(right))
      return numericField(
        fixedNumericBinding({
          kind: 'scalar',
          name: 'COALESCE',
          args: [left, right].map((field, index) => ({
            kind: 'input',
            slot: index,
            target: field.type,
            size: field.size,
            scale: field.scale,
            sql: '',
          })),
          sql: '',
        }).descriptor,
      );
    if (
      left.type !== right.type &&
      !(
        ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(left.type) &&
        ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(right.type)
      )
    )
      fail('項目間の比較には同じ型を指定してください。');
    if (['CHAR', 'VARCHAR', 'TEXT', 'CLOB', 'LONGVARCHAR', 'LONG VARCHAR'].includes(left.type)) {
      const result = {
        ...left,
        type:
          left.type === 'CLOB' || right.type === 'CLOB'
            ? 'CLOB'
            : left.type === 'LONGVARCHAR' || right.type === 'LONGVARCHAR'
              ? 'LONGVARCHAR'
              : left.type === 'CHAR' && right.type === 'CHAR'
                ? 'CHAR'
                : 'VARCHAR',
        size: Math.max(left.size, right.size),
      };
      stringCapacities.set(
        result,
        Math.max(
          stringCapacities.get(left) ?? left.size,
          stringCapacities.get(right) ?? right.size,
        ),
      );
      return result;
    }
    return left;
  }
  function expressionDescriptors(node: Extract<SqlExpression, { kind: 'computed' }>): SqlDefault {
    const visit = (expression: SqlDefault): SqlDefault => {
      if (expression.kind === 'input') {
        const field = fieldOf(node.inputs[expression.slot]!)!;
        return { ...expression, target: field.type, size: field.size, scale: field.scale };
      }
      return 'args' in expression
        ? { ...expression, args: expression.args.map(visit) }
        : expression;
    };
    return visit(node.expression);
  }
  function aggregateBinding(node: Extract<SqlExpression, { kind: 'aggregate' }>) {
    const source = node.operand ? fieldOf(node.operand) : undefined;
    if (
      source &&
      !binary(source) &&
      (node.name !== 'COUNT' || node.distinct) &&
      !sqlPredicateComparable(source.type)
    )
      fail('TypeId:1169–1187: この型の集約比較は原本で許可されません。');
    if (source && (node.distinct || node.name === 'MIN' || node.name === 'MAX'))
      checkBinaryPlan(source, node.operand ?? node, node.name + (node.distinct ? ' DISTINCT' : ''));
    if (node.name === 'COUNT')
      return {
        field: numericField({ family: 'integer', precision: 10, scale: 0, bits: 32 }),
        source,
        descriptor: {
          kind:
            source && numeric(source)
              ? source.type === 'DOUBLE'
                ? 'double'
                : source.type === 'REAL'
                  ? 'real'
                  : 'decimal'
              : source && sqlTypeBinary(source.type)
                ? sqlTypeFamily(source.type)
                : source?.type === 'TIMESTAMP'
                  ? 'TIMESTAMP'
                  : 'string',
          distinct: node.distinct,
        },
      };
    if (!source) fail('集約の引数には型が必要です。');
    const number = numeric(source)
      ? fixedNumericBinding({
          kind: 'input',
          slot: 0,
          target: source.type,
          size: source.size,
          scale: source.scale,
          sql: '',
        }).descriptor
      : undefined;
    const statistical = node.name.startsWith('VAR_') || node.name.startsWith('STDDEV_');
    if ((statistical || ['SUM', 'AVG'].includes(node.name)) && !number)
      fail('数値集約には型付き数値式を指定してください。');
    let result = statistical ? { family: 'double' as const, precision: 15, scale: 0 } : number;
    if (number?.family === 'decimal' && ['SUM', 'AVG'].includes(node.name)) {
      const scale = node.name === 'AVG' ? Math.max(number.scale, 4) : number.scale;
      result = {
        ...number,
        scale,
        precision: Math.min(
          31,
          node.name === 'SUM'
            ? 2 * (number.precision - number.scale) + scale
            : number.precision - number.scale + scale + 1,
        ),
      };
    }
    return {
      field:
        result && (statistical || ['SUM', 'AVG'].includes(node.name))
          ? numericField(result)
          : source,
      source,
      descriptor: {
        kind:
          number?.family ??
          (['CHAR', 'VARCHAR', 'LONGVARCHAR', 'LONG VARCHAR', 'TEXT', 'CLOB'].includes(source.type)
            ? 'string'
            : source.type),
        source: number,
        result,
        distinct: node.distinct,
      },
    };
  }
  function aggregate(node: Extract<SqlExpression, { kind: 'aggregate' }>): string {
    const bound = aggregateBinding(node);
    params.push(JSON.stringify(bound.descriptor));
    const operand = node.operand ? value(node.operand, bound.source).sql : '1';
    return 'xtea_query_result(xtea_query_' + node.name.toLowerCase() + '(?,' + operand + '))';
  }
  function computed(node: Extract<SqlExpression, { kind: 'computed' }>): string {
    const lowered = lowerSqlNativeExpression(
      expressionDescriptors(node),
      (slot, target) => "xtea_sql_input('" + target + "',xtea_input_" + slot + '())',
      options?.nativeContext,
      false,
    );
    lowered.dependencies.forEach(dependencies.add);
    // Parameterize only compiler-produced literals, never rewrite authored SQL.
    // This preserves repeated placeholder order in CASE/BETWEEN and leaves SQL
    // identifiers (including quoted field names) structurally intact.
    const tokens = sqlTokenSpans(lowered.sql);
    let sql = '',
      end = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i]!;
      sql += lowered.sql.slice(end, token.start);
      const input = /^xtea_input_(\d+)$/.exec(token.text);
      if (input && tokens[i + 1]?.text === '(' && tokens[i + 2]?.text === ')') {
        sql += value(node.inputs[Number(input[1])]!).sql;
        end = tokens[i + 2]!.end;
        i += 2;
        continue;
      }
      const prefix = token.text.toUpperCase();
      const next = tokens[i + 1];
      if (next?.text.startsWith("'") && ['X', 'N', 'DATE', 'TIME', 'TIMESTAMP'].includes(prefix)) {
        const text = next.text.slice(1, -1).replaceAll("''", "'");
        params.push(text);
        sql += prefix === 'X' ? 'xtea_sql_blob(?)' : '?';
        end = next.end;
        i++;
        continue;
      }
      if (token.text.startsWith("'")) {
        params.push(token.text.slice(1, -1).replaceAll("''", "'"));
        sql += '?';
      } else if (/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(token.text)) {
        params.push(Number(token.text));
        sql += '?';
      } else sql += token.text;
      end = token.end;
    }
    sql += lowered.sql.slice(end);
    // Native text intermediates are UTF-16 blobs; predicates expose the same
    // logical typed carrier as stored fields before comparison/key generation.
    params.push(lowered.type);
    return 'xtea_sql_value(' + sql + ',?)';
  }
  function value(node: SqlExpression, context?: ModelField): { field: ModelField; sql: string } {
    if (node.kind === 'field') return column(node);
    if (node.kind === 'computed') return { field: fieldOf(node)!, sql: computed(node) };
    if (node.kind === 'aggregate') return { field: fieldOf(node)!, sql: aggregate(node) };
    if (node.kind === 'subquery') {
      const field = fieldOf(node) ??
        context ?? { ...newField('NULL', 'NULL'), type: 'VARCHAR', size: 1 };
      return { field, sql: select(node.query, 'scalar', field) };
    }
    if (node.kind === 'literal' && node.valueType === 'number') {
      const number = fixedNumericConstant(parseSqlDefault(node.value!))!;
      params.push(
        number.family === 'decimal'
          ? number.text
          : number.family === 'double'
            ? Number(number.text)
            : BigInt(number.text),
      );
      return { field: numericField(number), sql: '?' };
    }
    if (!context) fail('値の型を確定できません。');
    return { field: context, sql: bound(context, node, false) };
  }
  const fingerprint = (node: unknown): string =>
    JSON.stringify(node, (name, value) =>
      ['start', 'end', 'sql'].includes(name)
        ? undefined
        : value && typeof value === 'object' && value.kind === 'field' && value.query
          ? { ...value, query: undefined }
          : value,
    );
  const hasAggregate = (node: SqlExpression): boolean =>
    node.kind === 'aggregate' || (node.kind === 'computed' && node.inputs.some(hasAggregate));
  function predicateExpressions(node: SqlPredicate): SqlExpression[] {
    if ('operands' in node) return node.operands.flatMap(predicateExpressions);
    if (node.kind === 'not') return predicateExpressions(node.operand);
    if (node.kind === 'exists')
      return [{ kind: 'subquery', query: node.query, start: node.start, end: node.end }];
    if (node.kind === 'quantified')
      return [node.left, { kind: 'subquery', query: node.query, start: node.start, end: node.end }];
    return [node.left, ...('right' in node ? [node.right] : 'values' in node ? node.values : [])];
  }
  function validateGrouping(query: SqlSelect) {
    const nestedOn = (source: SqlFrom): (SqlPredicate | null)[] =>
      source.groupedFrom
        ? [
            ...nestedOn(source.groupedFrom.first),
            ...source.groupedFrom.joins.flatMap((join) => [join.on, ...nestedOn(join)]),
          ]
        : [];
    for (const condition of [
      query.where,
      ...nestedOn(query),
      ...(query.joins ?? []).flatMap((join) => [join.on, ...nestedOn(join)]),
    ])
      if (condition && predicateExpressions(condition).some(hasAggregate))
        fail('WHERE/ONには集約関数を指定できません。');
    if (query.group?.some(hasAggregate)) fail('GROUP BYには集約関数を指定できません。');
    const expressions = [
      ...(query.outputs ?? [{ value: query.value }]).map((output) => output.value),
      ...(query.having ? predicateExpressions(query.having) : []),
      ...(query.order ?? []).filter((item) => !item.ordinal).map((item) => item.value),
    ];
    if (!query.group?.length && !expressions.some(hasAggregate) && !query.having) return;
    const groups = new Set((query.group ?? []).map(fingerprint));
    const fromBindings = (source: SqlFrom): number[] =>
      source.groupedFrom
        ? [
            ...fromBindings(source.groupedFrom.first),
            ...source.groupedFrom.joins.flatMap(fromBindings),
          ]
        : [source.binding];
    const bindings = new Set([
      ...fromBindings(query),
      ...(query.joins ?? []).flatMap(fromBindings),
    ]);
    const visitQuery = (nested: SqlSelect): void => {
      if (nested.set) {
        visitQuery(nested.set.left);
        visitQuery(nested.set.right);
        return;
      }
      (nested.values ?? [nested.value]).forEach(visit);
      for (const condition of [
        nested.where,
        nested.having,
        ...(nested.joins ?? []).map((join) => join.on),
      ])
        if (condition) predicateExpressions(condition).forEach(visit);
      nested.group?.forEach(visit);
      nested.order?.forEach((item) => visit(item.value));
    };
    const visit = (node: SqlExpression): void => {
      if (groups.has(fingerprint(node)) || node.kind === 'aggregate') return;
      if (node.kind === 'field' && bindings.has(node.binding ?? 0))
        fail('集約しない項目はGROUP BYに指定してください: ' + node.field);
      if (node.kind === 'subquery') visitQuery(node.query);
      if (node.kind === 'computed') node.inputs.forEach(visit);
    };
    expressions.forEach(visit);
  }
  function ordering(field: ModelField, sql: string | (() => string)): string {
    if (!sqlPredicateComparable(field.type))
      fail('TypeId:1169–1187: long/LOBのORDER BYは原本で許可されません。');
    const kind = numeric(field)
      ? field.type === 'DOUBLE'
        ? 'double'
        : field.type === 'REAL'
          ? 'real'
          : 'decimal'
      : ['CHAR', 'VARCHAR', 'TEXT', 'CLOB', 'LONGVARCHAR', 'LONG VARCHAR'].includes(field.type)
        ? 'string'
        : field.type;
    params.push(kind, stringCapacities.get(field) ?? field.size);
    return 'xtea_query_order(?,?,' + (typeof sql === 'function' ? sql() : sql) + ')';
  }
  function select(
    query: SqlSelect,
    mode: 'exists' | 'scalar' | 'in' | 'relation',
    field?: ModelField,
  ): string {
    if (!query.set && !query.wrapped) validateGrouping(query);
    const valueName = quote('xtea_scalar_value');
    const names = Array.from({ length: query.outputs?.length ?? 1 }, (_, index) =>
      index ? quote('xtea_scalar_value_' + (index + 1)) : valueName,
    );
    const descriptor = queryField(query, field) ?? {
      ...newField('NULL', 'NULL'),
      type: 'VARCHAR',
      size: 1,
    };
    const relation = (source: SqlFrom): string => {
      const { table: id, binding } = source;
      if (source.derived) {
        const columns = source.derivedColumns ?? [source.derivedColumn!];
        return (
          '(SELECT ' +
          columns
            .map(
              (name, index) =>
                (index ? quote('xtea_scalar_value_' + (index + 1)) : valueName) +
                ' AS ' +
                quote(name),
            )
            .join(',') +
          ' FROM ' +
          select(source.derived, 'relation') +
          ') AS ' +
          sqlAlias(binding)
        );
      }
      if (source.groupedFrom)
        return (
          '(' +
          relation(source.groupedFrom.first) +
          source.groupedFrom.joins
            .map(
              (join) =>
                ' ' +
                join.type +
                ' JOIN ' +
                relation(join) +
                (join.on ? ' ON ' + predicate(join.on) : ''),
            )
            .join('') +
          ')'
        );
      const target =
        document?.tables.find((item) => item.id === id) ?? (id === table.id ? table : undefined);
      if (!target) fail('定義内のテーブルを特定できません: ' + id);
      return (
        (document && !options?.inspectAttribute && !options?.logicalTables
          ? referenceTable(db, document, target)
          : quote(target.id)) +
        ' AS ' +
        sqlAlias(binding)
      );
    };
    const coerce = (
      source: ModelField | undefined,
      target: ModelField | undefined,
      emit: () => string,
    ): string => {
      if (
        source &&
        target &&
        source.type === target.type &&
        source.size === target.size &&
        source.scale === target.scale
      )
        return emit();
      if (source && target && numeric(source) && numeric(target)) {
        const type = fixedNumericBinding({
          kind: 'input',
          slot: 0,
          target: target.type,
          size: target.size,
          scale: target.scale,
          sql: '',
        }).descriptor;
        const from = fixedNumericBinding({
          kind: 'input',
          slot: 0,
          target: source.type,
          size: source.size,
          scale: source.scale,
          sql: '',
        }).descriptor;
        params.push(JSON.stringify({ ...type, sourceFamily: from.family }), 0);
        return 'xtea_sql_number_cast(?,?,' + emit() + ')';
      }
      if (
        source &&
        target &&
        ['CHAR', 'VARCHAR'].includes(source.type) &&
        ['CHAR', 'VARCHAR'].includes(target.type)
      ) {
        params.push(target.type, target.size, 0);
        const sql = 'xtea_sql_character(?,?,?,' + emit() + ')';
        params.push('string');
        return 'xtea_sql_value(' + sql + ',?)';
      }
      return emit();
    };
    const projection = (node: SqlExpression, target = descriptor): string => {
      const type = fieldOf(node);
      return coerce(type, target, () => {
        if (type) return value(node, type).sql;
        params.push(literal(node).value);
        return '?';
      });
    };
    const orders = query.order ?? [];
    const orderFields = orders.map((item) =>
      item.ordinal
        ? (queryField(query, undefined, item.column ?? 0) ?? descriptor)
        : (fieldOf(item.value) ?? descriptor),
    );
    orderFields.forEach((field, index) => checkBinaryPlan(field, orders[index]!.value, 'ORDER BY'));
    if (query.distinct)
      (query.outputs ?? [{ value: query.value }]).forEach((output, index) =>
        checkBinaryPlan(
          queryField(query, undefined, index) ?? descriptor,
          output.value,
          'SELECT DISTINCT',
        ),
      );
    query.group?.forEach((value) =>
      checkBinaryPlan(fieldOf(value) ?? descriptor, value, 'GROUP BY'),
    );
    if (query.set && (query.set.operator !== 'UNION' || !query.set.all))
      for (const arm of [query.set.left, query.set.right])
        (arm.outputs ?? [{ value: arm.value }]).forEach((output, index) =>
          checkBinaryPlan(
            queryField(arm, undefined, index) ?? descriptor,
            output.value,
            query.set!.operator,
          ),
        );
    selectDepth++;
    let sql: string;
    if (query.wrapped)
      sql = 'SELECT ' + names.join(',') + ' FROM ' + select(query.wrapped, 'relation', descriptor);
    else if (query.set) {
      const set = query.set;
      const arm = (child: SqlSelect) => {
        const column = coerce(queryField(child), descriptor, () => valueName);
        return (
          '(SELECT ' +
          column +
          ' AS ' +
          valueName +
          ' FROM ' +
          select(child, 'relation', descriptor) +
          ')'
        );
      };
      const left = arm(set.left),
        right = arm(set.right);
      if (set.operator === 'UNION') {
        sql =
          'SELECT ' +
          valueName +
          ' FROM ' +
          left +
          ' UNION ALL SELECT ' +
          valueName +
          ' FROM ' +
          right;
        if (!set.all)
          sql =
            'SELECT ' + valueName + ' FROM (' + sql + ') GROUP BY ' + key(descriptor!, valueName);
      } else {
        const a = sqlAlias(-++derivedBinding),
          b = sqlAlias(-++derivedBinding),
          ordinal = quote('xtea_set_ordinal');
        const ranked = (source: string) =>
          '(SELECT ' +
          valueName +
          ',row_number() OVER (PARTITION BY ' +
          key(descriptor!, valueName) +
          ') AS ' +
          ordinal +
          ' FROM ' +
          source +
          ')';
        const lhs = ranked(left),
          rhs = ranked(right);
        sql =
          'SELECT ' +
          a +
          '.' +
          valueName +
          ' AS ' +
          valueName +
          ' FROM ' +
          lhs +
          ' AS ' +
          a +
          (set.operator === 'EXCEPT' ? ' LEFT' : ' INNER') +
          ' JOIN ' +
          rhs +
          ' AS ' +
          b +
          ' ON ' +
          key(descriptor!, a + '.' + valueName) +
          ' IS ' +
          key(descriptor!, b + '.' + valueName) +
          (set.all ? ' AND ' + a + '.' + ordinal + '=' + b + '.' + ordinal : '');
        if (set.operator === 'EXCEPT') sql += ' WHERE ' + b + '.' + ordinal + ' IS NULL';
        if (!set.all)
          sql =
            'SELECT ' + valueName + ' FROM (' + sql + ') GROUP BY ' + key(descriptor!, valueName);
      }
      sql = 'SELECT ' + valueName + ' FROM (' + sql + ')';
    } else if (query.values) {
      sql = query.values
        .map((node) => 'SELECT ' + projection(node) + ' AS ' + valueName)
        .join(' UNION ALL ');
      sql = 'SELECT ' + valueName + ' FROM (' + sql + ')';
    } else {
      sql =
        'SELECT ' +
        (query.outputs ?? [{ value: query.value }])
          .map(
            (output, index) =>
              projection(output.value, queryField(query, undefined, index) ?? descriptor) +
              ' AS ' +
              names[index],
          )
          .join(',') +
        ' FROM ' +
        relation(query);
      for (const join of query.joins ?? [])
        sql +=
          ' ' +
          join.type +
          ' JOIN ' +
          relation(join) +
          (join.on ? ' ON ' + predicate(join.on) : '');
      if (query.where) sql += ' WHERE ' + predicate(query.where);
      if (query.group?.length)
        sql +=
          ' GROUP BY ' +
          query.group
            .map((node) => {
              const item = value(node);
              return key(item.field, item.sql);
            })
            .join(',');
      if (query.having) sql += ' HAVING ' + predicate(query.having);
    }
    if (query.distinct && descriptor)
      sql =
        'SELECT ' +
        names.join(',') +
        ' FROM (' +
        sql +
        ') GROUP BY ' +
        names
          .map((name, index) => key(queryField(query, undefined, index) ?? descriptor, name))
          .join(',');
    if (query.order?.length) {
      sql +=
        ' ORDER BY ' +
        query.order
          .map((item) => {
            if (item.ordinal)
              return (
                ordering(
                  queryField(query, undefined, item.column ?? 0) ?? descriptor!,
                  names[item.column ?? 0]!,
                ) +
                (item.descending ? ' DESC' : ' ASC') +
                ' NULLS ' +
                item.nulls
              );
            if (query.distinct) {
              const index = (query.outputs ?? [{ value: query.value }]).findIndex(
                (output) => fingerprint(output.value) === fingerprint(item.value),
              );
              if (index < 0) fail('DISTINCTのORDER BY式は投影した値を指定してください。');
              return (
                ordering(queryField(query, undefined, index) ?? descriptor!, names[index]!) +
                (item.descending ? ' DESC' : ' ASC') +
                ' NULLS ' +
                item.nulls
              );
            }
            const orderField = fieldOf(item.value)!;
            // Reserve ordering metadata before emitting the value's parameters.
            return (
              ordering(orderField, () => value(item.value, orderField).sql) +
              (item.descending ? ' DESC' : ' ASC') +
              ' NULLS ' +
              item.nulls
            );
          })
          .join(',');
    }
    if (query.fetch !== undefined || query.offset !== undefined) {
      const bound = (node: SqlExpression | undefined, absent: SQLInputValue): string => {
        let raw: SQLInputValue = absent;
        if (node?.kind === 'parameter') raw = parameter(node);
        else if (node?.kind === 'literal') raw = node.value === null ? null : BigInt(node.value!);
        else if (node) raw = literal(node).value;
        params.push(raw);
        return '?';
      };
      const part = (which: number) =>
        'xtea_query_bound(' +
        bound(query.offset, 0n) +
        ',' +
        bound(query.fetch, null) +
        ',' +
        (query.jdbcLimit ? 1 : 0) +
        ',' +
        which +
        ',' +
        (query.fetch ? 1 : 0) +
        ')';
      sql += ' LIMIT ' + part(1) + ' OFFSET ' + part(0);
    }
    selectDepth--;
    if (mode === 'scalar' && query.distinct)
      return (
        '(SELECT xtea_fixed_unique_value(xtea_fixed_unique(' +
        valueName +
        ',' +
        key(descriptor!, valueName) +
        ')) FROM (' +
        sql +
        '))'
      );
    if (mode === 'scalar')
      return (
        '(SELECT CASE count(*) WHEN 0 THEN NULL WHEN 1 THEN max(' +
        valueName +
        ') ELSE xtea_fixed_scalar_error() END FROM (' +
        sql +
        '))'
      );
    if (mode === 'in')
      return '(SELECT ' + key(field!, valueName) + ' AS ' + valueName + ' FROM (' + sql + '))';
    return '(' + sql + ')';
  }
  function literal(node: SqlExpression): { value: string | null; dynamic: boolean } {
    if (node.kind === 'literal') return { value: node.value, dynamic: false };
    if (node.kind === 'parameter') {
      const raw = parameter(node);
      if (raw instanceof Uint8Array) fail('BINARY parameterには共有型付きbyte adapterが必要です。');
      return { value: raw === null ? null : String(raw), dynamic: true };
    }
    if (node.kind !== 'attribute') fail('定数または属性値を指定してください。');
    // XFUtility.java:777–838 resolves BOTH prefixes through getAttribute.
    if (options?.inspectAttribute) {
      options.inspectAttribute(node.name);
      return { value: null, dynamic: true };
    }
    return { value: resolveSessionValue(db, 'SESSION_ATTRIBUTE:' + node.name), dynamic: true };
  }
  function bound(field: ModelField, node: SqlExpression, ordered = true) {
    if (node.kind === 'parameter' && binary(field)) {
      const input = parameter(node);
      if (input instanceof Uint8Array) {
        params.push(input);
        return ordered ? key(field, '?') : '?';
      }
    }
    let { value } = literal(node);
    if (value !== null && ['DATE', 'TIME', 'TIMESTAMP'].includes(field.type)) {
      try {
        const type = field.type as SqlTemporalFamily;
        // Preserve the source/kind before normalizing it into an ISO bind.
        // This is the same profile-invariance probe used by DEFAULT lowering.
        dependencies.temporal(type, 'parse', value);
        value = parseSqlTemporal(type, value, undefined, sqlContext?.formatProfile);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
    if (value !== null && numeric(field) && /^[+-]?\d+(\.\d+)?$/.test(value)) {
      value = value.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1');
      if (value === '-0') value = '0';
    }
    try {
      // A comparison is not assignment to the left column: a longer character
      // literal/parameter remains legal (and may match an expanded expression).
      const binding =
        value !== null &&
        ['CHAR', 'VARCHAR', 'TEXT', 'CLOB', 'LONGVARCHAR', 'LONG VARCHAR'].includes(field.type)
          ? { ...field, size: Math.max(field.size, value.length) }
          : field;
      params.push(value === null ? null : bindQueryValue(binding, value));
    } catch (error) {
      fail(field.id + ': ' + (error instanceof Error ? error.message : String(error)));
    }
    return ordered ? key(field, '?') : '?';
  }
  function predicate(node: SqlPredicate): string {
    if ('operands' in node)
      return '(' + node.operands.map(predicate).join(node.kind === 'and' ? ' AND ' : ' OR ') + ')';
    if (node.kind === 'not') return '(NOT ' + predicate(node.operand) + ')';
    if (node.kind === 'exists') return '(EXISTS ' + select(node.query, 'exists') + ')';
    const left = value(node.left);
    if (node.kind === 'quantified') {
      const descriptor = common(left.field, queryField(node.query));
      const truth = quote('xtea_quantified_truth'),
        row = sqlAlias(-++derivedBinding);
      const test = comparison(
        descriptor,
        left.sql,
        row + '.' + quote('xtea_scalar_value'),
        node.operator,
      );
      const source = select(node.query, 'relation', descriptor);
      const all = node.quantifier === 'ALL',
        decisive = all ? 0 : 1;
      return (
        '(SELECT CASE WHEN count(*)=0 THEN ' +
        (all ? 1 : 0) +
        ' WHEN ' +
        (all ? 'min' : 'max') +
        '(' +
        truth +
        ')=' +
        decisive +
        ' THEN ' +
        decisive +
        ' WHEN count(' +
        truth +
        ')<>count(*) THEN NULL ELSE ' +
        (all ? 1 : 0) +
        ' END FROM (SELECT ' +
        test +
        ' AS ' +
        truth +
        ' FROM ' +
        source +
        ' AS ' +
        row +
        '))'
      );
    }
    if (node.kind === 'null') return '(' + left.sql + (node.not ? ' IS NOT NULL)' : ' IS NULL)');
    if (node.kind === 'comparison') {
      const right = value(node.right, left.field);
      return comparison(common(left.field, right.field), left.sql, right.sql, node.operator);
    }
    let result: string;
    if (node.kind === 'in') {
      const query = node.values[0];
      if (query?.kind === 'subquery') {
        const descriptor = common(left.field, fieldOf(query));
        result = key(descriptor, left.sql) + ' IN ' + select(query.query, 'in', descriptor);
      } else {
        const descriptor = node.values.reduce(
          (type, item) => common(type, fieldOf(item)),
          left.field,
        );
        result =
          key(descriptor, left.sql) +
          ' IN (' +
          node.values
            .map((item) => {
              const rhs = value(item, descriptor);
              return key(descriptor, rhs.sql);
            })
            .join(', ') +
          ')';
      }
    } else if (node.kind === 'between') {
      const low = value(node.values[0]!, left.field);
      // Each SQL occurrence owns its binds, in placeholder order. Reusing only
      // left.sql loses arithmetic descriptors/literals and LENGTH's width bind.
      const upperLeft = value(node.left);
      const high = value(node.values[1]!, upperLeft.field);
      result =
        comparison(common(left.field, low.field), left.sql, low.sql, '>=') +
        ' AND ' +
        comparison(common(upperLeft.field, high.field), upperLeft.sql, high.sql, '<=');
    } else {
      const pattern = literal(node.values[0]!),
        escape = node.values[1] ? literal(node.values[1]) : undefined;
      // Preserve the original pattern, NULLs and the presence of ESCAPE. The
      // shared Derby helper owns UTF-16 matching and reached-only escape errors.
      params.push(pattern.value, escape ? 1 : 0, escape?.value ?? null);
      result = 'xtea_sql_like(' + left.sql + ', ?, ?, ?)';
    }
    return '(' + (node.not ? 'NOT (' + result + ')' : result) + ')';
  }
  try {
    const sortField = sort ? fieldOf(sort) : undefined;
    const sql = sort
      ? ordering(
          sortField ?? fail(`ORDER BYの式の型を特定できません: ${sort.kind}`),
          () => value(sort, sortField).sql,
        )
      : predicate(tree!);
    return { sql: guardSqlDefaultDependencies(sql, dependencies.values()), params };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    fail(error instanceof Error ? error.message : String(error));
  }
}
