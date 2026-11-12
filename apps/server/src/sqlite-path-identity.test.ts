import { afterEach, expect, test, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, toNamespacedPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { PassThrough, Readable } from 'node:stream';
import { ProjectStore, SQLitePathError, sqlitePath } from '@xtea/storage';
import { copySQLiteSnapshotSync, openDatabase } from '../../../packages/storage/src/sqlite';
import { ProjectRestores } from '../../../packages/storage/src/project-backup';
import { __sqliteHelperTest as helper } from '../../../packages/storage/src/sqlite-helper';
import {
  OWNER_STORE_FILE,
  OwnerIdentityCache,
  ownerIdentity,
  recoverOwner,
  setupOwner,
  verifyOwner,
} from './owner-credentials';
import { runOwnerCommand } from './owner-cli';
import { startServer } from './start';
import { definitionInput } from '../../../tests/fixtures/legacy/data';

const roots: string[] = [];
afterEach(() => {
  helper.reset();
  vi.unstubAllEnvs();
  for (const root of roots.splice(0))
    rmSync(toNamespacedPath(root), { recursive: true, force: true });
});
function base() {
  // TMP is already extended by global setup. These cases need ordinary input.
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'win-sqlite-identity-'));
  roots.push(root);
  return root;
}
const windows = process.platform === 'win32' ? test : test.skip;
function refused(operation: () => unknown, component: string) {
  expect(operation).toThrow(SQLitePathError);
  expect(operation).toThrow(JSON.stringify(component));
  expect(operation).toThrow(/Windows file APIs and SQLite.*inconsistently/);
}

windows.each(['data.', 'data '])(
  'short ordinary and extended %s credential checks/opens refuse both lookalikes without changing either',
  async (component) => {
    const parent = base(),
      ordinary = join(parent, 'data'),
      spelling = join(parent, component),
      literal = toNamespacedPath(spelling);
    mkdirSync(ordinary);
    mkdirSync(literal);
    await setupOwner(ordinary, 'ordinary-owner', 'ordinary password');
    const seed = join(parent, 'literal-seed');
    await setupOwner(seed, 'literal-owner', 'literal password');
    // Seed via fs: the Windows SQLite VFS cannot select the dotted literal DB.
    writeFileSync(join(literal, OWNER_STORE_FILE), readFileSync(join(seed, OWNER_STORE_FILE)));
    const beforeOrdinary = readFileSync(join(ordinary, OWNER_STORE_FILE));
    const beforeLiteral = readFileSync(join(literal, OWNER_STORE_FILE));
    expect(beforeOrdinary).not.toEqual(beforeLiteral);
    const ordinaryNames = readdirSync(ordinary),
      literalNames = readdirSync(literal);
    for (const root of [spelling, literal]) {
      const file = join(root, OWNER_STORE_FILE);
      expect(file.length + 8).toBeLessThan(260);
      const open = vi.fn(() => {
        throw Error('A refused path must never reach SQLite');
      });
      refused(() => sqlitePath(file), component);
      refused(() => ownerIdentity(root), component);
      refused(() => new OwnerIdentityCache(root, open).current(), component);
      refused(() => openDatabase(file, true), component);
      expect(open).not.toHaveBeenCalled();
      for (const action of [
        () => setupOwner(root, 'new-owner', 'new password'),
        () => recoverOwner(root, 'replacement password'),
        () => verifyOwner(root, 'ordinary-owner', 'ordinary password'),
      ])
        await expect(action()).rejects.toMatchObject({
          status: 422,
          message: expect.stringContaining(JSON.stringify(component)),
        });
    }
    expect(readFileSync(join(ordinary, OWNER_STORE_FILE))).toEqual(beforeOrdinary);
    expect(readFileSync(join(literal, OWNER_STORE_FILE))).toEqual(beforeLiteral);
    expect(readdirSync(ordinary)).toEqual(ordinaryNames);
    expect(readdirSync(literal)).toEqual(literalNames);
  },
);

