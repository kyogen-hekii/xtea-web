export const preferenceDefaults = {
  MainFont: 'Segoe UI',
  MainFontSize: '16',
  ScriptFont: 'Consolas',
  ScriptFontSize: '14',
  ScriptBackground: '#ffffff',
  ScriptForeground: '#172b3a',
  ScriptCaret: '#172b3a',
};
export type EditorPreferences = Record<string, string>;
export const preferenceStorageKey = 'xtea.editor.preferences.v1';
export function preferenceError(value: EditorPreferences): string | undefined {
  for (const key of ['MainFontSize', 'ScriptFontSize'])
    if (!/^\d+$/.test(value[key] ?? '') || Number(value[key]) < 10 || Number(value[key]) > 40)
      return `${key}: 10〜40pxで指定してください。`;
  for (const key of ['MainFont', 'ScriptFont'])
    if (!/^[\p{L}\p{N} _-]{1,80}$/u.test(value[key] ?? '')) return `${key}: フォント名が無効です。`;
  for (const key of ['ScriptBackground', 'ScriptForeground', 'ScriptCaret'])
    if (!/^#[\da-f]{6}$/i.test(value[key] ?? '')) return `${key}: #RRGGBBで指定してください。`;
  return undefined;
}
export function parsePreferences(text: string): EditorPreferences {
  const parsed: unknown = JSON.parse(text);
  if (
    !parsed ||
    typeof parsed !== 'object' ||
    Array.isArray(parsed) ||
    Object.entries(parsed).some(
      ([key, value]) => key.length > 128 || typeof value !== 'string' || value.length > 20000,
    )
  )
    throw new Error('設定は文字列値のJSONオブジェクトで指定してください。');
  const value: EditorPreferences = { ...preferenceDefaults, ...(parsed as EditorPreferences) };
  for (const key of ['ScriptBackground', 'ScriptForeground', 'ScriptCaret']) {
    const rgb = /^(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})$/.exec(value[key] ?? '');
    if (rgb && rgb.slice(1).every((part) => Number(part) <= 255))
      value[key] =
        '#' +
        rgb
          .slice(1)
          .map((part) => Number(part).toString(16).padStart(2, '0'))
          .join('');
  }
  const error = preferenceError(value);
  if (error) throw new Error(error);
  return value;
}
/** java.util.Properties text syntax (not executable JS): escapes, continuations and last-key wins. */
export function importPropertyPreferences(text: string): EditorPreferences {
  if (text.length > 200_000) throw new Error('表示設定は200KB以内で選んでください。');
  const decode = (value: string) =>
    value.replace(/\\(u[\da-fA-F]{4}|.)/g, (_match, escape: string) => {
      if (escape === 'u') throw new Error('無効なUnicodeエスケープです。');
      if (escape.startsWith('u')) return String.fromCharCode(Number.parseInt(escape.slice(1), 16));
      return ({ t: '\t', n: '\n', r: '\r', f: '\f' } as Record<string, string>)[escape] ?? escape;
    });
  const lines: string[] = [];
  let pending = '';
  let continuing = false;
  for (const physical of text.split(/\r\n|\n|\r/)) {
    const trimmed = physical.trimStart();
    // Properties comments are physical lines, not continuable logical values.
    // A #/! on a continued value is literal, including when its prefix is empty.
    if (!continuing && (!trimmed || /^[#!]/.test(trimmed))) continue;
    const line = pending + trimmed;
    const continuation = /\\+$/.exec(line)?.[0].length ?? 0;
    continuing = continuation % 2 === 1;
    if (continuing) {
      pending = line.slice(0, -1);
      continue;
    }
    lines.push(line);
    pending = '';
  }
  if (pending) lines.push(pending);
  const entries = new Map<string, string>();
  for (const line of lines) {
    if (!line) continue;
    let separator = line.length;
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') {
        i++;
        continue;
      }
      if (/[=:\s]/.test(line[i]!)) {
        separator = i;
        break;
      }
    }
    const rest = line.slice(separator).replace(/^\s*[=:]?\s*/, '');
    entries.set(decode(line.slice(0, separator)), decode(rest));
  }
  // Native empty properties use defaults; unknown empty properties remain intact.
  for (const [key, fallback] of Object.entries(preferenceDefaults))
    if (entries.get(key) === '') entries.set(key, fallback);
  return parsePreferences(JSON.stringify(Object.fromEntries(entries)));
}
export function loadPreferences(storage: Pick<Storage, 'getItem'>): EditorPreferences {
  const text = storage.getItem(preferenceStorageKey);
  return text ? parsePreferences(text) : { ...preferenceDefaults };
}
