import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { localTlsIdentityFixture } from './local-tls';

export async function startHostHttps(root: string, literalIdentity: 'mapped' | 'ipv4' = 'mapped') {
  const certificates = ['first.test', 'second.test', literalIdentity].map((name) => {
    const directory = join(root, name);
    mkdirSync(directory);
    return name === literalIdentity
      ? localTlsIdentityFixture(
          directory,
          [],
          [
            name === 'mapped'
              ? Buffer.from('00000000000000000000ffff7f000001', 'hex')
              : Buffer.from([127, 0, 0, 1]),
          ],
        )
      : localTlsIdentityFixture(directory, [name]);
  });
  const ca = join(root, 'test-trust.pem');
  writeFileSync(ca, certificates.map((certificate) => certificate.ca).join(''));
  const output = join(root, 'https-events.json');
  const child = spawn(
    process.execPath,
    [resolve('tests/fixtures/host-https.mjs'), root, output, literalIdentity],
    { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true },
  );
  const port = await Promise.race([
    once(child.stdout, 'data').then(([bytes]) => Number(String(bytes).trim())),
    once(child, 'error').then(([error]) => Promise.reject(error)),
    once(child, 'exit').then(() => Promise.reject(Error('Fake HTTPS exited before readiness.'))),
  ]);
  if (!Number.isInteger(port) || port <= 0) {
    child.kill();
    throw Error('Invalid HTTPS fixture port.');
  }
  return {
    port,
    ca,
    origin: `https://127.0.0.1:${port}`,
    read: () =>
      JSON.parse(readFileSync(output, 'utf8')) as {
        sni: string[];
        requests: {
          method: string;
          url: string;
          headers: Record<string, string>;
          body: string;
          servername: string | false;
          localAddress: string;
        }[];
      },
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = once(child, 'close');
      child.kill();
      await closed;
    },
  };
}
