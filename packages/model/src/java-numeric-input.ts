import { javaDoubleString } from './java-double-string';

/** XFUtility.getStringNumber / Double.parseDouble input contract, not SQL coercion.
 * Self-contained factory for the host and retained QuickJS VM. Java numeric objects
 * stringify before the case-sensitive E gate; literal strings never change case.
 * Double grammar: Java SE Double.valueOf (decimal/hex, optional fFdD suffix, ASCII
 * trim, signed NaN/Infinity). A suffix does NOT first round a Double to Float. */
export function createJavaNumericInput(
  doubleString: (value: number) => string,
  includes = (text: string, needle: string) => text.includes(needle),
) {
  return {
    numberText(value: unknown): string {
      return typeof value === 'number' ? doubleString(value) : String(value ?? '');
    },
    parseDouble(text: string): number {
      let start = 0,
        end = text.length;
      while (start < end && text.charCodeAt(start) <= 32) start++;
      while (end > start && text.charCodeAt(end - 1) <= 32) end--;
      const literal = text.slice(start, end);
      if (/^[+-]?NaN$/.test(literal)) return NaN;
      if (/^[+-]?Infinity$/.test(literal)) return literal[0] === '-' ? -Infinity : Infinity;
      if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?$/.test(literal))
        return Number(literal.replace(/[fFdD]$/, ''));
      const hex =
        /^([+-]?)0[xX]([\da-fA-F]+(?:\.[\da-fA-F]*)?|\.[\da-fA-F]+)[pP]([+-]?\d+)[fFdD]?$/.exec(
          literal,
        );
      if (!hex) throw new SyntaxError('数値形式を確認してください: ' + text);
      const negative = hex[1] === '-';
      const digits = hex[2]!.replace('.', '').replace(/^0+/, '');
      if (!digits) return negative ? -0 : 0;
      const fractional = hex[2]!.split('.')[1]?.length ?? 0;
      const power = BigInt(hex[3]!) - 4n * BigInt(fractional);
      const length = (digits.length - 1) * 4 + parseInt(digits[0]!, 16).toString(2).length;
      const exponent = power + BigInt(length - 1);
      if (exponent > 1023n) return negative ? -Infinity : Infinity;
      if (exponent < -1075n) return negative ? -0 : 0;
      // Round the exact hexadecimal significand ONCE to binary64, including
      // subnormal ties/carry. Number(hex) cannot parse Java's binary exponent.
      const shift = exponent < -1022n ? power + 1074n : 53n - BigInt(length);
      const exact = BigInt('0x' + digits);
      let rounded: bigint;
      if (shift >= 0n) rounded = exact << shift;
      else {
        const denominator = 1n << -shift;
        rounded = exact / denominator;
        const remainder = (exact % denominator) * 2n;
        if (remainder > denominator || (remainder === denominator && rounded % 2n !== 0n))
          rounded++;
      }
      const value = Number(rounded) * 2 ** (exponent < -1022n ? -1074 : Number(exponent) - 52);
      return negative ? -value : value;
    },
    formatExponent(parsed: number): string {
      // DecimalFormat("####0.0#############################"): at least one and
      // at most 30 fractional places, default HALF_EVEN. Keep component text;
      // only numeric persistence callers may omit an immaterial terminal .0.
      if (Number.isNaN(parsed)) return 'NaN';
      if (!Number.isFinite(parsed)) return parsed < 0 ? '-∞' : '∞';
      const negative = parsed < 0 || Object.is(parsed, -0);
      const short = String(Math.abs(parsed));
      const match = /^(\d+)(?:\.(\d+))?e([+-]?\d+)$/.exec(short);
      let expanded = short;
      if (match) {
        const digits = match[1]! + (match[2] ?? '');
        const point = match[1]!.length + Number(match[3]);
        expanded =
          point <= 0
            ? '0.' + '0'.repeat(-point) + digits
            : point >= digits.length
              ? digits + '0'.repeat(point - digits.length)
              : digits.slice(0, point) + '.' + digits.slice(point);
      }
      if ((expanded.split('.')[1] ?? '').length > 30) {
        // Round actual binary64, not an apparent shortest-decimal tie (5e-31).
        const bits = new DataView(new ArrayBuffer(8));
        bits.setFloat64(0, Math.abs(parsed));
        const high = bits.getUint32(0),
          low = bits.getUint32(4),
          biased = (high >>> 20) & 2047;
        const significand =
          (BigInt(high & 1048575) << 32n) | BigInt(low) | (biased ? 1n << 52n : 0n);
        const exponent = biased ? biased - 1023 - 52 : -1074;
        let numerator = significand * 10n ** 30n,
          denominator = 1n;
        if (exponent < 0) denominator <<= BigInt(-exponent);
        else numerator <<= BigInt(exponent);
        let scaled = numerator / denominator;
        const remainder = (numerator % denominator) * 2n;
        if (remainder > denominator || (remainder === denominator && scaled % 2n === 1n)) scaled++;
        const decimal = scaled.toString().padStart(31, '0');
        const fraction = decimal.slice(-30).replace(/0+$/, '');
        expanded = decimal.slice(0, -30) + (fraction ? '.' + fraction : '');
      }
      return (negative ? '-' : '') + expanded + (includes(expanded, '.') ? '' : '.0');
    },
    /** XFTextField.getStringNumber for text fields with DIAL or ZIPNO. */
    textFieldNumber(value: string, zip: boolean): string {
      if (value === '*AUTO') return value;
      const number = this.getStringNumber(value);
      if (!zip || !number) return number;
      const digits = number.replaceAll('-', '').padEnd(7, '0').slice(0, 7);
      return digits.slice(0, 3) + '-' + digits.slice(3);
    },
    getStringNumber(value: unknown): string {
      const text = this.numberText(value);
      if (!includes(text, 'E')) {
        let result = '';
        for (let i = 0; i < text.length; i++) {
          const ch = text[i]!;
          if (ch === '-' || ch === '.' || (ch >= '0' && ch <= '9')) result += ch;
        }
        return result;
      }
      try {
        return this.formatExponent(this.parseDouble(text));
      } catch (error) {
        // XFUtility:192 catches NumberFormatException, not resource failures or
        // every nonfinite Double. Keep valid overflow's infinity component text.
        if (!(error instanceof SyntaxError)) throw error;
        return '0';
      }
    },
  };
}

export const javaNumericInput = createJavaNumericInput(javaDoubleString);
