import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import type { SqlCompatibilityContext } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase, closeDatabase } from './sqlite';
import {
  readSqlContext,
  writeSqlContext,
  validateSqlContextVersions,
} from './sql-compatibility-context';
const context: SqlCompatibilityContext = {
  version: 1,
  connectionUser: 'DB_USER',
  currentSchema: 'DB_USER',
  sqlAuthorization: true,
  currentRole: null,
  territory: null,
  formatProfile: null,
};
test('versioned context saves, conflicts, resets, reopens without changing existing business rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-context-'));
  let db = openDatabase(join(root, 'data.sqlite3'));
  try {
    db.exec(
      "CREATE TABLE rows(id INTEGER PRIMARY KEY,value TEXT); INSERT INTO rows VALUES(1,'untouched')",
    );
    expect(readSqlContext(db)).toEqual({ revision: 0, context: null });
    expect(writeSqlContext(db, 0, context)).toEqual({ revision: 1, context });
    expect(() => writeSqlContext(db, 0, context)).toThrow('再読込');
    closeDatabase(db);
    db = openDatabase(join(root, 'data.sqlite3'));
    expect(readSqlContext(db)).toEqual({ revision: 1, context });
    expect(writeSqlContext(db, 1, null)).toEqual({ revision: 2, context: null });
    expect(db.prepare('SELECT * FROM rows').all()).toEqual([{ id: 1, value: 'untouched' }]);
    expect(
      db.prepare('SELECT revision FROM xtea_sql_context_versions ORDER BY revision').all(),
    ).toEqual([{ revision: 1 }, { revision: 2 }]);
    validateSqlContextVersions(db);
  } finally {
    closeDatabase(db);
    rmSync(root, { recursive: true, force: true });
  }
});
test('context backup/restore retains every version and rejects a malformed retained version', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-context-store-'));
  const store = new ProjectStore(root);
  try {
    const id = store.create({ name: 'SQL compatibility' }).id;
    expect(store.sqlCompatibilityContext(id)).toMatchObject({
      revision: 0,
      context: null,
      candidates: [],
    });
    store.saveSqlCompatibilityContext(id, 0, context);
    store.saveSqlCompatibilityContext(id, 1, { ...context, currentSchema: 'Later' });
    const portable = store.exportAssets(id);
    expect(portable.sqlContext).toEqual({ ...context, currentSchema: 'Later' });
    const imported = store.create({ name: 'Portable SQL context' }).id;
    const state = store.application(imported);
    store.importAssets(imported, 0, state.revision, portable);
    // Import is not authentication/confirmation. The exact values survive as a
    // candidate, then the owner explicitly activates them with a revision check.
    expect(store.sqlCompatibilityContext(imported)).toMatchObject({
      revision: 0,
      context: null,
      portableCandidate: portable.sqlContext,
    });
    expect(store.exportAssets(imported).sqlContext).toEqual(portable.sqlContext);
    store.saveSqlCompatibilityContext(
      imported,
      0,
      store.sqlCompatibilityContext(imported).portableCandidate,
    );
    expect(store.sqlCompatibilityContext(imported).context).toEqual(portable.sqlContext);
    const backup = store.exportBackup(id);
    const preview = store.previewBackup(Buffer.from(JSON.stringify(backup)));
    const restored = store.confirmRestore(preview.id);
    expect(store.sqlCompatibilityContext(restored.id)).toMatchObject({
      revision: 2,
      context: { ...context, currentSchema: 'Later' },
    });
    expect(() => store.saveSqlCompatibilityContext(restored.id, 1, context)).toThrow('再読込');
    const db = openDatabase(join(root, restored.id, 'data.sqlite3'));
    try {
      expect(db.prepare('SELECT COUNT(*) AS n FROM xtea_sql_context_versions').get()?.n).toBe(2);
      db.prepare("UPDATE xtea_sql_context_versions SET context='{}' WHERE revision=1").run();
      expect(() => validateSqlContextVersions(db)).toThrow();
    } finally {
      closeDatabase(db);
    }
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});
