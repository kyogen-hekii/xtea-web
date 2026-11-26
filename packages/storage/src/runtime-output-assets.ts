import type { DatabaseSync } from 'node:sqlite';
import { resolveAsset } from '@xtea/model';
import { StorageError } from './errors';

export type OutputAsset = { mime: string; bytes: Buffer };
export type OutputAssetResolver = (reference: string, folder: string) => OutputAsset;
export function resolveOutputAssetFromAssets(
  assets: readonly { path: string; mime: string; base64: string }[],
  reference: string,
  folder = '',
): OutputAsset {
  if (assets.length > 10000)
    throw new StorageError('出力時のファイル照合は10000件以内です。', 422);
  const resolved = resolveAsset(reference, assets, folder);
  if (resolved.status !== 'resolved')
    throw new StorageError('出力画像を解決できません: ' + resolved.reason, 422);
  const asset = assets.find(({ path }) => path === resolved.path);
  const bytes = asset && Buffer.from(asset.base64, 'base64');
  if (!asset || !bytes || bytes.length > 8 * 1024 * 1024)
    throw new StorageError('出力画像は各8MiB以内です。', 422);
  return { mime: asset.mime, bytes };
}
/** Read-only, project-connection-scoped output seam. No migration, filesystem or network access. */
export function resolveOutputAsset(db: DatabaseSync, reference: string, folder = ''): OutputAsset {
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_assets'").get())
    throw new StorageError('出力画像がプロジェクトにありません。', 422);
  const paths = db
    .prepare('SELECT path FROM xtea_assets LIMIT 10001')
    .all()
    .map((row) => ({ path: String(row.path) }));
  if (paths.length > 10000) throw new StorageError('出力時のファイル照合は10000件以内です。', 422);
  const resolved = resolveAsset(reference, paths, folder);
  if (resolved.status !== 'resolved')
    throw new StorageError('出力画像を解決できません: ' + resolved.reason, 422);
  const row = db
    .prepare('SELECT mime, bytes FROM xtea_assets WHERE path=? AND length(bytes)<=?')
    .get(resolved.path, 8 * 1024 * 1024);
  if (!row) throw new StorageError('出力画像は各8MiB以内です。', 422);
  return { mime: String(row.mime), bytes: Buffer.from(row.bytes as Uint8Array) };
}
