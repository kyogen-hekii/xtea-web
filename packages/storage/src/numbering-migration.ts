import { closeSync, existsSync, openSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { sqlitePath } from './sqlite-path';
import { ensureNumberingJournal, recoverNumbering } from './numbering-journal';
import { StorageError } from './errors';

/** Offline, operator-approved migration into a NEW pair. Never mutate the source files.
 * The operator must exclude writers while this snapshot is taken and establish the provenance
 * of the legacy journal; an absent journal cannot prove that no numbers were issued.
 */
export async function migrateLegacyNumbering(
  source: string,
  destination: string,
  options: { trustLegacyNumbering: boolean; acceptLostJournal?: boolean },
): Promise<void> {
  if (!options.trustLegacyNumbering)
    throw new StorageError('旧採番記録の信頼確認が必要です。', 422);
  if (
    resolve(source) === resolve(destination) ||
    resolve(source + '.numbers') === resolve(destination)
  )
    throw new StorageError('元のDBと異なる出力先を指定してください。', 422);
  const sourceJournal = sqlitePath(source + '.numbers');
  const targetJournal = sqlitePath(destination + '.numbers');
  source = sqlitePath(source);
  destination = sqlitePath(destination);
  if (!existsSync(source)) throw new StorageError('元のDBがありません。', 422);
  if (!existsSync(sourceJournal) && !options.acceptLostJournal)
    throw new StorageError(
      '元の採番記録がありません。再取得するか、喪失のリスクを明示的に承認してください。',
      409,
    );
  let mainOwned = false;
  let journalOwned = false;
  let db: DatabaseSync | undefined;
  let log: DatabaseSync | undefined;
  try {
    closeSync(openSync(destination, 'wx'));
    mainOwned = true;
    closeSync(openSync(targetJournal, 'wx'));
    journalOwned = true;
    // Raw SQLite backup, not a filesystem copy: includes committed WAL pages.
    db = new DatabaseSync(sqlitePath(source), { readOnly: true, timeout: 5000 });
    const has = (name: string) =>
      !!db!.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name);
    if (!has('xtea_application') || !has('xtea_definition_versions'))
      throw new StorageError('採番定義のあるプロジェクトDBを指定してください。', 422);
    if (has('xtea_numbering_identity'))
      throw new StorageError('このDBは既に永続的な採番識別子を持っています。移行は不要です。', 409);
    const active = db.prepare('SELECT active, document FROM xtea_application WHERE id=1').get();
    const definition = active?.active
      ? db
          .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
          .get(active.active)
      : undefined;
    const numbered =
      definition &&
      (
        JSON.parse(String(definition.definition)) as {
          documents: { id: string; attributes: Record<string, string> }[];
        }
      ).documents.some(
        (document) => document.id === active!.document && !!document.attributes.NumberingTable,
      );
    if (!numbered) throw new StorageError('適用中の採番定義がありません。', 422);
    const checkpoints = has('xtea_numbering_checkpoint')
      ? db.prepare('SELECT journal, sequence FROM xtea_numbering_checkpoint').all()
      : [];
    if (
      checkpoints.length > 1 ||
      checkpoints.some((row) => !Number.isSafeInteger(row.sequence) || Number(row.sequence) < 0)
    )
      throw new StorageError('旧採番チェックポイントを確認してください。', 409);
    await backup(db, sqlitePath(destination));
    db.close();
    db = undefined;
    if (existsSync(sourceJournal)) {
      log = new DatabaseSync(sqlitePath(sourceJournal), { readOnly: true, timeout: 5000 });
      await backup(log, sqlitePath(targetJournal));
      log.close();
      log = undefined;
    }
    const output = new DatabaseSync(sqlitePath(destination), { timeout: 5000 });
    try {
      // An explicitly accepted lost journal starts a new lineage. Previous reservations
      // cannot be recovered; retaining the original DB is essential for investigation.
      if (!existsSync(sourceJournal)) {
        rmSync(targetJournal);
        const id = ensureNumberingJournal(output);
        output.exec('BEGIN IMMEDIATE');
        try {
          if (checkpoints.length) output.prepare('DELETE FROM xtea_numbering_checkpoint').run();
          output.exec(
            'CREATE TABLE xtea_numbering_identity (id INTEGER PRIMARY KEY CHECK(id=1), journal TEXT NOT NULL) STRICT',
          );
          output.prepare('INSERT INTO xtea_numbering_identity VALUES (1, ?)').run(id);
          output.exec('COMMIT');
        } catch (error) {
          output.exec('ROLLBACK');
          throw error;
        }
      } else {
        const journal = new DatabaseSync(sqlitePath(targetJournal), { readOnly: true });
        let id: string;
        try {
          const rows = journal.prepare('SELECT id, version FROM identity').all();
          if (rows.length !== 1 || rows[0]!.version !== 1)
            throw new StorageError('旧採番記録の形式を確認してください。', 409);
          id = String(rows[0]!.id);
          if (checkpoints.some((row) => row.journal !== id))
            throw new StorageError('旧DBと採番記録の識別子が一致しません。', 409);
        } finally {
          journal.close();
        }
        output.exec('BEGIN IMMEDIATE');
        try {
          output.exec(
            'CREATE TABLE xtea_numbering_identity (id INTEGER PRIMARY KEY CHECK(id=1), journal TEXT NOT NULL) STRICT',
          );
          output.prepare('INSERT INTO xtea_numbering_identity VALUES (1, ?)').run(id);
          // If an old first reservation was committed only to the journal, replay it
          // after binding the identity. Conflicting control rows fail closed.
          recoverNumbering(output);
          output.exec('COMMIT');
        } catch (error) {
          output.exec('ROLLBACK');
          throw error;
        }
      }
    } finally {
      output.close();
    }
  } catch (error) {
    if (mainOwned) rmSync(destination, { force: true });
    if (journalOwned) rmSync(targetJournal, { force: true });
    throw error;
  } finally {
    db?.close();
    log?.close();
  }
}
