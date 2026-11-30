import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import {
  ASSET_MAX_BYTES,
  ASSET_TOTAL_BYTES,
  assetPath,
  assetIdentity,
  assetSchema,
  type ProjectAsset,
} from '@xtea/model';
import { transaction } from './sqlite';
import { StorageError } from './errors';

export function validateAsset(input: ProjectAsset, storedIdentity = false) {
  const parsed = assetSchema.safeParse(input);
  if (!parsed.success) throw new StorageError('ファイルの属性が不正です', 422);
  const asset = parsed.data;
  if (
    (storedIdentity ? assetIdentity(asset.path) : assetPath(asset.path)) !== asset.path ||
    (!storedIdentity && asset.name.length > 255) ||
    /[\\/]/.test(asset.name) ||
    [...asset.name].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
  )
    throw new StorageError('安全でないファイルパスまたは名前です', 422);
  try {
    encodeURIComponent(asset.name);
    const serialized = JSON.stringify(asset.metadata);
    if (Buffer.byteLength(serialized) > 65536)
      throw new StorageError('メタデータは64KB以内です', 422);
    if (!isDeepStrictEqual(JSON.parse(serialized), asset.metadata)) throw new Error('Not JSON');
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError('名前は有効なUnicode、メタデータは損失のないJSONが必要です', 422);
  }
  const bytes = Buffer.from(asset.base64, 'base64');
  if (!bytes.length || bytes.length > ASSET_MAX_BYTES || bytes.toString('base64') !== asset.base64)
    throw new StorageError('ファイルは空でない8MB以内の正規base64が必要です', 422);
  const starts = (hex: string) => bytes.subarray(0, hex.length / 2).toString('hex') === hex;
  const text = bytes.subarray(0, 4).toString('ascii');
  if (
    asset.kind === 'image' &&
    !(
      (asset.mime === 'image/png' && starts('89504e470d0a1a0a')) ||
      (asset.mime === 'image/jpeg' && starts('ffd8ff')) ||
      (asset.mime === 'image/gif' &&
        ['GIF87a', 'GIF89a'].includes(bytes.subarray(0, 6).toString('ascii'))) ||
      (asset.mime === 'image/webp' &&
        text === 'RIFF' &&
        bytes.subarray(8, 12).toString('ascii') === 'WEBP')
    )
  )
    throw new StorageError('画像形式はPNG/JPEG/GIF/WebPです（署名を確認してください）', 422);
  const fontSignature: Record<string, boolean> = {
    'font/ttf': starts('00010000') || text === 'true',
    'font/otf': text === 'OTTO',
    'font/collection': text === 'ttcf',
    'font/woff': text === 'wOFF',
    'font/woff2': text === 'wOF2',
  };
  if (asset.kind === 'font' && !fontSignature[asset.mime])
    throw new StorageError(
      'フォント形式はTTF/OTF/TTC/WOFF/WOFF2です。旧フォントは添付として保持できます',
      422,
    );
  return { asset, bytes };
}
export function validateAssets(
  inputs: ProjectAsset[],
  quota = { count: 100, bytes: ASSET_TOTAL_BYTES },
  storedIdentities = false,
) {
  if (inputs.length > quota.count)
    throw new StorageError('ファイルは100個以内です。既存超過分を増やすことはできません', 422);
  const parsed = inputs.map((input) => validateAsset(input, storedIdentities));
  const paths = new Set<string>();
  let total = 0;
  for (const { asset, bytes } of parsed) {
    const key = asset.path.normalize('NFC').toLowerCase();
    if (paths.has(key)) throw new StorageError('重複・大文字小文字が曖昧なファイルパスです', 422);
    paths.add(key);
    total += bytes.length;
  }
  if (total > quota.bytes)
    throw new StorageError('ファイル合計は32MB以内です。既存超過分を増やすことはできません', 422);
  return parsed;
}
/** Version 1 is additive and transactional. Legacy content remains intact as a
 * recovery copy; every public reader/writer uses this canonical table after migration. */
