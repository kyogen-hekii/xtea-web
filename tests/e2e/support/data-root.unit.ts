import assert from 'node:assert/strict';
import { fork, spawn } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve, toNamespacedPath } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { e2eDataRoot, initializeE2eDataRoot, pruneE2eRoots } from './data-root';

const hour = 60 * 60 * 1000;
const now = Date.now();
function fixture(t: { after: (fn: () => void) => void }) {
  const cwd = mkdtempSync(join(tmpdir(), 'xtea-e2e-root-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const parent = join(cwd, '.scratch', 'e2e-runs');
  mkdirSync(parent, { recursive: true });
  let sequence = 0;
  const run = (started: number, pid = 12345) => {
    const path = join(parent, `run-${started}-${pid}-${String(++sequence).padStart(32, '0')}`);
    mkdirSync(path);
    utimesSync(path, new Date(started), new Date(started));
    return path;
  };
  return { cwd, parent, run };
}

test('resolution creates an empty unique root, propagates it, and honors explicit roots', (t) => {
  const { cwd, parent } = fixture(t);
  assert.throws(() => e2eDataRoot({}), /not initialized/);
  assert.throws(() => e2eDataRoot({ XTEA_E2E_RUN_ROOT: 'relative' }), /not initialized/);
  assert.throws(() => initializeE2eDataRoot({ cwd, env: { XTEA_E2E_DATA_DIR: '' } }), /empty/);
  const env: NodeJS.ProcessEnv = {};
  const first = initializeE2eDataRoot({ cwd, env, now });
  assert.match(first, /[\\/]run-\d{13}-\d+-[a-f\d]{32}$/);
  assert.equal(e2eDataRoot(env), first);
  assert.deepEqual(readdirSync(first), []);
  assert.equal(initializeE2eDataRoot({ cwd, env, now: now + 1 }), first);
  const workerEnv = { ...env };
  assert.equal(
    initializeE2eDataRoot({
      cwd,
      env: workerEnv,
      now,
      pid: process.pid + 1,
      parentPid: process.pid,
    }),
    first,
  );
  const nestedEnv = { ...env };
  const nested = initializeE2eDataRoot({
    cwd,
    env: nestedEnv,
    now,
    pid: process.pid + 2,
    parentPid: process.pid + 1,
  });
  assert.notEqual(first, nested);
  const next = initializeE2eDataRoot({ cwd, env: {}, now });
  assert.notEqual(first, next);
  assert.equal(resolve(first, '..'), toNamespacedPath(parent));
  const explicit: NodeJS.ProcessEnv = { XTEA_E2E_DATA_DIR: 'my-data' };
  assert.equal(
    initializeE2eDataRoot({ cwd, env: explicit }),
    toNamespacedPath(join(cwd, 'my-data')),
  );
  assert.equal(e2eDataRoot(explicit), toNamespacedPath(join(cwd, 'my-data')));
  assert.equal(existsSync(join(cwd, 'my-data')), false);
});

test('a direct child inherits the root and its nested child gets a fresh root', async (t) => {
  const { cwd } = fixture(t);
  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.XTEA_E2E_RUN_ROOT;
  delete env.XTEA_E2E_RUN_OWNER_PID;
  delete env.XTEA_E2E_DATA_DIR;
  const first = initializeE2eDataRoot({ cwd, env, now });
  const helper = pathToFileURL(resolve('tests/e2e/support/data-root.ts')).href;
  const probe = join(cwd, 'nested-cli-probe.mjs');
  writeFileSync(
    probe,
    `import { fork } from 'node:child_process';
import { initializeE2eDataRoot } from ${JSON.stringify(helper)};
const root = initializeE2eDataRoot({cwd: process.env.PROBE_CWD});
if (process.argv[2] === 'nested') process.send({ nested: root });
else {
  const child = fork(process.argv[1], ['nested'], {execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc']});
  child.on('message', message => process.send({ direct: root, ...message }));
  child.on('exit', code => { if (code !== 0) process.exit(code || 1); });
}`,
  );
  const child = fork(probe, [], {
    cwd: resolve('.'),
    env: { ...env, PROBE_CWD: cwd },
    execArgv: ['--import', 'tsx'],
    stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
  });
  try {
    const roots = await new Promise<{ direct: string; nested: string }>((done, fail) => {
      let errors = '';
      child.stderr!.on('data', (bytes: Buffer) => (errors += bytes.toString()));
      child.once('message', (message) => done(message as { direct: string; nested: string }));
      child.once('error', fail);
      child.once('exit', (code) => fail(Error(`nested CLI exited ${code}: ${errors}`)));
    });
    assert.equal(roots.direct, first);
    assert.notEqual(roots.nested, first);
    assert.equal(resolve(roots.nested, '..'), toNamespacedPath(join(cwd, '.scratch', 'e2e-runs')));
    await new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once('exit', () => done());
    });
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill();
  }
});

