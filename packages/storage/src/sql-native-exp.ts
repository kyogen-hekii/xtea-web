/** @license
 * Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.
 * Permission to use, copy, modify, and distribute this
 * software is freely granted, provided that this notice
 * is preserved.
 *
 * Port of Netlib fdlibm e_exp.c 1.6 (04/04/22), not host Math.exp.
 * Source and hash: docs/tasks/O02.md; notice also shipped in distribution/licenses.
 */
export function sqlNativeExp(input: number): number {
  const words = new DataView(new ArrayBuffer(8));
  words.setFloat64(0, input, false);
  const raw = words.getUint32(0, false),
    sign = raw >>> 31,
    high = raw & 0x7fffffff;
  const twoMinus1000 = 9.3326361850321887899e-302;
  const ln2High = 6.9314718036912381649e-1,
    ln2Low = 1.90821492927058770002e-10;
  if (high >= 0x40862e42) {
    if (high >= 0x7ff00000) {
      if (((high & 0xfffff) | words.getUint32(4, false)) !== 0) return input + input;
      return sign === 0 ? input : 0;
    }
    if (input > 7.09782712893383973096e2) return Infinity;
    if (input < -7.4513321910194110842e2) return 0;
  }
  let x = input,
    hi = 0,
    lo = 0,
    k = 0;
  if (high > 0x3fd62e42) {
    if (high < 0x3ff0a2b2) {
      hi = x - (sign === 0 ? ln2High : -ln2High);
      lo = sign === 0 ? ln2Low : -ln2Low;
      k = 1 - sign - sign;
    } else {
      k = Math.trunc(1.442695040888963387 * x + (sign === 0 ? 0.5 : -0.5));
      hi = x - k * ln2High;
      lo = k * ln2Low;
    }
    x = hi - lo;
  } else if (high < 0x3e300000) return 1 + x;
  const t = x * x;
  const c =
    x -
    t *
      (1.66666666666666019037e-1 +
        t *
          (-2.77777777770155933842e-3 +
            t *
              (6.61375632143793436117e-5 +
                t * (-1.6533902205465251539e-6 + t * 4.13813679705723846039e-8))));
  if (k === 0) return 1 - ((x * c) / (c - 2) - x);
  const y = 1 - (lo - (x * c) / (2 - c) - hi);
  words.setFloat64(0, y, false);
  words.setUint32(0, words.getUint32(0, false) + ((k >= -1021 ? k : k + 1000) << 20), false);
  const scaled = words.getFloat64(0, false);
  return k >= -1021 ? scaled : scaled * twoMinus1000;
}
