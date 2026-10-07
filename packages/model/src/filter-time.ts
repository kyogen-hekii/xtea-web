import type { ModelField } from './application';
import type { FilterOperand } from './filter-operands';

/** Compact sortable temporal keys retain sub-second precision without floating point.
 * Timestamp segment bounds match XFUtility:2131–2359 over valid stored timestamps. */
export function temporalFilterKey(type: string, value: string): string {
  const digits = value.replace(/[^0-9]/g, '');
  const width = type === 'DATE' ? 8 : type === 'TIME' ? 12 : 20;
  return digits.padEnd(width, '0');
}

export function temporalFilterValue(
  field: ModelField,
  value: string,
  operand: FilterOperand,
): string {
  const shape =
    field.type === 'TIME'
      ? /^(?:\d{1,12}|\d{1,2}(?::\d{0,2}(?::\d{0,2}(?:\.\d{0,6})?)?)?)$/
      : /^(?:\d{1,20}|\d{1,4}(?:[-/]\d{0,2}(?:[-/]\d{0,2}(?:[ T]\d{0,2}(?::\d{0,2}(?::\d{0,2}(?:\.\d{0,6})?)?)?)?)?)?)$/;
  if (!shape.test(value)) throw new Error('日時の検索条件を確認してください。');
  const digits = value.replace(/[^0-9]/g, '');
  const date = field.type !== 'TIME';
  const width = field.type === 'DATE' ? 8 : field.type === 'TIME' ? 12 : 20;
  const full = field.type === 'DATE' ? 8 : field.type === 'TIME' ? 6 : 14;
  if (
    digits.length > width ||
    (operand !== 'GENERIC' &&
      field.type !== 'TIMESTAMP' &&
      field.type !== 'DATETIME' &&
      digits.length < full)
  )
    throw new Error('日時の検索条件を確認してください。');
  if (date) {
    const year = Number(digits.slice(0, 4));
    const month = Number(digits.slice(4, 6));
    const day = Number(digits.slice(6, 8));
    if (
      (digits.length === 5 && Number(digits[4]) > 1) ||
      (digits.length === 7 && Number(digits[6]) > 3)
    )
      throw new Error('日時の検索条件を確認してください。');
    if (digits.length >= 6 && (month < 1 || month > 12))
      throw new Error('日時の検索条件を確認してください。');
    if (digits.length >= 8) {
      const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
      const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;
      if (day < 1 || day > lastDay) throw new Error('日時の検索条件を確認してください。');
    }
  }
  const time = digits.slice(date ? 8 : 0);
  for (const [start, max] of [
    [0, 23],
    [2, 59],
    [4, 59],
  ] as const)
    if (
      (time.length === start + 1 && Number(time[start]) > Math.floor(max / 10)) ||
      (time.length >= start + 2 && Number(time.slice(start, start + 2)) > max)
    )
      throw new Error('日時の検索条件を確認してください。');
  if (operand === 'GENERIC') return digits;
  return digits.padEnd(width, operand === 'GT' || operand === 'LE' ? '9' : '0');
}
