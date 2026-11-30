// Machine-wide limit on concurrent heavy gate steps. Four parallel gates on an 8-thread machine pushed
// unit files past their timeouts and E2E to 15 minutes, so steps queue for one of N lock files shared by
// every worktree. A lock whose owner PID is gone is reclaimed; one that cannot be parsed is reclaimed
// once it is over a minute old (a crash between create and write).
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};

export function createSlots({
  dir,
  slots,
  owner = {},
  pollMs = 5000,
  log = console.log,
  reclaimStale = true,
}) {
  let held = null;
  let acquiring = false;
  process.on('exit', () => held && rmSync(held, { force: true }));

  function create(file, step) {
    try {
      const record = { ...owner, pid: process.pid, step, at: new Date().toISOString() };
      writeFileSync(file, JSON.stringify(record), { flag: 'wx' });
      return true;
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      return false;
    }
  }

  // Reclaim a lock left by a dead process; returns true when the file was removed.
  function reclaim(file) {
    try {
      const holder = JSON.parse(readFileSync(file, 'utf8'));
      if (alive(holder.pid)) return false;
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      const stat = statSync(file, { throwIfNoEntry: false });
      if (!stat || Date.now() - stat.mtimeMs < 60_000) return false;
    }
    if (!reclaimStale)
      throw Error(
        `Stale gate slot ${file}; confirm all prior gate processes exited before removing it`,
      );
    rmSync(file, { force: true });
    return true;
  }

  function tryAcquire(step) {
    for (let i = 0; i < slots; i++) {
      const file = join(dir, `slot-${i}.lock`);
      if (create(file, step) || (reclaim(file) && create(file, step))) return file;
    }
    return null;
  }

  async function withSlot(step, fn, { signal } = {}) {
    signal?.throwIfAborted();
    if (acquiring) throw Error('A gate cannot acquire two heavy-work slots');
    acquiring = true;
    try {
      mkdirSync(dir, { recursive: true });
      const started = Date.now();
      let announced = false;
      while (!(held = tryAcquire(step))) {
        if (!announced) log(`WAIT ${step} for a gate slot (${slots} machine-wide)`);
        announced = true;
        await sleep(pollMs, undefined, { signal });
      }
      const slotWaitSeconds = Math.round((Date.now() - started) / 1000);
      return { ...(await fn()), slotWaitSeconds };
    } finally {
      if (held) rmSync(held, { force: true });
      held = null;
      acquiring = false;
    }
  }

  return { withSlot };
}
