import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import { temporalFilterKey, type ModelField } from '@xtea/model';
import { applicationSqlValue } from './application-physical-values';
import { virtualFloatingField, virtualFloatingValue } from './application-virtual-floating';
import {
  registerExactDecimalFunctions,
  registerExactRangeFunctions,
  registerDerbyNumericFunctions,
} from './application-decimal';
import { registerDerbyPredicateFunctions } from './application-derby-compare';
import { bindSqlNativeFunctions } from './sql-native-functions';
import { registerDerbyQueryAggregates } from './sql-query-aggregates';
import { StorageError } from './errors';

export const decimalField = (field: ModelField) => ['DECIMAL', 'NUMERIC'].includes(field.type);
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
