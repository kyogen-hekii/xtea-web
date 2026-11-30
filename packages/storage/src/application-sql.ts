import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  driverPromptTrim,
  sqlBinaryPlanRefusal,
  sqlPredicateComparable,
  sqlTypeBinary,
  temporalFilterKey,
  type ModelField,
} from '@xtea/model';
import { applicationSqlValue } from './application-physical-values';
import { virtualFloatingField, virtualFloatingValue } from './application-virtual-floating';
import {
  registerExactDecimalFunctions,
  registerExactRangeFunctions,
  registerDerbyNumericFunctions,
} from './application-decimal';
import { registerDerbyPredicateFunctions } from './application-derby-compare';
import { bindSqlNativeFunctions, inheritSqlNativeFunctions } from './sql-native-functions';
import { registerDerbyQueryAggregates } from './sql-query-aggregates';
import { StorageError, terminalHostError } from './errors';

export const decimalField = (field: ModelField) => ['DECIMAL', 'NUMERIC'].includes(field.type);
export const characterDeduplicationType = (type: string) =>
  ['CHAR', 'VARCHAR', 'TEXT'].includes(type.trim().toUpperCase());
export const operatorComparisonRefusal = (type: string, operation: string) =>
  sqlBinaryPlanRefusal(type, operation) ??
  (!sqlTypeBinary(type) && !sqlPredicateComparable(type)
    ? operation + ': この型は原本で重複比較できません。'
    : undefined);
export const derbyNullOrder = (descending: boolean): 'FIRST' | 'LAST' =>
  descending ? 'FIRST' : 'LAST';
/** The fixed-WHERE runtime registers the same Derby key on main and both
 * bounded readers. -1 selects its variable-width SQLChar representation. */
export function derbyCharacterOrder<T>(
  value: T,
  render: (name: string, kind: string, width: number, value: T) => T,
): T {
  return render('xtea_query_order', 'string', -1, value);
}
/** Blank-padding equality for duplicate elimination, not a Derby sort key.
 * SQLite retains the projected value and decides NULL grouping per operator. */
export const characterDeduplicationCollation = ' COLLATE RTRIM';
export const characterDeduplicationExpression = (sql: string) =>
  `(${sql})` + characterDeduplicationCollation;
