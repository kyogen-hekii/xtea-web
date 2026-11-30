import { z } from 'zod';
import { sqlCompatibilityContextSchema } from './sql-compatibility-context';
import { applicationSchema, type ApplicationDefinition } from './application';
import { editorSystemOf } from './editor-system';
import { functionPhrases } from './function-definitions';
import { contentPath } from './project-content';

export const ASSET_MAX_BYTES = 8 * 1024 * 1024;
export const ASSET_TOTAL_BYTES = 32 * 1024 * 1024;
export const ASSET_BODY_LIMIT = 48 * 1024 * 1024;
// Portable recovery has no aggregate quota: legacy projects may exceed today's
// soft quotas. Large JSON packages use bounded ordered transfer chunks instead.
export const PORTABLE_CHUNK_BYTES = 1024 * 1024;
export const PORTABLE_CHUNK_BODY_LIMIT = 2 * 1024 * 1024;
export const assetSchema = z
  .object({
    // The canonical project-relative path is the portable identity, not a host filename.
    path: z.string().min(1).max(1024),
    // Legacy content had only the 1024-character path limit. New names are
    // still limited to 255 by storage; recovery must retain the original name.
    name: z.string().min(1).max(1024),
    kind: z.enum(['image', 'font', 'attachment']),
    mime: z
      .string()
      .regex(/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/)
      .max(128),
    metadata: z.record(z.string(), z.unknown()).default({}),
    base64: z.string().max(Math.ceil(ASSET_MAX_BYTES / 3) * 4),
  })
  .strict();
export type ProjectAsset = z.infer<typeof assetSchema>;
export const assetWriteSchema = z
  .object({ revision: z.number().int().nonnegative(), asset: assetSchema })
  .strict();
export const portableAssetsSchema = z
  .object({
    format: z.literal('xtea-project-assets'),
    version: z.literal(1),
    definition: z.lazy(() => applicationSchema),
    sqlContext: sqlCompatibilityContextSchema.optional(),
    assets: z.array(assetSchema),
  })
  .strict();
export type PortableAssets = z.infer<typeof portableAssetsSchema>;

/** CURRENT is the definition's folder, represented by the project namespace root.
 * No network or host filesystem interpretation. Unlike browser URL paths, both native
 * separators are accepted; traversal is rejected even when it stays inside the root. */
function normalizeAssetPath(
  value: string,
  folder: string,
  storedNames = false,
): string | undefined {
  const normalize = (text: string) => {
    try {
      encodeURIComponent(text);
    } catch {
      return undefined;
    }
    if (text.startsWith('<CURRENT>')) {
      const rest = text.slice(9);
      if (rest && !/^[\\/]/.test(rest)) return undefined;
      text = rest.replace(/^[\\/]/, '');
    }
    text = text.replaceAll('\\', '/');
    if (
      text.length > 1024 ||
      /[%:?#]/.test(text) ||
      (!storedNames && /[<>]/.test(text)) ||
      [...text].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127) ||
      text.startsWith('/')
    )
      return undefined;
    const parts = text.split('/');
    if (
      parts.some(
        (part) =>
          !part ||
          part === '..' ||
          (part.endsWith('.') && part !== '.') ||
          (!storedNames &&
            (part.endsWith(' ') || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part))),
      )
    )
      return undefined;
    return parts.filter((part) => part !== '.').join('/');
  };
  if (!value) return undefined;
  if (value.startsWith('<CURRENT>')) return normalize(value) || undefined;
  const path = normalize(value);
  if (!path) return undefined;
  if (!folder || /^<CURRENT>[\\/]?$/.test(folder) || folder === '.') return path;
  const base = normalize(folder.replace(/[\\/]$/, ''));
  return base ? normalize(base + '/' + path) : undefined;
}
/** Safe names for newly uploaded assets; never a host filesystem path. */
export function assetPath(value: string, folder = ''): string | undefined {
  return normalizeAssetPath(value, folder);
}
/** Stored identity, not a filename to materialize on disk. The old content API
 * allowed Windows device names, spaces and angle brackets. Keep those exact
 * canonical identities in SQLite/JSON without granting host or URL access. */