windows(
  'ordinary clean short and explicitly extended credential paths check and open the same inode',
  async () => {
    const root = join(base(), 'clean'),
      file = join(root, OWNER_STORE_FILE);
    await setupOwner(root, 'ordinary-owner', 'ordinary password');
    for (const spelling of [root, toNamespacedPath(root)]) {
      const expected = join(spelling, OWNER_STORE_FILE),
        opened: string[] = [];
      expect(sqlitePath(expected)).toBe(expected);
      const cache = new OwnerIdentityCache(spelling, (path) => {
        opened.push(path);
        const checked = statSync(path, { bigint: true }).ino;
        const db = new DatabaseSync(path, { readOnly: true });
        try {
          expect(statSync(db.location()!, { bigint: true }).ino).toBe(checked);
          return db;
        } catch (error) {
          db.close();
          throw error;
        }
      });
      expect(cache.current()?.id).toBe('ordinary-owner');
      expect(opened).toEqual([expected]);
      expect(ownerIdentity(spelling)).toEqual({ id: 'ordinary-owner', generation: 1 });
    }
    expect(existsSync(file)).toBe(true);
  },
);

windows(
  'long clean credential paths use the same extended filename for checks, creation and cached reads',
  async () => {
    const parent = base();
    const padding = 260 - join(parent, OWNER_STORE_FILE).length - 1;
    expect(padding).toBeGreaterThan(0);
    const root = join(parent, 'p'.repeat(padding)),
      file = join(root, OWNER_STORE_FILE);
    expect(file).toHaveLength(260);
    await setupOwner(root, 'long-owner', 'long password');
    const expected = toNamespacedPath(file),
      opened: string[] = [];
    const cache = new OwnerIdentityCache(root, (path) => {
      opened.push(path);
      expect(path).toBe(expected);
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        expect(statSync(db.location()!, { bigint: true }).ino).toBe(
          statSync(path, { bigint: true }).ino,
        );
        return db;
      } catch (error) {
        db.close();
        throw error;
      }
    });
    expect(cache.current()?.id).toBe('long-owner');
    expect(opened).toEqual([expected]);
    expect(await verifyOwner(root, 'long-owner', 'long password')).toEqual({
      id: 'long-owner',
      generation: 1,
    });
  },
);

windows.each(['data.', 'data '])(
  'long ordinary and extended %s credential paths refuse before creating either possible file',
  async (component) => {
    const parent = base(),
      ordinary = join(parent, 'data'),
      ambiguous = join(parent, component);
    mkdirSync(ordinary);
    mkdirSync(toNamespacedPath(ambiguous));
    const padding = 260 - join(ambiguous, OWNER_STORE_FILE).length - 1;
    expect(padding).toBeGreaterThan(0);
    const root = join(ambiguous, 'p'.repeat(padding));
    for (const spelling of [root, toNamespacedPath(root)]) {
      await expect(setupOwner(spelling, 'refused', 'password')).rejects.toMatchObject({
        status: 422,
        message: expect.stringContaining(JSON.stringify(component)),
      });
      refused(() => ownerIdentity(spelling), component);
    }
    expect(readdirSync(ordinary)).toEqual([]);
    expect(readdirSync(toNamespacedPath(ambiguous))).toEqual([]);
  },
);

