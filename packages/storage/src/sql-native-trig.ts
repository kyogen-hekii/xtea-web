/** Closed serialization boundary: runtime dependencies are explicit parameters. */
function createNativeTrig() {
  /** @license
   * Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
   * Developed at SunSoft, a Sun Microsystems, Inc. business.
   * Permission to use, copy, modify, and distribute this
   * software is freely granted, provided that this notice
   * is preserved.
   *
   * TypeScript ports of Netlib fdlibm s_sin.c/s_cos.c/s_tan.c, k_sin.c,
   * k_cos.c, e_rem_pio2.c and k_rem_pio2.c. Tangent kernel notice:
   * Copyright 2004 Sun Microsystems, Inc. All Rights Reserved.
   * Permission to use, copy, modify, and distribute this
   * software is freely granted, provided that this notice
   * is preserved.
   *
   * Full binary64 argument reduction, including huge inputs; no rounded-PI
   * remainder or host trigonometry. The rem kernel retains only prec=2, the
   * sole mode invoked by e_rem_pio2 for binary64. Its scalbn operands/results
   * stay normal and powers of two are exact. All work arrays/buffers are local.
   */
  function high(x: number): number {
    const w = new DataView(new ArrayBuffer(8));
    w.setFloat64(0, x, false);
    return w.getInt32(0, false);
  }
  function low(x: number): number {
    const w = new DataView(new ArrayBuffer(8));
    w.setFloat64(0, x, false);
    return w.getUint32(4, false);
  }
  function withHigh(x: number, word: number): number {
    const w = new DataView(new ArrayBuffer(8));
    w.setFloat64(0, x, false);
    w.setInt32(0, word, false);
    return w.getFloat64(0, false);
  }
  function clearLow(x: number): number {
    const w = new DataView(new ArrayBuffer(8));
    w.setFloat64(0, x, false);
    w.setUint32(4, 0, false);
    return w.getFloat64(0, false);
  }
  const twoOverPi = [
    0xa2f983, 0x6e4e44, 0x1529fc, 0x2757d1, 0xf534dd, 0xc0db62, 0x95993c, 0x439041, 0xfe5163,
    0xabdebb, 0xc561b7, 0x246e3a, 0x424dd2, 0xe00649, 0x2eea09, 0xd1921c, 0xfe1deb, 0x1cb129,
    0xa73ee8, 0x8235f5, 0x2ebb44, 0x84e99c, 0x7026b4, 0x5f7e41, 0x3991d6, 0x398353, 0x39f49c,
    0x845f8b, 0xbdf928, 0x3b1ff8, 0x97ffde, 0x05980f, 0xef2f11, 0x8b5a0a, 0x6d1f6d, 0x367ecf,
    0x27cb09, 0xb74f46, 0x3f669e, 0x5fea2d, 0x7527ba, 0xc7ebe5, 0xf17b3d, 0x0739f7, 0x8a5292,
    0xea6bfb, 0x5fb11f, 0x8d5d08, 0x560330, 0x46fc7b, 0x6babf0, 0xcfbc20, 0x9af436, 0x1da9e3,
    0x91615e, 0xe61b08, 0x659985, 0x5f14a0, 0x68408d, 0xffd880, 0x4d7327, 0x310606, 0x1556ca,
    0x73a8c9, 0x60e27b, 0xc08c6b,
  ];
  const npio2High = [
    0x3ff921fb, 0x400921fb, 0x4012d97c, 0x401921fb, 0x401f6a7a, 0x4022d97c, 0x4025fdbb, 0x402921fb,
    0x402c463a, 0x402f6a7a, 0x4031475c, 0x4032d97c, 0x40346b9c, 0x4035fdbb, 0x40378fdb, 0x403921fb,
    0x403ab41b, 0x403c463a, 0x403dd85a, 0x403f6a7a, 0x40407e4c, 0x4041475c, 0x4042106c, 0x4042d97c,
    0x4043a28c, 0x40446b9c, 0x404534ac, 0x4045fdbb, 0x4046c6cb, 0x40478fdb, 0x404858eb, 0x404921fb,
  ];
  const piOverTwo = [
    1.57079625129699707031, 7.54978941586159635335e-8, 5.39030252995776476554e-15,
    3.28200341580791294123e-22, 1.27065575308067607349e-29, 1.22933308981111328932e-36,
    2.73370053816464559624e-44, 2.16741683877804819444e-51,
  ];
  /** Returns [quadrant mod 8, high remainder, low remainder]. */
  function kernelRem(x: number[], e0: number): [number, number, number] {
    const jk = 4,
      jp = jk,
      jx = x.length - 1,
      jv = Math.max(0, Math.trunc((e0 - 3) / 24)),
      two24 = 16777216,
      twon24 = 5.9604644775390625e-8;
    let q0 = e0 - 24 * (jv + 1);
    const f: number[] = [],
      q: number[] = [],
      iq: number[] = [],
      fq: number[] = [];
    for (let i = 0, j = jv - jx; i <= jx + jk; i++, j++) f[i] = j < 0 ? 0 : twoOverPi[j]!;
    for (let i = 0; i <= jk; i++) {
      let fw = 0;
      for (let j = 0; j <= jx; j++) fw += x[j]! * f[jx + i - j]!;
      q[i] = fw;
    }
    let jz = jk,
      z: number,
      n: number,
      ih: number;
    while (true) {
      z = q[jz]!;
      for (let i = 0, j = jz; j > 0; i++, j--) {
        const fw = Math.trunc(twon24 * z);
        iq[i] = Math.trunc(z - two24 * fw);
        z = q[j - 1]! + fw;
      }
      z *= 2 ** q0;
      z -= 8 * Math.floor(z * 0.125);
      n = Math.trunc(z);
      z -= n;
      ih = 0;
      if (q0 > 0) {
        const i = iq[jz - 1]! >> (24 - q0);
        n += i;
        iq[jz - 1]! -= i << (24 - q0);
        ih = iq[jz - 1]! >> (23 - q0);
      } else if (q0 === 0) ih = iq[jz - 1]! >> 23;
      else if (z >= 0.5) ih = 2;
      if (ih > 0) {
        n++;
        let carry = 0;
        for (let i = 0; i < jz; i++) {
          const j = iq[i]!;
          if (carry === 0) {
            if (j !== 0) {
              carry = 1;
              iq[i] = 0x1000000 - j;
            }
          } else iq[i] = 0xffffff - j;
        }
        if (q0 === 1) iq[jz - 1]! &= 0x7fffff;
        else if (q0 === 2) iq[jz - 1]! &= 0x3fffff;
        if (ih === 2) {
          z = 1 - z;
          if (carry !== 0) z -= 2 ** q0;
        }
      }
      if (z === 0) {
        let j = 0;
        for (let i = jz - 1; i >= jk; i--) j |= iq[i]!;
        if (j === 0) {
          let k = 1;
          while (iq[jk - k] === 0) k++;
          for (let i = jz + 1; i <= jz + k; i++) {
            f[jx + i] = twoOverPi[jv + i]!;
            let fw = 0;
            for (let j = 0; j <= jx; j++) fw += x[j]! * f[jx + i - j]!;
            q[i] = fw;
          }
          jz += k;
          continue;
        }
      }
      break;
    }
    if (z === 0) {
      jz--;
      q0 -= 24;
      while (iq[jz] === 0) {
        jz--;
        q0 -= 24;
      }
    } else {
      z *= 2 ** -q0;
      if (z >= two24) {
        const fw = Math.trunc(twon24 * z);
        iq[jz] = Math.trunc(z - two24 * fw);
        jz++;
        q0 += 24;
        iq[jz] = fw;
      } else iq[jz] = Math.trunc(z);
    }
    let fw = 2 ** q0;
    for (let i = jz; i >= 0; i--) {
      q[i] = fw * iq[i]!;
      fw *= twon24;
    }
    for (let i = jz; i >= 0; i--) {
      fw = 0;
      for (let k = 0; k <= jp && k <= jz - i; k++) fw += piOverTwo[k]! * q[i + k]!;
      fq[jz - i] = fw;
    }
    fw = 0;
    for (let i = jz; i >= 0; i--) fw += fq[i]!;
    const y0 = ih === 0 ? fw : -fw;
    fw = fq[0]! - fw;
    for (let i = 1; i <= jz; i++) fw += fq[i]!;
    return [n & 7, y0, ih === 0 ? fw : -fw];
  }
  function remPiOverTwo(x: number): [number, number, number] {
    const hx = high(x),
      ix = hx & 0x7fffffff,
      p1 = 1.57079632673412561417,
      p1t = 6.07710050650619224932e-11,
      p2 = 6.0771005063039659766e-11,
      p2t = 2.02226624879595063154e-21,
      p3 = 2.0222662487111664558e-21,
      p3t = 8.47842766036889956997e-32;
    if (ix <= 0x3fe921fb) return [0, x, 0];
    if (ix < 0x4002d97c) {
      if (hx > 0) {
        let z = x - p1;
        if (ix !== 0x3ff921fb) {
          const y0 = z - p1t;
          return [1, y0, z - y0 - p1t];
        }
        z -= p2;
        const y0 = z - p2t;
        return [1, y0, z - y0 - p2t];
      }
      let z = x + p1;
      if (ix !== 0x3ff921fb) {
        const y0 = z + p1t;
        return [-1, y0, z - y0 + p1t];
      }
      z += p2;
      const y0 = z + p2t;
      return [-1, y0, z - y0 + p2t];
    }
    if (ix <= 0x413921fb) {
      let t = Math.abs(x);
      const n = Math.trunc(t * 6.36619772367581382433e-1 + 0.5),
        fn = n;
      let r = t - fn * p1,
        w = fn * p1t,
        y0 = r - w;
      if (!(n < 32 && ix !== npio2High[n - 1])) {
        const j = ix >> 20;
        let i = j - ((high(y0) >> 20) & 0x7ff);
        if (i > 16) {
          t = r;
          w = fn * p2;
          r = t - w;
          w = fn * p2t - (t - r - w);
          y0 = r - w;
          i = j - ((high(y0) >> 20) & 0x7ff);
          if (i > 49) {
            t = r;
            w = fn * p3;
            r = t - w;
            w = fn * p3t - (t - r - w);
            y0 = r - w;
          }
        }
      }
      const y1 = r - y0 - w;
      return hx < 0 ? [-n, -y0, -y1] : [n, y0, y1];
    }
    if (ix >= 0x7ff00000) return [0, x - x, x - x];
    const e0 = (ix >> 20) - 1046;
    let z = withHigh(x, ix - (e0 << 20));
    const tx: number[] = [];
    for (let i = 0; i < 2; i++) {
      tx[i] = Math.trunc(z);
      z = (z - tx[i]!) * 16777216;
    }
    tx[2] = z;
    while (tx.at(-1) === 0) tx.pop();
    const [n, y0, y1] = kernelRem(tx, e0);
    return hx < 0 ? [-n, -y0, -y1] : [n, y0, y1];
  }
  function kernelSin(x: number, y: number, tail: boolean): number {
    if ((high(x) & 0x7fffffff) < 0x3e400000 && Math.trunc(x) === 0) return x;
    const z = x * x,
      v = z * x,
      s1 = -1.66666666666666324348e-1,
      r =
        8.33333333332248946124e-3 +
        z *
          (-1.98412698298579493134e-4 +
            z *
              (2.75573137070700676789e-6 +
                z * (-2.50507602534068634195e-8 + z * 1.58969099521155010221e-10)));
    return tail ? x - (z * (0.5 * y - v * r) - y - v * s1) : x + v * (s1 + z * r);
  }
  function kernelCos(x: number, y: number): number {
    const ix = high(x) & 0x7fffffff;
    if (ix < 0x3e400000 && Math.trunc(x) === 0) return 1;
    const z = x * x,
      r =
        z *
        (4.16666666666666019037e-2 +
          z *
            (-1.38888888888741095749e-3 +
              z *
                (2.48015872894767294178e-5 +
                  z *
                    (-2.75573143513906633035e-7 +
                      z * (2.0875723212981748279e-9 + z * -1.13596475577881948265e-11)))));
    if (ix < 0x3fd33333) return 1 - (0.5 * z - (z * r - x * y));
    const qx = ix > 0x3fe90000 ? 0.28125 : clearLow(withHigh(0, ix - 0x00200000)),
      hz = 0.5 * z - qx,
      a = 1 - qx;
    return a - (hz - (z * r - x * y));
  }
  function kernelTan(input: number, tail: number, iy: number): number {
    let x = input,
      y = tail;
    const hx = high(x),
      ix = hx & 0x7fffffff,
      t = [
        3.33333333333334091986e-1, 1.33333333333201242699e-1, 5.39682539762260521377e-2,
        2.18694882948595424599e-2, 8.86323982359930005737e-3, 3.59207910759131235356e-3,
        1.45620945432529025516e-3, 5.88041240820264096874e-4, 2.46463134818469906812e-4,
        7.817944429395570923e-5, 7.14072491382608190305e-5, -1.85586374855275456654e-5,
        2.59073051863633712884e-5,
      ];
    if (ix < 0x3e300000 && Math.trunc(x) === 0) {
      if ((ix | low(x) | (iy + 1)) === 0) return 1 / Math.abs(x);
      if (iy === 1) return x;
      const w = x + y,
        z = clearLow(w),
        v = y - (z - x),
        a = -1 / w,
        t = clearLow(a),
        s = 1 + t * z;
      return t + a * (s + t * v);
    }
    if (ix >= 0x3fe59428) {
      if (hx < 0) {
        x = -x;
        y = -y;
      }
      const z = 7.85398163397448278999e-1 - x,
        w = 3.06161699786838301793e-17 - y;
      x = z + w;
      y = 0;
    }
    const z = x * x,
      w0 = z * z;
    let r = t[1]! + w0 * (t[3]! + w0 * (t[5]! + w0 * (t[7]! + w0 * (t[9]! + w0 * t[11]!))));
    const v =
        z * (t[2]! + w0 * (t[4]! + w0 * (t[6]! + w0 * (t[8]! + w0 * (t[10]! + w0 * t[12]!))))),
      s0 = z * x;
    r = y + z * (s0 * (r + v) + y);
    r += t[0]! * s0;
    const w = x + r;
    if (ix >= 0x3fe59428) return (1 - ((hx >> 30) & 2)) * (iy - 2 * (x - ((w * w) / (w + iy) - r)));
    if (iy === 1) return w;
    const zh = clearLow(w),
      vr = r - (zh - x),
      a = -1 / w,
      th = clearLow(a),
      s = 1 + th * zh;
    return th + a * (s + th * vr);
  }
  function sqlNativeSin(x: number): number {
    const ix = high(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) return kernelSin(x, 0, false);
    if (ix >= 0x7ff00000) return x - x;
    const [n, hi, lo] = remPiOverTwo(x);
    switch (n & 3) {
      case 0:
        return kernelSin(hi, lo, true);
      case 1:
        return kernelCos(hi, lo);
      case 2:
        return -kernelSin(hi, lo, true);
      default:
        return -kernelCos(hi, lo);
    }
  }
  function sqlNativeCos(x: number): number {
    const ix = high(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) return kernelCos(x, 0);
    if (ix >= 0x7ff00000) return x - x;
    const [n, hi, lo] = remPiOverTwo(x);
    switch (n & 3) {
      case 0:
        return kernelCos(hi, lo);
      case 1:
        return -kernelSin(hi, lo, true);
      case 2:
        return -kernelCos(hi, lo);
      default:
        return kernelSin(hi, lo, true);
    }
  }
  function sqlNativeTan(x: number): number {
    const ix = high(x) & 0x7fffffff;
    if (ix <= 0x3fe921fb) return kernelTan(x, 0, 1);
    if (ix >= 0x7ff00000) return x - x;
    const [n, hi, lo] = remPiOverTwo(x);
    return kernelTan(hi, lo, 1 - ((n & 1) << 1));
  }
  const sqlNativeCot = (x: number): number => 1 / sqlNativeTan(x);

  /** Catalog-owned closure for isolated SQL readers; no copied math executor. */

  return { sqlNativeSin, sqlNativeCos, sqlNativeTan, sqlNativeCot };
}
export const { sqlNativeSin, sqlNativeCos, sqlNativeTan, sqlNativeCot } = createNativeTrig();

export function sqlNativeTrigFunctionSource(): string {
  return (
    'const {sqlNativeSin,sqlNativeCos,sqlNativeTan,sqlNativeCot}=(' +
    createNativeTrig.toString() +
    ')();'
  );
}
