import { describe, expect, it, vi } from 'vitest';
import {
  verifyLegacyCredential,
  legacyCredentialWork,
  MAX_LEGACY_DIGEST_ROUNDS,
  type LegacyCredentialInput,
} from './legacy-credentials';

const base: LegacyCredentialInput = {
  charset: 'UTF-8',
  userId: 'alice',
  password: 'password',
  digest: '5f4dcc3b5aa765d61d8327deb882cf99',
};
const check = (changes: Partial<LegacyCredentialInput> = {}) =>
  verifyLegacyCredential({ ...base, ...changes });

describe('S12 CP3A verify-only legacy credential adapter', () => {
  it('C3.1 absent and empty HashFormat use MD5;1;false; optional trailing defaults match Driver', () => {
    for (const format of [
      undefined,
      '',
      'MD5',
      'MD5;1',
      'MD5;1;false',
      'MD5;01;FALSE',
      'MD5;+1;false',
    ])
      expect(check({ format })).toBe('verified');
    expect(check({ password: 'wrong' })).toBe('incorrect');
  });
  // Fixed independently generated Python hashlib vectors, not adapter output.
  it.each([
    ['MD5', '5f4dcc3b5aa765d61d8327deb882cf99'],
    ['SHA', '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8'],
    ['SHA1', '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8'],
    ['SHA-1', '5baa61e4c9b93f3f0682250b6cf8331b7ee68fd8'],
    ['SHA-256', '5e884898da28047151d0e56f8dc6292773603d0d6aabbdd62a11ef721d1542d8'],
    [
      'SHA-384',
      'a8b64babd0aca91a59bdbb7761b421d4f2bb38280d3a75ba0f21f2bebc45583d446c598660c94ce680c47d19c30783a7',
    ],
    [
      'SHA-512',
      'b109f3bbbc244eb82441917ed06d618b9008dd09b3befd1b5e07394c706a8bb980b1d7785e5976ec049b46df5f1326af5a2ea6d103fd07c95385ffab0cacbc86',
    ],
  ])('C3.2 verifies %s and rejects a wrong password', (format, digest) => {
    expect(check({ format, digest })).toBe('verified');
    expect(check({ format, digest, password: 'different' })).toBe('incorrect');
  });
  // RFC 1319 appendix A: no dependency on OpenSSL's optional MD2 provider.
  it.each([
    ['a', '32ec01ec4a6dac72c0ab96fb34c0b5d1'],
    ['abc', 'da853b0d3f88d99b30283a69e6ded6bb'],
    ['message digest', 'ab4f496bfb2a530b219ff33031fe06b0'],
    ['abcdefghijklmnopqrstuvwxyz', '4e8ddff3650292ab5a4108c3aa47940b'],
    [
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
      'da33def2a42df13975352846c30338cd',
    ],
    [
      '12345678901234567890123456789012345678901234567890123456789012345678901234567890',
      'd5976f79d83d3a0dc9806c3c66f3efd8',
    ],
  ])('C3.2 portable MD2 RFC vector %s', (password, digest) => {
    expect(check({ format: 'MD2', password, digest })).toBe('verified');
    expect(check({ format: 'MD2', password: password + 'x', digest })).toBe('incorrect');
  });
  it('C3.3 hashes lowercase hex plus the exact user ID on EVERY round', () => {
    expect(
      check({
        format: 'SHA-256;3;TrUe',
        digest: 'a3c709a11923d5772afbd807de508e395fef2ffe345491a2e7cdcbfa0969861b',
      }),
    ).toBe('verified');
    expect(
      check({
        format: 'SHA-256;3;true',
        digest: 'a3c709a11923d5772afbd807de508e395fef2ffe345491a2e7cdcbfa0969861b',
      }),
    ).toBe('verified');
    expect(
      check({
        format: 'SHA-256;3;false',
        digest: 'e454ae1cc3ba6795d4423be232a1112845d954f3392df03818999573b5076c63',
      }),
    ).toBe('verified');
    expect(
      check({
        format: 'SHA-256;3;true',
        userId: 'Alice',
        digest: 'a3c709a11923d5772afbd807de508e395fef2ffe345491a2e7cdcbfa0969861b',
      }),
    ).toBe('incorrect');
    expect(
      check({
        format: 'SHA-256;3;false',
        digest: 'a3c709a11923d5772afbd807de508e395fef2ffe345491a2e7cdcbfa0969861b',
      }),
    ).toBe('incorrect');
  });
  it.each([
    ['UTF-8', '00a4d19fca4aa1a5e0f0a914887a7a5249eabd135f8727144d94a12744ecf83a'],
    ['WINDOWS-31J', 'ae1e5c9c6f20e482b7de1a6e0e5f67a3d4de817836b713257aab86db0f756c91'],
    ['UTF-16LE', '53bb4521c062a2f66d87d52e442149de723864202405c0bb056a119021d4c51c'],
    ['UTF-16BE', '26916f92618fc06d6d09d90085585cf639cf4dd011476f92be7f27363090b750'],
  ])('C3.4 explicit %s Japanese byte vector', (charset, digest) => {
    expect(check({ charset, format: 'SHA-256', password: '秘密のパスワード', digest })).toBe(
      'verified',
    );
    expect(check({ charset, format: 'SHA-256', password: '秘密のパスワード!', digest })).toBe(
      'incorrect',
    );
  });
  it('C3.4 explicit ISO-8859-1 differs from UTF-8; ASCII is not a replacement encoder', () => {
    const input = { password: 'café', digest: '961f50f6282239d09e48f812c1ca7276' };
    expect(check({ ...input, charset: 'ISO-8859-1' })).toBe('verified');
    expect(check({ ...input, charset: 'UTF-8' })).toBe('incorrect');
    expect(check({ ...input, charset: 'US-ASCII' })).toBe('reset-required');
    expect(check({ charset: 'US-ASCII' })).toBe('verified');
  });
  it.each(['', 'auto', 'default', 'Shift_JIS', 'cp932', 'UTF-16', 'garbage'])(
    'C3.4 never guesses ambiguous charset %j',
    (charset) => {
      expect(check({ charset })).toBe('reset-required');
    },
  );
  it('C3.4 rejects unpaired surrogates, unmappable and duplicate Windows-31J mappings', () => {
    for (const password of ['\ud800', '😀', '纊'])
      expect(check({ charset: 'WINDOWS-31J', password })).toBe('reset-required');
    expect(check({ charset: 'ISO-8859-1', password: '日本' })).toBe('reset-required');
  });
  it.each([
    'MD4',
    'SHA-3',
    'MD5;',
    'MD5;;true',
    ';1;false',
    'MD5;0;false',
    'MD5;-1;false',
    'MD5;1.1;false',
    'MD5;0000000;false',
    'MD5;10001;false',
    'MD5;100001;false',
    'MD5;999999999;false',
    'MD5;1;TRUE ',
    'MD5;1;yes',
    'MD5;1;false;extra',
    ' MD5;1;false',
  ])('C3.5 malformed/unsupported %j fails closed', (format) => {
    expect(check({ format })).toBe('reset-required');
  });
  it.each([
    '',
    'A'.repeat(32),
    'f'.repeat(31),
    'g'.repeat(32),
    'f'.repeat(33),
    ' ' + base.digest,
    base.digest + '\n',
  ])('C3.5 noncanonical digest shape %j fails closed', (digest) => {
    expect(check({ digest })).toBe('reset-required');
  });
  it('C3.5 returns no stored or computed material and never logs; input is unchanged', () => {
    const input = Object.freeze({ ...base });
    const log = vi.spyOn(console, 'log');
    const error = vi.spyOn(console, 'error');
    try {
      expect(verifyLegacyCredential(input)).toBe('verified');
      expect(check({ format: 'unsupported' })).toBe('reset-required');
      expect(input).toEqual(base);
      expect(log).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  });
  it('RV-S12-CP3-1102B-03 work is bounded and stored digest shape never selects the number of rounds', () => {
    expect(MAX_LEGACY_DIGEST_ROUNDS).toBe(10_000);
    const rounds = vi.spyOn(legacyCredentialWork, 'round');
    try {
      for (const digest of ['', 'not-a-digest', base.digest]) {
        rounds.mockClear();
        expect(check({ format: 'MD5;10000;false', digest })).not.toBe('verified');
        expect(rounds).toHaveBeenCalledTimes(10_000);
      }
      rounds.mockClear();
      expect(check({ format: 'MD2;10001;false' })).toBe('reset-required');
      expect(rounds).not.toHaveBeenCalled();
    } finally {
      rounds.mockRestore();
    }
  });
  it('C3.8 empty/oversized passwords cannot authenticate; missing IDs/charset never verify', () => {
    for (const password of ['', 'a'.repeat(1025)]) expect(check({ password })).toBe('incorrect');
    for (const userId of ['', 'a'.repeat(257)]) expect(check({ userId })).toBe('reset-required');
    expect(
      verifyLegacyCredential({ ...base, charset: undefined } as unknown as LegacyCredentialInput),
    ).toBe('reset-required');
  });
});
