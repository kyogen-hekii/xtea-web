import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PassThrough, Readable, Writable } from 'node:stream';
import { expect, test } from 'vite-plus/test';
import { ProjectStore } from '@xtea/storage';
import { loginOwner } from '../../../tests/fixtures/owner-auth';
import { createApp } from './app';
import { runOwnerCommand } from './owner-cli';
import { ownerIdentity, recoverOwner, setupOwner, verifyOwner } from './owner-credentials';

function root() {
  mkdirSync(resolve('.scratch'), { recursive: true });
  return mkdtempSync(join(resolve('.scratch'), 's12-cli-'));
}
function sink() {
  let text = '';
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      text += chunk.toString();
      callback();
    },
  });
  return { stream, text: () => text };
}

test('private pipe setup and recovery require confirmation and never echo passwords', async () => {
  const directory = root(),
    output = sink();
  try {
    await runOwnerCommand(
      ['setup'],
      directory,
      Readable.from(['local-admin\nFirst Secret 密碼\nFirst Secret 密碼\n']),
      output.stream,
    );
    expect(ownerIdentity(directory)).toEqual({ id: 'local-admin', generation: 1 });
    await expect(
      runOwnerCommand(
        ['recover'],
        directory,
        Readable.from(['Next Secret\nwrong confirmation\n']),
        output.stream,
      ),
    ).rejects.toThrow('確認用パスワード');
    expect(ownerIdentity(directory)?.generation).toBe(1);
    await runOwnerCommand(
      ['recover'],
      directory,
      Readable.from(['Next Secret\r\nNext Secret\r\n']),
      output.stream,
    );
    expect(await verifyOwner(directory, 'local-admin', 'First Secret 密碼')).toBeUndefined();
    expect(await verifyOwner(directory, 'local-admin', 'Next Secret')).toEqual({
      id: 'local-admin',
      generation: 2,
    });
    expect(output.text()).not.toContain('First Secret');
    expect(output.text()).not.toContain('Next Secret');
    expect(output.text()).toContain('所有者IDとパスワードでログインしてください');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('terminal input is hidden, supports backspace, and restores terminal mode after success or interruption', async () => {
  const directory = root(),
    output = sink();
  try {
    const terminal = Object.assign(new PassThrough(), {
      isTTY: true,
      modes: [] as boolean[],
      setRawMode(raw: boolean) {
        this.modes.push(raw);
      },
    });
    const setup = runOwnerCommand(['setup'], directory, terminal, output.stream);
    terminal.write('term-owner\r\nabcX\u007f123\r\nabc123\r\n');
    await setup;
    expect(terminal.modes).toEqual([true, false]);
    expect(await verifyOwner(directory, 'term-owner', 'abc123')).toEqual({
      id: 'term-owner',
      generation: 1,
    });
    expect(output.text()).not.toContain('abc');
    expect(output.text()).not.toContain('term-owner');
    const interrupted = Object.assign(new PassThrough(), {
      isTTY: true,
      modes: [] as boolean[],
      setRawMode(raw: boolean) {
        this.modes.push(raw);
      },
    });
    const recovery = runOwnerCommand(['recover'], directory, interrupted, output.stream);
    interrupted.write('not displayed\u0003');
    await expect(recovery).rejects.toThrow('入力を確認');
    expect(interrupted.modes).toEqual([true, false]);
    expect(output.text()).not.toContain('not displayed');
    expect(ownerIdentity(directory)?.generation).toBe(1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('owner store leaves project catalog, business database and project backup unchanged', async () => {
  const directory = root();
  try {
    const store = new ProjectStore(directory);
    const project = store.create({ name: 'Existing project' });
    const beforeList = store.list();
    const beforeData = readFileSync(join(directory, project.id, 'data.sqlite3'));
    await setupOwner(directory, 'private-owner', 'project-secret');
    await recoverOwner(directory, 'replacement-secret');
    expect(store.list()).toEqual(beforeList);
    expect(readFileSync(join(directory, project.id, 'data.sqlite3'))).toEqual(beforeData);
    const backup = store.exportBackup(project.id);
    expect(backup.files.some((file) => file.path.includes('.xtea-auth'))).toBe(false);
    expect(JSON.stringify(backup)).not.toContain('project-secret');
    expect(JSON.stringify(backup)).not.toContain('replacement-secret');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('HTTP cannot create or recover an owner, and project access requires real authentication', async () => {
  const directory = root();
  try {
    const app = createApp(new ProjectStore(directory), ['http://localhost']);
    const paths = ['/api/owner/setup', '/api/auth/setup', '/api/auth/recover'];
    const request = (cookie?: string) => ({
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify({ id: 'remote', password: 'secret' }),
    });
    for (const path of paths) expect((await app.request(path, request())).status).toBe(401);
    expect(ownerIdentity(directory)).toBeUndefined();
    expect((await app.request('/api/projects')).status).toBe(401);
    await setupOwner(directory, 'owner', 'local secret');
    const { cookie } = await loginOwner(app, 'owner', 'local secret');
    for (const path of paths) expect((await app.request(path, request(cookie))).status).toBe(404);
    expect(ownerIdentity(directory)).toEqual({ id: 'owner', generation: 1 });
    expect(
      (await app.request('/api/projects', { headers: { cookie, origin: 'http://localhost' } }))
        .status,
    ).toBe(200);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('CLI rejects arguments, malformed UTF-8, unexpected lines and oversized input without creating an owner', async () => {
  const directory = root(),
    output = sink();
  try {
    await expect(
      runOwnerCommand(
        ['setup', 'secret-on-command-line'],
        directory,
        Readable.from([]),
        output.stream,
      ),
    ).rejects.toThrow('使い方');
    for (const input of [
      Buffer.from('id\npassword\npassword\nextra\n'),
      Buffer.from([0xff, 0x0a]),
      Buffer.from('x'.repeat(4097)),
    ])
      await expect(
        runOwnerCommand(['setup'], directory, Readable.from([input]), output.stream),
      ).rejects.toThrow('入力を確認');
    expect(ownerIdentity(directory)).toBeUndefined();
    expect(output.text()).not.toContain('secret-on-command-line');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
