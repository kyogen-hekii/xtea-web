import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { ProjectStore, backupDatabase } from './index';
import { openDatabase, transaction } from './sqlite';

test('projects survive reopening and unreadable metadata is reported without modification', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-persist-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: '日本語の業務' });
  expect(new ProjectStore(root).get(project.id)).toEqual(project);
  expect(store.application(project.id).definition.documents[0]!.tables).toEqual([]);
  expect(() => store.get('../outside')).toThrow('見つかりません');
  const path = join(root, project.id, 'project.json');
  writeFileSync(path, '{broken');
  expect(store.list()).toEqual({ projects: [], unreadable: [project.id] });
  expect(readFileSync(path, 'utf8')).toBe('{broken');
});
test('prototype schema is migrated by metadata and existing records are preserved with backup', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-v1-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: '既存の業務' });
  writeFileSync(
    join(root, project.id, 'definition.json'),
    JSON.stringify({
      formatVersion: 1,
      tables: [
        {
          id: 'things',
          name: '記録',
          fields: [
            {
              id: 'code',
              name: '識別子',
              type: 'text',
              maxLength: 10,
              required: true,
              role: 'key',
            },
            {
              id: 'displayName',
              name: '名称',
              type: 'text',
              maxLength: 30,
              required: true,
              role: 'value',
            },
          ],
        },
      ],
    }),
  );
  const file = join(root, project.id, 'data.sqlite3');
  const db = openDatabase(file);
  db.exec(
    "CREATE TABLE things(code TEXT PRIMARY KEY NOT NULL, display_name TEXT NOT NULL) STRICT; INSERT INTO things VALUES ('001','元の名称')",
  );
  db.close();
  const state = store.application(project.id);
  expect(state.definition.documents[0]!.tables[0]!.fields[1]!.id).toBe('display_name');
  store.saveApplication(project.id, 0, state.definition);
  store.applyApplication(project.id, 1, project.id);
  const record = store.applicationList(project.id, 'things_list', {}).records[0]!;
  expect(record.values['things.display_name']).toBe('元の名称');
  const backup = join(root, 'backup.sqlite3');
  await backupDatabase(file, backup);
  store.writeApplicationRecord(project.id, 'things_form', 'update', {
    definitionRevision: 1,
    key: record.key,
    revision: record.revision,
    values: { display_name: '編集後' },
  });
  const restored = openDatabase(backup);
  try {
    expect(restored.prepare('SELECT display_name FROM things').get()?.display_name).toBe(
      '元の名称',
    );
    expect(restored.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
  } finally {
    restored.close();
  }
});
test('SQLite transaction rolls back earlier writes when a later reference constraint fails', () => {
  const db = openDatabase(':memory:');
  try {
    db.exec(
      'CREATE TABLE p(id INTEGER PRIMARY KEY); CREATE TABLE c(id INTEGER REFERENCES p(id)); INSERT INTO p VALUES(1); INSERT INTO c VALUES(1);',
    );
    expect(() =>
      transaction(db, () => {
        db.exec('INSERT INTO p VALUES(2)');
        db.exec('DELETE FROM p WHERE id=1');
      }),
    ).toThrow();
    expect(db.prepare('SELECT id FROM p').all()).toEqual([{ id: 1 }]);
    transaction(db, () => {
      db.exec('DELETE FROM c');
      db.exec('DELETE FROM p');
    });
    expect(db.prepare('SELECT id FROM p').all()).toEqual([]);
  } finally {
    db.close();
  }
});
