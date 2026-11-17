// Driver XFUtility.java:1398-1680,2418-2481; see docs/compatibility/edit-codes.md.
import { inputNumericText } from './numeric-text';
export const dateEditCodes = [
  'en00',
  'en01',
  'en10',
  'en11',
  'jp00',
  'jp01',
  'jp10',
  'jp11',
  'jp20',
  'jp21',
  'jp30',
  'jp31',
  'jp40',
  'jp41',
  'jp50',
  'jp51',
] as const;
export type DateEditCode = (typeof dateEditCodes)[number];
export const numericEditCodes = ['a0', 'a1', 'g0', 'g1', 'j0', 'j1'] as const;
export type NumericEditCode = (typeof numericEditCodes)[number];
export class EditCodeError extends Error {
  constructor(
    public readonly kind: 'date' | 'number' | 'code' | 'context',
    message: string,
  ) {
    super(message);
    this.name = 'EditCodeError';
  }
}
export function isDateEditCode(code: unknown): code is DateEditCode | '' {
  return code === '' || dateEditCodes.some((item) => item === code);
}
export function isNumericEditCode(code: unknown): code is NumericEditCode | '' {
  return code === '' || numericEditCodes.some((item) => item === code);
}
/** Minutes EAST of UTC. Resolve DST at the instant in the caller; never use the host locale. */
export type EditCodeContext = { now: () => Date; offsetMinutes: number };
export type CivilDateTime = {
  year: number;
  month: number;
  day: number;
  hour?: number;
  minute?: number;
  second?: number;
  millisecond?: number;
};
const pad = (number: number, length = 2) => String(number).padStart(length, '0');
const englishMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const englishDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thur', 'Fri', 'Sat'];
const japaneseDays = ['日', '月', '火', '水', '木', '金', '土'];
const eras = [
  ['令和', 'R', '2019-05-01', 2019],
  ['平成', 'H', '1989-01-08', 1989],
  ['昭和', 'S', '1926-12-25', 1926],
  ['大正', 'T', '1912-07-30', 1912],
  // Java's Japanese calendar includes the pre-transition part of Meiji year 1.
  ['明治', 'M', '1868-01-01', 1868],
] as const;

/** Civil values are already in the intended zone. No instant/locale conversion here. */
export function formatCivilDateParts(
  value: CivilDateTime,
  format: unknown,
  withTime = false,
  range: 'storage' | 'projection' = 'storage',
): string {
  if (!isDateEditCode(format))
    throw new EditCodeError('code', '日付の表示形式を確認してください: ' + String(format));
  const { year, month, day, hour = 0, minute = 0, second = 0, millisecond = 0 } = value;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  if (
    ![year, month, day, hour, minute, second, millisecond].every(Number.isInteger) ||
    year < 1 ||
    (range === 'storage' && year > 9999) ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    hour < 0 ||
    hour > 23 ||
    minute < 0 ||
    minute > 59 ||
    second < 0 ||
    second > 59 ||
    millisecond < 0 ||
    millisecond > 999
  )
    throw new EditCodeError('date', '存在しない日付・時刻です。');
  const mm = pad(month),
    dd = pad(day),
    iso = `${pad(year, 4)}-${mm}-${dd}`;
  const time = withTime ? ` ${pad(hour)}:${pad(minute)}` : '';
  if (!format) return iso + time + (withTime ? `:${pad(second)}.${millisecond}` : '');
  const suffix = format.endsWith('1'),
    weekday = date.getUTCDay();
  if (format.startsWith('en')) {
    const result =
      format[2] === '0'
        ? `${mm}/${dd}/${pad(year % 100)}`
        : `${englishMonths[month - 1]}${dd},${pad(year, 4)}`;
    return (suffix ? `${englishDays[weekday]},` : '') + result + time;
  }
  let result: string;
  switch (format[2]) {
    case '0':
      result = `${pad(year % 100)}/${mm}/${dd}`;
      break;
    case '1':
      result = `${pad(year, 4)}/${mm}/${dd}`;
      break;
    case '2':
      result = `${pad(year, 4)}年${mm}月${dd}日`;
      break;
    default: {
      const era = eras.find(
        ([, , start, firstYear]) =>
          year > firstYear || (year === firstYear && `${mm}-${dd}` >= start.slice(5)),
      );
      if (!era) throw new EditCodeError('date', 'この日付の元号はサポートされていません: ' + iso);
      const yearInEra = pad(year - era[3] + 1),
        label = format[2] === '5' ? era[0] : era[1];
      result =
        format[2] === '3'
          ? `${label}${yearInEra}/${mm}/${dd}`
          : `${label}${yearInEra}年${mm}月${dd}日`;
    }
  }
  return result + time + (suffix ? `(${japaneseDays[weekday]})` : '');
}

