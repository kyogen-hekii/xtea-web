import observations from './host-java-charsets';

type Charset = keyof typeof observations.tables;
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
