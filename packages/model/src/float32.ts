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
export function float32FunctionSource(): string {
  return (
    'const decimal = ' +
    decimal.toString() +
    ';\nconst hex = ' +
    hex.toString() +
    ';\nconst bits = new DataView(new ArrayBuffer(4));\n' +
    Object.entries({ roundedRatio, binary32, parseFiniteFloat32 })
      .map(([name, fn]) => 'const ' + name + ' = ' + fn.toString() + ';')
      .join('\n')
  );
}

/** Finite Java Float lexemes, rounded once from the exact rational input. Invalid
 * syntax or overflow returns NaN/Infinity for the caller's existing error policy. */
export function parseFiniteFloat32(text: string): number {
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
