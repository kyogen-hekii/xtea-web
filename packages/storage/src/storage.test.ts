import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'vite-plus/test';
import { ProjectStore, backupDatabase } from './index';
import { openDatabase, transaction } from './sqlite';

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-storage-test-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: '検証用', template: 'department' });
  return { root, store, project, dbPath: join(root, project.id, 'data.sqlite3') };
}

describe('project persistence and business updates', () => {
  test('JSON definitions and SQLite records survive reopening, including Japanese text', () => {
    const { root, store, project } = fixture();
    store.addDepartment(project.id, {
      code: 'OPS',
      name: '業務管理部',
      parentCode: 'HQ',
      notes: '日本語のメモ',
    });
    const reopened = new ProjectStore(root);
    expect(reopened.get(project.id)).toEqual(project);
    expect(reopened.departments(project.id)).toContainEqual({
      code: 'OPS',
      name: '業務管理部',
      parentCode: 'HQ',
      notes: '日本語のメモ',
      revision: 1,
    });
    expect(reopened.definition(project.id).tables[0]?.fields).toHaveLength(4);
    expect(
      JSON.parse(readFileSync(join(root, project.id, 'project.json'), 'utf8')).formatVersion,
    ).toBe(1);
  });

  test('rejects stale updates, stale deletes, duplicate keys, missing parents and cycles without changing data', () => {
    const { store, project } = fixture();
    const before = store.departments(project.id);
    expect(() => store.addDepartment(project.id, { code: 'HQ', name: '重複' })).toThrow(
      '使われています',
    );
    expect(() =>
      store.addDepartment(project.id, { code: 'OPS', name: '業務', parentCode: 'NONE' }),
    ).toThrow('見つかりません');
    expect(() =>
      store.updateDepartment(project.id, 'HQ', {
        name: '本社',
        parentCode: 'SALES',
        notes: '',
        revision: 1,
      }),
    ).toThrow('循環');
    expect(() => store.deleteDepartment(project.id, 'HQ', 1)).toThrow('下位部門');
    expect(store.departments(project.id)).toEqual(before);
    const updated = store.updateDepartment(project.id, 'DEV', {
      name: '製品開発部',
      parentCode: 'HQ',
      notes: '',
      revision: 1,
    });
    expect(updated.revision).toBe(2);
    expect(() =>
      store.updateDepartment(project.id, 'DEV', {
        name: '古い更新',
        parentCode: null,
        notes: '',
        revision: 1,
      }),
    ).toThrow('別の画面');
    expect(() => store.deleteDepartment(project.id, 'DEV', 1)).toThrow('別の画面');
    expect(store.departments(project.id).find((row) => row.code === 'DEV')?.name).toBe(
      '製品開発部',
    );
    store.deleteDepartment(project.id, 'DEV', 2);
    expect(store.departments(project.id).some((row) => row.code === 'DEV')).toBe(false);
  });

  test('validates lengths and key format before writing; blank projects reject sample operations', () => {
    const { store, project } = fixture();
    expect(() =>
      store.addDepartment(project.id, { code: 'ABCDE1', name: '長すぎるコード' }),
    ).toThrow();
    expect(() => store.addDepartment(project.id, { code: 'OPS', name: 'あ'.repeat(31) })).toThrow();
    expect(() => store.addDepartment(project.id, { code: 'OPS', name: '  ' })).toThrow();
    const blank = store.create({ name: '空' });
    expect(store.definition(blank.id).tables).toEqual([]);
    expect(() => store.departments(blank.id)).toThrow('部門管理がありません');
    expect(() => store.get('../outside')).toThrow('見つかりません');
  });

  test('lists valid projects and reports unreadable metadata without modifying it', () => {
    const { root, store, project } = fixture();
    const good = store.create({ name: '正常' });
    const file = join(root, project.id, 'project.json');
    writeFileSync(file, '{broken');
    expect(store.list()).toEqual({ projects: [good], unreadable: [project.id] });
    expect(readFileSync(file, 'utf8')).toBe('{broken');
  });
});

describe('SQLite guarantees', () => {
  test('rolls back a partial parent/child update and permits child-then-parent deletion in one transaction', () => {
    const { dbPath } = fixture();
    const db = openDatabase(dbPath);
    try {
      expect(() =>
        transaction(db, () => {
          db.prepare('DELETE FROM departments WHERE code = ?').run('DEV');
          db.prepare('DELETE FROM departments WHERE code = ?').run('HQ');
        }),
      ).toThrow();
      expect(db.prepare('SELECT count(*) AS count FROM departments').get()?.count).toBe(3);
      transaction(db, () => {
        db.exec("DELETE FROM departments WHERE parent_code = 'HQ'");
        db.exec("DELETE FROM departments WHERE code = 'HQ'");
      });
      expect(db.prepare('SELECT count(*) AS count FROM departments').get()?.count).toBe(0);
    } finally {
      db.close();
    }
  });

  test('creates a consistent SQLite backup that can be opened independently', async () => {
    const { root, dbPath, store, project } = fixture();
    store.addDepartment(project.id, { code: 'OPS', name: '業務' });
    const destination = join(root, 'backup.sqlite3');
    await backupDatabase(dbPath, destination);
    store.deleteDepartment(project.id, 'OPS', 1);
    const restored = openDatabase(destination);
    try {
      expect(restored.prepare('PRAGMA integrity_check').get()?.integrity_check).toBe('ok');
      expect(restored.prepare('SELECT name FROM departments WHERE code = ?').get('OPS')?.name).toBe(
        '業務',
      );
      expect(() => restored.exec("DELETE FROM departments WHERE code = 'HQ'")).toThrow();
    } finally {
      restored.close();
    }
  });
});
