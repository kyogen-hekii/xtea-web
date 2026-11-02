import { spawn, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, type APIRequestContext } from '@playwright/test';
import { localOwner } from './owner-auth';

/** Real packaged process and private data root: restart never replaces authentication. */
export async function historyServer(id: string, password: string) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'r26-history-'));
  const listener = createServer();
  await new Promise<void>((done) => listener.listen(0, '127.0.0.1', done));
  const address = listener.address();
  if (!address || typeof address === 'string') throw Error('No history test port.');
  await new Promise<void>((done) => listener.close(() => done()));
  const origin = `http://127.0.0.1:${address.port}`;
  let server: ChildProcess | undefined;
  const stop = async () => {
    if (!server || server.exitCode !== null || server.signalCode !== null) return;
    const stopped = new Promise<void>((done) => server!.once('exit', () => done()));
    server.kill('SIGKILL');
    await stopped;
  };
  const start = () => {
    server = spawn(process.execPath, [resolve('dist/server/index.mjs')], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: String(address.port) },
      windowsHide: true,
      stdio: 'ignore',
    });
  };
  try {
    await localOwner(root, 'setup', id, password);
    start();
  } catch (error) {
    await stop();
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
  return {
    origin,
    ready: async (request: APIRequestContext) => {
      await expect
        .poll(async () => {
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