export function migrateAssets(db: DatabaseSync) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_asset_state'").get()) {
    const state = db.prepare('SELECT version FROM xtea_asset_state WHERE id=1').get();
    if (state?.version !== 1) throw new StorageError('未対応のファイル保存形式です', 422);
    return;
  }
  const migrate = () => {
    db.exec(`CREATE TABLE xtea_asset_state (id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL, revision INTEGER NOT NULL) STRICT;
      INSERT INTO xtea_asset_state VALUES(1,1,0);
      CREATE TABLE xtea_assets (path TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, metadata TEXT NOT NULL, bytes BLOB NOT NULL) STRICT;`);
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='xtea_content'").get()) {
      const insert = db.prepare('INSERT INTO xtea_assets VALUES(?,?,?,?,?,?)');
      for (const row of db.prepare('SELECT * FROM xtea_content').all())
        insert.run(
          String(row.path),
          String(row.path).split('/').at(-1)!,
          String(row.mime).startsWith('image/') ? 'image' : 'attachment',
          String(row.mime),
          JSON.stringify({ migration: 'xtea_content-v1' }),
          row.bytes as Uint8Array,
        );
    }
  };
  // Report reads use the current caller connection; asset initialization must
  // neither start a nested transaction nor implicitly commit caller writes.
  if (db.isTransaction) {
    db.exec('SAVEPOINT xtea_asset_migration');
    try {
      migrate();
      db.exec('RELEASE xtea_asset_migration');
    } catch (error) {
      db.exec('ROLLBACK TO xtea_asset_migration; RELEASE xtea_asset_migration');
      throw error;
    }
  } else transaction(db, migrate);
}
export function readAssets(db: DatabaseSync) {
  migrateAssets(db);
  return {
    revision: Number(
      db.prepare('SELECT revision FROM xtea_asset_state WHERE id=1').get()!.revision,
    ),
    assets: db
      .prepare('SELECT * FROM xtea_assets ORDER BY path')
      .all()
      .map((row): ProjectAsset => ({
        path: String(row.path),
        name: String(row.name),
        kind: String(row.kind) as ProjectAsset['kind'],
        mime: String(row.mime),
        metadata: JSON.parse(String(row.metadata)),
        base64: Buffer.from(row.bytes as Uint8Array).toString('base64'),
      })),
  };
}
/** Assets are independent of unreflected numbering reservations. During a live VM,
 * read only their committed snapshot: never replay the numbering journal, migrate
 * schema or expose caller business writes. Ordinary business/backup connections
 * still use openDatabase and its fail-closed recovery checks. The execution owner
 * initializes asset schema before starting its transaction. */
export function readCommittedAssetSnapshot(path: string) {
  const db = new DatabaseSync(sqlitePath(path), { readOnly: true, timeout: 5000 });
  try {
    db.exec('BEGIN');
    return readAssets(db);
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}
export function assetInventory(db: DatabaseSync) {
  return assetInventoryOf(readAssets(db));
}
export function assetInventoryOf(state: ReturnType<typeof readAssets>) {
  return {
    revision: state.revision,
    version: 1 as const,
    overQuota:
      state.assets.length > 100 ||
      state.assets.reduce((size, asset) => size + Buffer.from(asset.base64, 'base64').length, 0) >
        ASSET_TOTAL_BYTES,
    assets: state.assets.map(({ base64, ...asset }) => ({
      ...asset,
      size: Buffer.from(base64, 'base64').length,
      sha256: createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex'),
    })),
  };
}
/** Called inside the definition transaction for portable imports. */
export function replaceAssets(
  db: DatabaseSync,
  expected: number,
  assets: ProjectAsset[],
  restore = false,
) {
  const current = readAssets(db);
  // Recovery/portability may restore an over-quota snapshot. Ordinary edits may
  // reduce it or keep its dimensions, never grow an already exceeded dimension.
  const quota = restore
    ? { count: Infinity, bytes: Infinity }
    : {
        count: Math.max(100, current.assets.length),
        bytes: Math.max(
          ASSET_TOTAL_BYTES,
          current.assets.reduce(
            (size, asset) => size + Buffer.from(asset.base64, 'base64').length,
            0,
          ),
        ),
      };
  // Existing rows and portable recovery use inert stored identities. The
  // single-asset writer separately checks strict new-upload names below.
  const parsed = validateAssets(assets, quota, true);
  const revision = Number(
    db.prepare('SELECT revision FROM xtea_asset_state WHERE id=1').get()!.revision,
  );
  if (revision !== expected)
    throw new StorageError('ファイルが別の画面で変更されています。再読込してください', 409);
  db.exec('DELETE FROM xtea_assets');
  const insert = db.prepare('INSERT INTO xtea_assets VALUES(?,?,?,?,?,?)');
  for (const { asset, bytes } of parsed)
    insert.run(
      asset.path,
      asset.name,
      asset.kind,
      asset.mime,
      JSON.stringify(asset.metadata),
      bytes,
    );
  db.prepare('UPDATE xtea_asset_state SET revision=revision+1 WHERE id=1').run();
  return assetInventory(db);
}
export function writeAsset(
  db: DatabaseSync,
  expected: number,
  asset: ProjectAsset,
  createOnly = false,
) {
  migrateAssets(db);
  return transaction(db, () => {
    const current = readAssets(db);
    const existing = current.assets.find((item) => item.path === asset.path);
    if (existing && createOnly) throw new StorageError('出力先のファイルが既にあります。', 409);
    validateAsset(asset, !!existing);
    if (asset.name.length > 255 && asset.name !== existing?.name)
      throw new StorageError('新しいファイル名は255文字以内です', 422);
    // Exact path replacement only; case-only aliases are rejected by validateAssets.
    return replaceAssets(db, expected, [
      ...current.assets.filter((item) => item.path !== asset.path),
      asset,
    ]);
  });
}
export function deleteAsset(db: DatabaseSync, expected: number, path: string) {
  migrateAssets(db);
  return transaction(db, () => {
    const current = readAssets(db);
    if (!current.assets.some((item) => item.path === path))
      throw new StorageError('ファイルが見つかりません', 404);
    return replaceAssets(
      db,
      expected,
      current.assets.filter((item) => item.path !== path),
    );
  });
}
