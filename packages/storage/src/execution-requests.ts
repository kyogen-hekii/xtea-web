import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { sqlitePath } from './sqlite-path';
import { StorageError } from './errors';

const identityOf = (client: string, user: string | undefined, requestId: string) =>
  createHash('sha256')
    .update(JSON.stringify([client, user ?? null, requestId]))
    .digest('hex');

export function executionRequestClaimed(
  path: string,
  client: string,
  user: string | undefined,
  requestId: string,
) {
  if (!existsSync(path)) return false;
  using db = new DatabaseSync(sqlitePath(path), { readOnly: true, timeout: 5000 });
  if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='receipts' AND type='table'").get())
    return false;
  return !!db
    .prepare('SELECT 1 FROM receipts WHERE identity=?')
    .get(identityOf(client, user, requestId));
}

/** Independent, compact start receipts: a lost VM must never turn a POST retry into a new run.
 * No arguments/results are persisted. Not part of portable business backups (restore has a new UUID). */
export function claimExecutionRequest(
  path: string,
  client: string,
  user: string | undefined,
  requestId: string,
) {
  const key = identityOf(client, user, requestId);
  const db = new DatabaseSync(sqlitePath(path), { timeout: 5000 });
  try {
    db.exec(
      'PRAGMA max_page_count=16384; CREATE TABLE IF NOT EXISTS receipts (identity TEXT PRIMARY KEY) STRICT',
    );
    const result = db.prepare('INSERT OR IGNORE INTO receipts(identity) VALUES (?)').run(key);
    if (!result.changes)
      throw new StorageError(
        'この実行要求は終了または期限切れです。保存済みデータを確認してから新しい処理を開始してください。',
        409,
      );
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError(
      '実行要求の回復記録を保存できません。空き容量と他のサーバー接続を確認してください。処理は開始していません。',
      409,
    );
  } finally {
    db.close();
  }
}
