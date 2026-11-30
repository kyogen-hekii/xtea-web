import { createHash, getHashes, randomInt } from 'node:crypto';
import type { ModelDocument } from '@xtea/model';
import { terminalHostError, webLimitRefusal } from './errors';
import { md2 } from './application-md2';
import { canonicalJavaCharset, javaStringBytes } from './host-java-charset';

export const sessionSystemMethods = [
  'getDigestedValue',
  'getDigestedValueForUser',
  'getRandomString',
  'getSystemProperty',
  '__encodeJavaString',
];

const defaultCharset = 'UTF-8';

// A public compatibility view, not a filter over process.env or the imported
// System attributes. Paths, JDBC URLs, accounts and passwords never enter it.
const hostFormat = new Intl.DateTimeFormat().resolvedOptions();
const hostLocale = new Intl.Locale(hostFormat.locale);
const publicProperties = {
  'user.language': hostLocale.language,
  'user.country': hostLocale.region ?? '',
  'user.script': hostLocale.script ?? '',
  'user.timezone': hostFormat.timeZone,
  'file.encoding': defaultCharset,
  'line.separator': process.platform === 'win32' ? '\r\n' : '\n',
  'file.separator': process.platform === 'win32' ? '\\' : '/',
  'path.separator': process.platform === 'win32' ? ';' : ':',
  'os.name': ({ win32: 'Windows', darwin: 'Mac OS X', linux: 'Linux' } as const)[
    process.platform as 'win32' | 'darwin' | 'linux'
  ],
  'os.arch': ({ x64: 'amd64', arm64: 'aarch64', ia32: 'x86' } as const)[
    process.arch as 'x64' | 'arm64' | 'ia32'
  ],
};

const algorithms = new Map(
  Object.entries({
    MD2: 'md2',
    MD5: 'md5',
    SHA: 'sha1',
    SHA1: 'sha1',
    'SHA-1': 'sha1',
    'SHA-224': 'sha224',
    'SHA-256': 'sha256',
    'SHA-384': 'sha384',
    'SHA-512': 'sha512',
    'SHA-512/224': 'sha512-224',
    'SHA-512/256': 'sha512-256',
    'SHA3-224': 'sha3-224',
    'SHA3-256': 'sha3-256',
    'SHA3-384': 'sha3-384',
    'SHA3-512': 'sha3-512',
    SHA224: 'sha224',
    SHA256: 'sha256',
    SHA384: 'sha384',
    SHA512: 'sha512',
    'SHA512/224': 'sha512-224',
    'SHA512/256': 'sha512-256',
    '1.2.840.113549.2.2': 'md2',
    '1.2.840.113549.2.5': 'md5',
    '1.3.14.3.2.26': 'sha1',
    '2.16.840.1.101.3.4.2.1': 'sha256',
    '2.16.840.1.101.3.4.2.2': 'sha384',
    '2.16.840.1.101.3.4.2.3': 'sha512',
    '2.16.840.1.101.3.4.2.4': 'sha224',
    '2.16.840.1.101.3.4.2.5': 'sha512-224',
    '2.16.840.1.101.3.4.2.6': 'sha512-256',
    '2.16.840.1.101.3.4.2.7': 'sha3-224',
    '2.16.840.1.101.3.4.2.8': 'sha3-256',
    '2.16.840.1.101.3.4.2.9': 'sha3-384',
    '2.16.840.1.101.3.4.2.10': 'sha3-512',
  }),
);
const available = new Set(getHashes());
const text = (value: unknown) => (value === null ? 'null' : String(value));
function digest(value: unknown, name: unknown, expand: unknown = 1, salt: unknown = '') {
  if (
    typeof name !== 'string' ||
    (value !== null && typeof value !== 'string') ||
    (salt !== null && typeof salt !== 'string') ||
    typeof expand !== 'number'
  )
    throw terminalHostError(new Error('ダイジェストの引数を確認してください。'));
  const algorithm = algorithms.get(name.toUpperCase().replace(/^OID\./, ''));
  if (!algorithm) return ''; // Source's NoSuchAlgorithmException branch.
  if (algorithm !== 'md2' && !available.has(algorithm))
    throw terminalHostError(new Error('このダイジェスト方式は実行環境で利用できません。'));
  const rounds = expand;
  if (!Number.isInteger(rounds) || rounds < -2147483648 || rounds > 2147483647)
    throw terminalHostError(new Error('ダイジェストの反復回数は32ビット整数で指定してください。'));
  const suffix = text(salt);
  let result = text(value);
  // Java calculates int (expand - 1); INT_MIN would schedule 2^31 rounds.
  const count = rounds === -2147483648 ? 2147483648 : Math.max(1, rounds);
  if (count > 10000 || (Math.max(result.length, 128) + suffix.length) * count > 4 * 1024 * 1024)
    throw webLimitRefusal('ダイジェストの入力・反復回数が上限を超えています。');
  for (let i = 0; i < count; i++) {
    const bytes = javaStringBytes(result + suffix, defaultCharset)!;
    result = algorithm === 'md2' ? md2(bytes) : createHash(algorithm).update(bytes).digest('hex');
  }
  return result;
}