test('generated roots support a long SQLite path', (t) => {
  const { cwd } = fixture(t);
  const root = initializeE2eDataRoot({ cwd, env: {}, now });
  const directory = join(root, 'long-' + 'a'.repeat(180));
  mkdirSync(directory);
  const db = new DatabaseSync(join(directory, 'data.sqlite3'));
  try {
    db.exec('CREATE TABLE probe (id INTEGER)');
    assert.equal(db.prepare('SELECT count(*) AS count FROM probe').get()?.count, 0);
  } finally {
    db.close();
  }
});

test('only old generated plain directories outside the newest three and current root are removed', (t) => {
  const { parent, run } = fixture(t);
  const current = run(now - 30 * hour);
  const remove = run(now - 29 * hour);
  const live = run(now - 28 * hour, process.pid);
  const atBoundary = run(now - 6 * hour);
  const newest = [run(now - 3 * hour), run(now - 2 * hour), run(now - hour)];
  const old = join(parent, 'run-not-generated.old-2020');
  mkdirSync(old);
  writeFileSync(join(old, 'keep'), 'data');
  const preserved = run(now - 27 * hour);
  writeFileSync(join(preserved, '.e2e-preserve'), '');
  utimesSync(preserved, new Date(now - 27 * hour), new Date(now - 27 * hour));
  const legacy = join(parent, '..', 'e2e-projects');
  mkdirSync(legacy);
  writeFileSync(join(legacy, 'keep'), 'legacy');
  pruneE2eRoots({ parent, current, now, isAlive: (pid) => pid === process.pid });
  assert.equal(existsSync(remove), false);
  for (const path of [current, live, atBoundary, ...newest, old, preserved, legacy])
    assert.equal(existsSync(path), true, path);
  assert.equal(readFileSync(join(legacy, 'keep'), 'utf8'), 'legacy');
});

test('newest three old roots and recently modified old roots are retained; removal failures do not stop the sweep', (t) => {
  const { parent, run } = fixture(t);
  const removed = run(now - 22 * hour);
  const denied = run(now - 21 * hour);
  const failed = run(now - 20 * hour);
  const modified = run(now - 18 * hour);
  utimesSync(modified, new Date(now - hour), new Date(now - hour));
  const newest = [run(now - 17 * hour), run(now - 16 * hour), run(now - 15 * hour)];
  writeFileSync(join(failed, 'keep'), 'remaining bytes');
  writeFileSync(join(failed, 'partial'), 'removed before error');
  utimesSync(failed, new Date(now - 20 * hour), new Date(now - 20 * hour));
  const attempted: string[] = [];
  const quarantined = new Map<string, string>();
  const warnings: string[] = [];
  pruneE2eRoots({
    parent,
    current: '',
    now,
    isAlive: () => false,
    warn: (message) => warnings.push(message),
    remove: (path) => {
      const original = [failed, denied, removed].find((entry) =>
        path.startsWith(entry + '.xtea-quarantine-'),
      );
      assert.ok(original, path);
      attempted.push(original);
      if (original === failed || original === denied) quarantined.set(original, path);
      if (original === failed) {
        rmSync(join(path, 'partial'));
        throw Object.assign(Error('busy'), { code: 'EBUSY' });
      }
      if (original === denied) throw Object.assign(Error('denied'), { code: 'EPERM' });
      rmSync(path, { recursive: true });
    },
  });
  assert.deepEqual(attempted, [failed, denied, removed]);
  assert.equal(readFileSync(join(quarantined.get(failed)!, 'keep'), 'utf8'), 'remaining bytes');
  assert.equal(existsSync(join(quarantined.get(failed)!, 'partial')), false);
  assert.equal(existsSync(quarantined.get(denied)!), true);
  assert.equal(existsSync(removed), false);
  assert.equal(warnings.length, 2);
  for (const path of [modified, ...newest]) assert.equal(existsSync(path), true);
  pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
  assert.equal(readFileSync(join(quarantined.get(failed)!, 'keep'), 'utf8'), 'remaining bytes');
  assert.equal(existsSync(quarantined.get(denied)!), true);
});

