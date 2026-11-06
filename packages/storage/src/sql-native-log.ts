/** @license
 * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
 * Developed at SunSoft, a Sun Microsystems, Inc. business.
 * Permission to use, copy, modify, and distribute this
 * software is freely granted, provided that this notice
 * is preserved.
 *
 * TypeScript port of Netlib fdlibm e_log.c 1.3 (95/01/18).
 * Keep binary64 expression order; no host Math.log or shared mutable buffer.
 */
export function sqlNativeLog(input: number): number {
  const words = new DataView(new ArrayBuffer(8));
  words.setFloat64(0, input, false);
  let x = input,
    high = words.getInt32(0, false),
    k = 0;
  const low = words.getUint32(4, false);
  const ln2High = 6.9314718036912381649e-1,
    ln2Low = 1.90821492927058770002e-10;
  if (high < 0x00100000) {
    if (((high & 0x7fffffff) | low) === 0) return -Infinity;
    if (high < 0) return NaN;
    k -= 54;
    x *= 1.8014398509481984e16;
    words.setFloat64(0, x, false);
    high = words.getInt32(0, false);
  }
  if (high >= 0x7ff00000) return x + x;
  k += (high >> 20) - 1023;
  high &= 0x000fffff;
  const adjust = (high + 0x95f64) & 0x100000;
  words.setUint32(0, high | (adjust ^ 0x3ff00000), false);
  k += adjust >> 20;
  const f = words.getFloat64(0, false) - 1;
  if ((0x000fffff & (2 + high)) < 3) {
    if (f === 0) return k === 0 ? 0 : k * ln2High + k * ln2Low;
    const r = f * f * (0.5 - 0.33333333333333333 * f);
    return k === 0 ? f - r : k * ln2High - (r - k * ln2Low - f);
  }
  const s = f / (2 + f),
    z = s * s,
    w = z * z;
  const t1 =
    w * (3.999999999940941908e-1 + w * (2.222219843214978396e-1 + w * 1.531383769920937332e-1));
  const t2 =
    z *
    (6.66666666666673513e-1 +
      w * (2.857142874366239149e-1 + w * (1.818357216161805012e-1 + w * 1.479819860511658591e-1)));
  const r = t2 + t1;
  if (((high - 0x6147a) | (0x6b851 - high)) > 0) {
    const halfSquare = 0.5 * f * f;
    return k === 0
      ? f - (halfSquare - s * (halfSquare + r))
      : k * ln2High - (halfSquare - (s * (halfSquare + r) + k * ln2Low) - f);
  }
  return k === 0 ? f - s * (f - r) : k * ln2High - (s * (f - r) - k * ln2Low - f);
}