export function numberKey(value: string, scale: number): string {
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
const registered = new WeakSet<DatabaseSync>();
/** A revocable view delegates to the backing connection's prepared-statement and
 * preflight wrappers; do not install a second catalog on the immutable proxy. */
export function inheritQueryFunctions(view: DatabaseSync, backing: DatabaseSync) {
  if (!registered.has(backing)) throw new Error('Missing workspace query catalog.');
  inheritSqlNativeFunctions(view, backing);
  registered.add(view);
}
export function registerQueryFunctions(db: DatabaseSync) {
  if (registered.has(db)) return;
  // openDatabase already binds these; bare inspection/test connections use the
  // same idempotent registration rather than a second comparison/LIKE provider.
  bindSqlNativeFunctions(db);
  db.function(
    'xtea_number_key',
    { deterministic: true, useBigIntArguments: true },
    (value, scale) => (value === null ? null : numberKey(String(value), Number(scale))),
  );
  db.function('xtea_upper', { deterministic: true }, (value) =>
    value === null ? null : String(value).toUpperCase(),
  );
  db.function('xtea_xf100_evaluated_text', { deterministic: true }, (value, entered, operand) => {
    // XF100:3743,3825–3859. Java String.trim removes characters <= U+0020,
    // and GENERIC slices by original UTF-16 length before it folds case.
    let text = value === null ? '' : String(value);
    let start = 0;
    let end = text.length;
    while (start < end && text.charCodeAt(start) <= 32) start++;
    while (end > start && text.charCodeAt(end - 1) <= 32) end--;
    text = text.slice(start, end);
    let filter = String(entered);
    if (operand !== 'GENERIC' && ["''", '""', "'", '"'].includes(filter)) filter = '';
    const folded = filter.toUpperCase();
    switch (operand) {
      case 'GENERIC':
        return Number(
          text.length >= filter.length && text.slice(0, filter.length).toUpperCase() === folded,
        );
      case 'SCAN':
        return Number(text.toUpperCase().includes(folded));
      case 'NE':
        return Number(text.toUpperCase() !== folded);
      default:
        return Number(text.toUpperCase() === folded);
    }
  });
  db.function('xtea_java_trim', { deterministic: true }, (value) =>
    driverPromptTrim(value === null ? '' : String(value)),
  );
  db.function('xtea_filter_pattern', { deterministic: true }, (value, prefix) => {
    const text = String(value);
    const empty = ["''", '""', "'", '"', '’', '’’', '”', '””'].includes(text);
    return (prefix ? '' : '%') + (empty ? '' : text) + '%';
  });
  db.function('xtea_filter_time', { deterministic: true }, (value, type) =>
    value === null ? null : temporalFilterKey(String(type), String(value)),
  );
  registerDerbyPredicateFunctions(db, (message) => new StorageError(message, 422));
  registerDerbyNumericFunctions(db, (message) => new StorageError(message, 422));
  registerExactDecimalFunctions(db);
  registerExactRangeFunctions(db);
  registerDerbyQueryAggregates(db);
  registered.add(db);
}
/** Run the public lexical check on authored SQL. The admitted-tree compiler
 * supplies an existing metadata snapshot instead of registering on the DB. */
export function assertGuestOperatorFunctions(
  db: DatabaseSync,
  text: string,
  functionNames?: ReadonlySet<string>,
) {
  const parts = [
    ...text.matchAll(
      /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[\p{L}_][\p{L}\p{N}_$]*|\(|[^\s]/gu,
    ),
  ].filter(([token]) => !token.startsWith('--') && !token.startsWith('/*'));
  const calls = parts.flatMap(([token], index) => {
    if (parts[index + 1]?.[0] !== '(') return [];
    const name = /^['"`[]/.test(token)
      ? token.slice(1, -1).replaceAll(token[0]! + token[0]!, token[0]!)
      : token;
    return [{ name, offset: parts[index]!.index }];
  });
  const refusal = guestOperatorFunctionRefusal(calls, () => {
    if (functionNames) return functionNames;
    registerQueryFunctions(db);
    return guestOperatorFunctionNames(db);
  });
  if (refusal) throw terminalHostError(new Error(refusal));
}

/** Read only existing connection metadata; never prepare the guest SQL. */
export function guestOperatorFunctionNames(db: DatabaseSync): ReadonlySet<string> {
  return new Set(
    db
      .prepare('PRAGMA function_list')
      .all()
      .filter((row) => Number(row.builtin) === 0)
      .map((row) => String(row.name).toUpperCase()),
  );
}

export function guestOperatorFunctionRefusal(
  calls: readonly { name: string; offset: number }[],
  registeredNames: () => ReadonlySet<string>,
): string | undefined {
  if (!calls.length) return undefined;
  const registered = registeredNames();
  for (const { name, offset } of calls) {
    const key = name.toUpperCase();
    // The namespace is also reserved for compiler markers and functions that
    // may be registered only inside a bounded read worker.
    if (registered.has(key) || key.startsWith('XTEA_'))
      return `TableOperator SQL: 内部関数 ${name} は指定できません（位置 ${offset + 1}）。`;
  }
  return undefined;
}
export function bindQueryValue(field: ModelField, input: string): SQLInputValue {
  if (virtualFloatingField(field)) return virtualFloatingValue(field, input);
  let value = input;
  if (decimalField(field) && /^-?\d+(\.\d+)?$/.test(value)) {
    const [whole, fraction = ''] = value.split('.');
    if (fraction.length <= field.scale)
      value = whole + (field.scale ? '.' + fraction.padEnd(field.scale, '0') : '');
  }
  return applicationSqlValue(field, field.type === 'CHAR' ? value.padEnd(field.size) : value);
}
export function orderedExpression(field: ModelField, sql: string) {
  return decimalField(field) ? 'xtea_number_key(' + sql + ', ' + field.scale + ')' : sql;
}
