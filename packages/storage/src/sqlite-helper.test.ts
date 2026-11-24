import { afterEach, expect, test, vi } from 'vitest';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { MessagePort, Worker } from 'node:worker_threads';
import { runBoundedOperatorRead } from './application-operator-isolate';
import { oneShotOperatorBootstrap, oneShotOperatorSource } from './application-operator-child';
import {
  __sqliteHelperTest as helper,
  callSQLiteHelper,
  retainSQLitePending,
  sweepRetainedSQLitePending,
  SQLiteHelperExitUnconfirmed,
} from './sqlite-helper';
import {
  backupCheckpointSync,
  bindTransactionGuard,
  copySQLiteSnapshotSync,
  endTransaction,
} from './sqlite';

afterEach(() => helper.reset());

const timeLimit = 'TableOperator SQL: SQLite実行時間の上限を超えました。';
const infinite =
  'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n) SELECT count(*) FROM n';
function database() {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE items (id INTEGER); INSERT INTO items VALUES (1),(2),(3)');
  return db;
}
function errorOf(action: () => unknown) {
  try {
    action();
  } catch (error) {
    return String(error);
  }
  throw new Error('Expected an error');
}

test('generated programs above the Windows argv limit retain persistent reuse and one-shot parity under a fake clock', async () => {
  const db = database();
  helper.padSource(65_536);
  const before = helper.counts();
  vi.useFakeTimers();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT count(*) AS n FROM items')).toEqual([{ n: '3' }]);
    const pid = helper.pid();
    expect(pid).toBeGreaterThan(0);
    expect(runBoundedOperatorRead(db, 'SELECT 4 AS n')).toEqual([{ n: '4' }]);
    expect(helper.pid()).toBe(pid);
    expect(helper.counts()).toEqual({ starts: before.starts + 1, fallbacks: before.fallbacks });
    await vi.advanceTimersByTimeAsync(600_001);
    expect(runBoundedOperatorRead(db, 'SELECT 5 AS n')).toEqual([{ n: '5' }]);
    expect(helper.pid()).toBe(pid);
    const image = (db as DatabaseSync & { serialize(): Uint8Array }).serialize();
    const input = {
      sql: 'SELECT count(*) AS n FROM items',
      snapshot: Buffer.from(image).toString('base64'),
      attachments: [],
      credentialRules: [],
      params: [],
    };
    const oneShot = spawnSync(process.execPath, ['-e', oneShotOperatorBootstrap], {
      input: JSON.stringify({ source: oneShotOperatorSource + '\n' + ' '.repeat(65_536), input }),
      encoding: 'utf8',
      timeout: 2_000,
      windowsHide: true,
    });
    expect(oneShot.error).toBeUndefined();
    expect(oneShot.status, oneShot.stderr).toBe(0);
    expect(JSON.parse(oneShot.stdout)).toEqual({ rows: [{ n: '3' }] });
  } finally {
    vi.useRealTimers();
    db.close();
  }
});

test('a runaway read is killed at the SQL deadline and the next request starts a new OS process', () => {
  const db = database();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT count(*) AS n FROM items')).toEqual([{ n: '3' }]);
    const old = helper.pid();
    expect(old).toBeGreaterThan(0);
    expect(() => runBoundedOperatorRead(db, infinite)).toThrow(timeLimit);
    expect(runBoundedOperatorRead(db, 'SELECT count(*) AS n FROM items')).toEqual([{ n: '3' }]);
    expect(helper.pid()).toBeGreaterThan(0);
    expect(helper.pid()).not.toBe(old);
  } finally {
    db.close();
  }
});

test('disposing a live helper kills its child and reaps it instead of leaving a zombie', async () => {
  const db = database();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid()!;
    expect(pid).toBeGreaterThan(0);
    helper.reset();
    expect(helper.lastDisposeConfirmed()).toBe(true);
    // A reaped child's PID is gone entirely; an unreaped POSIX zombie would
    // keep answering signal 0 forever and time out here.
    await expectExit(pid);
  } finally {
    db.close();
  }
});

test('failure queued before reaping cannot make the owner signal the reaped PID', () => {
  const db = database();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid()!;
    expect(pid).toBeGreaterThan(0);
    const realKill = process.kill.bind(process);
    const spy = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      // Do not let a regression actually signal a potentially reused PID.
      return signal === 0 ? realKill(target, 0) : true;
    });
    try {
      helper.failureThenReapOnce();
      expect(runBoundedOperatorRead(db, 'SELECT 2 AS n')).toEqual([{ n: '2' }]);
      expect(helper.raceOrderObserved()).toBe(true);
      expect(spy.mock.calls.filter(([, signal]) => signal !== 0)).toEqual([]);
    } finally {
      spy.mockRestore();
    }
  } finally {
    db.close();
  }
});

test('a readiness delay longer than the SQL budget is not charged to a fast query', () => {
  const db = database();
  try {
    helper.delayReadiness(2_300);
    const before = helper.counts();
    const start = performance.now();
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    expect(performance.now() - start).toBeGreaterThanOrEqual(2_300);
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
  } finally {
    db.close();
  }
});

test('an externally killed idle helper falls back or restarts without losing a read', () => {
  const db = database();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid()!;
    process.kill(pid, 'SIGKILL');
    expect(runBoundedOperatorRead(db, 'SELECT 2 AS n')).toEqual([{ n: '2' }]);
    expect(runBoundedOperatorRead(db, 'SELECT 3 AS n')).toEqual([{ n: '3' }]);
    expect(helper.pid()).toBeGreaterThan(0);
    expect(helper.pid()).not.toBe(pid);
  } finally {
    db.close();
  }
});

test('an externally killed helper during a read falls back to the one-shot process for that call', () => {
  const db = database();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid()!;
    const before = helper.counts();
    const killer = spawn(
      process.execPath,
      ['-e', `setTimeout(() => { try { process.kill(${pid}, 'SIGKILL'); } catch {} }, 20)`],
      {
        stdio: 'ignore',
        windowsHide: true,
      },
    );
    killer.unref();
    const sql =
      'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<5000000) SELECT sum(x) AS n FROM n';
    expect(runBoundedOperatorRead(db, sql)).toEqual([{ n: '12500002500000' }]);
    expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
    expect(runBoundedOperatorRead(db, 'SELECT 4 AS n')).toEqual([{ n: '4' }]);
    expect(helper.pid()).not.toBe(pid);
  } finally {
    db.close();
  }
});

test('persistent and one-shot reads agree on bigint, bytes, exact decimal, RANGE and attached snapshots', () => {
  const db = database();
  const schema = 'xtea_sub_0123456789abcdef01234567';
  try {
    db.exec(
      `ATTACH DATABASE ':memory:' AS "${schema}"; CREATE TABLE "${schema}".remote (value TEXT); INSERT INTO "${schema}".remote VALUES ('attached')`,
    );
    const sql = `SELECT ? AS integer_value, ? AS binary_value,
      xtea_decimal_add('999999999999999999.99','0.01') AS decimal_value,
      xtea_range_eval('[ ["1","1",null,true],["2","2",null,true],["3","3",null,true] ]',
        '2','1 PRECEDING','CURRENT ROW','SUM','ASC',1,'NO OTHERS',2,'FIRST') AS range_value,
      (SELECT value FROM "${schema}".remote) AS remote_value`;
    const params = [9223372036854775807n, new Uint8Array([0, 1, 255])];
    const persistent = runBoundedOperatorRead(db, sql, params, [schema]);
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, sql, params, [schema])).toEqual(persistent);
    expect(persistent).toEqual([
      {
        integer_value: '9223372036854775807',
        binary_value: 'AAH/',
        decimal_value: '1000000000000000000',
        range_value: '3',
        remote_value: 'attached',
      },
    ]);
    // A new request cannot see the previous request's attachment.
    expect(() => runBoundedOperatorRead(db, `SELECT * FROM "${schema}".remote`)).toThrow();
  } finally {
    db.close();
  }
});

test('the forced one-shot read uses the same generated function preamble', () => {
  const db = database();
  try {
    helper.fallbackOnce();
    expect(runBoundedOperatorRead(db, "SELECT xtea_decimal_add('1.1','2.2') AS n")).toEqual([
      { n: '3.3' },
    ]);
  } finally {
    db.close();
  }
});

test('authorizer and duplicate-column errors match the one-shot path', () => {
  const db = database();
  try {
    for (const sql of [
      'DELETE FROM items',
      'PRAGMA writable_schema=ON',
      "ATTACH DATABASE ':memory:' AS outside",
      'SELECT 1 AS duplicate, 2 AS duplicate',
    ]) {
      const persistent = errorOf(() => runBoundedOperatorRead(db, sql));
      helper.fallbackOnce();
      expect(errorOf(() => runBoundedOperatorRead(db, sql))).toBe(persistent);
    }
    expect(db.prepare('SELECT count(*) AS n FROM items').get()!.n).toBe(3);
  } finally {
    db.close();
  }
});