export function sessionSystemApi(document: ModelDocument, userId: string) {
  function userDigest(user: unknown, value: unknown) {
    const [algorithm = 'MD5', count = '1', salted = 'false'] = (
      document.attributes.HashFormat ?? ''
    )
      .split(';')
      .filter(Boolean);
    const parsed = /^[+-]?\d+$/.test(count) ? Number(count) : NaN;
    const valid = Number.isInteger(parsed) && parsed >= -2147483648 && parsed <= 2147483647;
    return digest(
      value,
      algorithm,
      valid ? parsed : 1,
      valid && salted.toLowerCase() === 'true' ? user : '',
    );
  }
  return {
    __encodeJavaString: (value: unknown, charset: unknown) => {
      if (typeof value !== 'string' || typeof charset !== 'string')
        throw terminalHostError(new Error('String.getBytes requires a string and charset name.'));
      if (value.length > 256 * 1024 || charset.length > 128)
        throw webLimitRefusal('String.getBytes input limit.');
      if (!canonicalJavaCharset(charset)) return { unsupported: true };
      try {
        const bytes = javaStringBytes(value, charset);
        if (bytes) return { bytes: bytes.toString('base64') };
      } catch {
        throw terminalHostError(
          new Error('String.getBytes: unavailable Java charset replacement.'),
        );
      }
      throw terminalHostError(new Error('String.getBytes: Java charset provider is unavailable.'));
    },
    getDigestedValue: (value: unknown, ...args: unknown[]) => {
      if (!args.length) return userDigest(userId, value);
      if (args.length !== 1 && args.length !== 3)
        throw new Error('ダイジェストの引数を確認してください。');
      return args.length === 1 ? digest(value, args[0]) : digest(value, args[0], args[1], args[2]);
    },
    getDigestedValueForUser: (...args: unknown[]) => {
      if (args.length === 1) return userDigest(userId, args[0]);
      if (args.length === 2) return userDigest(args[0], args[1]);
      throw new Error('ダイジェストの引数を確認してください。');
    },
    getRandomString: (length: unknown, characters: unknown) => {
      if (typeof length !== 'number' || !Number.isInteger(length) || length < 0)
        throw new Error('ランダム文字列の長さは非負の整数で指定してください。');
      if (!length) return '';
      if (length > 32768) throw webLimitRefusal('ランダム文字列の長さが上限を超えています。');
      if (characters != null && typeof characters !== 'string')
        throw new Error('ランダム文字列に使用する文字を指定してください。');
      if ((characters?.length ?? 0) > 65536)
        throw webLimitRefusal('ランダム文字列の文字集合が上限を超えています。');
      // Commons Lang 2.6 selects UTF-16 units from right to left. For a
      // surrogate it supplies the other unit, even outside an explicit alphabet.
      const alphabet = characters?.replace(/[\udb80-\udbff]/g, '');
      const singles = alphabet?.replace(/[\ud800-\udfff]/g, '');
      if (alphabet === '' || (length % 2 && singles === ''))
        throw terminalHostError(
          new Error('指定された文字集合ではランダム文字列を生成できません。'),
        );
      const chunks: string[] = [];
      for (let left = length; left > 0;) {
        const pool = left === 1 ? singles : alphabet;
        const code =
          pool === undefined
            ? randomInt(0x7fffffff) & 0xffff
            : pool.charCodeAt(randomInt(pool.length));
        if (code >= 0xdb80 && code <= 0xdbff) continue;
        if (code >= 0xd800 && code <= 0xdfff) {
          if (left === 1) continue;
          chunks.push(
            code < 0xdc00
              ? String.fromCharCode(code, 0xdc00 + randomInt(128))
              : String.fromCharCode(0xd800 + randomInt(128), code),
          );
          left -= 2;
        } else {
          chunks.push(String.fromCharCode(code));
          left--;
        }
      }
      return chunks.reverse().join('');
    },
    getSystemProperty: (key: unknown) => {
      if (typeof key === 'string' && Object.hasOwn(publicProperties, key)) {
        const value = publicProperties[key as keyof typeof publicProperties];
        if (value !== undefined) return value;
      }
      throw terminalHostError(new Error('このシステムプロパティはWebの公開対象ではありません。'));
    },
  };
}
