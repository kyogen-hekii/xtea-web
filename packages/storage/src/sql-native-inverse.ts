import { sqlNativeLog } from './sql-native-log';

/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createNativeInverse(dependencies: { sqlNativeLog: typeof sqlNativeLog }) {
  const { sqlNativeLog } = dependencies;
  /** @license
   * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
   * Developed at SunSoft, a Sun Microsystems, Inc. business.
   * Permission to use, copy, modify, and distribute this
   * software is freely granted, provided that this notice
   * is preserved.
   *
   * TypeScript ports of Netlib fdlibm e_asin.c, e_acos.c, s_atan.c,
   * e_atan2.c and e_log10.c 1.3 (95/01/18). Preserve binary64 evaluation
   * order and word operations. Math.sqrt is correctly rounded in both
   * Java/ECMAScript; no host inverse-trigonometric/logarithm approximation.
   * Each word accessor owns its buffer; no mutable global/connection state.
   */

  function high(x: number): number {
    const words = new DataView(new ArrayBuffer(8));
    words.setFloat64(0, x, false);
    return words.getInt32(0, false);
  }
  function low(x: number): number {
    const words = new DataView(new ArrayBuffer(8));
    words.setFloat64(0, x, false);
    return words.getUint32(4, false);
  }
  function withHigh(x: number, word: number): number {
    const words = new DataView(new ArrayBuffer(8));
    words.setFloat64(0, x, false);
    words.setInt32(0, word, false);
    return words.getFloat64(0, false);
  }
  function clearLow(x: number): number {
    const words = new DataView(new ArrayBuffer(8));
    words.setFloat64(0, x, false);
    words.setUint32(4, 0, false);
    return words.getFloat64(0, false);
  }
  const pio2High = 1.570796326794896558,
    pio2Low = 6.12323399573676603587e-17,
    pio4High = 7.85398163397448278999e-1,
    pi = 3.141592653589793116;
  function numerator(t: number): number {
    return (
      t *
      (1.66666666666666657415e-1 +
        t *
          (-3.25565818622400915405e-1 +
            t *
              (2.01212532134862925881e-1 +
                t *
                  (-4.00555345006794114027e-2 +
                    t * (7.91534994289814532176e-4 + t * 3.4793310759602116757e-5)))))
    );
  }
  function denominator(t: number): number {
    return (
      1 +
      t *
        (-2.40339491173441421878 +
          t *
            (2.02094576023350569471 +
              t * (-6.8828397160545329303e-1 + t * 7.70381505559019352791e-2)))
    );
  }
  function sqlNativeAsin(x: number): number {
    const hx = high(x),
      ix = hx & 0x7fffffff;
    if (ix >= 0x3ff00000) {
      if (((ix - 0x3ff00000) | low(x)) === 0) return x * pio2High + x * pio2Low;
      return NaN;
    }
    if (ix < 0x3fe00000) {
      if (ix < 0x3e400000 && 1e300 + x > 1) return x;
      const t = x * x,
        w = numerator(t) / denominator(t);
      return x + x * w;
    }
    const w = 1 - Math.abs(x),
      t = w * 0.5,
      p = numerator(t),
      q = denominator(t),
      s = Math.sqrt(t);
    let result: number;
    if (ix >= 0x3fef3333) result = pio2High - (2 * (s + s * (p / q)) - pio2Low);
    else {
      const f = clearLow(s),
        c = (t - f * f) / (s + f),
        r = p / q,
        correction = 2 * s * r - (pio2Low - 2 * c),
        remainder = pio4High - 2 * f;
      result = pio4High - (correction - remainder);
    }
    return hx > 0 ? result : -result;
  }
  function sqlNativeAcos(x: number): number {
    const hx = high(x),
      ix = hx & 0x7fffffff;
    if (ix >= 0x3ff00000) {
      if (((ix - 0x3ff00000) | low(x)) === 0) return hx > 0 ? 0 : pi + 2 * pio2Low;
      return NaN;
    }
    if (ix < 0x3fe00000) {
      if (ix <= 0x3c600000) return pio2High + pio2Low;
      const z = x * x,
        r = numerator(z) / denominator(z);
      return pio2High - (x - (pio2Low - x * r));
    }
    if (hx < 0) {
      const z = (1 + x) * 0.5,
        p = numerator(z),
        q = denominator(z),
        s = Math.sqrt(z),
        r = p / q,
        w = r * s - pio2Low;
      return pi - 2 * (s + w);
    }
    const z = (1 - x) * 0.5,
      s = Math.sqrt(z),
      df = clearLow(s),
      c = (z - df * df) / (s + df),
      p = numerator(z),
      q = denominator(z),
      r = p / q,
      w = r * s + c;
    return 2 * (df + w);
  }
  function sqlNativeAtan(input: number): number {
    const atanHigh = [4.63647609000806093515e-1, pio4High, 9.82793723247329054082e-1, pio2High],
      atanLow = [
        2.26987774529616870924e-17,
        3.06161699786838301793e-17,
        1.39033110312309984516e-17,
        pio2Low,
      ],
      a = [
        3.33333333333329318027e-1, -1.99999999998764832476e-1, 1.42857142725034663711e-1,
        -1.1111110405462355788e-1, 9.09088713343650656196e-2, -7.69187620504482999495e-2,
        6.66107313738753120669e-2, -5.83357013379057348645e-2, 4.97687799461593236017e-2,
        -3.6531572744216915527e-2, 1.62858201153657823623e-2,
      ];
    const hx = high(input),
      ix = hx & 0x7fffffff;
    let x = input,
      id: number;
    if (ix >= 0x44100000) {
      if (ix > 0x7ff00000 || (ix === 0x7ff00000 && low(x) !== 0)) return x + x;
      return hx > 0 ? atanHigh[3]! + atanLow[3]! : -atanHigh[3]! - atanLow[3]!;
    }
    if (ix < 0x3fdc0000) {
      if (ix < 0x3e200000 && 1e300 + x > 1) return x;
      id = -1;
    } else {
      x = Math.abs(x);
      if (ix < 0x3ff30000) {
        if (ix < 0x3fe60000) {
          id = 0;
          x = (2 * x - 1) / (2 + x);
        } else {
          id = 1;
          x = (x - 1) / (x + 1);
        }
      } else if (ix < 0x40038000) {
        id = 2;
        x = (x - 1.5) / (1 + 1.5 * x);
      } else {
        id = 3;
        x = -1 / x;
      }
    }
    const z = x * x,
      w = z * z,
      s1 = z * (a[0]! + w * (a[2]! + w * (a[4]! + w * (a[6]! + w * (a[8]! + w * a[10]!))))),
      s2 = w * (a[1]! + w * (a[3]! + w * (a[5]! + w * (a[7]! + w * a[9]!))));
    if (id < 0) return x - x * (s1 + s2);
    const result = atanHigh[id]! - (x * (s1 + s2) - atanLow[id]! - x);
    return hx < 0 ? -result : result;
  }
  function sqlNativeAtan2(y: number, x: number): number {
    const hx = high(x),
      ix = hx & 0x7fffffff,
      lx = low(x),
      hy = high(y),
      iy = hy & 0x7fffffff,
      ly = low(y),
      tiny = 1e-300,
      piLow = 1.2246467991473531772e-16;
    if (Number.isNaN(x) || Number.isNaN(y)) return x + y;
    if (((hx - 0x3ff00000) | lx) === 0) return sqlNativeAtan(y);
    const m = ((hy >> 31) & 1) | ((hx >> 30) & 2);
    if ((iy | ly) === 0) return m < 2 ? y : m === 2 ? pi + tiny : -pi - tiny;
    if ((ix | lx) === 0) return hy < 0 ? -pio2High - tiny : pio2High + tiny;
    if (ix === 0x7ff00000) {
      if (iy === 0x7ff00000)
        return m === 0
          ? pio4High + tiny
          : m === 1
            ? -pio4High - tiny
            : m === 2
              ? 3 * pio4High + tiny
              : -3 * pio4High - tiny;
      return m === 0 ? 0 : m === 1 ? -0 : m === 2 ? pi + tiny : -pi - tiny;
    }
    if (iy === 0x7ff00000) return hy < 0 ? -pio2High - tiny : pio2High + tiny;
    const k = (iy - ix) >> 20;
    const z =
      k > 60 ? pio2High + 0.5 * piLow : hx < 0 && k < -60 ? 0 : sqlNativeAtan(Math.abs(y / x));
    return m === 0
      ? z
      : m === 1
        ? withHigh(z, high(z) ^ 0x80000000)
        : m === 2
          ? pi - (z - piLow)
          : z - piLow - pi;
  }
  function sqlNativeLog10(input: number): number {
    let x = input,
      hx = high(x),
      k = 0;
    const lx = low(x);
    if (hx < 0x00100000) {
      if (((hx & 0x7fffffff) | lx) === 0) return -Infinity;
      if (hx < 0) return NaN;
      k -= 54;
      x *= 1.8014398509481984e16;
      hx = high(x);
    }
    if (hx >= 0x7ff00000) return x + x;
    k += (hx >> 20) - 1023;
    const i = k >>> 31;
    hx = (hx & 0x000fffff) | ((0x3ff - i) << 20);
    const y = k + i;
    x = withHigh(x, hx);
    const z = y * 3.69423907715893078616e-13 + 4.34294481903251816668e-1 * sqlNativeLog(x);
    return z + y * 3.01029995663611771306e-1;
  }

  /** Keep private word helpers/constants scoped when linked into SQL children. */

  return { sqlNativeAsin, sqlNativeAcos, sqlNativeAtan, sqlNativeAtan2, sqlNativeLog10 };
}
export const { sqlNativeAsin, sqlNativeAcos, sqlNativeAtan, sqlNativeAtan2, sqlNativeLog10 } =
  createNativeInverse({ sqlNativeLog });

export function sqlNativeInverseFunctionSource(): string {
  return (
    'const {sqlNativeAsin,sqlNativeAcos,sqlNativeAtan,sqlNativeAtan2,sqlNativeLog10}=(' +
    createNativeInverse.toString() +
    ')({sqlNativeLog:sqlNativeLog});'
  );
}
