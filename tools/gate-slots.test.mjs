// node --test tools/gate-slots.test.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createSlots } from './gate-slots.mjs';

const quiet = () => {};
const tempDir = () => mkdtempSync(join(tmpdir(), 'gate-slots-'));

test('a lock left by a dead process is reclaimed without waiting', async () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'slot-0.lock'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
  const { withSlot } = createSlots({ dir, slots: 1, pollMs: 50, log: quiet });
  const result = await withSlot('unit', async () => ({ ran: true }));
  assert.equal(result.ran, true);
  assert.equal(result.slotWaitSeconds, 0);
  assert.equal(existsSync(join(dir, 'slot-0.lock')), false, 'released after the step');
});

test('production slot refuses to remove a stale lock without operator confirmation', async () => {
  const dir = tempDir();
  writeFileSync(join(dir, 'slot-0.lock'), JSON.stringify({ pid: 2 ** 22 + 12345 }));
  const { withSlot } = createSlots({ dir, slots: 1, log: quiet, reclaimStale: false });
  await assert.rejects(
    withSlot('unit+e2e', () => assert.fail('stale slot acquired')),
    /Stale gate slot/,
  );
  assert.equal(existsSync(join(dir, 'slot-0.lock')), true);
});

test('a manager cannot nest slot ownership', async () => {
  const dir = tempDir();
  const { withSlot } = createSlots({ dir, slots: 1, log: quiet, reclaimStale: false });
  await withSlot('unit+e2e', async () => {
    await assert.rejects(
      withSlot('e2e', () => assert.fail('second slot acquired')),
      /two heavy-work slots/,
    );
    assert.equal(existsSync(join(dir, 'slot-0.lock')), true);
  });
  assert.equal(existsSync(join(dir, 'slot-0.lock')), false);
});

test('a live holder makes the step wait until it exits', async () => {
  const dir = tempDir();
  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 1500)']);
  writeFileSync(join(dir, 'slot-0.lock'), JSON.stringify({ pid: holder.pid }));
  const waits = [];
  const { withSlot } = createSlots({ dir, slots: 1, pollMs: 100, log: (m) => waits.push(m) });
  const started = Date.now();
  await withSlot('e2e', async () => ({}));
  assert.ok(Date.now() - started >= 1000, 'waited for the holder');
  assert.equal(waits.length, 1, 'announces the wait once');
});

test('a second slot lets two steps run at once, and steps never exceed the slot count', async () => {
  const dir = tempDir();
  let running = 0;
  let peak = 0;
  const step = async () => {
    running++;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 200));
    running--;
    return {};
  };
  // Separate slot managers simulate separate gate processes sharing the directory.
  const managers = [1, 2, 3].map(() => createSlots({ dir, slots: 2, pollMs: 50, log: quiet }));
  await Promise.all(managers.map((m) => m.withSlot('unit', step)));
  assert.equal(peak, 2);
});