for (const mode of ['persistent', 'fallback'] as const)
  windows(
    `ambiguous SQLite sources and destinations refuse before ${mode} transport or file creation`,
    () => {
      const parent = base(),
        ordinary = join(parent, 'data'),
        spelling = join(parent, 'data.'),
        literal = toNamespacedPath(spelling);
      mkdirSync(ordinary);
      mkdirSync(literal);
      const seed = join(parent, 'literal-seed');
      mkdirSync(seed);
      for (const [directory, value] of [
        [ordinary, 1],
        [seed, 2],
      ] as const) {
        const db = new DatabaseSync(join(directory, 'source.sqlite3'));
        try {
          db.exec('CREATE TABLE item(value INTEGER); INSERT INTO item VALUES (' + value + ')');
        } finally {
          db.close();
        }
      }
      writeFileSync(join(literal, 'source.sqlite3'), readFileSync(join(seed, 'source.sqlite3')));
      const before = [
        readFileSync(join(ordinary, 'source.sqlite3')),
        readFileSync(join(literal, 'source.sqlite3')),
      ];
      const counts = helper.counts();
      if (mode === 'fallback') helper.fallbackFor(1);
      for (const root of [spelling, literal]) {
        refused(
          () => copySQLiteSnapshotSync(join(root, 'source.sqlite3'), join(parent, 'copy.sqlite3')),
          'data.',
        );
        refused(
          () => copySQLiteSnapshotSync(join(ordinary, 'source.sqlite3'), join(root, 'new.sqlite3')),
          'data.',
        );
      }
      expect(helper.counts()).toEqual(counts);
      expect(existsSync(join(parent, 'copy.sqlite3'))).toBe(false);
      expect(readdirSync(ordinary)).toEqual(['source.sqlite3']);
      expect(readdirSync(literal)).toEqual(['source.sqlite3']);
      expect(readFileSync(join(ordinary, 'source.sqlite3'))).toEqual(before[0]);
      expect(readFileSync(join(literal, 'source.sqlite3'))).toEqual(before[1]);
    },
  );

windows.each(['data.', 'data '])(
  'configured %s roots refuse at startup, creation/import and restore before any directory is created',
  async (component) => {
    const parent = base(),
      bad = join(parent, component);
    vi.stubEnv('XTEA_PORT', '45454');
    for (const root of [bad, toNamespacedPath(bad)]) {
      vi.stubEnv('XTEA_DATA_DIR', root);
      refused(() => startServer({ webRoot: join(parent, 'missing-web') }), component);
      refused(() => new ProjectStore(root), component);
      const initialize = vi.fn();
      refused(() => new ProjectRestores(root, initialize), component);
      const good = join(parent, 'valid');
      const store = new ProjectStore(good);
      // Model an altered configured root at the operation boundary, not just ctor.
      Object.defineProperty(store, 'root', { value: root });
      refused(() => store.create({ name: 'Refused project' }), component);
      refused(() => store.importLegacy(definitionInput), component);
      refused(() => store.previewBackup(Buffer.from('{}')), component);
      const restores = new ProjectRestores(good, initialize);
      Object.defineProperty(restores, 'root', { value: root });
      refused(() => restores.preview(Buffer.from('{}')), component);
      refused(() => restores.confirm('not-a-preview'), component);
      expect(initialize).not.toHaveBeenCalled();
      let read = false;
      const input = Readable.from(
        (async function* () {
          read = true;
          yield 'never read';
        })(),
      );
      const output = new PassThrough();
      try {
        await expect(runOwnerCommand(['setup'], root, input, output)).rejects.toBeInstanceOf(
          SQLitePathError,
        );
        expect(read).toBe(false);
        expect(output.readableLength).toBe(0);
      } finally {
        input.destroy();
        output.destroy();
      }
    }
    expect(existsSync(toNamespacedPath(bad))).toBe(false);
    expect(existsSync(join(parent, 'data'))).toBe(false);
    expect(readdirSync(join(parent, 'valid'))).toEqual(['.project-restores']);
  },
);

windows(
  'the source CLI reports the component/reason before requesting passwords or creating an owner',
  () => {
    const parent = base(),
      root = join(parent, 'data.');
    const child = spawnSync(
      process.execPath,
      ['--no-warnings', '--import', 'tsx', resolve('apps/server/src/index.ts'), 'owner', 'setup'],
      {
        env: { ...process.env, XTEA_DATA_DIR: root },
        input: 'private-owner\nprivate-password\nprivate-password\n',
        encoding: 'utf8',
        windowsHide: true,
        timeout: 20000,
      },
    );
    expect(child.error).toBeUndefined();
    expect(child.status).toBe(1);
    expect(child.stderr).toContain(JSON.stringify('data.'));
    expect(child.stderr).toMatch(/Windows file APIs and SQLite.*inconsistently/);
    expect(child.stderr + child.stdout).not.toMatch(/private-owner|private-password/);
    expect(readdirSync(parent)).toEqual([]);
  },
  30000,
);
