import observations from './host-java-charsets';
import decoderObservations from './host-java-decoders';

export type Charset = keyof typeof observations.tables;
const maps = new Map<Charset, Map<string, Buffer>>();
function mapping(charset: Charset) {
  let map = maps.get(charset);
  if (!map) {
    map = new Map(
      observations.tables[charset].split(',').map((entry) => {
        const [code, hex] = entry.split(':');
        return [String.fromCharCode(parseInt(code!, 16)), Buffer.from(hex!, 'hex')];
      }),
    );
    maps.set(charset, map);
  }
  return map;
}
/** Encoder observations, not a decoder inversion: JIS, Windows-31J and EUC-JP
 * have different Unicode aliases and duplicate-byte preferences in Java 8.
 * ISO-2022-JP also has Roman and halfwidth-kana states. Normal use needs no JVM. */
export function encodeJavaCharset(text: string, charset: Charset): Buffer {
  const map = mapping(charset);
  const chunks: Buffer[] = [];
  let state = '1b2842'; // ASCII
  for (const char of text) {
    const bytes = map.get(char);
    if (!bytes) throw new Error('Character is not representable in ' + charset + '.');
    if (charset !== 'ISO-2022-JP') {
      chunks.push(bytes);
      continue;
    }
    const escaped = bytes.length >= 7 && bytes[0] === 27;
    const nextState = escaped ? bytes.subarray(0, 3).toString('hex') : '1b2842';
    if (state !== nextState) chunks.push(Buffer.from(nextState, 'hex'));
    state = nextState;
    chunks.push(escaped ? bytes.subarray(3, -3) : bytes);
  }
  if (state !== '1b2842') chunks.push(Buffer.from('1b2842', 'hex'));
  return Buffer.concat(chunks);
}

/** Actual Charset aliases, not WHATWG labels that merge Shift_JIS with MS932
 * or ISO-8859-1 with Windows-1252. Unknown names stay unsupported visibly. */
export function canonicalJavaCharset(name: string): string | undefined {
  const key = name.toLowerCase();
  const aliases: Record<string, string> = decoderObservations.aliases;
  return Object.hasOwn(aliases, key) ? aliases[key] : undefined;
}
/** String.getBytes uses Java replacement for the common stateless encoders.
 * Do not guess the state-dependent replacement of legacy Japanese encoders. */
export function javaStringBytes(text: string, charset: string): Buffer | undefined {
  const name = canonicalJavaCharset(charset);
  if (!name) return undefined;
  switch (name) {
    case 'UTF-8':
      return Buffer.from(text.replace(/[\uD800-\uDFFF]/gu, '?'));
    case 'UTF-16':
    case 'UTF-16BE':
    case 'UTF-16LE': {
      const clean = text.replace(/[\uD800-\uDFFF]/gu, '\uFFFD');
      const bytes = Buffer.from(name === 'UTF-16' && clean ? '\uFEFF' + clean : clean, 'utf16le');
      return name === 'UTF-16LE' ? bytes : bytes.swap16();
    }
    case 'US-ASCII':
    case 'ISO-8859-1':
      return Buffer.from(
        text.replace(name === 'US-ASCII' ? /[\u0080-\u{10FFFF}]/gu : /[\u0100-\u{10FFFF}]/gu, '?'),
        'latin1',
      );
  }
  return Object.hasOwn(observations.tables, name)
    ? encodeJavaCharset(text, name as Charset)
    : undefined;
}

const decoders = new Map<Charset, Map<string, string>>();
/** Actual Java decoder observations: duplicate byte spellings and decode-side
 * Unicode choices are independent of the unchanged S26 encoder observations. */
export function decodeJavaCharset(bytes: Buffer, charset: Charset): string {
  let table = decoders.get(charset);
  if (!table) {
    table = new Map(
      decoderObservations.tables[charset].split(',').map((entry) => {
        const [key, code] = entry.split(':');
        return [key!, String.fromCharCode(parseInt(code!, 16))];
      }),
    );
    decoders.set(charset, table);
  }
  const iso = charset === 'ISO-2022-JP';
  let result = '',
    state = 'ascii',
    previous = 'ascii';
  for (let index = 0; index < bytes.length;) {
    if (iso && bytes[index] === 27) {
      const escape = bytes.subarray(index, index + 3).toString('hex');
      const next = (
        {
          '1b2842': 'ascii',
          '1b284a': 'roman',
          '1b2849': 'kana',
          '1b2440': 'jis78',
          '1b2442': 'jis',
        } as Record<string, string>
      )[escape];
      if (!next) throw new Error('Invalid ISO-2022-JP response.');
      state = next;
      index += 3;
      continue;
    }
    if (iso && bytes[index] === 14) {
      previous = state;
      state = 'kana';
      index++;
      continue;
    }
    if (iso && bytes[index] === 15) {
      state = previous;
      index++;
      continue;
    }
    let matched = false;
    for (let size = 1; size <= 3 && index + size <= bytes.length; size++) {
      const key = (iso ? state + '/' : '') + bytes.subarray(index, index + size).toString('hex');
      const char = table.get(key);
      if (char === undefined) continue;
      result += char;
      index += size;
      matched = true;
      break;
    }
    if (!matched) throw new Error('Invalid ' + charset + ' response.');
  }
  return result;
}
