/** Java Double.toString shape, with the existing ADR 0006 shortest-digit limit.
 * Dependency-free: input numeric adapters must not import application schemas. */
export function javaDoubleString(
  value: number,
  includes = (text: string, needle: string) => text.includes(needle),
): string {
  if (!Number.isFinite(value))
    return Number.isNaN(value) ? 'NaN' : value > 0 ? 'Infinity' : '-Infinity';
  if (value === 0) return 1 / value < 0 ? '-0.0' : '0.0';
  const magnitude = Math.abs(value);
  if (magnitude >= 1e-3 && magnitude < 1e7) {
    const text = String(value);
    return includes(text, '.') ? text : text + '.0';
  }
  // JavaScript only uses E-notation from 1e21 on, so normalize through toExponential().
  const [mantissa = '', exponent = ''] = value.toExponential().split('e');
  const power = Number(exponent);
  return (includes(mantissa, '.') ? mantissa : mantissa + '.0') + 'E' + power;
}
