import { createHash } from 'node:crypto';
import { expect, test } from 'vitest';
import facts from './host-java-charsets';
import reference from '../../../tests/fixtures/host-java-charsets-reference.json';
import { encodeJavaCharset } from './host-java-charset';
import { mailMessage } from './host-mail';

test('Java ISO-2022-JP wave dash is the standard JIS cell, not the WHATWG fullwidth tilde', () => {
  expect(encodeJavaCharset('\u301c', 'ISO-2022-JP').toString('hex')).toBe('1b244221411b2842');
  expect(() => encodeJavaCharset('\uff5e', 'ISO-2022-JP')).toThrow('not representable');
});
test('Shift_JIS and MS932/Windows-31J are different encoders, including aliases and extensions', () => {
  expect(encodeJavaCharset('\u301c\u2016\u2212', 'Shift_JIS').toString('hex')).toBe('81608161817c');
  expect(() => encodeJavaCharset('\uff5e', 'Shift_JIS')).toThrow('not representable');
  expect(encodeJavaCharset('\uff5e\u2225\uff0d\u2460\ue000', 'windows-31j').toString('hex')).toBe(
    '81608161817c8740f040',
  );
  expect(() => encodeJavaCharset('\u301c', 'windows-31j')).toThrow('not representable');
});
for (const charset of Object.keys(reference.charsets) as (keyof typeof reference.charsets)[]) {
  test(`${charset}: all encodable BMP characters and state transitions match the independent Java stream digest`, () => {
    const expected = reference.charsets[charset];
    const text = facts.tables[charset]
      .split(',')
      .map((entry) => String.fromCharCode(parseInt(entry.slice(0, 4), 16)))
      .join('');
    expect(text.length).toBe(expected.count);
    expect(createHash('sha256').update(encodeJavaCharset(text, charset)).digest('hex')).toBe(
      expected.allBmpSha256,
    );
  });
  test(`${charset}: independent Java sequence goldens, including unrepresentable characters`, () => {
    for (const sample of reference.charsets[charset].samples) {
      if (sample.hex === null)
        expect(() => encodeJavaCharset(sample.text, charset), sample.text).toThrow(
          'not representable',
        );
      else
        expect(encodeJavaCharset(sample.text, charset).toString('hex'), sample.text).toBe(
          sample.hex,
        );
    }
  });
}

test.each([
  ['ISO-2022-JP', '\u301c', '1b244221411b2842'],
  ['Shift_JIS', '\u301c', '8160'],
  ['MS932', '\uff5e\u2460', '81608740'],
  ['windows-31j', '\uff5e\u2460', '81608740'],
  ['EUC-JP', '\u301c\u4e02', 'a1c18fb0a1'],
  ['windows-1252', 'café €', '636166e92080'],
])(
  '%s subject/body/attachment name use independently specified Java bytes',
  (charset, text, hex) => {
    const { data } = mailMessage('a@example.test', 'b@example.test', '', text, text, charset, {
      name: text,
      bytes: Uint8Array.from([1]),
    });
    const subject = /Subject: =\?[^?]+\?B\?([^?]+)\?=/.exec(data)![1]!;
    const name = /filename="=\?[^?]+\?B\?([^?]+)\?=/.exec(data)![1]!;
    const body = /Content-Transfer-Encoding: base64\r\n\r\n([^\r]+)/.exec(data)![1]!;
    for (const part of [subject, body, name])
      expect(Buffer.from(part, 'base64').toString('hex')).toBe(hex);
  },
);
