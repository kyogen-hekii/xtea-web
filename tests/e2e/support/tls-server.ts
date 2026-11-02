import { createServer } from 'node:net';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { localTlsFixture } from '../../fixtures/local-tls';
import { setupOwner } from '../../../apps/server/src/owner-credentials';
import { startServer } from '../../../apps/server/src/start';

/** Independent local TLS fixture; never the shared browser server or real data. */
export async function startTlsBrowserServer() {
  const socket = createServer();
  await new Promise<void>((resolve) => socket.listen(0, '127.0.0.1', resolve));
  const address = socket.address();
  if (!address || typeof address === 'string') throw Error('No address');
  await new Promise<void>((resolve) => socket.close(() => resolve()));
  mkdirSync(resolve('.scratch'), { recursive: true });
  const directory = mkdtempSync(join(resolve('.scratch'), 's12-tls-browser-'));
  const tls = localTlsFixture(directory),
    password = randomBytes(24).toString('base64url');
  const data = join(directory, 'projects');
  await setupOwner(data, 'tls-owner', password);
  const oldPort = process.env.XTEA_PORT,
    oldData = process.env.XTEA_DATA_DIR;
  process.env.XTEA_PORT = String(address.port);
  process.env.XTEA_DATA_DIR = data;
  const origin = `https://127.0.0.1:${address.port}`;
  let server: ReturnType<typeof startServer>;
  try {
    server = startServer({
      hostname: '0.0.0.0',
      tls,
      publicOrigin: origin,
      webRoot: resolve('dist/web'),
    });
  } finally {
    if (oldPort === undefined) delete process.env.XTEA_PORT;
    else process.env.XTEA_PORT = oldPort;
    if (oldData === undefined) delete process.env.XTEA_DATA_DIR;
    else process.env.XTEA_DATA_DIR = oldData;
  }
  await server.ready;
  return {
    origin,
    password,
    close: async () => {
      await server.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
