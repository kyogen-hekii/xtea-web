import { expect, test } from './support/owner-test';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  OWNER_STORE_FILE,
  ownerIdentity,
  verifyOwner,
} from '../../apps/server/src/owner-credentials';

async function command(
  root: string,
  args: string[],
  input: string,
  extraEnv: Record<string, string> = {},
) {
  const child = spawn(process.execPath, [resolve('dist/server/index.mjs'), 'owner', ...args], {
    env: { ...process.env, ...extraEnv, XTEA_DATA_DIR: root, XTEA_PORT: '0' },
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let stdout = '',
    stderr = '';
  child.stdout.setEncoding('utf8').on('data', (text: string) => (stdout += text));
  child.stderr.setEncoding('utf8').on('data', (text: string) => (stderr += text));
  const exited = new Promise<number | null>((resolveExit, reject) => {
    child.once('error', reject);
    child.once('close', resolveExit);
  });
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  return { code: await exited, stdout, stderr };
}

for (const [kind, sql] of [
  [
    'trigger',
    `CREATE TRIGGER sqliteX_keep_old AFTER UPDATE ON owner_credentials BEGIN
    UPDATE owner_credentials SET salt = OLD.salt, verifier = OLD.verifier WHERE singleton = OLD.singleton;
  END`,
  ],
  ['singleton', 'PRAGMA ignore_check_constraints = ON; UPDATE owner_credentials SET singleton = 2'],
] as const)
  test(`packaged owner CLI refuses ${kind} corruption without modifying the credential store`, async () => {
    mkdirSync(resolve('.scratch'), { recursive: true });
    const root = mkdtempSync(join(resolve('.scratch'), 's12-owner-corrupt-e2e-'));
    try {
      expect((await command(root, ['setup'], 'owner-id\nFirst secret\nFirst secret\n')).code).toBe(
        0,
      );
      const file = join(root, OWNER_STORE_FILE);
      const db = new DatabaseSync(file);
      try {
        db.exec(sql);
      } finally {
        db.close();
      }
      const before = readFileSync(file);
      const recovery = await command(root, ['recover'], 'Replacement secret\nReplacement secret\n');
      expect(recovery.code).toBe(1);
      expect(recovery.stderr).not.toContain('保存しました');
      expect(recovery.stdout + recovery.stderr).not.toContain('Replacement secret');
      expect(readFileSync(file)).toEqual(before);
      const setup = await command(root, ['setup'], 'other\nOther secret\nOther secret\n');
      expect(setup.code).toBe(1);
      expect(setup.stderr).not.toContain('保存しました');
      expect(setup.stdout + setup.stderr).not.toContain('Other secret');
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

test('packaged local owner setup and recovery use only scratch credentials without starting a server', async () => {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 's12-cli-e2e-'));
  try {
    writeFileSync(join(root, 'existing-project'), 'original');
    const initial = await command(root, ['setup'], 'owner-id\nFirst secret\nFirst secret\n');
    expect(initial.code).toBe(0);
    expect(initial.stdout + initial.stderr).not.toContain('First secret');
    expect(initial.stderr).toContain('所有者IDとパスワードでログインしてください');
    expect(await verifyOwner(root, 'owner-id', 'First secret')).toEqual({
      id: 'owner-id',
      generation: 1,
    });
    const lock = new DatabaseSync(join(root, OWNER_STORE_FILE));
    try {
      lock.exec('BEGIN IMMEDIATE');
      const concurrent = await command(root, ['recover'], 'Blocked secret\nBlocked secret\n');
      expect(concurrent.code).toBe(1);
      expect(concurrent.stdout + concurrent.stderr).not.toContain('Blocked secret');
    } finally {
      if (lock.isTransaction) lock.exec('ROLLBACK');
      lock.close();
    }
    expect(await verifyOwner(root, 'owner-id', 'First secret')).toEqual({
      id: 'owner-id',
      generation: 1,
    });
    const duplicate = await command(root, ['setup'], 'another\nOther secret\nOther secret\n');
    expect(duplicate.code).toBe(1);
    expect(duplicate.stdout + duplicate.stderr).not.toContain('Other secret');
    expect(ownerIdentity(root)).toEqual({ id: 'owner-id', generation: 1 });
    const invalidArgs = await command(root, ['recover', 'argument-secret'], '');
    expect(invalidArgs.code).toBe(1);
    expect(invalidArgs.stdout + invalidArgs.stderr).not.toContain('argument-secret');
    const envRoot = join(root, 'environment-only');
    const envAttempt = await command(envRoot, ['setup'], '', {
      XTEA_OWNER_PASSWORD: 'environment-secret',
    });
    expect(envAttempt.code).toBe(1);
    expect(envAttempt.stdout + envAttempt.stderr).not.toContain('environment-secret');
    expect(ownerIdentity(envRoot)).toBeUndefined();
    const recovered = await command(root, ['recover'], 'New secret\nNew secret\n');
    expect(recovered.code).toBe(0);
    expect(recovered.stdout + recovered.stderr).not.toContain('New secret');
    expect(await verifyOwner(root, 'owner-id', 'First secret')).toBeUndefined();
    expect(await verifyOwner(root, 'owner-id', 'New secret')).toEqual({
      id: 'owner-id',
      generation: 2,
    });
    expect(readFileSync(join(root, 'existing-project'), 'utf8')).toBe('original');

    const raceRoot = join(root, 'concurrent');
    const attempts = await Promise.all([
      command(raceRoot, ['setup'], 'first\nFirst competing secret\nFirst competing secret\n'),
      command(raceRoot, ['setup'], 'second\nSecond competing secret\nSecond competing secret\n'),
    ]);
    expect(attempts.map((result) => result.code).sort()).toEqual([0, 1]);
    expect(attempts.map((result) => result.stdout + result.stderr).join('')).not.toContain(
      'competing secret',
    );
    const winner = ownerIdentity(raceRoot)!;
    expect(winner.generation).toBe(1);
    expect(
      await verifyOwner(
        raceRoot,
        winner.id,
        winner.id === 'first' ? 'First competing secret' : 'Second competing secret',
      ),
    ).toEqual(winner);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
