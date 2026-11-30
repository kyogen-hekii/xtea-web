import type { ModelFunction } from './application';
import type { ProcedureIO } from './modeler-procedure-links';
import { assetPath } from './project-assets';
import { decodeLegacyEol } from './system-content';

export const technicalNotesMarker = '@@TECHNICAL NOTES';
export function ioDescription(value: string) {
  const text = decodeLegacyEol(value);
  const boundary = text.indexOf(technicalNotesMarker);
  return boundary < 0
    ? { description: text, technical: undefined }
    : {
        description: text.slice(0, boundary),
        technical: text.slice(boundary + technicalNotesMarker.length),
      };
}

export type IOImageKeys = { functionSortKey: string; ioSortKey: string; formId: string };
export function ioImageKeys(fn: ModelFunction, io: ProcedureIO): IOImageKeys | undefined {
  if (io.kind !== 'IOPanel' && io.kind !== 'IOSpool') return;
  return {
    functionSortKey: fn.attributes.SortKey ?? '',
    ioSortKey: io.attributes.SortKey ?? '',
    formId: io.attributes.FormID ?? '',
  };
}

const extensions = ['png', 'gif', 'jpg', 'jpeg', 'PNG', 'GIF', 'JPG', 'JPEG'] as const;
/** Current means the project asset root in the Web edition, never a host directory. */
export function ioImagePaths(
  { functionSortKey, ioSortKey, formId }: IOImageKeys,
  folder: string,
  target: 'preview' | 'workbook' = 'preview',
) {
  // The desktop workbook dialog uses a separate lookup (DialogDocuments.java:1634–1676).
  const suffix = target === 'workbook' ? ioSortKey : formId || ioSortKey;
  if (/[\\/]/.test(functionSortKey + suffix))
    throw new Error('画像名のキーに区切り文字があります。');
  const stem = `${functionSortKey}_${suffix}`;
  const order = target === 'workbook' ? ['png', 'PNG', 'jpg', 'JPG', 'jpeg', 'JPEG'] : extensions;
  return order.map((extension) => {
    const path = assetPath(`${stem}.${extension}`, folder);
    if (!path)
      throw new Error('画像のフォルダーまたは名前が安全なプロジェクト相対パスではありません。');
    return path;
  });
}

export function resolveIOImage<T extends { path: string }>(
  keys: IOImageKeys,
  folder: string,
  assets: ReadonlyMap<string, T>,
  target: 'preview' | 'workbook' = 'preview',
): T | undefined {
  for (const path of ioImagePaths(keys, folder, target)) {
    const asset = assets.get(path);
    if (asset) return asset;
  }
}
