import { sqlNativeExp } from './sql-native-exp';

/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createNativeHyperbolic(dependencies: { sqlNativeExp: typeof sqlNativeExp }) {
  const { sqlNativeExp } = dependencies;
  /** @license
   * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
   * Developed at SunSoft, a Sun Microsystems, Inc. business.
   * Permission to use, copy, modify, and distribute this
   * software is freely granted, provided that this notice
   * is preserved.
   *
   * TypeScript ports of Netlib fdlibm e_sinh.c, e_cosh.c, s_tanh.c 1.3.
   * Shared expm1 below derives from s_expm1.c 1.5 (04/04/22):
   * Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.
   * Permission to use, copy, modify, and distribute this
   * software is freely granted, provided that this notice
   * is preserved.
   * Preserve binary64 expression order, source branches and exponent words.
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
  /** Internal fdlibm primitive; not a SYSFUN catalog entry. */
  function sqlNativeExpm1(input: number): number {
    let x = input;
    const sign = high(x) & 0x80000000,
      hx = high(x) & 0x7fffffff;
    if (hx >= 0x4043687a) {
      if (hx >= 0x40862e42) {
        if (hx >= 0x7ff00000) {
          if (((hx & 0xfffff) | low(x)) !== 0) return x + x;
          return sign === 0 ? x : -1;
        }
        if (x > 7.09782712893383973096e2) return Infinity;
      }
      if (sign !== 0 && x + 1e-300 < 0) return 1e-300 - 1;
    }
    let k = 0,
      c = 0;
    if (hx > 0x3fd62e42) {
      let hi: number, lo: number;
      const ln2High = 6.9314718036912381649e-1,
        ln2Low = 1.90821492927058770002e-10;
      if (hx < 0x3ff0a2b2) {
        if (sign === 0) {
          hi = x - ln2High;
          lo = ln2Low;
          k = 1;
        } else {
          hi = x + ln2High;
          lo = -ln2Low;
          k = -1;
        }
      } else {
        k = Math.trunc(1.442695040888963387 * x + (sign === 0 ? 0.5 : -0.5));
        hi = x - k * ln2High;
        lo = k * ln2Low;
      }
      x = hi - lo;
      c = hi - x - lo;
    } else if (hx < 0x3c900000) {
      const t = 1e300 + x;
      return x - (t - (1e300 + x));
    }
    const hfx = 0.5 * x,
      hxs = x * hfx,
      r1 =
        1 +
        hxs *
          (-3.33333333333331316428e-2 +
            hxs *
              (1.58730158725481460165e-3 +
                hxs *
                  (-7.93650757867487942473e-5 +
                    hxs * (4.00821782732936239552e-6 + hxs * -2.01099218183624371326e-7)))),
      t = 3 - r1 * hfx;
    let e = hxs * ((r1 - t) / (6 - x * t));
    if (k === 0) return x - (x * e - hxs);
    e = x * (e - c) - c;
    e -= hxs;
    if (k === -1) return 0.5 * (x - e) - 0.5;
    if (k === 1) return x < -0.25 ? -2 * (e - (x + 0.5)) : 1 + 2 * (x - e);
    if (k <= -2 || k > 56) {
      const y = 1 - (e - x);
      return withHigh(y, high(y) + (k << 20)) - 1;
    }
    let y: number;
    if (k < 20) {
      const t = withHigh(1, 0x3ff00000 - (0x200000 >> k));
      y = t - (e - x);
    } else {
      const t = withHigh(1, (0x3ff - k) << 20);
      y = x - (e + t);
      y += 1;
    }
    return withHigh(y, high(y) + (k << 20));
  }
  function sqlNativeSinh(x: number): number {
    const jx = high(x),
      ix = jx & 0x7fffffff;
    if (ix >= 0x7ff00000) return x + x;
    const h = jx < 0 ? -0.5 : 0.5;
    if (ix < 0x40360000) {
      if (ix < 0x3e300000 && 1e307 + x > 1) return x;
      const t = sqlNativeExpm1(Math.abs(x));
      return ix < 0x3ff00000 ? h * (2 * t - (t * t) / (t + 1)) : h * (t + t / (t + 1));
    }
    if (ix < 0x40862e42) return h * sqlNativeExp(Math.abs(x));
    if (ix < 0x408633ce || (ix === 0x408633ce && low(x) <= 0x8fb9f87d)) {
      const w = sqlNativeExp(0.5 * Math.abs(x)),
        t = h * w;
      return t * w;
    }
    return x * 1e307;
  }
  function sqlNativeCosh(x: number): number {
    const ix = high(x) & 0x7fffffff;
    if (ix >= 0x7ff00000) return x * x;
    if (ix < 0x3fd62e43) {
      const t = sqlNativeExpm1(Math.abs(x)),
        w = 1 + t;
      if (ix < 0x3c800000) return w;
      return 1 + (t * t) / (w + w);
    }
    if (ix < 0x40360000) {
      const t = sqlNativeExp(Math.abs(x));
      return 0.5 * t + 0.5 / t;
    }
    if (ix < 0x40862e42) return 0.5 * sqlNativeExp(Math.abs(x));
    if (ix < 0x408633ce || (ix === 0x408633ce && low(x) <= 0x8fb9f87d)) {
      const w = sqlNativeExp(0.5 * Math.abs(x)),
        t = 0.5 * w;
      return t * w;
    }
    return Infinity;
  }
  function sqlNativeTanh(x: number): number {
    const jx = high(x),
      ix = jx & 0x7fffffff;
    if (ix >= 0x7ff00000) return jx >= 0 ? 1 / x + 1 : 1 / x - 1;
    let z: number;
    if (ix < 0x40360000) {
      if (ix < 0x3c800000) return x * (1 + x);
      if (ix >= 0x3ff00000) {
        const t = sqlNativeExpm1(2 * Math.abs(x));
        z = 1 - 2 / (t + 2);
      } else {
        const t = sqlNativeExpm1(-2 * Math.abs(x));
        z = -t / (t + 2);
      }
    } else z = 1 - 1e-300;
    return jx >= 0 ? z : -z;
  }

  /** One implementation, with module-local word helpers in each SQL reader. */

  return { sqlNativeExpm1, sqlNativeSinh, sqlNativeCosh, sqlNativeTanh };
}
export const { sqlNativeExpm1, sqlNativeSinh, sqlNativeCosh, sqlNativeTanh } =
  createNativeHyperbolic({ sqlNativeExp });

export function sqlNativeHyperbolicFunctionSource(): string {
  return (
    'const {sqlNativeExpm1,sqlNativeSinh,sqlNativeCosh,sqlNativeTanh}=(' +
    createNativeHyperbolic.toString() +
    ')({sqlNativeExp:sqlNativeExp});'
  );
}
