import { StorageError } from './errors';

export const exchangeLimit = 8 * 1024 * 1024;
export const exchangeCharsets = ['UTF-8', 'UTF-16', 'EUC-JP', 'Shift_JIS', 'ISO-2022-JP'] as const;
type Charset = (typeof exchangeCharsets)[number];
export function exchangeCharset(value: unknown): Charset | '' {
  const key = typeof value === 'string' ? value.toUpperCase() : undefined;
  if (key === '') return '';
  const charset = exchangeCharsets.find((item) => item.toUpperCase() === key);
  if (!charset) throw new StorageError('未対応の文字コードです。', 422);
  return charset;
}
function decoder(label: string) {
  return new TextDecoder(label, { fatal: true });
}
export function decodeExchange(bytes: Uint8Array, charset: Charset | '') {
  if (bytes.length > exchangeLimit) throw new StorageError('ファイルは8MiB以内です。', 422);
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-16be';
  const bom = (bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff);
  const choices = charset
    ? [charset === 'UTF-16' ? utf16 : charset]
    : bom
      ? [utf16]
      : bytes.includes(27)
        ? ['ISO-2022-JP', 'UTF-8', 'Shift_JIS', 'EUC-JP']
        : ['UTF-8', 'Shift_JIS', 'EUC-JP'];
  const decoded = new Set<string>();
  for (const label of choices) {
    try {
      const text = decoder(label).decode(bytes);
      if (label === 'ISO-2022-JP' || label.startsWith('UTF-') || choices.length === 1) return text;
      decoded.add(text);
    } catch {
      // Try another documented encoding only in auto mode.
    }
  }
  if (decoded.size === 1) return [...decoded][0]!;
  throw new StorageError('指定文字コードで読めないか、文字コードを特定できません。', 422);
}

// Build inverse maps from the same fatal ICU decoders used for reading. No
// replacement characters or approximate best-fit substitutions on export.
const maps = new Map<Charset, Map<string, string>>();
function inverse(charset: Charset) {
  const cached = maps.get(charset);
  if (cached) return cached;
  const result = new Map<string, string>();
  const d = decoder(charset === 'ISO-2022-JP' ? 'EUC-JP' : charset);
  function add(...bytes: number[]) {
    try {
      const text = d.decode(Uint8Array.from(bytes));
      if ([...text].length === 1 && !result.has(text))
        result.set(text, String.fromCharCode(...bytes));
    } catch {
      // Unassigned code point.
    }
  }
  for (let i = 0; i < 128; i++) add(i);
  if (charset === 'Shift_JIS') {
    for (let i = 0xa1; i <= 0xdf; i++) add(i);
    for (let a = 0x81; a <= 0xfc; a++) {
      if (a === 0xa0) a = 0xe0;
      for (let b = 0x40; b <= 0xfc; b++) if (b !== 0x7f) add(a, b);
    }
  } else {
    for (let a = 0xa1; a <= 0xfe; a++) {
      if (charset === 'EUC-JP' && a <= 0xdf) add(0x8e, a);
      for (let b = 0xa1; b <= 0xfe; b++) {
        add(a, b);
        if (charset === 'EUC-JP') add(0x8f, a, b);
      }
    }
  }
  maps.set(charset, result);
  return result;
}
export function encodeExchange(text: string, charset: Charset | ''): Buffer {
  if (/[\ud800-\udfff]/u.test(text)) throw new StorageError('不正なUnicode文字があります。', 422);
  let bytes: Buffer;
  if (charset === '' || charset === 'UTF-8')
    bytes = Buffer.from(text.startsWith('\ufeff') ? '\ufeff' + text : text);
  else if (charset === 'UTF-16') bytes = Buffer.from('\ufeff' + text, 'utf16le').swap16();
  else {
    const map = inverse(charset);
    let output = '',
      wide = false;
    for (const char of text) {
      const pair = map.get(char);
      if (
        pair === undefined ||
        (charset === 'ISO-2022-JP' && [14, 15, 27].includes(char.charCodeAt(0)))
      )
        throw new StorageError('指定文字コードで表せない文字があります。', 422);
      if (charset === 'ISO-2022-JP') {
        if (wide !== (pair.length === 2)) {
          wide = !wide;
          output += wide ? '\x1b$B' : '\x1b(B';
        }
        output += wide
          ? String.fromCharCode(pair.charCodeAt(0) - 128, pair.charCodeAt(1) - 128)
          : pair;
      } else output += pair;
    }
    bytes = Buffer.from(output + (wide ? '\x1b(B' : ''), 'latin1');
    if (decodeExchange(bytes, charset) !== text)
      throw new StorageError('指定文字コードで往復できない文字があります。', 422);
  }
  if (bytes.length > exchangeLimit) throw new StorageError('ファイルは8MiB以内です。', 422);
  return bytes;
}

