import { createHash, randomInt } from 'node:crypto';
import type { ModelDocument } from '@xtea/model';
import { terminalHostError, webLimitRefusal } from './errors';

export const sessionMetadataMethods = [
  'getTableName',
  'getFieldName',
  'getFieldType',
  'getFieldSize',
  'getFieldDecimal',
  'getDigestedValue',
  'getRandomString',
  'decodeBase64StringToByteArray',
] as const;

const digestNames = new Map([
  ['MD2', 'md2'],
  ['MD5', 'md5'],
  ['SHA', 'sha1'],
  ['SHA1', 'sha1'],
  ['SHA-1', 'sha1'],
  ['SHA-224', 'sha224'],
  ['SHA-256', 'sha256'],
  ['SHA-384', 'sha384'],
  ['SHA-512', 'sha512'],
]);

function digest(value: unknown, algorithm?: unknown, expand?: unknown, salt?: unknown) {
  if (typeof algorithm !== 'string')
    throw terminalHostError(
      new Error('Webでは getDigestedValue の認証設定を使う形式は未対応です。'),
    );
  const hash = digestNames.get(algorithm.toUpperCase());
  if (!hash) return ''; // MessageDigest.getInstance: unknown algorithm.
  const rounds = expand === undefined ? 1 : Number(expand);
  if (!Number.isInteger(rounds) || rounds < -2147483648 || rounds > 1000)
    throw webLimitRefusal('ダイジェストの反復回数を確認してください（最大1000回）。');
  const suffix = salt === undefined ? '' : String(salt);
  let input = String(value);
  if (input.length > 65536 || suffix.length > 4096)
    throw webLimitRefusal('ダイジェストの入力サイズが上限を超えています。');
  try {
    for (let i = 0; i < Math.max(rounds, 1); i++)
      input = createHash(hash)
        .update(input + suffix, 'utf8')
        .digest('hex');
    return input;
  } catch (error) {
    throw terminalHostError(
      new Error('Webではこのダイジェストを実行できません: ' + algorithm, { cause: error }),
    );
  }
}

function randomString(input: unknown, alphabet: unknown) {
  const length = Number(input);
  if (!Number.isInteger(length) || length < 0) throw new RangeError('文字列の長さが不正です。');
  if (length > 4096) throw webLimitRefusal('ランダム文字列の長さは4096文字までです。');
  if (!length) return '';
  // The ordinary use takes an explicit alphabet. Commons Lang's unrestricted
  // and surrogate-pair modes need separate compatibility, not JS code points.
  if (typeof alphabet !== 'string' || /[\uD800-\uDFFF]/.test(alphabet))
    throw terminalHostError(
      new Error('Webのランダム文字列には BMP の文字集合を指定してください。'),
    );
  if (!alphabet.length) throw new RangeError('ランダム文字列の文字集合が空です。');
  let result = '';
  for (let i = 0; i < length; i++) result += alphabet[randomInt(alphabet.length)];
  return result;
}

export function sessionMetadataApi(document: ModelDocument) {
  const table = (id: unknown) => document.tables.find((entry) => entry.id === id);
  const field = (id: unknown, fieldId: unknown) =>
    table(id)?.fields.find((entry) => entry.id === fieldId);
  return {
    getTableName: (id) => table(id)?.name ?? '',
    getFieldName: (id, key) => field(id, key)?.name ?? '',
    getFieldType: (id, key) => field(id, key)?.type ?? '',
    getFieldSize: (id, key) => field(id, key)?.size.toString() ?? '',
    getFieldDecimal: (id, key) => field(id, key)?.scale.toString() ?? '',
    getDigestedValue: digest,
    getRandomString: randomString,
    // Commons Codec's decoder ignores junk, accepts URL-safe input and stops
    // at the first padding character. Normalize before entering the byte bridge.
    decodeBase64StringToByteArray: (value) => {
      if (typeof value !== 'string') return null;
      if (value.length > 1024 * 1024) throw webLimitRefusal('Base64入力が1 MiBを超えています。');
      return Buffer.from(
        value.split('=', 1)[0]!.replace(/[^A-Za-z0-9+/_-]/g, ''),
        'base64',
      ).toString('base64');
    },
  } satisfies Record<(typeof sessionMetadataMethods)[number], (...args: unknown[]) => unknown>;
}
