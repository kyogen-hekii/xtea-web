import { afterEach, expect, test, vi } from 'vitest';

vi.mock('node:fs', { spy: true });
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join, relative, resolve, toNamespacedPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ProjectStore } from './index';
import { backupDatabase, copySQLiteSnapshotSync, endTransaction, openDatabase } from './sqlite';
import { __sqliteHelperTest as helper } from './sqlite-helper';
import { physicalTable } from './application-store';
import { getNextNumber } from './application-numbering';
import { putWorkspaceFile, readWorkspaceFile } from './workspace-files';
import { numberingFixture } from '../../../tests/fixtures/numbering';

const bases: string[] = [];
afterEach(() => {
  helper.reset();
  for (const base of bases.splice(0)) rmSync(base, { recursive: true, force: true });
});
function paths() {
  // TMP is already extended by unit global setup on Windows. Deliberately use
  // an ordinary path here so the MAX_PATH regression actually tests conversion.
  const parent = process.platform === 'win32' ? resolve('.scratch') : tmpdir();
  mkdirSync(parent, { recursive: true });
  const base = mkdtempSync(join(parent, 'xtea-long-snapshot-'));
  bases.push(base);
  // A project UUID and data.sqlite3 make the main path exactly 240 characters.
  // SQLite's ordinary main-file rollback journal still fits MAX_PATH, but the
  // internal .pending-checkpoint-XXXXXX/data.sqlite3 path is 267 characters.
  const padding = 240 - join(base, '0'.repeat(36), 'data.sqlite3').length - 1;
  expect(padding).toBeGreaterThan(0);
  const root = join(base, 'p'.repeat(padding));
  mkdirSync(root);
  return { base, root };
}
function read(file: string, sql: string) {
  const db = new DatabaseSync(toNamespacedPath(file), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}
function provision(root: string) {
  const store = new ProjectStore(root),
    f = numberingFixture('LongSnapshot');
  const id = store.create({ name: 'Long internal snapshots' }).id;
  store.saveApplication(id, 0, f.definition);
  return { store, f, id };
}
function reserve(file: string, f: ReturnType<typeof numberingFixture>) {
  const db = openDatabase(file);
  try {
    const table = physicalTable(db, f.document.id, f.numbers.id);
    db.prepare(
      `INSERT INTO "${table}" (IDNUMBER,NRCURRENT,NRNUMDIGIT,TXPREFIX,FGWITHCD) VALUES (?,?,?,?,?)`,
    ).run('PLAIN'.padEnd(16), 9, 3, 'P', 'F');
    db.exec('BEGIN IMMEDIATE');
    expect(getNextNumber(db, f.document, 'PLAIN')).toBe('P009');
    endTransaction(db, false);
    putWorkspaceFile(
      db,
      0,
      'notes/日本語.txt',
      Buffer.from('durable workspace').toString('base64'),
    );
    return table;
  } finally {
    db.close();
  }
}
for (const mode of ['persistent', 'fallback'] as const) {
  test(`apply verifies and publishes long internal paired checkpoints through ${mode} copying`, () => {
    const { root } = paths();
    const { store, f, id } = provision(root);
    const file = join(root, id, 'data.sqlite3');
    expect(file).toHaveLength(240);
    expect(join(root, id, '.pending-checkpoint-XXXXXX', 'data.sqlite3')).toHaveLength(267);
    const copiesBefore = helper.counts();
    if (mode === 'fallback') helper.fallbackFor(3);
    expect(store.applyApplication(id, 1, f.document.id).activeRevision).toBe(1);
    const table = reserve(file, f);
    const before = read(file, `SELECT * FROM "${table}"`);
    const journal = read(file + '.numbers', 'SELECT * FROM events ORDER BY sequence');
    f.document.name = 'New active revision';
    store.saveApplication(id, 1, f.definition);
    expect(store.applyApplication(id, 2, f.document.id).activeRevision).toBe(2);
    const checkpoints = readdirSync(join(root, id, 'backups')).filter((name) =>
      name.startsWith('before-apply-'),
    );
    expect(checkpoints).toHaveLength(2);
    const paired = checkpoints
      .map((name) => join(root, id, 'backups', name))
      .find(
        (directory) =>
          JSON.parse(readFileSync(join(directory, 'checkpoint.json'), 'utf8')).numbers !== null,
      )!;
    expect(read(join(paired, 'data.sqlite3'), `SELECT * FROM "${table}"`)).toEqual(before);
    expect(
      read(join(paired, 'data.sqlite3.numbers'), 'SELECT * FROM events ORDER BY sequence'),
    ).toEqual(journal);
    expect(readdirSync(join(root, id)).filter((name) => name.startsWith('.pending-'))).toEqual([]);
    expect(helper.counts().fallbacks - copiesBefore.fallbacks).toBe(mode === 'fallback' ? 3 : 0);
  });

  test(`project export and private restore preview preserve a long-path DB, journal and workspace through ${mode} copying`, () => {
    const { base, root } = paths();
    // Seed at a short location so this regression independently reaches export,
    // rather than depending on long-path apply already working.
    const seeded = provision(join(base, 'seed'));
    seeded.store.applyApplication(seeded.id, 1, seeded.f.document.id);
    const shortFile = join(seeded.store.root, seeded.id, 'data.sqlite3');
    const table = reserve(shortFile, seeded.f);
    const before = read(shortFile, `SELECT * FROM "${table}"`);
    const journal = read(shortFile + '.numbers', 'SELECT * FROM events ORDER BY sequence');
    renameSync(join(seeded.store.root, seeded.id), join(root, seeded.id));
    const store = new ProjectStore(root),
      file = join(root, seeded.id, 'data.sqlite3');
    expect(file).toHaveLength(240);
    const copiesBefore = helper.counts();
    if (mode === 'fallback') helper.fallbackFor(3);
    const bundle = store.exportBackup(seeded.id);
    expect(bundle.files.map((item) => item.path)).toEqual(
      expect.arrayContaining(['data.sqlite3', 'data.sqlite3.numbers', 'data.sqlite3.workspace']),
    );
    const preview = store.previewBackup(Buffer.from(JSON.stringify(bundle)));
    expect(preview).toMatchObject({ numbering: true, migrations: [] });
    expect(store.list().projects.map((project) => project.id)).toEqual([seeded.id]);
    const staged = join(root, '.project-restores', preview.id);
    const restoredId = readdirSync(staged)[0]!;
    expect(join(staged, restoredId, 'data.sqlite3').length).toBeGreaterThan(260);
    const restored = store.confirmRestore(preview.id);
    const restoredFile = join(root, restored.id, 'data.sqlite3');
    expect(new ProjectStore(root).application(restored.id)).toEqual(store.application(seeded.id));
    expect(read(restoredFile, `SELECT * FROM "${table}"`)).toEqual(before);
    expect(read(restoredFile + '.numbers', 'SELECT * FROM events ORDER BY sequence')).toEqual(
      journal,
    );
    expect(Buffer.from(readWorkspaceFile(restoredFile, 'notes/日本語.txt').bytes).toString()).toBe(
      'durable workspace',
    );
    const db = openDatabase(restoredFile);
    try {
      expect(getNextNumber(db, seeded.f.document, 'PLAIN')).toBe('P010');
    } finally {
      db.close();
    }
    expect(
      readdirSync(join(root, seeded.id)).filter((name) =>
        /^\.(pending-checkpoint|backup-export)-/.test(name),
      ),
    ).toEqual([]);
    expect(helper.counts().fallbacks - copiesBefore.fallbacks).toBe(mode === 'fallback' ? 3 : 0);
  });
}

(process.platform === 'win32' ? test : test.skip)(
  'relative Windows snapshot paths resolve in the owner before a reused helper with an older cwd receives them',
  () => {
    const { base } = paths();
    const directories = [join(base, 'first'), join(base, 'second')];
    for (const [index, directory] of directories.entries()) {
      mkdirSync(directory);
      const db = new DatabaseSync(join(directory, 'source.sqlite3'));
      try {
        db.exec('CREATE TABLE item(value INTEGER); INSERT INTO item VALUES (' + index + ')');
      } finally {
        db.close();
      }
    }
    const original = process.cwd();
    try {
      process.chdir(directories[0]!);
      copySQLiteSnapshotSync('source.sqlite3', 'copy.sqlite3');
      const pid = helper.pid();
      expect(pid).toBeGreaterThan(0);
      process.chdir(directories[1]!);
      copySQLiteSnapshotSync('source.sqlite3', 'copy.sqlite3');
      expect(helper.pid()).toBe(pid);
      expect(existsSync(join(directories[1]!, 'copy.sqlite3'))).toBe(true);
      expect(read(join(directories[1]!, 'copy.sqlite3'), 'SELECT * FROM item')).toEqual([
        { value: 1 },
      ]);
      expect(read(join(directories[0]!, 'copy.sqlite3'), 'SELECT * FROM item')).toEqual([
        { value: 0 },
      ]);
    } finally {
      process.chdir(original);
    }
  },
);

test('actual project, staging, snapshot, journal and export names never generate a trailing dot or space component', async () => {
  for (const fn of [mkdirSync, mkdtempSync, linkSync, renameSync]) vi.mocked(fn).mockClear();
  const { root } = paths();
  const store = new ProjectStore(root),
    f = numberingFixture('GeneratedNames');
  f.document.editorSystem!.subDBs = [{ id: 'READ', attributes: { ID: 'READ' } }];
  const id = store.create({ name: 'Generated component safety' }).id;
  try {
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const file = join(root, id, 'data.sqlite3');
    reserve(file, f);
    store.bindSubDb(id, 'READ', file, f.document.id);
    const bundle = store.exportBackup(id);
    const preview = store.previewBackup(Buffer.from(JSON.stringify(bundle)));
    store.confirmRestore(preview.id);
    const observed = [
      ...vi.mocked(mkdirSync).mock.calls.map((args) => String(args[0])),
      ...vi
        .mocked(mkdtempSync)
        .mock.results.flatMap((result) =>
          result.type === 'return' && typeof result.value === 'string' ? [result.value] : [],
        ),
      ...vi.mocked(linkSync).mock.calls.flatMap((args) => [String(args[0]), String(args[1])]),
      ...vi.mocked(renameSync).mock.calls.flatMap((args) => [String(args[0]), String(args[1])]),
    ];
    const ordinary = (path: string) => {
      if (process.platform !== 'win32') return path;
      if (path.startsWith('\\\\?\\UNC\\')) return '\\\\' + path.slice(8);
      return path.startsWith('\\\\?\\') ? path.slice(4) : path;
    };
    const generated = observed
      .map((path) => relative(ordinary(root), ordinary(path)))
      .filter(
        (path) =>
          path &&
          !isAbsolute(path) &&
          path !== '..' &&
          !path.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')),
      );
    expect(generated.length).toBeGreaterThan(20);
    for (const path of generated)
      for (const component of path.split(/[\\/]/)) expect(component, path).not.toMatch(/[. ]$/);
    for (const fragment of [
      '.creating-',
      '.pending-checkpoint-',
      '.backup-export-',
      '.subdb-',
      'snapshot.sqlite3',
      '.initializing-',
      '.numbers',
      '.project-restores',
    ])
      expect(
        generated.some((path) => path.includes(fragment)),
        fragment,
      ).toBe(true);
  } finally {
    await store.closeExecutions();
  }
});

test('asynchronous paired backup normalizes long source and destination paths without changing the source', async () => {
  const { base } = paths();
  const { store, f, id } = provision(join(base, 'seed'));
  store.applyApplication(id, 1, f.document.id);
  const shortFile = join(store.root, id, 'data.sqlite3');
  const table = reserve(shortFile, f);
  const deep = join(base, 'deep', 'd'.repeat(220));
  mkdirSync(deep, { recursive: true });
  const source = join(deep, 'source.sqlite3'),
    destination = join(deep, 'backup.sqlite3');
  renameSync(shortFile, source);
  renameSync(shortFile + '.numbers', source + '.numbers');
  expect(source.length).toBeGreaterThan(260);
  expect(destination.length).toBeGreaterThan(260);
  const before = readFileSync(source),
    journal = readFileSync(source + '.numbers');
  await backupDatabase(source, destination);
  expect(read(destination, `SELECT * FROM "${table}"`)).toEqual(
    read(source, `SELECT * FROM "${table}"`),
  );
  expect(read(destination + '.numbers', 'SELECT * FROM events ORDER BY sequence')).toEqual(
    read(source + '.numbers', 'SELECT * FROM events ORDER BY sequence'),
  );
  expect(readFileSync(source)).toEqual(before);
  expect(readFileSync(source + '.numbers')).toEqual(journal);
});
