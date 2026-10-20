import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ProjectBackup } from '@xtea/model';

/** Adversarial bundle with correct transport hashes: tests semantic validation, not JSON/hash rejection. */
export function mutateBackupSqlite(input: ProjectBackup, path: string, sql: string): Buffer {
  const bundle = structuredClone(input),
    file = bundle.files.find((f) => f.path === path)!;
  const directory = mkdtempSync(join(tmpdir(), 'xtea-backup-tamper-')),
    temporary = join(directory, 'tampered.sqlite3');
  try {
    writeFileSync(temporary, Buffer.from(file.base64, 'base64'));
    const db = new DatabaseSync(temporary);
    try {
      db.exec(sql);
    } finally {
      db.close();
    }
    const bytes = readFileSync(temporary);
    Object.assign(file, {
      size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      base64: bytes.toString('base64'),
    });
    return Buffer.from(JSON.stringify(bundle));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