test('reentrant transport requests are rejected clearly', () => {
  let nested = '';
  const data = {
    get value() {
      nested = errorOf(() => callSQLiteHelper('read', {}));
      return 1;
    },
  };
  callSQLiteHelper('read', data);
  expect(nested).toContain('SQLite helper does not permit re-entrant requests.');
});

test('independent worker threads read different snapshots concurrently and their helpers exit with the threads', async () => {
  const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT);
  const read = resolve('packages/storage/src/application-operator-isolate.ts');
  const transport = resolve('packages/storage/src/sqlite-helper.ts');
  const source = `
    const { parentPort, workerData } = require('node:worker_threads');
    (async () => {
      const { DatabaseSync } = require('node:sqlite');
      // Match the storage package's ESM loader. The eval worker itself is CJS,
      // but application imports can initialize the syntax VM at module startup.
      const { pathToFileURL } = require('node:url');
      const unregister = require('tsx/esm/api').register();
      const { runBoundedOperatorRead } = await import(pathToFileURL(workerData.read).href);
      const { __sqliteHelperTest } = await import(pathToFileURL(workerData.transport).href);
      await unregister();
      const db = new DatabaseSync(':memory:');
      db.exec('CREATE TABLE marker(value TEXT)');
      db.prepare('INSERT INTO marker VALUES (?)').run(workerData.value);
      runBoundedOperatorRead(db, 'SELECT value FROM marker');
      const pid = __sqliteHelperTest.pid();
      const gate = new Int32Array(workerData.gate);
      Atomics.add(gate, 0, 1);
      Atomics.notify(gate, 0);
      while (Atomics.load(gate, 0) < 2) {
        if (Atomics.wait(gate, 0, 1, 10000) === 'timed-out') throw new Error('worker barrier');
      }
      const started = Date.now();
      const rows = runBoundedOperatorRead(db, 'WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<2000000) SELECT (SELECT value FROM marker) AS value, sum(x) AS total FROM n');
      const finished = Date.now();
      db.close();
      parentPort.postMessage({ pid, started, finished, rows });
    })().catch(error => { parentPort.postMessage({ error: String(error) }); process.exitCode = 1; });
  `;
  const workers = ['first', 'second'].map(
    (value) =>
      new Worker(source, {
        eval: true,
        execArgv: ['--no-warnings'],
        workerData: { read, transport, value, gate },
      }),
  );
  type ThreadResult = {
    pid: number;
    started: number;
    finished: number;
    rows: unknown;
    error?: string;
  };
  try {
    const results = await Promise.all(
      workers.map(
        (worker) =>
          new Promise<ThreadResult>((resolveResult, reject) => {
            let result: ThreadResult | undefined;
            worker.on('message', (message) => {
              result = message as ThreadResult;
            });
            worker.on('error', reject);
            worker.on('exit', (code) => {
              if (code !== 0 || !result || result.error)
                reject(new Error(result?.error ?? 'worker failed: ' + code));
              else resolveResult(result);
            });
          }),
      ),
    );
    expect(results[0]!.rows).toEqual([{ value: 'first', total: '2000001000000' }]);
    expect(results[1]!.rows).toEqual([{ value: 'second', total: '2000001000000' }]);
    expect(results[0]!.pid).not.toBe(results[1]!.pid);
    expect(Math.max(...results.map((result) => result.started))).toBeLessThan(
      Math.min(...results.map((result) => result.finished)),
    );
    for (const result of results) await expectExit(result.pid);
  } finally {
    await Promise.all(workers.map((worker) => worker.terminate()));
  }
});

