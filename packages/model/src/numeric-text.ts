import { javaNumericInput } from './java-numeric-input';
import { driverPromptTrim } from './java-trim';

/** XFInputDialogField.setValue -> XFUtility.getFormattedInteger/FloatValue.
 * Keep Web text ungrouped, but preserve integer truncation and DecimalFormat's
 * HALF_EVEN rounding of the parsed binary64 value (not toFixed's tie-away rounding).
 * Installed in the retained guest with the same injected Java input adapter. */
export function createInputNumericText(numeric: typeof javaNumericInput) {
  return (value: unknown, decimal: number, floating = false): string => {
    if (!Number.isInteger(decimal) || decimal < 0 || decimal > 9)
      throw new Error('入力数値の小数桁は0〜9で指定してください。');
    let text = numeric.getStringNumber(value);
    if (!text) text = '0';
    const prefix = text[0] === '-' ? '-' : '';
    const suffix = text[text.length - 1] === '-' ? '-' : '';
    if (decimal === 0 && !floating) {
      const integer = text.split('.')[0]!.replaceAll('-', '');
      if (!integer) return prefix + suffix;
      if (!/^\d+$/.test(integer)) throw new Error('入力数値の整数形式を確認してください。');
      const exact = BigInt(integer);
      if (exact > (prefix ? 9223372036854775808n : 9223372036854775807n))
        throw new Error('入力数値の整数範囲を確認してください。');
      return prefix + exact.toString() + suffix;
    }
    const magnitude = Number(text.replaceAll('-', ''));
    // The native float formatter uses zero after NumberFormatException.
    const number = Number.isNaN(magnitude) ? 0 : magnitude;
    if (!Number.isFinite(number)) throw new Error('入力数値の範囲を確認してください。');
    const bits = new DataView(new ArrayBuffer(8));
    bits.setFloat64(0, number);
    const high = bits.getUint32(0),
      low = bits.getUint32(4);
    const exponent = (high >>> 20) & 0x7ff;
    const significand =
      BigInt(high & 0xfffff) * 4294967296n + BigInt(low) + (exponent ? 4503599627370496n : 0n);
    const power = exponent ? exponent - 1023 - 52 : -1074;
    let numerator = significand * 10n ** BigInt(decimal);
    const denominator = power < 0 ? 1n << BigInt(-power) : 1n;
    if (power >= 0) numerator <<= BigInt(power);
    let rounded = numerator / denominator;
    const remainder = numerator % denominator;
    if (remainder * 2n > denominator || (remainder * 2n === denominator && rounded % 2n !== 0n))
      rounded++;
    if (decimal === 0) return prefix + rounded.toString() + suffix;
    const digits = rounded.toString().padStart(decimal + 1, '0');
    return prefix + digits.slice(0, -decimal) + '.' + digits.slice(-decimal) + suffix;
  };
}
export function inputNumericText(
  value: unknown,
  decimal: number,
  floating = false,
  numeric = javaNumericInput,
): string {
  return createInputNumericText(numeric)(value, decimal, floating);
}

export type NativeTextFieldType =
  | 'INTEGER'
  | 'FLOAT'
  | 'DATE'
  | 'TIME'
  | 'DATETIME'
  | 'STRING'
  | 'BYTEA';

/** Programmatic XFTextField.setValue → getInternalValue, not document/focus editing.
 * Input is what setValueToEditableField has already passed to the component. */
export function nativeTextFieldInternalValue(
  value: string | number | null,
  {
    type,
    size,
    scale,
    options = [],
    filter = false,
    previousText,
  }: {
    type: NativeTextFieldType;
    size: number;
    scale: number;
    options?: readonly string[];
    filter?: boolean;
    previousText?: string;
  },
): string {
  const zip = options.includes('ZIPNO');
  const digits = (size || 10) + (options.includes('PERCENT') ? 1 : 0); // constructor:4808–4817
  const getStringNumber = (text: string) => {
    // XFUtility.java:5054–5093. Empty input bypasses ZIPNO, even when replaced by zero.
    if (javaNumericInput.getStringNumber(text)) return javaNumericInput.textFieldNumber(text, zip);
    if (!filter && type === 'INTEGER') return '0';
    if (!filter && type === 'FLOAT' && scale >= 0 && scale <= 6)
      return scale ? '0.' + '0'.repeat(scale) : '0';
    return '';
  };
  const getFormattedNumber = (text: string) => {
    // XFTextField:5178–5194. Filter the input BEFORE formatting, then getInternalValue
    // filters the resulting component text a second time (notably for numeric ZIPNO).
    const number = getStringNumber(text);
    let formatted: string;
    if (type === 'INTEGER') {
      // XFUtility:212–296. Group separators in the default branch are omitted
      // here because the internal getter always filters them back out.
      const whole = number.split('.')[0]!.replace(/[-%]/g, '');
      const prefix = number.startsWith('-') ? '-' : '';
      const suffix = number.endsWith('-') ? '-' : '';
      const int32 = () => {
        if (!/^\d+$/.test(whole) || Number(whole) > 2147483647)
          throw new Error('XFTextField integer mask exceeds Java int range');
        return Number(whole);
      };
      if (options.includes('NO_EDIT')) {
        formatted =
          int32() === 0 ? '0'.repeat(digits) : prefix + whole.padStart(digits, '0') + suffix;
      } else if (options.includes('ZERO_SUPPRESS')) {
        formatted = prefix + whole + suffix;
      } else if (options.includes('HH_MM')) {
        const hour = Math.floor(int32() / 100);
        formatted = String(hour).padStart(2, '0') + ':' + whole.slice(-2).padStart(2, '0');
      } else {
        if (whole && (!/^\d+$/.test(whole) || BigInt(whole) > 9223372036854775807n))
          throw new Error('XFTextField integer formatter exceeds Java Long range');
        formatted = prefix + (whole ? BigInt(whole).toString() : '') + suffix;
        if (options.includes('PERCENT')) formatted += '%';
      }
    } else {
      // XFUtility:302–355. The shared formatter supplies binary64 HALF_EVEN
      // and the invalid-magnitude zero fallback. Refuse unsupported scales.
      formatted = inputNumericText(number, scale, true);
    }
    return filter && text === '' ? '' : formatted;
  };

  // XFTextField:5144–5174. Advance through the setter in source order.
  let text = value === null ? previousText : javaNumericInput.numberText(value);
  if (text === undefined) throw new Error('XFTextField previous text is not retained');
  if (value !== null) {
    if (type === 'INTEGER' && text !== '*AUTO') text = getFormattedNumber(text);
    if (type === 'FLOAT') text = getFormattedNumber(text);
    // DATE and TIME set text without conversion.
    if (type === 'DATETIME') text = text.replaceAll('-', '/');
    if (type === 'STRING' || type === 'BYTEA') text = driverPromptTrim(text);
  }
  // XFTextField:5098–5112. *AUTO bypasses even the numeric getter.
  if (type === 'INTEGER' || type === 'FLOAT' || options.includes('DIAL') || zip)
    return text === '*AUTO' ? text : getStringNumber(text);
  return text;
}
