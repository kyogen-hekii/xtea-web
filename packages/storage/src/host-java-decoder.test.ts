import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import facts from './host-java-decoders';
import reference from '../../../tests/fixtures/host-java-decoders-reference.json';
import { decodeJavaCharset, canonicalJavaCharset, type Charset } from './host-java-charset';

test('Java Charset aliases do not inherit WHATWG merging of Japanese and Latin-1 codecs', () => {
  expect(canonicalJavaCharset('csShiftJIS')).toBe('Shift_JIS');
  expect(canonicalJavaCharset('MS932')).toBe('windows-31j');
  expect(canonicalJavaCharset('ISO8859_1')).toBe('ISO-8859-1');
  expect(canonicalJavaCharset('UnicodeBigUnmarked')).toBe('UTF-16BE');
  expect(canonicalJavaCharset('unsupported')).toBeUndefined();
  expect(canonicalJavaCharset('__proto__')).toBeUndefined();
});
test('RV03 MS932 decoder chooses fullwidth cent, not the encoder alias', () => {
  expect(decodeJavaCharset(Buffer.from('8191', 'hex'), 'windows-31j')).toBe('\uFFE0');
});
test('RV03 ISO-2022-JP Roman state includes ASCII letters and yen', () => {
  expect(decodeJavaCharset(Buffer.from('1b284a415c1b2842', 'hex'), 'ISO-2022-JP')).toBe('A¥');
});
for (const charset of Object.keys(reference.charsets) as Charset[]) {
  test(`${charset} actual Java decoder byte samples and invalid input`, () => {
    for (const sample of reference.charsets[charset].samples) {
      if (sample.text === null)
        expect(
          () => decodeJavaCharset(Buffer.from(sample.hex, 'hex'), charset),
          sample.hex,
        ).toThrow('Invalid');
      else
        expect(decodeJavaCharset(Buffer.from(sample.hex, 'hex'), charset), sample.hex).toBe(
          sample.text,
        );
    }
  });
  test(`${charset} entire legal token stream matches independent Java decoding digest`, () => {
    const prefixes: Record<string, string> = {
      ascii: '1b2842',
      roman: '1b284a',
      kana: '1b2849',
      jis: '1b2442',
      jis78: '1b2440',
      jis212: '1b242844',
    };
    const chunks = facts.tables[charset].split(',').map((entry) => {
      const key = entry.split(':')[0]!;
      const slash = key.indexOf('/');
      return Buffer.from(
        slash < 0 ? key : prefixes[key.slice(0, slash)] + key.slice(slash + 1) + '1b2842',
        'hex',
      );
    });
    expect(chunks).toHaveLength(reference.charsets[charset].count);
    const decoded = decodeJavaCharset(Buffer.concat(chunks), charset);
    expect(createHash('sha256').update(decoded, 'utf8').digest('hex')).toBe(
      reference.charsets[charset].streamUtf8Sha256,
    );
  });
}
