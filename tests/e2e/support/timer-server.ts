import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { ProjectStore } from '@xtea/storage';
import { createApp } from '../../../apps/server/src/app';

/** Isolated production HTTP/UI with an injectable server clock; port 0 avoids gate/server collisions. */
export async function timerServer() {
  const root = mkdtempSync(join(tmpdir(), 'xtea-e2e-timer-'));
  const previousZone = process.env.TZ;
  process.env.TZ = 'UTC';
  let now = Date.parse('2028-07-15T12:00:10.010Z');
  const store = new ProjectStore(root, undefined, {}, () => now);
  let app!: ReturnType<typeof createApp>;
  const server = serve({ fetch: (request) => app.fetch(request), hostname: '127.0.0.1', port: 0 });
  if ('keepAliveTimeout' in server) server.keepAliveTimeout = 10 * 60_000;
  await new Promise<void>((resolveReady, reject) => {
    server.once('listening', resolveReady);
    server.once('error', reject);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Timer test server has no TCP port');
  const origin = `http://127.0.0.1:${address.port}`;
  app = createApp(store, [origin]);
  const web = resolve('dist/web');
  app.get('/assets/*', serveStatic({ root: web }));
  app.get('/favicon.svg', serveStatic({ path: join(web, 'favicon.svg') }));
  app.get('/', serveStatic({ path: join(web, 'index.html') }));
  return {
    origin,
    setNow: (value: number) => {
      now = value;
    },
    close: async () => {
      const closed = new Promise<void>((done, reject) => {
        server.close((error) => (error ? reject(error) : done()));
        if ('closeIdleConnections' in server) server.closeIdleConnections();
      });
      await store.closeExecutions();
      await closed;
      rmSync(root, { recursive: true, force: true });
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    },
  };
}