export const exchangeRowLimit = 50_000;
export const exchangeColumnLimit = 512;
export const exchangeCellLimit = 50_000;
export function exchangeLines(text: string) {
  if (!text) return [];
  const rows = text.split(/\r\n|\r|\n/, exchangeRowLimit + 2);
  if (rows.at(-1) === '') rows.pop();
  if (rows.length > exchangeRowLimit) throw new StorageError('ファイルは5万行以内です。', 422);
  return rows;
}

/** Maintenance dialect: plain native TSV plus quoted fields when needed.
 * Unquoted \N is SQL NULL; a quoted \N (or quoted empty field) is text. */
export function readMaintenanceTSV(text: string): (string | null)[][] {
  const rows: (string | null)[][] = [];
  let row: (string | null)[] = [];
  let cells = 0;
  for (let i = 0; i < text.length;) {
    let value = '';
    const quoted = text[i] === '"';
    if (quoted) {
      i++;
      for (;;) {
        const close = text.indexOf('"', i);
        if (close < 0) throw new StorageError('TSVの引用符が閉じていません。', 422);
        value += text.slice(i, close);
        i = close + 1;
        if (text[i] !== '"') break;
        value += '"';
        i++;
      }
    } else {
      const start = i;
      while (i < text.length && !'\t\r\n'.includes(text[i]!)) i++;
      value = text.slice(start, i);
    }
    row.push(!quoted && value === '\\N' ? null : value);
    const next = text[i++];
    if (next === '\t' && i === text.length) {
      row.push('');
      cells++;
      rows.push(row);
    } else if (next === undefined || next === '\r' || next === '\n') {
      if (next === '\r' && text[i] === '\n') i++;
      rows.push(row);
    } else if (next !== '\t') throw new StorageError('TSVの引用符の後には区切りが必要です。', 422);
    if (
      row.length > exchangeColumnLimit ||
      ++cells > exchangeCellLimit ||
      rows.length > exchangeRowLimit
    )
      throw new StorageError('TSVは512列・5万行・5万セル以内です。', 422);
    if (rows.at(-1) === row) row = [];
  }
  return rows;
}
// The original Editor treats quotes and backslashes as literal characters.
export function readRawMaintenanceTSV(text: string): string[][] {
  let cells = 0;
  return exchangeLines(text).map((line) => {
    const row = line.split('\t', exchangeColumnLimit + 1);
    cells += row.length;
    if (row.length > exchangeColumnLimit || cells > exchangeCellLimit)
      throw new StorageError('TSVは512列・5万行・5万セル以内です。', 422);
    return row;
  });
}
export function writeRawMaintenanceTSV(rows: (string | null)[][]) {
  return rows
    .map(
      (row) =>
        row
          .map((value) => {
            if (value === null || /[\t\r\n]/.test(value))
              throw new StorageError(
                '旧形式ではNULL、タブ、改行を出力できません。引用TSVを選択してください。',
                422,
              );
            return value;
          })
          .join('\t') + '\n',
    )
    .join('');
}
export function writeMaintenanceTSV(rows: (string | null)[][]) {
  return rows
    .map(
      (row) =>
        row
          .map((v) =>
            v === null
              ? '\\N'
              : !v || v === '\\N' || /[\t\r\n"]/.test(v)
                ? '"' + v.replaceAll('"', '""') + '"'
                : v,
          )
          .join('\t') + '\n',
    )
    .join('');
}
