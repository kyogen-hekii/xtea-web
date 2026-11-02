import { expect, test, vi } from 'vitest';
import * as childProcess from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { runConsoleProcess } from './sql-console-process';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});
const actualChildProcess =
  await vi.importActual<typeof import('node:child_process')>('node:child_process');

const endless =
  'WITH RECURSIVE n(x) AS (VALUES(1) UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n';
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'e18-process-'));
  const file = join(root, 'data.sqlite3');
  const db = new DatabaseSync(file);
  db.exec(
    "CREATE TABLE rows(ID INTEGER PRIMARY KEY,NOTE TEXT); INSERT INTO rows VALUES(1,'first'),(2,'second')",
  );
  return {
    file,
    db,
    close() {
      db.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
for (const write of [false, true])
  test(`RV-02 killable native SQLite ${write ? 'partially stepped UPDATE' : 'endless read'} times out and releases all locks`, async () => {
    const f = fixture();
    const controller = new AbortController();
    const sql = write
      ? `UPDATE rows SET NOTE=CASE ID WHEN 1 THEN 'changed' ELSE (${endless}) END`
      : endless;
    const before = f.db.prepare('SELECT * FROM rows ORDER BY ID').all();
    let startedAt = 0;
    const work = runConsoleProcess(
      { file: f.file, remote: false, kind: 'execute', sql, confirmed: write },
      {
        budgetMs: 250,
        signal: controller.signal,
        onStarted: () => {
          startedAt = performance.now();
        },
      },
    );
    try {
      await expect(work).rejects.toThrow('制限時間（250ms）');
      expect(startedAt).toBeGreaterThan(0);
      // Excludes process startup, permits OS scheduling/reaping grace, and
      // rules out success caused only by the parent's multi-second fuse.
      expect(performance.now() - startedAt).toBeLessThan(1750);
      // Completion is only reported after process reaping. BEGIN IMMEDIATE also
      // performs SQLite hot-journal recovery after the forced process termination.
      f.db.exec('BEGIN IMMEDIATE');
      expect(f.db.prepare('SELECT * FROM rows ORDER BY ID').all()).toEqual(before);
      f.db.exec('COMMIT');
      const successor = await runConsoleProcess({
        file: f.file,
        remote: false,
        kind: 'execute',
        sql: 'SELECT count(*) AS n FROM rows',
        confirmed: false,
      });
      expect(successor).toMatchObject({ rows: [['2']] });
    } finally {
      controller.abort();
      await work.catch(() => {});
      f.close();
    }
  }, 15000);

test('RV-02 authority loss at commit admission rolls back finite writes; cancellation reaps a running query', async () => {
  const f = fixture();
  const controller = new AbortController();
  try {
    await expect(
      runConsoleProcess(
        {
          file: f.file,
          remote: false,
          kind: 'execute',
          sql: "UPDATE rows SET NOTE='lost'",
          confirmed: true,
        },
        { authorize: () => false },
      ),
    ).rejects.toThrow('認証');
    expect(
      f.db
        .prepare('SELECT NOTE FROM rows ORDER BY ID')
        .all()
        .map((row) => row.NOTE),
    ).toEqual(['first', 'second']);
    const started = deferred();
    const work = runConsoleProcess(
      { file: f.file, remote: false, kind: 'execute', sql: endless, confirmed: false },
      { signal: controller.signal, onStarted: () => started.resolve() },
    );
    const refused = expect(work).rejects.toThrow('中止');
    await started.promise;
    controller.abort();
    await refused;
    f.db.exec('BEGIN IMMEDIATE');
    f.db.exec('ROLLBACK');
  } finally {
    controller.abort();
    f.close();
  }
});

test('RV-02 complete UTF-8 results cross pipe chunks without truncation or exit deadlock', async () => {
  const f = fixture();
  try {
    const value = '界'.repeat(15000);
    f.db.prepare('UPDATE rows SET NOTE=?').run(value);
    const result = await runConsoleProcess({
      file: f.file,
      remote: false,
      kind: 'execute',
      sql: 'SELECT NOTE FROM rows ORDER BY ID',
      confirmed: false,
    });
    expect(result).toMatchObject({ rows: [[value], [value]], truncated: false });
  } finally {
    f.close();
  }
});

test('RV-05 the real SQL child cannot see parent secrets or NODE_OPTIONS', async () => {
  const f = fixture();
  const original = actualChildProcess.spawn;
  vi.stubEnv('XTEA_E18_PARENT_SECRET', 'synthetic-service-secret');
  vi.stubEnv('NODE_OPTIONS', '--require=xtea-must-not-be-loaded');
  const spawn = vi.mocked(childProcess.spawn);
  spawn.mockClear();
  spawn.mockImplementationOnce((command, args, options) => {
    expect(options?.env).not.toHaveProperty('XTEA_E18_PARENT_SECRET');
    expect(options?.env).not.toHaveProperty('NODE_OPTIONS');
    const modified = [...args!];
    modified[modified.length - 1] =
      `if (process.env.XTEA_E18_PARENT_SECRET !== undefined || process.env.NODE_OPTIONS !== undefined)
         throw new Error('Parent environment leaked into SQL child');\n` +
      modified[modified.length - 1];
    return original(command, modified, options);
  });
  try {
    expect(
      await runConsoleProcess({
        file: f.file,
        remote: false,
        kind: 'execute',
        sql: 'SELECT NOTE FROM rows ORDER BY ID',
        confirmed: false,
      }),
    ).toMatchObject({ rows: [['first'], ['second']] });
    expect(spawn).toHaveBeenCalledOnce();
  } finally {
    spawn.mockRestore();
    vi.unstubAllEnvs();
    f.close();
  }
});

test('RV-02 module counting uses the same bounded off-loop runner and explicit archive metadata', async () => {
  const f = fixture();
  try {
    f.db.exec(
      "CREATE TABLE xtea_schema_archives(physical TEXT); INSERT INTO xtea_schema_archives VALUES('rows')",
    );
    const result = await runConsoleProcess({
      file: f.file,
      remote: false,
      kind: 'modules',
      names: [],
    });
    expect(result).toContainEqual({ physical: 'rows', name: 'N/A', rows: '2', archive: true });
  } finally {
    f.close();
  }
});
