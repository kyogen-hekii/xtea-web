import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, type APIRequestContext } from '@playwright/test';
import { localOwner } from './owner-auth';

/** Only the built test application is launched. Dedicated root, port and owner;
 * callers close browser contexts first, then this helper stops/awaits the child
 * before removing its files. No shared server/store/session lifetime changes. */
export async function restartServer(owner: string, password: string) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const listener = createServer();
  await new Promise<void>((done, fail) => {
    listener.once('error', fail);
    listener.listen(0, '127.0.0.1', done);
  });
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No isolated restart port.');
  await new Promise<void>((done, fail) =>
    listener.close((error) => (error ? fail(error) : done())),
  );
  const root = mkdtempSync(join(resolve('.scratch'), 'restore 日本語 alternate-'));
  const origin = `http://127.0.0.1:${address.port}`;
  let child: ChildProcess | undefined;
  let closed: Promise<void> = Promise.resolve();
  let failure: Error | undefined;
  let log = '';
  const stop = async () => {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null && !failure) child.kill('SIGKILL');
    // Bound cleanup, not application synchronization: never remove a root while
    // child exit is unconfirmed, including on assertion/readiness failures.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        closed,
        new Promise<never>((_, fail) => {
          timer = setTimeout(() => fail(Error(`Unconfirmed child exit; retain ${root}`)), 10_000);
          timer.unref();
        }),
      ]);
      child = undefined;
    } finally {
      clearTimeout(timer);
    }
  };
  const start = () => {
    failure = undefined;
    log = '';
    child = spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(address.port) },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout!.on('data', (bytes) => {
      log = (log + String(bytes)).slice(-4000);
    });
    child.stderr!.on('data', (bytes) => {
      log = (log + String(bytes)).slice(-4000);
    });
    closed = new Promise<void>((done) => {
      child!.once('error', (error) => {
        failure = error;
      });
      child!.once('close', () => done());
    });
  };
  try {
    await localOwner(root, 'setup', owner, password);
    start();
  } catch (error) {
    await stop();
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    root,
    origin,
    pid: () => child?.pid,
    ready: async (request: APIRequestContext) => {
      await expect
        .poll(async () => {
          if (failure) throw failure;
          if (!child || child.exitCode !== null || child.signalCode !== null)
            throw Error('Isolated restart server exited: ' + log);
          try {
            return (await request.get(origin + '/api/health')).status();
          } catch {
            return 0;
          }
        })
        .toBe(200);
    },
    restart: async () => {
      await stop();
      start();
    },
    close: async () => {
      await stop();
      rmSync(root, { recursive: true, force: true });
    },
  };
}
