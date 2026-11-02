import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/** A separate loopback process: synchronous guest host calls cannot starve its event loop. */
export async function startHostSmtp(root: string) {
  const output = join(root, 'smtp-script.json');
  const child = spawn(process.execPath, [resolve('tests/fixtures/host-smtp.mjs'), output], {
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  const port = await Promise.race([
    once(child.stdout, 'data').then(([bytes]) => Number(String(bytes).trim())),
    once(child, 'error').then(([error]) => Promise.reject(error)),
    once(child, 'exit').then(() => Promise.reject(Error('Fake SMTP exited before readiness.'))),
  ]);
  if (!Number.isInteger(port) || port <= 0) {
    child.kill();
    throw Error('Invalid fake SMTP port.');
  }
  return {
    port,
    read: () =>
      JSON.parse(readFileSync(output, 'utf8')) as {
        content: string;
        commands: string[];
        messages: { content: string; commands: string[] }[];
      },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'close');
      child.kill();
      await closed;
    },
  };
}
