import { javaNumericInput } from './java-numeric-input';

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
    const prefix = text.startsWith('-') ? '-' : '';
    const suffix = text.endsWith('-') ? '-' : '';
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