test('replacement after the last source check is claimed, detected and quarantined', (t) => {
  const { parent, run } = fixture(t);
  const victim = run(now - 20 * hour);
  writeFileSync(join(victim, 'original'), 'original data');
  utimesSync(victim, new Date(now - 20 * hour), new Date(now - 20 * hour));
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  let tombstone = '';
  const movedOriginal = victim + '.old-original';
  const warnings: string[] = [];
  pruneE2eRoots({
    parent,
    current: '',
    now,
    isAlive: () => false,
    warn: (message) => warnings.push(message),
    beforeClaim: (path, claim) => {
      if (path !== victim) return;
      tombstone = claim;
      renameSync(path, movedOriginal);
      mkdirSync(path);
      writeFileSync(join(path, 'replacement'), 'replacement data');
      utimesSync(path, new Date(now - 20 * hour), new Date(now - 20 * hour));
    },
  });
  assert.ok(tombstone);
  assert.equal(existsSync(victim), false, 'quarantine is never renamed back');
  assert.equal(readFileSync(join(tombstone, 'replacement'), 'utf8'), 'replacement data');
  assert.equal(readFileSync(join(movedOriginal, 'original'), 'utf8'), 'original data');
  assert.ok(warnings.some((message) => message.includes(tombstone)));
  pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
  assert.equal(readFileSync(join(tombstone, 'replacement'), 'utf8'), 'replacement data');
  assert.equal(readFileSync(join(movedOriginal, 'original'), 'utf8'), 'original data');
});

test('a junction substituted before claim is quarantined without touching its target', (t) => {
  const { cwd, parent, run } = fixture(t);
  const victim = run(now - 20 * hour);
  const target = join(cwd, 'junction-target');
  mkdirSync(target);
  writeFileSync(join(target, 'keep'), 'target data');
  const probe = join(cwd, 'junction-probe');
  try {
    symlinkSync(target, probe, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('directory symlinks are unavailable');
      return;
    }
    throw error;
  }
  unlinkSync(probe);
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  let tombstone = '';
  const warnings: string[] = [];
  try {
    pruneE2eRoots({
      parent,
      current: '',
      now,
      isAlive: () => false,
      warn: (message) => warnings.push(message),
      beforeClaim: (path, claim) => {
        if (path !== victim) return;
        tombstone = claim;
        renameSync(path, path + '.old-original');
        symlinkSync(target, path, process.platform === 'win32' ? 'junction' : 'dir');
      },
    });
    assert.ok(tombstone);
    assert.equal(lstatSync(tombstone).isSymbolicLink(), true);
    assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'target data');
    assert.ok(warnings.some((message) => message.includes(tombstone)));
    pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
    assert.equal(lstatSync(tombstone).isSymbolicLink(), true);
    assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'target data');
  } finally {
    if (tombstone && existsSync(tombstone)) unlinkSync(tombstone);
    else if (existsSync(victim) && lstatSync(victim).isSymbolicLink()) unlinkSync(victim);
  }
});