export function assetIdentity(value: string): string | undefined {
  try {
    encodeURIComponent(value);
    return assetPath(value) === value || contentPath(value) === value ? value : undefined;
  } catch {
    return undefined;
  }
}
export type AssetResolution =
  | { status: 'resolved'; path: string }
  | { status: 'blocked' | 'missing' | 'ambiguous'; reason: string; path?: string };
export function resolveAsset(
  value: string,
  assets: readonly Pick<ProjectAsset, 'path'>[],
  folder = '',
): AssetResolution {
  // Legacy-name exceptions are inventory-bound, not a relaxation for arbitrary
  // references. Do not trim/rename identities or rely on Windows filename rules.
  const root = !folder || folder === '.' || /^<CURRENT>[\\/]?$/.test(folder);
  const storedPath =
    root && assetIdentity(value) === value ? value : normalizeAssetPath(value, folder, true);
  const key = (path: string) => path.normalize('NFC').toLowerCase();
  const path =
    storedPath &&
    assetIdentity(storedPath) === storedPath &&
    assets.some((asset) => key(asset.path) === key(storedPath))
      ? storedPath
      : assetPath(value, folder);
  if (!path)
    return {
      status: 'blocked',
      reason: '非対応または安全でないパス（絶対パス・URL・親参照は禁止）',
    };
  const matches = assets.filter((asset) => key(asset.path) === key(path));
  if (matches.length > 1)
    return { status: 'ambiguous', path, reason: '大文字小文字またはUnicodeが曖昧なパスです' };
  if (!matches.length)
    return { status: 'missing', path, reason: 'プロジェクトにファイルがありません' };
  // Never silently rely on the host's case sensitivity.
  if (matches[0]!.path !== path)
    return {
      status: 'ambiguous',
      path,
      reason: 'パスの大文字小文字またはUnicode表記が一致しません',
    };
  return { status: 'resolved', path };
}

/** Inverse of resolveAsset for a supplied inventory identity. Unlike assetPath,
 * this is not permission to upload a new name: legacy-only folder/filename forms
 * are offered only when the forward resolver resolves that exact stored asset. */
export function assetReference(
  path: string,
  assets: readonly Pick<ProjectAsset, 'path'>[],
  folder = '',
): string | undefined {
  const marker = normalizeAssetPath('x', folder, true);
  if (!marker) return undefined;
  const base = marker.slice(0, -1);
  if (!path.startsWith(base)) return undefined;
  const reference = path.slice(base.length);
  // A literal filename beginning with CURRENT would otherwise be interpreted as
  // a root expression. Try an explicit relative spelling, still inventory-bound.
  for (const candidate of [reference, './' + reference]) {
    const resolved = resolveAsset(candidate, assets, folder);
    if (resolved.status === 'resolved' && resolved.path === path) return candidate;
  }
  return undefined;
}

// Java String.trim() at XF290:615-624 / XF390:1127-1136 trims code
// units <= U+0020, not Unicode whitespace that may be part of a filename.
function phraseToken(value: string) {
  let start = 0,
    end = value.length;
  while (start < end && value.charCodeAt(start) <= 32) start++;
  while (end > start && value.charCodeAt(end - 1) <= 32) end--;
  return value.slice(start, end);
}

/** Shared PDF font policy for inspection and XF290/XF390. A configured font is
 * not proof of decodability/glyph coverage: the renderer validates actual bytes.
 * Session:671–682 names fonts independently of ImageFileFolder; no host fallback. */
export function resolvePrintFont(
  name: string,
  encoding: string,
  assets: readonly (Pick<ProjectAsset, 'path'> & Partial<Pick<ProjectAsset, 'kind' | 'mime'>>)[],
):
  | { status: 'standard'; name: 'Helvetica' | 'Times-Roman' | 'Courier' }
  | { status: 'asset'; path: string }
  | { status: 'unsupported' | 'blocked' | 'missing' | 'ambiguous'; reason: string } {
  if (name === 'Helvetica' || name === 'Times-Roman' || name === 'Courier') {
    if (encoding && !['Cp1252', 'WinAnsi', 'WinAnsiEncoding'].includes(encoding))
      return {
        status: 'unsupported',
        reason: '標準PDFフォントのエンコーディングはCp1252です: ' + encoding,
      };
    return { status: 'standard', name };
  }
  const found = resolveAsset(name, assets);
  if (found.status !== 'resolved') return found;
  const asset = assets.find((asset) => asset.path === found.path)!;
  if (
    (asset.kind !== undefined && asset.kind !== 'font') ||
    (asset.mime !== undefined &&
      !['font/ttf', 'font/otf', 'font/woff', 'font/woff2'].includes(asset.mime))
  )
    return {
      status: 'unsupported',
      reason:
        'PDFでは単体TTF/OTF/WOFF/WOFF2フォントを指定してください（TTC・旧CJK名は未対応）: ' + name,
    };
  if (encoding && encoding !== 'Identity-H')
    return {
      status: 'unsupported',
      reason: '埋込PDFフォントはIdentity-Hを指定してください: ' + encoding,
    };
  return { status: 'asset', path: found.path };
}

