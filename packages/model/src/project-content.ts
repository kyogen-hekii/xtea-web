// Project-scoped content references: portable paths are relative to the imported xead,
// never to the server's working directory. Reused by any design document attachment UI.
export type ContentReference =
  | { status: 'asset'; path: string }
  | { status: 'external'; url: string }
  | { status: 'blocked' | 'missing'; reason: string };
const hasControl = (value: string) =>
  [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
export function contentPath(value: string, base = ''): string | undefined {
  if (
    !value ||
    /%(?:2e|2f|5c)/i.test(value) ||
    value.length > 1024 ||
    /[\\?#]/.test(value) ||
    hasControl(value) ||
    value.startsWith('/') ||
    /^[a-z][a-z\d+.-]*:/i.test(value)
  )
    return undefined;
  try {
    // Decode twice to reject encoded traversal hidden behind another encoding layer.
    let decoded = value;
    for (let i = 0; i < 3; i++) {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      if (/(?:^|\/)\.\.(?:\/|$)/.test(next) || /%(?:2e|2f|5c)/i.test(next)) return undefined;
      decoded = next;
    }
    if (
      decoded.includes('%') ||
      /[\\?#]/.test(decoded) ||
      hasControl(decoded) ||
      decoded.startsWith('/') ||
      /^[a-z][a-z\d+.-]*:/i.test(decoded)
    )
      return undefined;
    const segments = [...(base ? base.split('/').slice(0, -1) : []), ...decoded.split('/')];
    const result: string[] = [];
    for (const part of segments) {
      if (part === '.') continue;
      if (part === '..') {
        if (!result.length) return undefined;
        result.pop();
      } else if (!part || part.endsWith('.') || part.includes(':')) return undefined;
      else result.push(part);
    }
    return result.join('/') || undefined;
  } catch {
    return undefined;
  }
}
export function resolveContent(value: string, base = ''): ContentReference {
  if (!value) return { status: 'missing', reason: 'ファイル名が未指定です' };
  if (/^https?:\/\//i.test(value) && !/[\\;]/.test(value) && !hasControl(value)) {
    try {
      const url = new URL(value);
      if (
        ['https:', 'http:'].includes(url.protocol) &&
        url.hostname &&
        !url.username &&
        !url.password &&
        !url.hash
      )
        return { status: 'external', url: url.href };
    } catch {
      /* blocked */
    }
  }
  const path = contentPath(value, base);
  return path
    ? { status: 'asset', path }
    : { status: 'blocked', reason: '安全でないパスまたはURLです' };
}