test('replacement of the original path after tombstone verification survives removal', (t) => {
  const { parent, run } = fixture(t);
  const victim = run(now - 20 * hour);
  writeFileSync(join(victim, 'original'), 'old');
  utimesSync(victim, new Date(now - 20 * hour), new Date(now - 20 * hour));
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  let claimed = '';
  pruneE2eRoots({
    parent,
    current: '',
    now,
    isAlive: () => false,
    afterVerification: (path, tombstone) => {
      if (path !== victim) return;
      claimed = tombstone;
      mkdirSync(path);
      writeFileSync(join(path, 'replacement'), 'new');
    },
  });
  assert.ok(claimed);
  assert.equal(existsSync(claimed), false);
  assert.equal(readFileSync(join(victim, 'replacement'), 'utf8'), 'new');
  pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
  assert.equal(readFileSync(join(victim, 'replacement'), 'utf8'), 'new');
});

for (const change of ['tombstone', 'marker', 'age', 'liveness'] as const) {
  test(`post-verification ${change} mismatch is quarantined and never swept`, (t) => {
    const { parent, run } = fixture(t);
    const victim = run(now - 20 * hour);
    writeFileSync(join(victim, 'keep'), 'original');
    utimesSync(victim, new Date(now - 20 * hour), new Date(now - 20 * hour));
    for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
    let tombstone = '';
    let live = false;
    const warnings: string[] = [];
    pruneE2eRoots({
      parent,
      current: '',
      now,
      isAlive: () => live,
      warn: (message) => warnings.push(message),
      afterVerification: (path, claim) => {
        if (path !== victim) return;
        tombstone = claim;
        if (change === 'tombstone') {
          renameSync(claim, claim + '.moved');
          mkdirSync(claim);
          writeFileSync(join(claim, 'keep'), 'replacement');
          utimesSync(claim, new Date(now - 20 * hour), new Date(now - 20 * hour));
        } else if (change === 'marker') writeFileSync(join(claim, '.e2e-preserve'), '');
        else if (change === 'age') utimesSync(claim, new Date(now), new Date(now));
        else live = true;
      },
    });
    assert.ok(tombstone);
    assert.equal(existsSync(victim), false);
    assert.equal(
      readFileSync(join(tombstone, 'keep'), 'utf8'),
      change === 'tombstone' ? 'replacement' : 'original',
    );
    if (change === 'tombstone')
      assert.equal(readFileSync(join(tombstone + '.moved', 'keep'), 'utf8'), 'original');
    assert.ok(warnings.some((message) => message.includes(tombstone)));
    pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
    assert.equal(existsSync(join(tombstone, 'keep')), true);
  });
}

test('a changed parent before claim prevents renaming and leaves both parents intact', (t) => {
  const { parent, run } = fixture(t);
  const victim = run(now - 20 * hour);
  writeFileSync(join(victim, 'keep'), 'original');
  utimesSync(victim, new Date(now - 20 * hour), new Date(now - 20 * hour));
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  const movedParent = parent + '.old-parent';
  const warnings: string[] = [];
  pruneE2eRoots({
    parent,
    current: '',
    now,
    isAlive: () => false,
    warn: (message) => warnings.push(message),
    beforeClaim: (path) => {
      if (path !== victim) return;
      renameSync(parent, movedParent);
      mkdirSync(parent);
      mkdirSync(join(parent, '.e2e-prune-lock'));
      mkdirSync(victim);
      writeFileSync(join(victim, 'replacement'), 'outside the original parent');
    },
  });
  assert.equal(readFileSync(join(movedParent, basename(victim), 'keep'), 'utf8'), 'original');
  assert.equal(readFileSync(join(victim, 'replacement'), 'utf8'), 'outside the original parent');
  assert.equal(existsSync(join(parent, '.e2e-prune-lock')), true);
  assert.ok(warnings.some((message) => message.includes('parent identity changed before claim')));
});