export type AssetDiagnostic = {
  location: string;
  reference: string;
  status: string;
  message: string;
};
export function assetDiagnostics(
  definition: ApplicationDefinition,
  assets: readonly (Pick<ProjectAsset, 'path'> & Partial<Pick<ProjectAsset, 'kind' | 'mime'>>)[],
): AssetDiagnostic[] {
  const result: AssetDiagnostic[] = [];
  const check = (location: string, reference: string, folder = '') => {
    const found = resolveAsset(reference, assets, folder);
    result.push({
      location,
      reference,
      status: found.status,
      message: found.status === 'resolved' ? found.path : found.reason,
    });
  };
  for (const doc of definition.documents) {
    const folder = doc.attributes.ImageFileFolder ?? '';
    if (folder && folder !== '<CURRENT>' && !assetPath('probe', folder))
      result.push({
        location: doc.id + '/ImageFileFolder',
        reference: folder,
        status: 'blocked',
        message: '旧パスを保持していますがホスト・ネットワークへのアクセスは行いません',
      });
    for (const font of editorSystemOf(doc).printFonts) {
      const attrs = font.attributes;
      const resolved = resolvePrintFont(attrs.PDFFontName ?? '', attrs.PDFEncoding ?? '', assets);
      result.push({
        location: doc.id + '/PrintFont/' + (attrs.ID ?? font.id),
        reference: JSON.stringify(attrs),
        status:
          resolved.status === 'asset' || resolved.status === 'standard'
            ? 'configured'
            : resolved.status,
        message:
          resolved.status === 'asset' || resolved.status === 'standard'
            ? 'XF290/XF390 PDFフォント設定。実行時に実バイト・文字収録を検証します。代替フォントへの置換は行いません。'
            : resolved.reason +
              '（旧フォント名はプロジェクト内フォントへ明示的に変更してください。自動置換は行いません。）',
      });
      if (/[\\/]|\.(?:ttf|otf|ttc|woff2?)$/i.test(attrs.PDFFontName ?? ''))
        check(doc.id + '/PDFFontName', attrs.PDFFontName!);
    }
    const visit = (value: unknown, location: string): void => {
      if (!value || typeof value !== 'object') return;
      for (const [key, item] of Object.entries(value)) {
        // Immutable import provenance may contain superseded references. Inspect
        // live canonical/native-definition attributes, not serialized snapshots.
        if (key === 'sourceTree') continue;
        if (typeof item === 'string') {
          if (['Image', 'ImageFile', 'ImageFileName'].includes(key) && item)
            check(location + '/' + key, item, folder);
          if (
            ['Attachment', 'AttachmentFile', 'FileName', 'PDFFontName'].includes(key) &&
            item &&
            key !== 'PDFFontName'
          )
            check(location + '/' + key, item);
          for (const match of item.matchAll(/&Image\(([^;)]*)[;)]/g))
            check(location + '/' + key, phraseToken(match[1]!), folder);
          if (item.includes('&DataSourceImage('))
            result.push({
              location: location + '/' + key,
              reference: item,
              status: 'dynamic',
              message:
                '画像参照はレコード値です。実行時の利用側でresolveAssetによる検査が必要です。',
            });
        } else visit(item, location + '/' + key);
      }
    };
    // Inspect canonical definitions and structured native attributes without rewriting them.
    visit(
      {
        ...doc,
        functions: doc.functions.map((fn) => ({ ...fn, phrases: functionPhrases(doc, fn) })),
      },
      doc.id,
    );
  }
  const seen = new Set<string>();
  return result.filter((entry) => {
    const key = JSON.stringify(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
