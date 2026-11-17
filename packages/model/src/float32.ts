/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createFloat32() {
  // Java Float.parseFloat rounds the input decimal/hexadecimal value directly to
  // binary32. Number(text) followed by Math.fround can double-round at midpoints.
  const decimal = /^([+-]?)(\d+(?:\.\d*)?|\.\d+)(?:[eE]([+-]?\d+))?[fFdD]?$/;
  const hex =
    /^([+-]?)0[xX]((?:[0-9a-fA-F]+(?:\.[0-9a-fA-F]*)?|\.[0-9a-fA-F]+))[pP]([+-]?\d+)[fFdD]?$/;
  const bits = new DataView(new ArrayBuffer(4));

  function roundedRatio(n: bigint, d: bigint) {
    const quotient = n / d;
    const remainder = n % d;
    return (
      quotient + (remainder * 2n > d || (remainder * 2n === d && quotient % 2n !== 0n) ? 1n : 0n)
    );
  }

  function binary32(n: bigint, d: bigint, negative: boolean): number {
    if (n === 0n) return negative ? -0 : 0;
    // Find floor(log2(n/d)), correcting the estimate from operand bit lengths.
    let exponent = n.toString(2).length - d.toString(2).length;
    if (exponent >= 0 ? n < d << BigInt(exponent) : n << BigInt(-exponent) < d) exponent--;
    const shift = exponent < -126 ? 149 : 23 - exponent;
    const significand = roundedRatio(
      shift >= 0 ? n << BigInt(shift) : n,
      shift >= 0 ? d : d << BigInt(-shift),
    );
    let word: number;
    if (exponent < -126) {
      // Rounding can carry from the largest subnormal into the smallest normal.
      word = Number(significand);
    } else {
      if (significand === 1n << 24n) exponent++;
      if (exponent > 127) return negative ? -Infinity : Infinity;
      word = ((exponent + 127) << 23) | Number(significand & ((1n << 23n) - 1n));
    }
    bits.setUint32(0, (negative ? 0x80000000 : 0) | word);
    return bits.getFloat32(0);
  }

  /** Embed these same reviewed rounding helpers in isolated SQL readers. */

  /** Float.toString shape under ADR 0006's approved old-Java digit-selection
   * difference. Round-trip to the SAME binary32, never stringify its widened
   * binary64 carrier. This presentation helper must NOT feed DECIMAL conversion. */
  function javaFloatString(value: number): string {
    if (!Number.isFinite(value) || value !== Math.fround(value))
      throw new Error('REAL文字表示にはcanonical binary32値が必要です。');
    if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
    const magnitude = Math.abs(value),
      scientific = magnitude < 1e-3 || magnitude >= 1e7;
    let text = '';
    for (let precision = scientific ? 2 : 1; precision <= 9; precision++) {
      text = value.toPrecision(precision);
      if (parseFiniteFloat32(text) === value) break;
    }
    const short = Number(text);
    if (!scientific) {
      const plain = String(short);
      return plain.includes('.') ? plain : plain + '.0';
    }
    const [mantissa = '', power = ''] = short.toExponential().split('e');
    return (mantissa.includes('.') ? mantissa : mantissa + '.0') + 'E' + Number(power);
  }

  /** Exact Java 8 Float.toString digit selection for SQLReal→SQLDecimal only.
   * SQLReal:145–170, SQLDecimal:1037–1053; FloatingDecimal:367–808,819–875,
   * 1789–1826. ADR 0006's display-only shortest-digit tolerance is NOT used.
   * All integer work is exact; width-limited paths retain Java signed overflow.
   * BigInteger normalization multiplies B/S/M by one positive power of two and
   * cancels from every quotient/comparison, so no word-array emulation is needed. */
  function javaFloatDecimalString(value: number): string {
    if (!Number.isFinite(value) || value !== Math.fround(value))
      throw new Error('REAL→DECIMALにはcanonical finite binary32値が必要です。');
    if (value === 0) return Object.is(value, -0) ? '-0.0' : '0.0';
    const negative = value < 0;
    bits.setFloat32(0, Math.abs(value));
    const word = bits.getUint32(0);
    let fraction = word & 0x7fffff,
      binaryExponent = (word >>> 23) & 0xff;
    let significant = 24;
    if (binaryExponent === 0) {
      const leading = Math.clz32(fraction),
        shift = leading - 8;
      fraction <<= shift;
      binaryExponent = 1 - shift;
      significant = 32 - leading;
    } else fraction |= 0x800000;
    binaryExponent -= 127;
    let normalized = BigInt(fraction) << 29n;
    let trailing = 0;
    while ((normalized & (1n << BigInt(trailing))) === 0n) trailing++;
    const fractionBits = 53 - trailing;
    const tiny = Math.max(0, fractionBits - binaryExponent - 1);
    const format = (digits: string, exponent: number): string => {
      const sign = negative ? '-' : '';
      if (exponent > 0 && exponent < 8) {
        if (digits.length <= exponent) return sign + digits.padEnd(exponent, '0') + '.0';
        return sign + digits.slice(0, exponent) + '.' + digits.slice(exponent);
      }
      if (exponent <= 0 && exponent > -3) return sign + '0.' + '0'.repeat(-exponent) + digits;
      return sign + digits[0] + '.' + (digits.slice(1) || '0') + 'E' + (exponent - 1);
    };
    // developLongDigits' decimal rounding is HALF_UP, not the hard path's tie-even.
    if (binaryExponent >= -21 && binaryExponent <= 62 && tiny === 0) {
      let integer =
        binaryExponent >= 52
          ? normalized << BigInt(binaryExponent - 52)
          : normalized >> BigInt(52 - binaryExponent);
      const power = binaryExponent - significant - 1;
      const insignificant =
        binaryExponent > significant && power > 1 && power < 64
          ? (1n << BigInt(power)).toString().length - 1
          : 0;
      if (insignificant) {
        const divisor = 10n ** BigInt(insignificant),
          remainder = integer % divisor;
        integer /= divisor;
        if (remainder >= divisor / 2n) integer++;
      }
      const full = integer.toString();
      return format(full.replace(/0+$/, ''), full.length + insignificant);
    }
    const d2 = Number(normalized) / 2 ** 52;
    let decimalExponent = Math.floor(
      (d2 - 1.5) * 0.289529654 + 0.176091259 + binaryExponent * 0.301029995663981,
    );
    const b5 = Math.max(0, -decimalExponent),
      s5 = Math.max(0, decimalExponent);
    let b2 = b5 + tiny + binaryExponent - fractionBits + 1;
    let s2 = s5 + tiny,
      m2 = b5 + tiny + binaryExponent - significant;
    normalized >>= BigInt(trailing);
    const common = Math.min(b2, s2);
    b2 -= common;
    s2 -= common;
    m2 -= common;
    if (fractionBits === 1) m2--;
    if (m2 < 0) {
      b2 -= m2;
      s2 -= m2;
      m2 = 0;
    }
    const fiveBits = (power: number) =>
      power === 0 ? 0 : power < 27 ? (5n ** BigInt(power)).toString(2).length : power * 3;
    const bBits = fractionBits + b2 + fiveBits(b5),
      tenSBits = s2 + 1 + fiveBits(s5 + 1);
    const width = bBits < 64 && tenSBits < 64 ? (bBits < 32 && tenSBits < 32 ? 32 : 64) : 0;
    const wrap = (n: bigint) => (width ? BigInt.asIntN(width, n) : n);
    let b = wrap((normalized * 5n ** BigInt(b5)) << BigInt(b2));
    const s = wrap((5n ** BigInt(s5)) << BigInt(s2)),
      tenS = wrap(s * 10n);
    let margin = wrap((5n ** BigInt(b5)) << BigInt(m2));
    let low = false,
      high = false;
    const digits: number[] = [];
    const step = (first: boolean) => {
      const q = Number(b / s);
      b = wrap(10n * (b % s));
      margin = wrap(margin * 10n);
      if (!first && width && margin <= 0n) low = high = true;
      else {
        low = b < margin;
        // The FDBigInteger path uses >=; int/long paths use signed >.
        high = width ? wrap(b + margin) > tenS : b + margin >= tenS;
      }
      return q;
    };
    const first = step(true);
    if (first === 0 && !high) decimalExponent--;
    else digits.push(first);
    if (decimalExponent < -3 || decimalExponent >= 8) low = high = false;
    while (!low && !high) {
      digits.push(step(false));
      if (digits.length > 19) throw new Error('REAL→DECIMAL digit bound exceeded.');
    }
    const difference = wrap(2n * b - tenS);
    if (
      high &&
      (!low || difference > 0n || (difference === 0n && (digits[digits.length - 1]! & 1) !== 0))
    ) {
      let index = digits.length - 1;
      while (index > 0 && digits[index] === 9) digits[index--] = 0;
      if (digits[index] === 9) {
        digits[index] = 1;
        decimalExponent++;
      } else digits[index]!++;
    }
    return format(digits.join(''), decimalExponent + 1);
  }

  /** Finite Java Float lexemes, rounded once from the exact rational input. Invalid
   * syntax or overflow returns NaN/Infinity for the caller's existing error policy. */
  function parseFiniteFloat32(text: string): number {
    const h = hex.exec(text);
    if (h) {
      const digits = h[2]!.replace('.', '').replace(/^0+/, '');
      if (!digits) return h[1] === '-' ? -0 : 0;
      const fractional = h[2]!.split('.')[1]?.length ?? 0;
      const power = BigInt(h[3]!) - 4n * BigInt(fractional);
      const magnitude =
        power + BigInt((digits.length - 1) * 4 + Math.floor(Math.log2(parseInt(digits[0]!, 16))));
      if (magnitude > 128n) return NaN;
      if (magnitude < -151n) return h[1] === '-' ? -0 : 0;
      const value = BigInt('0x' + digits);
      return binary32(
        power >= 0n ? value << power : value,
        power >= 0n ? 1n : 1n << -power,
        h[1] === '-',
      );
    }
    const m = decimal.exec(text);
    if (!m) return NaN;
    const fraction = m[2]!.split('.')[1]?.length ?? 0;
    const digits = m[2]!.replace('.', '').replace(/^0+/, '');
    if (!digits) return m[1] === '-' ? -0 : 0;
    const power = BigInt(m[3] ?? '0') - BigInt(fraction);
    const order = power + BigInt(digits.length - 1);
    if (order > 39n) return NaN;
    if (order < -47n) return m[1] === '-' ? -0 : 0;
    const value = BigInt(digits);
    const scale = (exponent: bigint) => 10n ** exponent;
    return binary32(
      power >= 0n ? value * scale(power) : value,
      power >= 0n ? 1n : scale(-power),
      m[1] === '-',
    );
  }

  return { javaFloatString, javaFloatDecimalString, parseFiniteFloat32 };
}
export const { javaFloatString, javaFloatDecimalString, parseFiniteFloat32 } = createFloat32();

export function float32FunctionSource(): string {
  return (
    'const {javaFloatString,javaFloatDecimalString,parseFiniteFloat32}=(' +
    createFloat32.toString() +
    ')();'
  );
}