test('reads and online backups share one helper and preserve byte-identical committed snapshots under the writer lock', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-backup-'));
  const source = join(root, 'source.sqlite');
  const fast = join(root, 'persistent.sqlite');
  const legacy = join(root, 'legacy.sqlite');
  const writer = new DatabaseSync(source);
  try {
    writer.exec(`PRAGMA journal_mode=WAL; CREATE TABLE items(id INTEGER PRIMARY KEY AUTOINCREMENT, value TEXT);
      INSERT INTO items(value) VALUES ('committed'); BEGIN IMMEDIATE; INSERT INTO items(value) VALUES ('pending');`);
    const starts = helper.counts().starts;
    expect(runBoundedOperatorRead(writer, 'SELECT count(*) AS n FROM items')).toEqual([{ n: '2' }]);
    const pid = helper.pid();
    copySQLiteSnapshotSync(source, fast);
    expect(helper.pid()).toBe(pid);
    expect(helper.counts().starts).toBe(starts + 1);
    helper.fallbackOnce();
    copySQLiteSnapshotSync(source, legacy);
    expect(readFileSync(fast)).toEqual(readFileSync(legacy));
    const snapshot = new DatabaseSync(fast, { readOnly: true });
    try {
      expect(snapshot.prepare('SELECT id,value FROM items').all()).toEqual([
        { id: 1, value: 'committed' },
      ]);
    } finally {
      snapshot.close();
    }
    expect(writer.isTransaction).toBe(true);
    bindTransactionGuard(writer, () => {
      throw Error('runtime revoked');
    });
    expect(() => endTransaction(writer, true)).toThrow('runtime revoked');
    expect(writer.isTransaction).toBe(true);
    endTransaction(writer, false);
    expect(writer.prepare('SELECT id,value FROM items').all()).toEqual([
      { id: 1, value: 'committed' },
    ]);
    expect(helper.pid()).toBe(pid);
  } finally {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

async function lockedSource(root: string, holdMs = 2_800) {
  const source = join(root, 'locked.sqlite');
  const db = new DatabaseSync(source);
  db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
  db.close();
  const lock = spawn(
    process.execPath,
    [
      '--no-warnings',
      '-e',
      `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('BEGIN EXCLUSIVE');
    require('node:fs').writeSync(1, 'locked\\n');
    setTimeout(() => { db.exec('COMMIT'); db.close(); }, ${holdMs});
  `,
      source,
    ],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  const [chunk] = (await once(lock.stdout!, 'data')) as [Buffer];
  expect(chunk.toString()).toContain('locked');
  return { source, lock };
}

test('an acknowledged online backup has no two-second execution deadline', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-lock-'));
  const { source, lock } = await lockedSource(root);
  try {
    const before = helper.counts();
    const start = performance.now();
    const target = join(root, 'backup.sqlite');
    copySQLiteSnapshotSync(source, target);
    expect(performance.now() - start).toBeGreaterThan(2_000);
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    const result = new DatabaseSync(target, { readOnly: true });
    try {
      expect(result.prepare('SELECT n FROM items').get()).toEqual({ n: 42 });
    } finally {
      result.close();
    }
  } finally {
    if (lock.exitCode === null && lock.signalCode === null) {
      const exited = once(lock, 'exit');
      lock.kill('SIGKILL');
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('an acknowledged backup survives a proxy pause beyond the heartbeat stall bound', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-proxy-paused-'));
  const source = join(root, 'source.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid();
    const before = helper.counts();
    helper.pauseProxyDuringBackupOnce();
    const target = join(root, 'backup.sqlite');
    const start = performance.now();
    copySQLiteSnapshotSync(source, target);
    expect(performance.now() - start).toBeGreaterThan(11_000);
    expect(helper.pid()).toBe(pid);
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    const snapshot = new DatabaseSync(target, { readOnly: true });
    try {
      expect(snapshot.prepare('SELECT n FROM items').get()).toEqual({ n: 42 });
    } finally {
      snapshot.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an externally killed helper after backup acknowledgment fails without retry and the next helper succeeds', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-backup-kill-'));
  const { source, lock } = await lockedSource(root);
  try {
    const db = database();
    try {
      expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    } finally {
      db.close();
    }
    const pid = helper.pid()!;
    const before = helper.counts();
    helper.killOnAckOnce();
    const target = join(root, 'backup.sqlite');
    expect(() => copySQLiteSnapshotSync(source, target)).toThrow(
      'SQLite backup helper exited after acknowledgment.',
    );
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    expect(alive(pid)).toBe(false);
    expect(existsSync(target)).toBe(false);
    copySQLiteSnapshotSync(source, target);
    expect(helper.pid()).not.toBe(pid);
    const result = new DatabaseSync(target, { readOnly: true });
    try {
      expect(result.prepare('SELECT n FROM items').get()).toEqual({ n: 42 });
    } finally {
      result.close();
    }
    helper.fallbackOnce();
    const reference = join(root, 'reference.sqlite');
    copySQLiteSnapshotSync(source, reference);
    expect(readFileSync(target)).toEqual(readFileSync(reference));
  } finally {
    if (lock.exitCode === null && lock.signalCode === null) {
      const exited = once(lock, 'exit');
      lock.kill('SIGKILL');
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('an external kill during an acknowledged, locked backup never retries', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-external-kill-'));
  const { source, lock } = await lockedSource(root);
  try {
    const db = database();
    try {
      expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    } finally {
      db.close();
    }
    const pid = helper.pid()!;
    const before = helper.counts();
    const killer = spawn(
      process.execPath,
      ['-e', `setTimeout(() => { try { process.kill(${pid}, 'SIGKILL'); } catch {} }, 200)`],
      { stdio: 'ignore', windowsHide: true },
    );
    killer.unref();
    const target = join(root, 'destination.sqlite');
    expect(() => copySQLiteSnapshotSync(source, target)).toThrow(
      'SQLite backup helper exited after acknowledgment.',
    );
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    expect(alive(pid)).toBe(false);
    expect(existsSync(target)).toBe(false);
  } finally {
    if (lock.exitCode === null && lock.signalCode === null) {
      const exited = once(lock, 'exit');
      lock.kill('SIGKILL');
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test.skipIf(!['linux', 'darwin'].includes(process.platform)).each(['notice', 'ESRCH'])(
  'dispose enters the zombie grace before releasing the proxy to reap (%s)',
  async (via) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-delay-reap-'));
    const gate = join(root, 'reap-gate');
    const source = join(root, 'source.sqlite');
    const db = new DatabaseSync(source);
    let pid: number | undefined;
    try {
      db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
      expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
      pid = helper.pid()!;
      const before = helper.counts();
      helper.killOnAckOnce();
      helper.delayReapGateOnce(gate);
      if (via === 'ESRCH') helper.reapSilentOnce();
      let observedBeforeRelease = false;
      helper.observeZombieGrace(() => {
        observedBeforeRelease = !existsSync(gate) && alive(pid!);
        writeFileSync(gate, 'release');
      });
      const target = join(root, 'backup.sqlite');
      expect(() => copySQLiteSnapshotSync(source, target)).toThrow(
        'SQLite backup helper exited after acknowledgment.',
      );
      expect(observedBeforeRelease).toBe(true);
      expect(existsSync(gate)).toBe(true);
      // Check immediately at return, not after waiting for a later reap.
      expect(alive(pid)).toBe(false);
      expect(helper.counts().fallbacks).toBe(before.fallbacks);
      expect(existsSync(target)).toBe(false);
    } finally {
      writeFileSync(gate, 'release');
      db.close();
      helper.reset();
      if (pid) await expectExit(pid);
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each([
  ['notice', 3],
  ['last retained copy released', 1],
  ['client released without retention', 1],
] as const)(
  'a generation surviving the zombie grace drops its identity on %s',
  async (end, rounds) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-late-reap-'));
    const source = join(root, 'source.sqlite');
    const db = new DatabaseSync(source);
    try {
      db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
      for (let i = 0; i < rounds; i++) {
        const gate = join(root, `reap-gate-${i}`);
        const pending = mkdtempSync(join(root, '.pending-checkpoint-'));
        // On Linux use real /proc and signal 0. Elsewhere inject the same
        // observations to test the generation/notice path, not the OS state.
        let state = 'S';
        if (process.platform !== 'linux') injectLinuxProc((pid) => procStatLine(pid, state));
        expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
        expect(helper.procIdentityCount()).toBe(1);
        const pid = helper.pid()!;
        const realKill = process.kill.bind(process);
        const spy = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
          if (process.platform !== 'linux' && target === pid && signal === 0) return true;
          return realKill(target, signal);
        });
        try {
          helper.killOnAckOnce();
          helper.delayReapGateOnce(gate);
          // Only the first late notice needs the full production grace. Every
          // gate still stays closed until the synchronous call has returned.
          if (end !== 'notice' || i !== 0) helper.shortenReapGraceOnce();
          let observedGrace = false;
          helper.observeZombieGrace(() => {
            observedGrace = true;
          });
          state = 'Z';
          helper.forceExitUnconfirmedOnce();
          let error: unknown;
          try {
            copySQLiteSnapshotSync(source, join(pending, 'backup.sqlite'));
          } catch (cause) {
            error = cause;
          }
          expect(error).toBeInstanceOf(SQLiteHelperExitUnconfirmed);
          if (end === 'client released without retention') {
            await Promise.resolve(); // let the unused synchronous handoff expire
            expect(helper.procIdentityCount()).toBe(0);
          } else {
            retainSQLitePending(error as SQLiteHelperExitUnconfirmed, pending);
            expect(helper.procIdentityCount()).toBe(1);
            if (end === 'last retained copy released') {
              const second = mkdtempSync(join(root, '.pending-checkpoint-'));
              retainSQLitePending(error as SQLiteHelperExitUnconfirmed, second);
              // Neither this path nor the first is being reclaimed by a PID
              // probe. Remove each copy to exercise the ownership releases.
              helper.setReclaimProbe(() => false);
              rmSync(pending, { recursive: true });
              helper.reset();
              expect(helper.procIdentityCount()).toBe(1);
              rmSync(second, { recursive: true });
              helper.reset();
              expect(helper.procIdentityCount()).toBe(0);
            }
          }
          expect(observedGrace).toBe(true);
          expect(existsSync(gate)).toBe(false);
          expect(alive(pid)).toBe(true);
          writeFileSync(gate, 'release');
          if (end === 'notice') {
            // No probe or release on the way to zero: the copy still owns its
            // reference and only the old proxy's async notice can end the record.
            await vi.waitFor(() => expect(helper.procIdentityCount()).toBe(0), { timeout: 5_000 });
            expect(existsSync(pending)).toBe(true);
          }
        } finally {
          spy.mockRestore();
          writeFileSync(gate, 'release');
          helper.reset();
          await expectExit(pid);
          rmSync(pending, { recursive: true, force: true });
        }
      }
    } finally {
      db.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('an ESRCH reap without a notice ends the record even if the PID is then reused', () => {
  const db = database();
  try {
    injectLinuxProc();
    // The proxy reaps the killed child but sends no report.
    helper.reapSilentOnce();
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid()!;
    expect(helper.procIdentityCount()).toBe(1);
    process.kill(pid, 'SIGKILL');
    const realKill = process.kill.bind(process);
    let sawESRCH = false;
    let countOnReuse: number | undefined;
    const spy = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target !== pid || signal !== 0) return realKill(target, signal);
      if (sawESRCH) {
        countOnReuse = helper.procIdentityCount();
        return true;
      }
      try {
        return realKill(target, signal);
      } catch (error) {
        sawESRCH = (error as NodeJS.ErrnoException).code === 'ESRCH';
        throw error;
      }
    });
    const start = performance.now();
    try {
      helper.reset();
    } finally {
      spy.mockRestore();
    }
    expect(sawESRCH).toBe(true);
    expect(countOnReuse).toBe(0);
    expect(helper.lastDisposeConfirmed()).toBe(true);
    expect(performance.now() - start).toBeLessThan(6_000);
    expect(alive(pid)).toBe(false);
  } finally {
    db.close();
  }
});

test('a reap notice ends the record while the PID entry remains', async () => {
  const db = database();
  let pid: number | undefined;
  try {
    injectLinuxProc();
    // The proxy reports the child's exit on stop without killing it, mimicking
    // a reap notice for a PID already reused by another process.
    helper.stopNoticeOnce();
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    pid = helper.pid()!;
    expect(helper.procIdentityCount()).toBe(1);
    const realKill = process.kill.bind(process);
    let countWhilePresent: number | undefined;
    const spy = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      const present = realKill(target, signal);
      if (target === pid && signal === 0) countWhilePresent = helper.procIdentityCount();
      return present;
    });
    const start = performance.now();
    try {
      helper.reset();
    } finally {
      spy.mockRestore();
    }
    expect(countWhilePresent).toBe(0);
    expect(helper.lastDisposeConfirmed()).toBe(true);
    expect(performance.now() - start).toBeLessThan(2_000);
    expect(alive(pid)).toBe(true);
  } finally {
    db.close();
    if (pid && alive(pid)) {
      process.kill(pid, 'SIGKILL');
      await expectExit(pid);
    }
  }
});

test('a transport exception after acknowledgment still drains the reap notice on PID reuse', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-reap-exception-'));
  const source = join(root, 'source.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const pid = helper.pid()!;
    const before = helper.counts();
    const postMessage = MessagePort.prototype.postMessage;
    let injected = false;
    let gaveUpSimulatingReuse = false;
    let reuseUntil = 0;
    const post = vi.spyOn(MessagePort.prototype, 'postMessage').mockImplementation(function (
      this: MessagePort,
      ...args
    ) {
      if (args[0]?.type === 'continue') {
        injected = true;
        reuseUntil = performance.now() + 5_000;
        throw new Error('Injected transport failure');
      }
      return postMessage.apply(this, args);
    });
    const realKill = process.kill.bind(process);
    const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target === pid && signal === 0 && injected) {
        // Bound the fixture even if the reap report is ignored by the owner.
        if (performance.now() < reuseUntil) return true;
        gaveUpSimulatingReuse = true;
      }
      return realKill(target, signal);
    });
    try {
      helper.killOnAckOnce();
      expect(() => copySQLiteSnapshotSync(source, join(root, 'backup.sqlite'))).toThrow(
        'SQLite backup helper exited after acknowledgment.',
      );
    } finally {
      post.mockRestore();
      kill.mockRestore();
    }
    expect(injected).toBe(true);
    expect(gaveUpSimulatingReuse).toBe(false);
    expect(helper.lastDisposeConfirmed()).toBe(true);
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    await expectExit(pid);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('silent proxy loss before a read acknowledgement uses the read fallback', () => {
  const db = database();
  try {
    const before = helper.counts();
    helper.loseProxyBeforeAckOnce();
    expect(runBoundedOperatorRead(db, 'SELECT count(*) AS n FROM items')).toEqual([{ n: '3' }]);
    expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
  } finally {
    db.close();
  }
});

test('silent proxy loss after a read acknowledgement uses fallback rather than a false SQL deadline', () => {
  const db = database();
  try {
    expect(runBoundedOperatorRead(db, 'SELECT 1 AS n')).toEqual([{ n: '1' }]);
    const before = helper.counts();
    helper.loseProxyAfterReadAckOnce();
    expect(runBoundedOperatorRead(db, 'SELECT count(*) AS n FROM items')).toEqual([{ n: '3' }]);
    expect(helper.testAckObserved()).toBe(true);
    expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
  } finally {
    db.close();
  }
});

test('silent proxy loss before a backup acknowledgement uses the backup fallback', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-proxy-preack-'));
  const source = join(root, 'source.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
    const before = helper.counts();
    helper.loseProxyBeforeAckOnce();
    const target = join(root, 'backup.sqlite');
    copySQLiteSnapshotSync(source, target);
    expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
    const snapshot = new DatabaseSync(target, { readOnly: true });
    try {
      expect(snapshot.prepare('SELECT n FROM items').get()).toEqual({ n: 42 });
    } finally {
      snapshot.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a helper killed before backup acknowledgment falls back for that call', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-preack-'));
  const source = join(root, 'source.sqlite');
  const db = new DatabaseSync(source);
  try {
    db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
    expect(runBoundedOperatorRead(db, 'SELECT n FROM items')).toEqual([{ n: '42' }]);
    const pid = helper.pid()!;
    const before = helper.counts();
    process.kill(pid, 'SIGKILL');
    const target = join(root, 'backup.sqlite');
    copySQLiteSnapshotSync(source, target);
    expect(helper.counts().fallbacks).toBe(before.fallbacks + 1);
    const snapshot = new DatabaseSync(target, { readOnly: true });
    try {
      expect(snapshot.prepare('SELECT n FROM items').get()).toEqual({ n: 42 });
    } finally {
      snapshot.close();
    }
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('an exclusive source lock produces a SQLite locked error without creating a destination', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-busy-'));
  const source = join(root, 'source.sqlite');
  const db = new DatabaseSync(source);
  db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42)');
  db.close();
  const holder = spawn(
    process.execPath,
    [
      '--no-warnings',
      '-e',
      `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('BEGIN EXCLUSIVE');
    require('node:fs').writeSync(1, 'locked\\n');
    process.stdin.resume();
  `,
      source,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  try {
    const [chunk] = (await once(holder.stdout!, 'data')) as [Buffer];
    expect(chunk.toString()).toContain('locked');
    const target = join(root, 'destination.sqlite');
    const before = helper.counts();
    expect(() => copySQLiteSnapshotSync(source, target)).toThrow(/(?:busy|locked)/i);
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    expect(existsSync(target)).toBe(false);
  } finally {
    if (holder.exitCode === null && holder.signalCode === null) {
      const exited = once(holder, 'exit');
      holder.kill('SIGKILL');
      await exited;
    }
    rmSync(root, { recursive: true, force: true });
  }
});

test('an exclusively locked checkpoint journal leaves no advertised checkpoint or pending destination', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-checkpoint-busy-'));
  const source = join(root, 'source.sqlite');
  const destination = join(root, 'backups', 'checkpoint');
  const writer = new DatabaseSync(source);
  writer.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42); BEGIN IMMEDIATE');
  const journal = new DatabaseSync(source + '.numbers');
  journal.exec('CREATE TABLE example(n INTEGER)');
  journal.close();
  const holder = spawn(
    process.execPath,
    [
      '--no-warnings',
      '-e',
      `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('BEGIN EXCLUSIVE');
    require('node:fs').writeSync(1, 'locked\\n');
    process.stdin.resume();
  `,
      source + '.numbers',
    ],
    { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true },
  );
  try {
    const [chunk] = (await once(holder.stdout!, 'data')) as [Buffer];
    expect(chunk.toString()).toContain('locked');
    expect(() => backupCheckpointSync(writer, destination, () => {})).toThrow(/(?:busy|locked)/i);
    expect(existsSync(destination)).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith('.pending-checkpoint-'))).toEqual([]);
    expect(writer.isTransaction).toBe(true);
  } finally {
    if (holder.exitCode === null && holder.signalCode === null) {
      const exited = once(holder, 'exit');
      holder.kill('SIGKILL');
      await exited;
    }
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed acknowledged checkpoint is not advertised and removes its pending directory', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-checkpoint-'));
  const source = join(root, 'source.sqlite');
  const destination = join(root, 'backups', 'checkpoint');
  const writer = new DatabaseSync(source);
  try {
    writer.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42); BEGIN IMMEDIATE');
    helper.killOnAckOnce();
    const before = helper.counts();
    expect(() => backupCheckpointSync(writer, destination, () => {})).toThrow(
      'SQLite backup helper exited after acknowledgment.',
    );
    expect(helper.counts().fallbacks).toBe(before.fallbacks);
    expect(existsSync(destination)).toBe(false);
    expect(readdirSync(root).filter((name) => name.startsWith('.pending-checkpoint-'))).toEqual([]);
    expect(writer.isTransaction).toBe(true);
  } finally {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each(['before-go', 'during-backup'] as const)(
  'silent proxy loss %s after acknowledgment fails without retry and releases checkpoint locks',
  (phase) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-proxy-loss-'));
    const source = join(root, 'source.sqlite');
    const destination = join(root, 'backups', 'checkpoint');
    const writer = new DatabaseSync(source);
    try {
      // Multiple pages let the test-only progress hook abandon the proxy while
      // SQLite online backup is actually active, not merely before its go-ahead.
      writer.exec(
        'CREATE TABLE items(n INTEGER, payload BLOB); INSERT INTO items VALUES (42, zeroblob(1048576)); BEGIN IMMEDIATE',
      );
      const before = helper.counts();
      if (phase === 'before-go') helper.loseProxyBeforeGoOnce();
      else helper.loseProxyDuringBackupOnce();
      expect(() => backupCheckpointSync(writer, destination, () => {})).toThrow(
        'SQLite backup helper exited after acknowledgment.',
      );
      expect(helper.counts().fallbacks).toBe(before.fallbacks);
      expect(existsSync(destination)).toBe(false);
      expect(readdirSync(root).filter((name) => name.startsWith('.pending-checkpoint-'))).toEqual(
        [],
      );
      expect(writer.isTransaction).toBe(true);
      writer.exec('INSERT INTO items VALUES (43, NULL)');
      expect(writer.prepare('SELECT count(*) AS n FROM items').get()!.n).toBe(2);
    } finally {
      if (writer.isTransaction) writer.exec('ROLLBACK');
      writer.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('an unconfirmed child exit retains the private checkpoint rather than racing cleanup', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-proxy-unknown-'));
  const source = join(root, 'source.sqlite');
  const destination = join(root, 'backups', 'checkpoint');
  const writer = new DatabaseSync(source);
  try {
    writer.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42); BEGIN IMMEDIATE');
    helper.killOnAckOnce();
    helper.forceExitUnconfirmedOnce();
    expect(() => backupCheckpointSync(writer, destination, () => {})).toThrow(
      'SQLite backup helper exited after acknowledgment.',
    );
    expect(existsSync(destination)).toBe(false);
    expect(
      readdirSync(root).filter((name) => name.startsWith('.pending-checkpoint-')),
    ).toHaveLength(1);
    expect(writer.prepare('SELECT n FROM items').get()!.n).toBe(42);
  } finally {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('retained private checkpoint is reclaimed only after its child is confirmed gone', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-reclaim-'));
  const source = join(root, 'source.sqlite');
  const destination = join(root, 'backups', 'checkpoint');
  const advertised = join(root, 'backups', 'existing');
  const writer = new DatabaseSync(source);
  try {
    mkdirSync(advertised, { recursive: true });
    writeFileSync(join(advertised, 'keep.txt'), 'advertised');
    writer.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42); BEGIN IMMEDIATE');
    expect(runBoundedOperatorRead(writer, 'SELECT n FROM items')).toEqual([{ n: '42' }]);
    const pid = helper.pid()!;
    helper.killOnAckOnce();
    helper.forceExitUnconfirmedOnce();
    expect(() => backupCheckpointSync(writer, destination, () => {})).toThrow(
      'SQLite backup helper exited after acknowledgment.',
    );
    const names = () => readdirSync(root).filter((name) => name.startsWith('.pending-checkpoint-'));
    expect(names()).toHaveLength(1);
    const realKill = process.kill.bind(process);
    let appearsAlive = true;
    const spy = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target === pid && signal === 0 && appearsAlive) return true;
      return realKill(target, signal);
    });
    helper.setReclaimProbe((target) => target === pid && !appearsAlive);
    try {
      expect(runBoundedOperatorRead(writer, 'SELECT n FROM items')).toEqual([{ n: '42' }]);
      expect(names()).toHaveLength(1);
      appearsAlive = false;
      expect(runBoundedOperatorRead(writer, 'SELECT n FROM items')).toEqual([{ n: '42' }]);
      expect(names()).toEqual([]);
      const nextPid = helper.pid()!;
      helper.killOnAckOnce();
      helper.forceExitUnconfirmedOnce();
      expect(() => backupCheckpointSync(writer, destination, () => {})).toThrow(
        'SQLite backup helper exited after acknowledgment.',
      );
      expect(names()).toHaveLength(1);
      expect(helper.lastDisposeConfirmed()).toBe(true);
      helper.setReclaimProbe((target) => target === nextPid);
      helper.reset();
      expect(names()).toEqual([]);
      expect(readFileSync(join(advertised, 'keep.txt'), 'utf8')).toBe('advertised');
    } finally {
      spy.mockRestore();
    }
  } finally {
    if (writer.isTransaction) writer.exec('ROLLBACK');
    writer.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('marker creation failure reports the error and retains a copy while the child is alive', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-retained-marker-error-'));
  const pending = mkdtempSync(join(root, '.subdb-'));
  // A pre-existing directory at the marker path forces an exclusive-open error.
  mkdirSync(join(pending, '.xtea-retained.json'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  try {
    const error = new SQLiteHelperExitUnconfirmed('unconfirmed exit', child.pid);
    retainSQLitePending(error, pending);
    expect(error.message).toContain('Retained-copy marker could not be written');
    expect(child.pid).toBeGreaterThan(0);
    expect(alive(child.pid!)).toBe(true);
    helper.setReclaimProbe(() => false);
    helper.reset();
    expect(existsSync(pending)).toBe(true);
    child.kill();
    const [code, signal] = await exited;
    expect(code !== null || signal !== null).toBe(true);
    helper.setReclaimProbe((pid) => pid === child.pid);
    helper.reset();
    expect(existsSync(pending)).toBe(false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
    rmSync(root, { recursive: true, force: true });
  }
});

test('a fresh process reclaims marked dead-owner siblings but preserves active and advertised artifacts', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-retained-restart-'));
  const outside = mkdtempSync(join(tmpdir(), 'xtea-retained-outside-'));
  const source = join(root, 'data.sqlite3');
  const prior = join(root, 'backups', 'published');
  let ownerAndHelperExited = false;
  const sqlite = pathToFileURL(resolve('packages/storage/src/sqlite.ts')).href;
  const transport = pathToFileURL(resolve('packages/storage/src/sqlite-helper.ts')).href;
  const ownerSource = `(async () => {
    const { DatabaseSync } = require('node:sqlite');
    const { backupCheckpointSync } = await import(${JSON.stringify(sqlite)});
    const { __sqliteHelperTest } = await import(${JSON.stringify(transport)});
    const db = new DatabaseSync(process.argv[1]);
    db.exec('CREATE TABLE items(n INTEGER); INSERT INTO items VALUES (42); BEGIN IMMEDIATE');
    __sqliteHelperTest.killOnAckOnce();
    __sqliteHelperTest.forceExitUnconfirmedOnce();
    try { backupCheckpointSync(db, process.argv[2], () => {}); throw Error('expected failure'); }
    catch (error) { if (!String(error).includes('after acknowledgment')) throw error; }
    if (!__sqliteHelperTest.lastDisposeConfirmed()) throw Error('helper exit not confirmed');
    db.exec('ROLLBACK'); db.close();
  })().catch(error => { console.error(error); process.exitCode = 1; });`;
  const recoverSource = `(async () => {
    const { DatabaseSync } = require('node:sqlite');
    const { backupCheckpointSync } = await import(${JSON.stringify(sqlite)});
    const { __sqliteHelperTest } = await import(${JSON.stringify(transport)});
    const gone = new Set(JSON.parse(process.argv[3]));
    __sqliteHelperTest.setReclaimProbe(pid => gone.has(pid));
    const db = new DatabaseSync(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    try { backupCheckpointSync(db, process.argv[2], checkpoint => {
      if (checkpoint.prepare('SELECT n FROM items').get().n !== 42) throw Error('wrong checkpoint');
    }); } finally { db.exec('ROLLBACK'); db.close(); }
  })().catch(error => { console.error(error); process.exitCode = 1; });`;
  try {
    mkdirSync(prior, { recursive: true });
    writeFileSync(join(prior, 'checkpoint.json'), '{"format":"published"}');
    writeFileSync(join(prior, 'keep.txt'), 'advertised');
    const advertisedExport = join(root, '.backup-export-ExPort');
    writeFileSync(advertisedExport, 'downloaded export');
    const owner = spawnSync(
      process.execPath,
      [
        '--no-warnings',
        '--import',
        'tsx',
        '-e',
        ownerSource,
        source,
        join(root, 'backups', 'failed'),
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(owner.status, owner.stderr).toBe(0);
    ownerAndHelperExited = true;
    const retainedName = readdirSync(root).find((name) => name.startsWith('.pending-checkpoint-'))!;
    const retained = join(root, retainedName);
    const marker = JSON.parse(readFileSync(join(retained, '.xtea-retained.json'), 'utf8')) as {
      format: string;
      version: number;
      ownerPid: number;
      childPid: number;
    };
    expect(marker).toMatchObject({ format: 'xtea-retained-copy', version: 1, ownerPid: owner.pid });
    expect(marker.childPid).toBeGreaterThan(0);
    const createMarked = (parent: string, prefix: string, value: unknown = marker) => {
      const path = mkdtempSync(join(parent, prefix));
      writeFileSync(join(path, '.xtea-retained.json'), JSON.stringify(value));
      return path;
    };
    const staleExport = createMarked(root, '.backup-export-');
    const staleSubdb = createMarked(root, '.subdb-');
    const createClaimed = (pid: number) => {
      const path = mkdtempSync(join(root, '.subdb-'));
      writeFileSync(
        join(path, `.xtea-retained-claim-${pid}-00000000-0000-4000-8000-000000000001.json`),
        JSON.stringify(marker),
      );
      return path;
    };
    const deadClaim = createClaimed(marker.ownerPid);
    const liveClaim = createClaimed(process.pid);
    const liveOwner = createMarked(root, '.subdb-', { ...marker, ownerPid: process.pid });
    const liveChild = createMarked(root, '.backup-export-', { ...marker, childPid: process.pid });
    const invalid = createMarked(root, '.subdb-', { ...marker, ownerPid: 0 });
    const malformed = mkdtempSync(join(root, '.subdb-'));
    writeFileSync(join(malformed, '.xtea-retained.json'), '{');
    const unmarked = ['.pending-checkpoint-', '.backup-export-', '.subdb-'].map((prefix) =>
      mkdtempSync(join(root, prefix)),
    );
    const disguisedPublished = createMarked(root, '.pending-checkpoint-');
    writeFileSync(join(disguisedPublished, 'checkpoint.json'), '{"format":"xtea-checkpoint"}');
    const unrelated = createMarked(root, 'unrelated-');
    const otherParent = createMarked(outside, '.subdb-');
    const next = join(root, 'backups', 'next');
    const recover = spawnSync(
      process.execPath,
      [
        '--no-warnings',
        '--import',
        'tsx',
        '-e',
        recoverSource,
        source,
        next,
        JSON.stringify([marker.ownerPid, marker.childPid]),
      ],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(recover.status, recover.stderr).toBe(0);
    for (const path of [retained, staleExport, staleSubdb, deadClaim])
      expect(existsSync(path)).toBe(false);
    for (const path of [
      liveOwner,
      liveChild,
      liveClaim,
      invalid,
      malformed,
      ...unmarked,
      disguisedPublished,
      unrelated,
      otherParent,
    ])
      expect(existsSync(path)).toBe(true);
    expect(readFileSync(join(prior, 'keep.txt'), 'utf8')).toBe('advertised');
    expect(readFileSync(advertisedExport, 'utf8')).toBe('downloaded export');
    expect(existsSync(join(next, 'checkpoint.json'))).toBe(true);
  } finally {
    // The owner reports observed helper exit before it exits; otherwise keep
    // the root rather than racing a potentially live writer.
    if (ownerAndHelperExited) rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});

test.each([
  ['sweep', false],
  ['process', false],
  ['sweep', true],
  ['process', true],
] as const)(
  'a %s replacement before claim is quarantined, with cloned marker: %s',
  (mode, cloneMarker) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-retained-race-'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dead = 1_900_000_001;
      const pending = mkdtempSync(join(root, '.subdb-'));
      const saved = join(root, 'saved-original');
      if (mode === 'process')
        retainSQLitePending(new SQLiteHelperExitUnconfirmed('test', dead), pending);
      else
        writeFileSync(
          join(pending, '.xtea-retained.json'),
          JSON.stringify({
            format: 'xtea-retained-copy',
            version: 1,
            ownerPid: dead,
            childPid: dead,
          }),
        );
      helper.setReclaimProbe((pid) => pid === dead);
      let quarantine = '';
      let observed = '';
      helper.beforeReclaimClaimOnce((original, tombstone, kind) => {
        observed = kind;
        quarantine = tombstone;
        renameSync(original, saved);
        mkdirSync(original);
        if (cloneMarker)
          writeFileSync(
            join(original, '.xtea-retained.json'),
            readFileSync(join(saved, '.xtea-retained.json')),
          );
        writeFileSync(join(original, 'in-flight.txt'), 'live');
      });
      if (mode === 'process') helper.reset();
      else sweepRetainedSQLitePending(root);
      expect(observed).toBe(mode);
      expect(existsSync(pending)).toBe(false);
      expect(readFileSync(join(quarantine, 'in-flight.txt'), 'utf8')).toBe('live');
      expect(existsSync(join(saved, '.xtea-retained.json'))).toBe(true);
      expect(warning.mock.calls.some((args) => String(args[0]).includes(quarantine))).toBe(true);
      helper.setReclaimProbe((pid) => pid === dead);
      sweepRetainedSQLitePending(root);
      expect(readFileSync(join(quarantine, 'in-flight.txt'), 'utf8')).toBe('live');
    } finally {
      helper.reset();
      warning.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each(['sweep', 'process'] as const)(
  'a replacement after %s tombstone validation is quarantined and never swept',
  (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-retained-after-claim-'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const dead = 1_900_000_001;
      const pending = mkdtempSync(join(root, '.subdb-'));
      const saved = join(root, 'saved-verified');
      if (mode === 'process')
        retainSQLitePending(new SQLiteHelperExitUnconfirmed('test', dead), pending);
      else
        writeFileSync(
          join(pending, '.xtea-retained.json'),
          JSON.stringify({
            format: 'xtea-retained-copy',
            version: 1,
            ownerPid: dead,
            childPid: dead,
          }),
        );
      writeFileSync(join(pending, 'verified.txt'), 'old');
      helper.setReclaimProbe((pid) => pid === dead);
      let quarantine = '';
      let observed = '';
      helper.afterReclaimVerificationOnce((_original, tombstone, kind) => {
        observed = kind;
        quarantine = tombstone;
        renameSync(tombstone, saved);
        mkdirSync(tombstone);
        writeFileSync(join(tombstone, 'in-flight.txt'), 'live');
      });
      if (mode === 'process') helper.reset();
      else sweepRetainedSQLitePending(root);
      expect(observed).toBe(mode);
      expect(readFileSync(join(quarantine, 'in-flight.txt'), 'utf8')).toBe('live');
      expect(readFileSync(join(saved, 'verified.txt'), 'utf8')).toBe('old');
      expect(warning.mock.calls.some((args) => String(args[0]).includes(quarantine))).toBe(true);
      helper.setReclaimProbe((pid) => pid === dead);
      sweepRetainedSQLitePending(root);
      expect(readFileSync(join(quarantine, 'in-flight.txt'), 'utf8')).toBe('live');
    } finally {
      helper.reset();
      warning.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each(['sweep', 'process'] as const)(
  'a new copy at the original path survives %s tombstone deletion',
  (mode) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-retained-original-'));
    try {
      const dead = 1_900_000_001;
      const pending = mkdtempSync(join(root, '.subdb-'));
      if (mode === 'process')
        retainSQLitePending(new SQLiteHelperExitUnconfirmed('test', dead), pending);
      else
        writeFileSync(
          join(pending, '.xtea-retained.json'),
          JSON.stringify({
            format: 'xtea-retained-copy',
            version: 1,
            ownerPid: dead,
            childPid: dead,
          }),
        );
      helper.setReclaimProbe((pid) => pid === dead);
      let tombstone = '';
      let observed = '';
      helper.afterReclaimVerificationOnce((original, claimed, kind) => {
        observed = kind;
        tombstone = claimed;
        mkdirSync(original);
        writeFileSync(join(original, 'in-flight.txt'), 'live');
      });
      if (mode === 'process') helper.reset();
      else sweepRetainedSQLitePending(root);
      expect(observed).toBe(mode);
      expect(existsSync(tombstone)).toBe(false);
      expect(readFileSync(join(pending, 'in-flight.txt'), 'utf8')).toBe('live');
      sweepRetainedSQLitePending(root);
      expect(readFileSync(join(pending, 'in-flight.txt'), 'utf8')).toBe('live');
    } finally {
      helper.reset();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each([
  ['sweep', 'owner'],
  ['sweep', 'child'],
  ['process', 'child'],
] as const)(
  '%s quarantines a tombstone if the %s PID becomes live after claim',
  (mode, revived) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-retained-live-after-'));
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const owner = 1_900_000_002;
      const child = 1_900_000_001;
      const pending = mkdtempSync(join(root, '.subdb-'));
      if (mode === 'process')
        retainSQLitePending(new SQLiteHelperExitUnconfirmed('test', child), pending);
      else
        writeFileSync(
          join(pending, '.xtea-retained.json'),
          JSON.stringify({
            format: 'xtea-retained-copy',
            version: 1,
            ownerPid: owner,
            childPid: child,
          }),
        );
      writeFileSync(join(pending, 'private.txt'), 'retained');
      helper.setReclaimProbe((pid) => pid === owner || pid === child);
      let quarantine = '';
      let observed = '';
      helper.afterReclaimVerificationOnce((_original, tombstone, kind) => {
        observed = kind;
        quarantine = tombstone;
        helper.setReclaimProbe((pid) => pid === (revived === 'owner' ? child : owner));
      });
      if (mode === 'process') helper.reset();
      else sweepRetainedSQLitePending(root);
      expect(observed).toBe(mode);
      expect(readFileSync(join(quarantine, 'private.txt'), 'utf8')).toBe('retained');
      expect(warning.mock.calls.some((args) => String(args[0]).includes(quarantine))).toBe(true);
      helper.setReclaimProbe((pid) => pid === owner || pid === child);
      sweepRetainedSQLitePending(root);
      expect(readFileSync(join(quarantine, 'private.txt'), 'utf8')).toBe('retained');
    } finally {
      helper.reset();
      warning.mockRestore();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test('an interrupted tombstone deletion is retained for manual recovery, not swept again', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-retained-retry-'));
  try {
    const dead = 1_900_000_001;
    const pending = mkdtempSync(join(root, '.subdb-'));
    writeFileSync(
      join(pending, '.xtea-retained.json'),
      JSON.stringify({
        format: 'xtea-retained-copy',
        version: 1,
        ownerPid: dead,
        childPid: dead,
      }),
    );
    writeFileSync(join(pending, 'busy.sqlite'), 'private data');
    const transport = pathToFileURL(resolve('packages/storage/src/sqlite-helper.ts')).href;
    const retry = `(async () => {
      const fs = require('node:fs');
      const path = require('node:path');
      const rm = fs.rmSync;
      fs.rmSync = (file, options) => {
        if (String(file).includes('.xtea-quarantine-')) throw Error('simulated sharing error');
        return rm(file, options);
      };
      const sync = require('node:module').syncBuiltinESMExports;
      sync();
      const { sweepRetainedSQLitePending, __sqliteHelperTest } = await import(${JSON.stringify(transport)});
      __sqliteHelperTest.setReclaimProbe(pid => pid === ${dead});
      sweepRetainedSQLitePending(process.argv[1]);
      const pending = process.argv[2];
      const names = fs.readdirSync(process.argv[1]).filter(name => name.startsWith(path.basename(pending) + '.xtea-quarantine-'));
      if (names.length !== 1 || fs.existsSync(pending)) throw Error('tombstone missing');
      const quarantine = path.join(process.argv[1], names[0]);
      if (!fs.existsSync(path.join(quarantine, '.xtea-retained.json')) ||
          !fs.existsSync(path.join(quarantine, 'busy.sqlite'))) throw Error('marker or file lost');
      fs.rmSync = rm; sync();
      sweepRetainedSQLitePending(process.argv[1]);
      if (!fs.existsSync(path.join(quarantine, 'busy.sqlite'))) throw Error('quarantine was swept');
    })().catch(error => { console.error(error); process.exitCode = 1; });`;
    const result = spawnSync(
      process.execPath,
      ['--no-warnings', '--import', 'tsx', '-e', retry, root, pending],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(pending)).toBe(false);
    expect(result.stderr).toContain('Retained copy cleanup failed at');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing inode keeps cross-process candidates but permits the unique-marker fast path', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-retained-no-inode-'));
  const own = mkdtempSync(join(root, '.subdb-'));
  const other = mkdtempSync(join(root, '.subdb-'));
  const dead = 1_900_000_001;
  try {
    writeFileSync(
      join(other, '.xtea-retained.json'),
      JSON.stringify({
        format: 'xtea-retained-copy',
        version: 1,
        ownerPid: dead,
        childPid: dead,
      }),
    );
    const transport = pathToFileURL(resolve('packages/storage/src/sqlite-helper.ts')).href;
    const simulate = `(async () => {
      const fs = require('node:fs');
      const lstat = fs.lstatSync;
      fs.lstatSync = (file, options) => {
        const info = lstat(file, options);
        if (options?.bigint && info.isDirectory()) info.ino = 0n;
        return info;
      };
      require('node:module').syncBuiltinESMExports();
      const { retainSQLitePending, SQLiteHelperExitUnconfirmed, sweepRetainedSQLitePending, __sqliteHelperTest } = await import(${JSON.stringify(transport)});
      retainSQLitePending(new SQLiteHelperExitUnconfirmed('test', ${dead}), process.argv[2]);
      __sqliteHelperTest.setReclaimProbe(pid => pid === ${dead});
      sweepRetainedSQLitePending(process.argv[1]);
      if (!fs.existsSync(process.argv[2]) || !fs.existsSync(process.argv[3])) throw Error('cross-process candidate deleted without inode');
      __sqliteHelperTest.reset();
      if (fs.existsSync(process.argv[2]) || !fs.existsSync(process.argv[3])) throw Error('marker fast path failed');
    })().catch(error => { console.error(error); process.exitCode = 1; });`;
    const result = spawnSync(
      process.execPath,
      ['--no-warnings', '--import', 'tsx', '-e', simulate, root, own, other],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(own)).toBe(false);
    expect(existsSync(other)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a sweep keeps a marked directory when checkpoint absence cannot be established', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-retained-manifest-error-'));
  try {
    const dead = 1_900_000_001;
    const pending = mkdtempSync(join(root, '.pending-checkpoint-'));
    writeFileSync(
      join(pending, '.xtea-retained.json'),
      JSON.stringify({
        format: 'xtea-retained-copy',
        version: 1,
        ownerPid: dead,
        childPid: dead,
      }),
    );
    const transport = pathToFileURL(resolve('packages/storage/src/sqlite-helper.ts')).href;
    const denied = `(async () => {
      const fs = require('node:fs');
      const lstat = fs.lstatSync;
      fs.lstatSync = (file, options) => {
        if (String(file).endsWith('checkpoint.json')) throw Object.assign(Error('denied'), { code: 'EACCES' });
        return lstat(file, options);
      };
      require('node:module').syncBuiltinESMExports();
      const { sweepRetainedSQLitePending, __sqliteHelperTest } = await import(${JSON.stringify(transport)});
      __sqliteHelperTest.setReclaimProbe(pid => pid === ${dead});
      sweepRetainedSQLitePending(process.argv[1]);
    })().catch(error => { console.error(error); process.exitCode = 1; });`;
    const result = spawnSync(
      process.execPath,
      ['--no-warnings', '--import', 'tsx', '-e', denied, root],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(existsSync(join(pending, '.xtea-retained.json'))).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('online backup errors carry the SQLite message of the one-shot path', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-helper-backup-error-'));
  try {
    const source = join(root, 'missing.sqlite');
    const target = join(root, 'backup.sqlite');
    // The one-shot error wraps the same SQLite message in execFileSync's
    // "Command failed" process text, which is not part of the contract.
    const actual = errorOf(() => copySQLiteSnapshotSync(source, target));
    expect(actual).toBe('Error: unable to open database file');
    helper.fallbackOnce();
    expect(errorOf(() => copySQLiteSnapshotSync(source, target))).toContain(
      actual.replace(/^Error: /, ''),
    );
    expect(existsSync(target)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

function alive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
async function expectExit(pid: number) {
  const until = Date.now() + 5_000;
  while (alive(pid) && Date.now() < until) await new Promise((r) => setTimeout(r, 25));
  expect(alive(pid)).toBe(false);
}
function ownerSource(runaway: boolean) {
  const read = pathToFileURL(resolve('packages/storage/src/application-operator-isolate.ts')).href;
  const transport = pathToFileURL(resolve('packages/storage/src/sqlite-helper.ts')).href;
  return `(async () => {
    const { DatabaseSync } = require('node:sqlite');
    const { runBoundedOperatorRead } = await import(${JSON.stringify(read)});
    const { __sqliteHelperTest } = await import(${JSON.stringify(transport)});
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE t(n)');
    runBoundedOperatorRead(db, 'SELECT 1');
    require('node:fs').writeSync(1, String(__sqliteHelperTest.pid()) + '\\n');
    ${runaway ? `runBoundedOperatorRead(db, ${JSON.stringify(infinite)});` : 'db.close();'}
  })().catch(e => { console.error(e); process.exitCode = 1; });`;
}

test('the unreferenced child exits after its owner exits normally', async () => {
  const owner = spawnSync(
    process.execPath,
    ['--no-warnings', '--import', 'tsx', '-e', ownerSource(false)],
    { encoding: 'utf8', windowsHide: true },
  );
  expect(owner.status, owner.stderr).toBe(0);
  const pid = Number(owner.stdout.trim());
  expect(pid).toBeGreaterThan(0);
  await expectExit(pid);
});

test('the child watchdog exits on owner death even during synchronous SQLite', async () => {
  const owner = spawn(
    process.execPath,
    ['--no-warnings', '--import', 'tsx', '-e', ownerSource(true)],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  try {
    const chunk = await Promise.race([
      once(owner.stdout!, 'data').then(([data]) => data as Buffer),
      once(owner, 'exit').then(() => {
        throw new Error('Owner exited before reporting its helper');
      }),
    ]);
    const pid = Number(chunk.toString().trim());
    expect(pid).toBeGreaterThan(0);
    expect(alive(pid)).toBe(true);
    owner.kill('SIGKILL');
    await once(owner, 'exit');
    await expectExit(pid);
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) owner.kill('SIGKILL');
  }
});

async function withHeldChildren(count: number, check: (pids: number[]) => Promise<void>) {
  const gate = new Int32Array(new SharedArrayBuffer(4));
  // The worker thread owns the ChildProcess handles but has the same process
  // PID as the test. Its event loop cannot reap while the gate is closed.
  const holder = new Worker(
    `
const { spawn } = require('node:child_process');
const { parentPort, workerData } = require('node:worker_threads');
const children = Array.from({ length: workerData.count }, () =>
  spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }));
parentPort.postMessage(children.map((child) => child.pid));
const gate = new Int32Array(workerData.gate);
while (Atomics.load(gate, 0) === 0) Atomics.wait(gate, 0, 0, 100);
// After releasing the gate, the referenced handles keep this thread alive
// until it reaps its own children. PID 1 is not involved.
for (const child of children) { try { child.kill('SIGKILL'); } catch {} }
`,
    { eval: true, workerData: { count, gate: gate.buffer } },
  );
  const holderExited = once(holder, 'exit'); // register before waiting for the PIDs
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pids: number[] = [];
  try {
    const [reported] = await Promise.race([
      once(holder, 'message'),
      holderExited.then(() => {
        throw new Error('Holder exited before reporting its children');
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Holder never reported its children')), 10_000);
      }),
    ]);
    expect(reported).toHaveLength(count);
    expect(reported.every((pid: number) => Number.isSafeInteger(pid) && pid > 0)).toBe(true);
    pids = reported;
    await check(pids);
  } finally {
    clearTimeout(timer);
    Atomics.store(gate, 0, 1);
    Atomics.notify(gate, 0);
    await holderExited;
    for (const pid of pids) await expectExit(pid);
  }
}

test.skipIf(process.platform !== 'linux')(
  'an unreaped Linux zombie is confirmed gone only with its recorded identity',
  () =>
    withHeldChildren(2, async ([recordedPid, unrecordedPid]) => {
      const recorded = helper.observeProcIdentity(recordedPid!);
      try {
        process.kill(recordedPid!, 'SIGKILL');
        process.kill(unrecordedPid!, 'SIGKILL');
        await vi.waitFor(() => expect(recorded.gone()).toBe(true), { timeout: 5_000 });
        expect(alive(recordedPid!)).toBe(true);
        expect(recorded.gone()).toBe(true); // the first Z probe did not consume it
        // Verify the unrecorded child is fully dead, not just a zombie leader
        // with other threads still running, before testing the missing record.
        await vi.waitFor(
          () => {
            const stat = readFileSync(`/proc/${unrecordedPid}/stat`, 'utf8');
            const fields = stat
              .slice(stat.lastIndexOf(')') + 1)
              .trimStart()
              .split(/\s+/);
            expect(fields[0]).toBe('Z'); // state (field 3)
            expect(fields[17]).toBe('1'); // num_threads (field 20)
          },
          { timeout: 5_000 },
        );
        expect(alive(unrecordedPid!)).toBe(true);
        expect(helper.childGone(unrecordedPid)).toBe(false);
        expect(helper.childGone(process.pid)).toBe(false);
        expect(helper.childGone(undefined)).toBe(false);
      } finally {
        recorded.release();
      }
    }),
);

test.skipIf(process.platform !== 'darwin')('macOS confirms a killed, unreaped child is gone', () =>
  withHeldChildren(1, async ([pid]) => {
    process.kill(pid!, 'SIGKILL');
    // The gate is still closed; ps must see an actual zombie, not a vanished PID.
    await vi.waitFor(
      () => {
        const result = spawnSync('/bin/ps', ['-o', 'stat=', '-p', String(pid)], {
          encoding: 'utf8',
          timeout: 1_000,
          killSignal: 'SIGKILL',
        });
        expect(result.status).toBe(0);
        expect(result.stdout.trim().startsWith('Z')).toBe(true);
      },
      { timeout: 5_000 },
    );
    expect(helper.childGone(pid)).toBe(true);
  }),
);

function procStatLine(
  pid: number,
  state = 'S',
  ppid = process.pid,
  threads = 1,
  starttime = '999',
) {
  // After comm: state(3), ppid(4), 15 fields (5..19), num_threads(20),
  // itrealvalue(21), starttime(22). Include parentheses in comm.
  return `${pid} (node ) test) ${state} ${ppid}${' 0'.repeat(15)} ${threads} 0 ${starttime}\n`;
}

function injectLinuxProc(
  readStat = (pid: number) => procStatLine(pid),
  readSelfStatus = () => `NStgid:\t${process.pid}\n`,
) {
  helper.setPosixStateSource({ kind: 'linux', proc: { readStat, readSelfStatus } });
}

test('Linux requires a single-level NStgid and matching spawn identity, one thread and Z', async () => {
  // A genuinely live child answers signal 0. Only the injected classifier can
  // say it's gone, even when the stat fields alone would match perfectly.
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  const exited = once(child, 'exit');
  const records: ReturnType<typeof helper.observeProcIdentity>[] = [];
  const record = () => {
    const generation = helper.observeProcIdentity(child.pid!);
    records.push(generation);
    return generation;
  };
  const ownPid = process.pid;
  const otherPid = ownPid + 1;
  const ownStatus = `NStgid:\t${ownPid}\nNSpid:\t${ownPid}\n`;
  const invalidStatuses = [
    ['matching PID in two levels', `NStgid:\t${ownPid}\t${ownPid}\n`],
    ['missing NStgid', `NSpid:\t${ownPid}\n`],
    ['different PID', `NStgid:\t${otherPid}\n`],
    ['unreadable status', undefined],
  ] as const;
  let status: string | undefined = ownStatus;
  let stat: string | undefined;
  const writeStat = (...fields: Parameters<typeof procStatLine>) =>
    (stat = procStatLine(...fields));
  try {
    expect(child.pid).toBeGreaterThan(0);
    const pid = child.pid!;
    injectLinuxProc(
      () => {
        if (stat === undefined) throw new Error('No stat');
        return stat;
      },
      () => {
        if (status === undefined) throw new Error('No /proc/self/status');
        return status;
      },
    );
    writeStat(pid, 'Z');
    expect(helper.childGone(pid)).toBe(false); // unrecorded, despite matching PPID
    for (const [label, badStatus] of invalidStatuses) {
      status = badStatus;
      const unrecorded = record();
      status = ownStatus;
      expect(unrecorded.gone(), `spawn snapshot: ${label}`).toBe(false);
    }
    writeStat(pid, 'S', otherPid);
    const foreign = record();
    writeStat(pid, 'Z', otherPid);
    expect(foreign.gone()).toBe(false);
    stat = undefined;
    const unavailable = record();
    writeStat(pid, 'Z');
    expect(unavailable.gone()).toBe(false);
    writeStat(pid, 'S');
    const recorded = record();
    expect(helper.procIdentityCount()).toBe(1);
    expect(recorded.gone()).toBe(false);
    writeStat(pid, 'Z', otherPid);
    expect(recorded.gone()).toBe(false);
    writeStat(pid, 'Z', process.pid, 1, '4242');
    expect(recorded.gone()).toBe(false);
    writeStat(pid, 'Z', process.pid, 3);
    expect(recorded.gone()).toBe(false);
    stat = undefined;
    expect(recorded.gone()).toBe(false);
    writeStat(pid, 'Z');
    for (const [label, badStatus] of invalidStatuses) {
      status = badStatus;
      expect(recorded.gone(), `probe: ${label}`).toBe(false);
    }
    status = ownStatus;
    expect(recorded.gone()).toBe(true);
  } finally {
    for (const generation of records) generation.release();
    child.kill('SIGKILL');
    await exited;
  }
});

test('a late notice and release cannot touch the next generation at a reused PID', () => {
  const pid = process.pid; // a PID that answers signal 0 throughout the simulation
  let starttime = '1';
  injectLinuxProc(() => procStatLine(pid, 'Z', process.pid, 1, starttime));
  const older = helper.observeProcIdentity(pid);
  starttime = '2';
  const newer = helper.observeProcIdentity(pid);
  try {
    expect(helper.procIdentityCount()).toBe(2);
    expect(older.gone()).toBe(false);
    expect(newer.gone()).toBe(true);
    older.reap();
    expect(helper.procIdentityCount()).toBe(1);
  } finally {
    older.release();
    try {
      expect(newer.gone()).toBe(true);
    } finally {
      newer.release();
    }
  }
  expect(helper.procIdentityCount()).toBe(0);
});

test('the ps zombie probe judges one state field and stays alive on failure', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-ps-zombie-'));
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
    stdio: 'ignore',
    windowsHide: true,
  });
  // The vitest setup redirects tmpdir to a \\?\-namespaced path, which Node
  // cannot load as a module path; strip the prefix for the spawned fake ps.
  const fake = (name: string, body: string) => {
    const script = join(root, name);
    writeFileSync(script, body);
    return script.replace(/^\\\\\?\\/, '');
  };
  const viaPs = (script: string) =>
    helper.setPosixStateSource({
      kind: 'darwin',
      ps: { command: process.execPath, prefix: [script] },
    });
  try {
    expect(child.pid).toBeGreaterThan(0);
    viaPs(fake('zombie.cjs', "process.stdout.write('Z+\\n');\n"));
    expect(helper.childGone(child.pid!)).toBe(true);
    viaPs(fake('alive.cjs', "process.stdout.write('S\\n');\n"));
    expect(helper.childGone(child.pid!)).toBe(false);
    viaPs(fake('lowercase.cjs', "process.stdout.write('z\\n');\n"));
    expect(helper.childGone(child.pid!)).toBe(false);
    viaPs(fake('words.cjs', "process.stdout.write('Z sleeping 1\\n');\n"));
    expect(helper.childGone(child.pid!)).toBe(false);
    // A missing ps, and a ps that ignores the timeout, both stay "alive".
    helper.setPosixStateSource({
      kind: 'darwin',
      ps: { command: join(root, 'missing'), prefix: [] },
    });
    expect(helper.childGone(child.pid!)).toBe(false);
    const start = performance.now();
    viaPs(fake('slow.cjs', "setTimeout(() => process.stdout.write('Z\\n'), 30_000);\n"));
    expect(helper.childGone(child.pid!)).toBe(false);
    expect(performance.now() - start).toBeLessThan(10_000);
  } finally {
    helper.setPosixStateSource(undefined);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    rmSync(root, { recursive: true, force: true });
  }
});
