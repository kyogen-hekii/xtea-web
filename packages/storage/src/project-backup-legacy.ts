import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { LEGACY_DATA_FILE_LIMIT, legacyBundleSchema } from '@xtea/model';
import { importLegacyFiles } from '@xtea/legacy-import';
import { importData } from './legacy-data';
import { StorageError } from './errors';

const fail = (message: string): never => {
  throw new StorageError('バックアップ: 管理用SQLite: 旧業務データ: ' + message, 422);
};
/** Validate import-time provenance, NOT today's business rows/schema/counts.
 * The shared importer reconstructs the expected report in a disposable in-memory
 * DB from the exact retained bytes and freshly parsed original definitions.
 * This also checks supported format/types, PKs, hashes and reference counts,
 * without executing any input database DDL or rewriting retained metadata. */
export function validateBackupLegacyData(db: DatabaseSync, directory: string) {
  if (
    !db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='legacy_data_import'")
      .get()
  )
    return;
  const rows = db.prepare('SELECT * FROM legacy_data_import').all();
  if (rows.length !== 1 || rows[0]!.id !== 1) fail('管理行が不正です');
  const row = rows[0]!;
  if (!(row.original instanceof Uint8Array) || row.original.length > LEGACY_DATA_FILE_LIMIT)
    fail('原本の形式・大きさが不正です');
  const reference = new DatabaseSync(':memory:');
  try {
    const report: unknown = JSON.parse(String(row.report));
    if (!report || typeof report !== 'object' || Array.isArray(report)) fail('reportが不正です');
    const { importedAt, ...retained } = report as Record<string, unknown>;
    if (!z.iso.datetime().safeParse(importedAt).success) fail('取り込み日時が不正です');
    const bundle = legacyBundleSchema.parse(
      JSON.parse(readFileSync(join(directory, 'legacy.json'), 'utf8')),
    );
    // Match importLegacyData's refresh path: historic derived bundle metadata may
    // predate parser improvements, but original source bytes remain authoritative.
    const files = bundle.documents
      .filter((doc) => doc.kind === 'runtime')
      .map((doc) => ({
        name: doc.filename,
        base64: readFileSync(join(directory, 'sources', doc.id + '.xeaf')).toString('base64'),
      }));
    const refreshed = importLegacyFiles({ name: 'バックアップ原本照合', files }).bundle;
    const { report: expected } = importData(
      reference,
      refreshed,
      {
        base64: Buffer.from(row.original as Uint8Array).toString('base64'),
      },
      retained.referenceComparison === undefined ? 'historic' : 'typed-v1',
    );
    const { importedAt: _generatedAt, ...generated } = expected;
    if (!isDeepStrictEqual(retained, generated)) fail('reportと原本が一致しません');
  } catch (error) {
    if (error instanceof StorageError && error.message.startsWith('バックアップ:')) throw error;
    fail(
      'report・原本の検証に失敗しました: ' +
        (error instanceof Error ? error.message : String(error)),
    );
  } finally {
    reference.close();
  }
}