test('a changed parent after claim leaves the original tombstone and replacement parent intact', (t) => {
  const { parent, run } = fixture(t);
  const victim = run(now - 20 * hour);
  writeFileSync(join(victim, 'keep'), 'original');
  utimesSync(victim, new Date(now - 20 * hour), new Date(now - 20 * hour));
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  const movedParent = parent + '.old-parent';
  let tombstone = '';
  const warnings: string[] = [];
  pruneE2eRoots({
    parent,
    current: '',
    now,
    isAlive: () => false,
    warn: (message) => warnings.push(message),
    afterVerification: (path, claim) => {
      if (path !== victim) return;
      tombstone = claim;
      renameSync(parent, movedParent);
      mkdirSync(parent);
      mkdirSync(join(parent, '.e2e-prune-lock'));
      writeFileSync(join(parent, 'replacement'), 'outside the claimed directory');
    },
  });
  assert.ok(tombstone);
  assert.equal(readFileSync(join(movedParent, basename(tombstone), 'keep'), 'utf8'), 'original');
  assert.equal(readFileSync(join(parent, 'replacement'), 'utf8'), 'outside the claimed directory');
  assert.equal(existsSync(join(parent, '.e2e-prune-lock')), true);
  assert.ok(warnings.some((message) => message.includes(tombstone)));
});

for (const missingIdentity of ['parent', 'candidate'] as const) {
  test(`no stable ${missingIdentity} inode means pruning retains the data`, (t) => {
    const { parent, run } = fixture(t);
    const victim = run(now - 20 * hour);
    writeFileSync(join(victim, 'keep'), 'must survive');
    utimesSync(victim, new Date(now - 20 * hour), new Date(now - 20 * hour));
    for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
    pruneE2eRoots({
      parent,
      current: '',
      now,
      isAlive: () => false,
      lstatDirectory: (path) => {
        const stat = lstatSync(path, { bigint: true });
        if (path === (missingIdentity === 'parent' ? parent : victim)) stat.ino = 0n;
        return stat;
      },
    });
    assert.equal(readFileSync(join(victim, 'keep'), 'utf8'), 'must survive');
  });
}

test('generated-name symlinks or junctions and their targets are never removed', (t) => {
  const { cwd, parent, run } = fixture(t);
  const target = join(cwd, 'outside');
  mkdirSync(target);
  writeFileSync(join(target, 'keep'), 'outside');
  const link = join(parent, `run-${now - 24 * hour}-999-` + 'f'.repeat(32));
  try {
    symlinkSync(target, link, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('directory symlinks are unavailable');
      return;
    }
    throw error;
  }
  try {
    for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
    pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
    assert.equal(lstatSync(link).isSymbolicLink(), true);
    assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'outside');
  } finally {
    unlinkSync(link);
  }
});

test('a linked runs parent is rejected without touching its target', (t) => {
  const { cwd, parent } = fixture(t);
  rmSync(parent, { recursive: true });
  const target = join(cwd, 'external-parent');
  mkdirSync(target);
  writeFileSync(join(target, 'keep'), 'outside');
  try {
    symlinkSync(target, parent, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('directory symlinks are unavailable');
      return;
    }
    throw error;
  }
  try {
    assert.throws(() => initializeE2eDataRoot({ cwd, env: {}, now }), /real directory/);
    pruneE2eRoots({ parent, current: '', now });
    assert.equal(readFileSync(join(target, 'keep'), 'utf8'), 'outside');
    assert.deepEqual(readdirSync(target), ['keep']);
  } finally {
    unlinkSync(parent);
  }
});

