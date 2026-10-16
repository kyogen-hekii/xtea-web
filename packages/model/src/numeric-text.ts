/** XFInputDialogField.setValue -> XFUtility.getFormattedInteger/FloatValue.
 * Keep Web text ungrouped, but preserve integer truncation and DecimalFormat's
 * HALF_EVEN rounding of the parsed binary64 value (not toFixed's tie-away rounding).
 * Dependency-free and self-contained: also installed in the retained guest and used
 * by report decimal editing without importing application/schema initialization. */
export function inputNumericText(value: unknown, decimal: number): string {
  if (!Number.isInteger(decimal) || decimal < 0 || decimal > 9)
    throw new Error('入力数値の小数桁は0〜9で指定してください。');
  let text = String(value ?? '');
  // A boxed numeric return uses Java's upper-case exponent spelling. Literal lower-case
  // e is discarded by XFUtility.getStringNumber, rather than treated as an exponent.
  if (typeof value === 'number') text = text.replace('e', 'E');
  if (text.includes('E')) {
    const literal = text.trim();
    const parsed = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[dDfF]?$/.test(literal)
      ? Number(literal.replace(/[dDfF]$/, ''))
      : Number.NaN;
    text = Number.isNaN(parsed) ? '0' : String(parsed);
    const exponent = /^(-?)(\d+)(?:\.(\d+))?[eE]([+-]?\d+)$/.exec(text);
    if (exponent) {
      const digits = exponent[2]! + (exponent[3] ?? '');
      const point = exponent[2]!.length + Number(exponent[4]);
      text =
        exponent[1] +
        (point <= 0
          ? '0.' + '0'.repeat(-point) + digits
          : point >= digits.length
            ? digits + '0'.repeat(point - digits.length)
            : digits.slice(0, point) + '.' + digits.slice(point));
    }
  } else text = text.replace(/[^0-9.-]/g, '');
  if (!text) text = '0';
  const prefix = text.startsWith('-') ? '-' : '';
  const suffix = text.endsWith('-') ? '-' : '';
  if (decimal === 0) {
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
  const digits = rounded.toString().padStart(decimal + 1, '0');
  return prefix + digits.slice(0, -decimal) + '.' + digits.slice(-decimal) + suffix;
}
