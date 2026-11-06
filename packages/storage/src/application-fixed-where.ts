import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  parseSqlPredicate,
  parseSqlTemporal,
  parseSqlDefault,
  newField,
  type SqlDefault,
  type SqlTemporalFamily,
  type SqlExpression,
  type SqlPredicate,
  type SqlSelect,
  type ModelDocument,
  type ModelField,
  type ModelTable,
} from '@xtea/model';
import { quoteIdentifier as quote } from './application-store';
import { bindQueryValue, orderedExpression, registerQueryFunctions } from './application-sql';
import { resolveSessionValue } from './application-session';
import { StorageError } from './errors';
import { assertRuntimeReadFields, referenceTable } from './application-reference-table';
import { fixedNumericBinding, fixedNumericConstant } from './application-migration';
import type { DerbyNumericType } from './application-decimal';
/** Executable single-relation readers must use this same explicit FROM alias. */
export const FIXED_WHERE_ALIAS = 'xtea_base';
const numeric = (field: ModelField) =>
  ['SMALLINT', 'INTEGER', 'BIGINT', 'DECIMAL', 'NUMERIC', 'DOUBLE'].includes(field.type);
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
  options?: { inspectAttribute?: (name: string) => void; logicalTables?: boolean },
  document?: ModelDocument,
) {
  const params: SQLInputValue[] = [];
  let tree: SqlPredicate | null;
  try {
    tree = parseSqlPredicate(text, { table, tables: document?.tables });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  if (!tree) return { sql: '', params };
  registerQueryFunctions(db);
  const numericField = (type: DerbyNumericType): ModelField => ({
    ...newField('SQL式', 'SQL式'),
    type:
      type.family === 'decimal'
        ? 'DECIMAL'
        : type.family === 'double'
          ? 'DOUBLE'
          : type.family === 'bigint'
            ? 'BIGINT'
            : 'INTEGER',
    size: type.precision,
    scale: type.scale,
    nullable: true,
    virtual: false,
  });
  function fieldOf(node: SqlExpression): ModelField | undefined {
    if (node.kind === 'computed')
      return numericField(fixedNumericBinding(node.expression).descriptor);
    if (node.kind === 'literal' && node.valueType === 'boolean')
      return { ...newField('SQL定数', 'SQL定数'), type: 'BOOLEAN', size: 5 };
    if (node.kind === 'literal' && node.valueType === 'number')
      return numericField(fixedNumericConstant(parseSqlDefault(node.value!))!);
    if (node.kind === 'subquery') return fieldOf(node.query.value);
    if (node.kind !== 'field') return undefined;
    const owner =
      node.table === table.id ? table : document?.tables.find((item) => item.id === node.table);
    if (!owner) fail('定義内のテーブルを特定できません: ' + node.table);
    if (document) assertRuntimeReadFields(db, document, owner, [node.field]);
    return owner.fields.find((field) => field.id === node.field)!;
  }
  let selectDepth = 0;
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
    return { field, sql: (qualifier ? qualifier + '.' : '') + quote(field.id) };
  }
  function key(field: ModelField, sql: string) {
    if (field.type === 'TIMESTAMP') return 'xtea_timestamp_key(' + sql + ')';
    if (field.type === 'DOUBLE') return 'xtea_derby_double_key(' + sql + ')';
    if (numeric(field)) return 'xtea_decimal_canonical(' + sql + ', -1)';
    return ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(field.type)
      ? 'xtea_fixed_char_key(' + sql + ')'
      : orderedExpression(field, sql);
  }
  function comparison(field: ModelField, left: string, right: string, operator: string) {
    if (numeric(field) && field.type !== 'DOUBLE')
      return '(xtea_decimal_cmp(' + left + ', ' + right + ') ' + operator + ' 0)';
    return ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(field.type)
      ? "(xtea_sql_compare('string', " + left + ', ' + right + ') ' + operator + ' 0)'
      : '(' + key(field, left) + ' ' + operator + ' ' + key(field, right) + ')';
  }
  function common(left: ModelField, right?: ModelField) {
    if (!right) return left;
    if (numeric(left) && numeric(right))
      return {
        ...left,
        type: left.type === 'DOUBLE' || right.type === 'DOUBLE' ? 'DOUBLE' : 'DECIMAL',
        scale: Math.max(left.scale, right.scale),
      };
    if (
      left.type !== right.type &&
      !(
        ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(left.type) &&
        ['CHAR', 'VARCHAR', 'TEXT', 'LONGVARCHAR', 'LONG VARCHAR', 'CLOB'].includes(right.type)
      )
    )
      fail('項目間の比較には同じ型を指定してください。');
    return left;
  }
  function computed(node: Extract<SqlExpression, { kind: 'computed' }>): string {
    const emit = (value: SqlDefault): string => {
      if (value.kind === 'input') return column(node.inputs[value.slot]!).sql;
      if (value.kind === 'atom') {
        if (value.valueKind === 'number' || value.valueKind === 'null') {
          const number = fixedNumericConstant(value);
          params.push(
            number === null
              ? null
              : number.family === 'double'
                ? Number(number.text)
                : number.family === 'decimal'
                  ? number.text
                  : BigInt(number.text),
          );
        } else if (value.valueKind === 'temporal')
          params.push(
            parseSqlTemporal(
              value.type,
              value.sql.slice(value.sql.indexOf("'") + 1, -1).replaceAll("''", "'"),
            ),
          );
        else
          params.push(
            value.valueKind === 'boolean'
              ? value.sql.toLowerCase()
              : value.sql.slice(value.sql.indexOf("'") + 1, -1).replaceAll("''", "'"),
          );
        return '?';
      }
      const binding = fixedNumericBinding(value);
      if (value.kind === 'builtin' && value.name === 'LENGTH') {
        const sql = emit(value.args[0]!);
        params.push(binding.length ?? null);
        return 'xtea_derby_length(' + sql + ', ?)';
      }
      if (value.kind !== 'numeric') fail('この型付き式のadapterは未対応です。');
      params.push(JSON.stringify({ operator: value.operator, ...binding }));
      const operands = value.args.map(emit);
      return (
        'xtea_derby_' +
        (binding.descriptor.family === 'bigint' ? 'integer' : binding.descriptor.family) +
        '(?, ' +
        operands[0] +
        ', ' +
        (operands[1] ?? 'NULL') +
        ')'
      );
    };
    return emit(node.expression);
  }
  function value(node: SqlExpression, context?: ModelField): { field: ModelField; sql: string } {
    if (node.kind === 'field') return column(node);
    if (node.kind === 'computed') return { field: fieldOf(node)!, sql: computed(node) };
    if (node.kind === 'subquery')
      return { field: fieldOf(node)!, sql: select(node.query, 'scalar') };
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
  function select(query: SqlSelect, mode: 'exists' | 'scalar' | 'in', field?: ModelField): string {
    const target =
      document?.tables.find((table) => table.id === query.table) ??
      (query.table === table.id ? table : undefined);
    if (!target) fail('定義内のテーブルを特定できません: ' + query.table);
    // No raw physical/schema identifiers can enter this resolver.
    const from =
      document && !options?.inspectAttribute && !options?.logicalTables
        ? referenceTable(db, document, target)
        : quote(target.id);
    const queryAlias = sqlAlias(query.binding);
    selectDepth++;
    // Even EXISTS projections are checked for protected fields; never silently drop one.
    let value: string;
    if (query.value.kind === 'field') value = column(query.value).sql;
    else if (query.value.kind === 'subquery') value = select(query.value.query, 'scalar');
    else if (query.value.kind === 'computed') value = computed(query.value);
    else if (query.value.kind === 'literal' && query.value.valueType === 'boolean')
      value = bound(fieldOf(query.value)!, query.value, false);
    else {
      // Only EXISTS accepts untyped projections. Its result ignores this value;
      // still resolve attributes and bind them without guessing a column type.
      params.push(literal(query.value).value);
      value = '?';
    }
    if (mode === 'in') value = key(field!, value);
    const where = query.where ? predicate(query.where) : '';
    selectDepth--;
    const source = ' FROM ' + from + ' AS ' + queryAlias + (where ? ' WHERE ' + where : '');
    // Derby SubqueryNode:651–664 removes DISTINCT in IN/EXISTS: multiplicity
    // cannot affect their truth value. A scalar DISTINCT needs UNIQUE cardinality.
    if (mode === 'scalar' && query.distinct) {
      const valueName = quote('xtea_scalar_value');
      return (
        '(SELECT xtea_fixed_unique_value(xtea_fixed_unique(' +
        valueName +
        ', ' +
        // Derby checks the projected values before outer comparison coercion.
        // In particular, DOUBLE comparison must not collapse exact BIGINT/DECIMAL.
        key(fieldOf(query.value)!, valueName) +
        ')) FROM (SELECT ' +
        value +
        ' AS ' +
        valueName +
        source +
        '))'
      );
    }
    // Aggregate a local derived column, not the projection expression itself:
    // MAX(outer.ID) would otherwise bind as an OUTER aggregate in SQLite.
    if (mode === 'scalar')
      return (
        '(SELECT CASE count(*) WHEN 0 THEN NULL WHEN 1 THEN max(' +
        quote('xtea_scalar_value') +
        ') ELSE xtea_fixed_scalar_error() END FROM (SELECT ' +
        value +
        ' AS ' +
        quote('xtea_scalar_value') +
        source +
        ' LIMIT 2))'
      );
    return '(SELECT ' + value + source + ')';
  }
  function literal(node: SqlExpression): { value: string | null; dynamic: boolean } {
    if (node.kind === 'literal') return { value: node.value, dynamic: false };
    if (node.kind !== 'attribute') fail('定数または属性値を指定してください。');
    // XFUtility.java:777–838 resolves BOTH prefixes through getAttribute.
    if (options?.inspectAttribute) {
      options.inspectAttribute(node.name);
      return { value: null, dynamic: true };
    }
    return { value: resolveSessionValue(db, 'SESSION_ATTRIBUTE:' + node.name), dynamic: true };
  }
  function bound(field: ModelField, node: SqlExpression, ordered = true) {
    let { value } = literal(node);
    if (value !== null && ['DATE', 'TIME', 'TIMESTAMP'].includes(field.type)) {
      try {
        value = parseSqlTemporal(field.type as SqlTemporalFamily, value);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
    if (value !== null && numeric(field) && /^[+-]?\d+(\.\d+)?$/.test(value)) {
      value = value.replace(/^\+/, '').replace(/^(-?)0+(?=\d)/, '$1');
      if (value === '-0') value = '0';
    }
    try {
      params.push(value === null ? null : bindQueryValue(field, value));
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
    return { sql: predicate(tree), params };
  } catch (error) {
    if (error instanceof StorageError) throw error;
    fail(error instanceof Error ? error.message : String(error));
  }
}