/** null means NOW (XFUtility contract); '' means empty display. Civil strings never shift zones. */
export function formatEditDate(
  value: string | Date | null,
  format: unknown,
  context: EditCodeContext,
  withTime = false,
): string {
  if (!isDateEditCode(format))
    throw new EditCodeError('code', '日付の表示形式を確認してください: ' + String(format));
  if (!Number.isInteger(context.offsetMinutes) || Math.abs(context.offsetMinutes) > 14 * 60)
    throw new EditCodeError('context', 'UTCオフセットを確認してください。');
  if (value === '') return '';
  if (typeof value === 'string') {
    const match =
      /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?)?$/.exec(value);
    if (!match) throw new EditCodeError('date', '日付の形式を確認してください: ' + value);
    return formatCivilDateParts(
      {
        year: Number(match[1]),
        month: Number(match[2]),
        day: Number(match[3]),
        hour: Number(match[4] ?? 0),
        minute: Number(match[5] ?? 0),
        second: Number(match[6] ?? 0),
        millisecond: Number((match[7] ?? '').padEnd(3, '0')),
      },
      format,
      withTime,
    );
  }
  const instant = value ?? context.now();
  const shifted = new Date(instant.getTime() + context.offsetMinutes * 60000);
  return formatCivilDateParts(
    {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate(),
      hour: shifted.getUTCHours(),
      minute: shifted.getUTCMinutes(),
      second: shifted.getUTCSeconds(),
      millisecond: shifted.getUTCMilliseconds(),
    },
    format,
    withTime,
  );
}

export type NumericEditOptions = {
  kind: 'integer' | 'decimal';
  scale?: number;
  /** Reports parse Double then HALF_EVEN, with source pattern fallback/cap.
   * Panels retain exact decimal digits and the supplied scale, without a binary64 conversion. */
  scaleMode?: 'source-report' | 'exact-display';
};
/** Inputs stay exact strings/BigInts. Only source-report decimal presentation converts to Double. */
export function formatEditNumber(
  value: string | bigint | null,
  code: unknown = '',
  options: NumericEditOptions = { kind: 'integer' },
): string {
  if (!isNumericEditCode(code))
    throw new EditCodeError('code', '数値の表示形式を確認してください: ' + String(code));
  const declaredScale = options.scale ?? 1;
  if (!Number.isSafeInteger(declaredScale) || declaredScale < 0 || declaredScale > 10000)
    throw new EditCodeError('number', '小数桁数を確認してください。');
  if (value === null || value === '') return '';
  if (typeof value !== 'string' && typeof value !== 'bigint')
    throw new EditCodeError(
      'number',
      'Exact decimal string or bigint required; JS numbers may lose precision.',
    );
  const text = String(value);
  if (text.length > 10000)
    throw new EditCodeError('number', '数値表示の入力桁数が上限（10000文字）を超えています。');
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(text))
    throw new EditCodeError('number', '数値の形式を確認してください。');
  const negative = text.startsWith('-');
  const [whole = '', fraction = ''] = text.replace(/^[+-]/, '').split('.');
  if (options.kind === 'integer' && fraction)
    throw new EditCodeError('number', '整数を指定してください。');
  const reportDecimal = options.kind === 'decimal' && options.scaleMode !== 'exact-display';
  // XFUtility starts with a0/one place. Empty code OR decimal=0 selects no branch,
  // so even g1/j1 must keep that entire initial pattern (not just its scale).
  const initialPattern = reportDecimal && (code === '' || declaredScale === 0);
  const patternCode = initialPattern ? 'a0' : code || 'a0';
  const scale =
    options.kind === 'integer'
      ? 0
      : reportDecimal
        ? initialPattern
          ? 1
          : Math.min(5, declaredScale)
        : declaredScale;
  let magnitude: bigint;
  if (reportDecimal) {
    // XF290 parses Double before DecimalFormat. Reuse the shared binary64
    // HALF_EVEN formatter, not toFixed, decimal-string rounding or a storage conversion.
    try {
      magnitude = BigInt(inputNumericText(text, scale).replace(/[-.]/g, ''));
    } catch (error) {
      throw new EditCodeError('number', error instanceof Error ? error.message : String(error));
    }
  } else {
    magnitude = BigInt(whole + fraction.slice(0, scale).padEnd(scale, '0'));
    const discarded = fraction.slice(scale);
    if (
      discarded &&
      (discarded[0]! > '5' ||
        (discarded[0] === '5' && (/[1-9]/.test(discarded.slice(1)) || magnitude % 2n === 1n)))
    )
      magnitude += 1n;
  }
  const digits = magnitude.toString().padStart(scale + 1, '0');
  const grouping = patternCode.startsWith('g') ? '.' : ',';
  const separator = grouping === '.' ? ',' : '.';
  const integer = (scale ? digits.slice(0, -scale) : digits).replace(
    /\B(?=(\d{3})+(?!\d))/g,
    grouping,
  );
  const result = integer + (scale ? separator + digits.slice(-scale) : '');
  const signed = negative && (options.kind === 'decimal' || magnitude !== 0n);
  const sign = patternCode.startsWith('j') ? '▲' : '-';
  return !signed ? result : patternCode.endsWith('1') ? sign + result : result + sign;
}

export type EditDataSpec = {
  type: 'text' | 'date' | 'integer' | 'decimal';
  code?: string;
  scale?: number;
  /** Already resolved KUBUN/other external display. Bypasses scalar editing. */
  externalText?: string;
};
/** R15 DataSource hook. Null fields stay empty, unlike an explicit Date(null)=today. */
export function formatEditData(
  value: string | null,
  spec: EditDataSpec,
  context: EditCodeContext,
): string {
  if (spec.externalText !== undefined) return spec.externalText;
  if (spec.type === 'date') return formatEditDate(value ?? '', spec.code ?? '', context);
  if (spec.type === 'integer' || spec.type === 'decimal')
    return formatEditNumber(value, spec.code ?? '', { kind: spec.type, scale: spec.scale });
  return value ?? '';
}
