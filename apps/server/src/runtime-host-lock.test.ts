import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { once } from 'node:events';
import {
  chmodSync,
  copyFileSync,
  lstatSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { ProjectStore } from '@xtea/storage';
import { RuntimeHostLock, RuntimeSessions, runtimeHostStorage } from './runtime-auth';

const host = '.xtea-runtime-host.lock';

test('an empty first-run lock file is acquirable without a schema-creation crash window', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-lock-'));
  try {
    writeFileSync(join(root, host), '', { mode: 0o600 });
    const first = await RuntimeHostLock.acquire(root);
    expect(first.intact()).toBe(true);
    expect(first.readRecord()).toBeUndefined();
    first.close();
    const next = await RuntimeHostLock.acquire(root);
    expect(next.intact()).toBe(true);
    next.close();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a damaged lock file is not renamed or replaced without owner attestation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-damaged-'));
  const path = join(root, host);
  try {
    writeFileSync(path, 'interrupted non-database contents');
    await expect(RuntimeHostLock.acquire(root)).rejects.toThrow('所有者');
    expect(readFileSync(path, 'utf8')).toBe('interrupted non-database contents');
    expect(readdirSync(root)).toEqual([host]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('an unusable directory at the lock path is not renamed before attestation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-directory-'));
  try {
    mkdirSync(join(root, host));
    writeFileSync(join(root, host, 'retained'), 'do not delete');
    await expect(RuntimeHostLock.acquire(root)).rejects.toThrow('所有者');
    expect(readFileSync(join(root, host, 'retained'), 'utf8')).toBe('do not delete');
    expect(readdirSync(root)).toEqual([host]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a multiply-linked lock path is not moved or modified without attestation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-links-'));
  try {
    writeFileSync(join(root, host), '');
    linkSync(join(root, host), join(root, 'other-link'));
    const before = lstatSync(join(root, host), { bigint: true });
    await expect(RuntimeHostLock.acquire(root)).rejects.toThrow('所有者');
    expect(lstatSync(join(root, host), { bigint: true }).ino).toBe(before.ino);
    expect(readdirSync(root).sort()).toEqual([host, 'other-link'].sort());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

(process.platform === 'win32' || process.getuid?.() === 0 ? test.skip : test)(
  'an unreadable old lock file is not replaced before owner attestation',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-host-mode-'));
    const path = join(root, host);
    try {
      writeFileSync(path, 'old');
      chmodSync(path, 0);
      await expect(RuntimeHostLock.acquire(root)).rejects.toThrow('所有者');
      expect(readdirSync(root)).toEqual([host]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test.each(['created', 'locked'] as const)(
  'a process dying after the host file is %s needs no manual repair',
  async (point) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-host-crash-'));
    const script = `const fs=require('node:fs');const {DatabaseSync}=require('node:sqlite');fs.closeSync(fs.openSync(process.argv[1],'wx',0o600));if(process.argv[2]==='locked'){globalThis.db=new DatabaseSync(process.argv[1]);globalThis.db.exec('PRAGMA locking_mode=EXCLUSIVE;BEGIN EXCLUSIVE')}console.log('ready');setInterval(()=>{},1000);`;
    const child = spawn(process.execPath, ['-e', script, join(root, host), point], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    try {
      expect(String((await once(child.stdout!, 'data'))[0])).toContain('ready');
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
      const acquired = await RuntimeHostLock.acquire(root);
      expect(acquired.intact()).toBe(true);
      acquired.close();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
      }
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

(process.platform === 'win32' ? test.skip : test)(
  'a held lock becomes unusable when its permissions become unsafe',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-host-mode-loss-'));
    let lock: RuntimeHostLock | undefined;
    try {
      lock = await RuntimeHostLock.acquire(root);
      expect(lock.intact()).toBe(true);
      chmodSync(join(root, host), 0o644);
      expect(lock.intact()).toBe(false);
    } finally {
      lock?.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test.each([
  '.xtea-runtime-host.lock.damaged-previous',
  '.xtea-runtime-host.json.damaged-previous',
  '.xtea-runtime-intents.incomplete.tmp',
])(
  'preserved host evidence %s prevents a false first run',
  async (saved) => {
    const root = mkdtempSync(join(tmpdir(), 'xtea-host-saved-evidence-'));
    const next = new RuntimeSessions(new ProjectStore(root));
    try {
      writeFileSync(join(root, saved), 'previous host evidence');
      expect((await next.ownerRecoveryStatus()).state).toBe('blocked');
      expect(readFileSync(join(root, saved), 'utf8')).toBe('previous host evidence');
      expect(readdirSync(root)).not.toContain('.xtea-runtime-intents.sqlite3');
    } finally {
      next.closeRecovery();
      rmSync(root, { recursive: true, force: true });
    }
  },
  30000,
);

test('first-run evidence is rechecked after waiting for a contended lock', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-first-race-'));
  const holder = await RuntimeHostLock.acquire(root);
  const next = new RuntimeSessions(new ProjectStore(root));
  let open = true;
  try {
    const pending = next.prepareRecoveryAtStartup();
    await new Promise<void>((resolve) => setTimeout(resolve, 150));
    writeFileSync(
      join(root, '.xtea-runtime-host.json'),
      JSON.stringify({ processId: process.pid, startedAt: Date.now() }),
    );
    holder.close();
    open = false;
    await pending;
    expect((await next.ownerRecoveryStatus()).state).toBe('blocked');
  } finally {
    if (open) holder.close();
    next.closeRecovery();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('an old attested lock record cannot override a different later admitting generation', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-stale-attestation-'));
  const first = new RuntimeSessions(new ProjectStore(root));
  const next = new RuntimeSessions(new ProjectStore(root));
  let raw: RuntimeHostLock | undefined;
  try {
    await first.prepareRecoveryAtStartup();
    first.closeRecovery();
    raw = await RuntimeHostLock.acquire(root);
    const previous = raw.readRecord()!;
    raw.writeRecord({
      generation: randomUUID(),
      processId: process.pid,
      startedAt: Date.now(),
      state: 'admitting',
      previousGeneration: previous.generation,
      attestedBy: 'owner',
      attestedAt: Date.now(),
    });
    raw.close();
    raw = undefined;
    const registry = new DatabaseSync(join(root, '.xtea-runtime-intents.sqlite3'));
    registry
      .prepare(
        "INSERT INTO runtime_hosts(generation,process_id,started_at,state) VALUES(?,?,?,'admitting')",
      )
      .run(randomUUID(), process.pid, Date.now());
    registry.close();
    await next.prepareRecoveryAtStartup();
    expect((await next.ownerRecoveryStatus()).state).toBe('blocked');
  } finally {
    raw?.close();
    next.closeRecovery();
    first.closeRecovery();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('repeated crashes before registry activation retain the exact attested predecessor', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-partial-attestation-'));
  const first = new RuntimeSessions(new ProjectStore(root));
  const middle = new RuntimeSessions(new ProjectStore(root));
  const last = new RuntimeSessions(new ProjectStore(root));
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  let raw: RuntimeHostLock | undefined;
  try {
    await first.prepareRecoveryAtStartup();
    first.closeRecovery();
    raw = await RuntimeHostLock.acquire(root);
    const previous = raw.readRecord()!;
    raw.writeRecord({
      generation: randomUUID(),
      processId: process.pid,
      startedAt: Date.now(),
      state: 'admitting',
      previousGeneration: previous.generation,
      attestedBy: 'owner',
      attestedAt: Date.now(),
    });
    raw.close();
    raw = undefined;
    const write = RuntimeHostLock.prototype.writeRecord;
    const interrupted = vi
      .spyOn(RuntimeHostLock.prototype, 'writeRecord')
      .mockImplementation(function (this: RuntimeHostLock, record) {
        write.call(this, record);
        throw Error('simulated crash after lock record');
      });
    await middle.prepareRecoveryAtStartup();
    interrupted.mockRestore();
    middle.closeRecovery();
    await last.prepareRecoveryAtStartup();
    expect((await last.ownerRecoveryStatus()).state).toBe('ready');
    const registry = new DatabaseSync(join(root, '.xtea-runtime-intents.sqlite3'), {
      readOnly: true,
    });
    expect(
      registry.prepare('SELECT attested_by FROM runtime_hosts ORDER BY sequence DESC LIMIT 1').get()
        ?.attested_by,
    ).toBe('owner');
    registry.close();
  } finally {
    raw?.close();
    last.closeRecovery();
    middle.closeRecovery();
    first.closeRecovery();
    log.mockRestore();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('a copied admitting record on another inode is not P1 proof', async () => {
  const firstRoot = mkdtempSync(join(tmpdir(), 'xtea-host-copy-from-'));
  const nextRoot = mkdtempSync(join(tmpdir(), 'xtea-host-copy-to-'));
  const first = await RuntimeHostLock.acquire(firstRoot);
  let firstOpen = true;
  let next: RuntimeSessions | undefined;
  try {
    first.writeRecord({
      generation: crypto.randomUUID(),
      processId: process.pid,
      startedAt: Date.now(),
      state: 'admitting',
    });
    first.close();
    firstOpen = false;
    copyFileSync(join(firstRoot, host), join(nextRoot, host));
    const probe = await RuntimeHostLock.acquire(nextRoot);
    expect(probe.recordMatches(probe.readRecord()!)).toBe(false);
    probe.close();
    next = new RuntimeSessions(new ProjectStore(nextRoot));
    await next.prepareRecoveryAtStartup();
    expect((await next.ownerRecoveryStatus()).state).toBe('blocked');
    await expect(next.login(crypto.randomUUID(), 'alice', 'password')).rejects.toThrow(
      '所有者画面',
    );
  } finally {
    if (firstOpen) first.close();
    next?.closeRecovery();
    rmSync(firstRoot, { recursive: true, force: true });
    rmSync(nextRoot, { recursive: true, force: true });
  }
}, 30000);

test('a contended host lock retries and acquires after the previous holder releases', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-retry-'));
  const first = await RuntimeHostLock.acquire(root);
  let second: RuntimeHostLock | undefined;
  let closed = false;
  try {
    const started = performance.now();
    const pending = RuntimeHostLock.acquire(root);
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    first.close();
    closed = true;
    second = await pending;
    expect(performance.now() - started).toBeGreaterThanOrEqual(200);
    expect(second.intact()).toBe(true);
  } finally {
    if (!closed) first.close();
    second?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('host identity rejects missing paths or changed device/inode', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-identity-'));
  const lock = await RuntimeHostLock.acquire(root);
  try {
    const info = lstatSync(join(root, host), { bigint: true });
    const stat = vi.spyOn(runtimeHostStorage, 'stat');
    expect(lock.intact()).toBe(true);
    stat.mockReturnValueOnce(
      Object.assign(Object.create(Object.getPrototypeOf(info)), info, { ino: info.ino + 1n }),
    );
    expect(lock.intact()).toBe(false);
    stat.mockReturnValueOnce(
      Object.assign(Object.create(Object.getPrototypeOf(info)), info, { dev: info.dev + 1n }),
    );
    expect(lock.intact()).toBe(false);
    stat.mockImplementationOnce(() => {
      throw Object.assign(Error('missing'), { code: 'ENOENT' });
    });
    expect(lock.intact()).toBe(false);
    stat.mockRestore();
  } finally {
    lock.close();
    vi.restoreAllMocks();
    rmSync(root, { recursive: true, force: true });
  }
});

test('corrupt bytes on a held host file do not allow another runtime holder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-damaged-live-'));
  let live: RuntimeHostLock | undefined;
  try {
    live = await RuntimeHostLock.acquire(root);
    live.writeHolder(Date.now());
    writeFileSync(join(root, host), 'damaged while locked');
    await expect(RuntimeHostLock.acquire(root)).rejects.toThrow('別の X-TEA サーバー');
    live.close();
    live = undefined;
    await expect(RuntimeHostLock.acquire(root)).rejects.toThrow('所有者');
    expect(readFileSync(join(root, host), 'utf8')).toBe('damaged while locked');
  } finally {
    live?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);

test('an exclusive transaction on a new empty host file blocks a second OS process', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-host-lock-'));
  let lock: RuntimeHostLock | undefined;
  try {
    lock = await RuntimeHostLock.acquire(root);
    lock.writeRecord({
      generation: crypto.randomUUID(),
      processId: process.pid,
      startedAt: Date.now(),
      state: 'admitting',
    });
    lock.writeHolder(Date.now());
    expect(JSON.parse(readFileSync(join(root, '.xtea-runtime-host.json'), 'utf8')).processId).toBe(
      process.pid,
    );
    const script = `const {DatabaseSync}=require('node:sqlite');let db;try{db=new DatabaseSync(process.argv[1],{timeout:0});db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE');console.log('acquired')}catch(e){console.log(e.errcode === 5 || e.errcode === 6 ? 'busy' : 'error:'+e.message)}finally{db?.close()}`;
    const child = spawn(process.execPath, ['-e', script, join(root, host)], {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    const [code] = await once(child, 'exit');
    expect(code).toBe(0);
    expect(Buffer.concat(chunks).toString()).toContain('busy');
  } finally {
    lock?.close();
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