test('an explicitly reused generated root is permanently pinned and a busy lock fails closed', (t) => {
  const { cwd, parent, run } = fixture(t);
  const old = run(now - 20 * hour);
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  const env: NodeJS.ProcessEnv = { XTEA_E2E_DATA_DIR: join(old, 'nested') };
  assert.equal(initializeE2eDataRoot({ cwd, env }), toNamespacedPath(join(old, 'nested')));
  utimesSync(old, new Date(now - 20 * hour), new Date(now - 20 * hour));
  pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
  assert.equal(existsSync(old), true);
  const lock = join(parent, '.e2e-prune-lock');
  mkdirSync(lock);
  assert.throws(
    () => initializeE2eDataRoot({ cwd, env: { XTEA_E2E_DATA_DIR: old } }),
    /lock is busy/,
  );
  const fresh = run(now - 22 * hour);
  pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
  assert.equal(existsSync(fresh), true);
});

test('an explicit symlink or junction alias into a generated root pins its physical target', (t) => {
  const { cwd, parent, run } = fixture(t);
  const old = run(now - 20 * hour);
  for (let i = 0; i < 4; i++) run(now - (10 - i) * hour);
  const alias = join(cwd, 'alias');
  try {
    symlinkSync(old, alias, process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code ?? '')) {
      t.skip('directory symlinks are unavailable');
      return;
    }
    throw error;
  }
  try {
    const env: NodeJS.ProcessEnv = { XTEA_E2E_DATA_DIR: join(alias, 'new-nested-path') };
    assert.equal(
      initializeE2eDataRoot({ cwd, env }),
      toNamespacedPath(join(alias, 'new-nested-path')),
    );
    assert.equal(existsSync(join(old, '.e2e-preserve')), true);
    utimesSync(old, new Date(now - 20 * hour), new Date(now - 20 * hour));
    pruneE2eRoots({ parent, current: '', now, isAlive: () => false });
    assert.equal(existsSync(old), true);
  } finally {
    unlinkSync(alias);
  }
});

test('two live run owners survive concurrent sweeps even after six hours and newer runs', async (t) => {
  const { cwd, parent, run } = fixture(t);
  const helper = pathToFileURL(resolve('tests/e2e/support/data-root.ts')).href;
  const script = `import { initializeE2eDataRoot } from ${JSON.stringify(helper)};
console.log(initializeE2eDataRoot({ cwd: process.env.PROBE_CWD }));
process.stdin.resume();`;
  // Real independent controllers, not two calls sharing this test process's PID.
  const launch = () => {
    const env: NodeJS.ProcessEnv = { ...process.env, PROBE_CWD: cwd };
    delete env.XTEA_E2E_RUN_ROOT;
    delete env.XTEA_E2E_RUN_OWNER_PID;
    delete env.XTEA_E2E_DATA_DIR;
    const child = spawn(
      process.execPath,
      ['--import', 'tsx', '--input-type=module', '-e', script],
      {
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
      },
    );
    const root = new Promise<string>((done, fail) => {
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (bytes: Buffer) => {
        stdout += bytes.toString();
        if (stdout.includes('\n')) done(stdout.trim());
      });
      child.stderr.on('data', (bytes: Buffer) => (stderr += bytes.toString()));
      child.on('error', fail);
      child.on('exit', (code) => fail(Error(`owner exited ${code}: ${stderr}`)));
    });
    return { child, root };
  };
  const a = launch();
  const b = launch();
  try {
    const [first, second] = await Promise.all([a.root, b.root]);
    assert.notEqual(first, second);
    for (let i = 0; i < 4; i++) run(now + i * 1000);
    const future = now + 8 * hour;
    for (const path of [first, second])
      utimesSync(path, new Date(now - hour), new Date(now - hour));
    pruneE2eRoots({ parent, current: '', now: future });
    assert.equal(existsSync(first), true);
    assert.equal(existsSync(second), true);
  } finally {
    a.child.kill();
    b.child.kill();
    await Promise.all(
      [a.child, b.child].map(
        (child) =>
          new Promise<void>((done) => {
            if (child.exitCode !== null || child.signalCode !== null) done();
            else child.once('exit', () => done());
          }),
      ),
    );
  }
});
