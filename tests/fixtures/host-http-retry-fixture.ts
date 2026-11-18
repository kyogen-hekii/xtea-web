import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Shared unit/browser offline endpoint, independent of immutable native inputs. */
export async function startHostHttpRetry(root: string) {
  const output = join(root, 'http-limits-' + randomUUID() + '.json');
  const child = spawn(process.execPath, [resolve('tests/fixtures/host-http-retry.mjs'), output], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const port = await Promise.race([
    once(child.stdout, 'data').then(([bytes]) => Number(String(bytes).trim())),
    once(child, 'error').then(([error]) => Promise.reject(error)),
    once(child, 'exit').then(() =>
      Promise.reject(Error('HTTP limit fixture exited before readiness.')),
    ),
  ]);
  if (!Number.isInteger(port) || port <= 0) {
    child.kill();
    throw Error('Invalid HTTP limit fixture port.');
  }
  return {
    origin: `http://127.0.0.1:${port}`,
    read: () =>
      (existsSync(output) ? JSON.parse(readFileSync(output, 'utf8')) : []) as {
        method: string;
        url: string;
        body: string;
      }[],
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'close');
      child.kill();
      await closed;
    },
  };
}
