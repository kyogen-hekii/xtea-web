import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { ProjectStore } from '@xtea/storage';
import { createApp } from '../../../apps/server/src/app';
import { createLegacyApp } from '../../fixtures/legacy-host';
import { RuntimeSessions } from '../../../apps/server/src/runtime-auth';
import { localOwner } from './owner-auth';

const owners = new Map<string, { id: string; password: string }>();
/** The isolated owner of a running timer server, so a test can log in through the real API. */
export const timerOwner = (origin: string) => owners.get(origin);

/** Isolated clock fixture. Without workspaceRoots it deliberately keeps the legacy timer oracle;
 * the configured browser server always uses the shipped workspace graph. */
export async function timerServer(
  options: {
    workspaceRoots?: boolean;
    authorizeRetry?: Parameters<ProjectStore['enableSessionWorkspaceRoots']>[0];
  } = {},
) {
  mkdirSync(resolve('.scratch'), { recursive: true });
  const root = mkdtempSync(join(resolve('.scratch'), 'xtea-e2e-timer-'));
  const owner = { id: 'timer-owner', password: randomBytes(32).toString('base64url') };
  await localOwner(root, 'setup', owner.id, owner.password);
  const previousZone = process.env.TZ;
  process.env.TZ = 'UTC';
  let now = Date.parse('2028-07-15T12:00:10.010Z');
  const store = new ProjectStore(root, undefined, {}, () => now);
  if (options.workspaceRoots) store.enableSessionWorkspaceRoots(options.authorizeRetry);
  const runtimeSessions = new RuntimeSessions(store);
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
  app = (options.workspaceRoots ? createApp : createLegacyApp)(store, [origin], {
    runtimeSessions,
  });
  owners.set(origin, owner);
  const web = resolve('dist/web');
  app.get('/assets/*', serveStatic({ root: web }));
  app.get('/favicon.svg', serveStatic({ path: join(web, 'favicon.svg') }));
  app.get('/', serveStatic({ path: join(web, 'index.html') }));
  return {
    root,
    origin,
    setNow: (value: number) => {
      now = value;
    },
    close: async () => {
      const closed = new Promise<void>((done, reject) => {
        server.close((error) => (error ? reject(error) : done()));
      });
      await store.closeExecutions();
      // Playwright disposes its context after this fixture closes. A socket
      // active when close() began can stay open on keep-alive after its reply.
      if ('closeAllConnections' in server) server.closeAllConnections();
      await closed;
      runtimeSessions.closeRecovery();
      owners.delete(origin);
      rmSync(root, { recursive: true, force: true });
      if (previousZone === undefined) delete process.env.TZ;
      else process.env.TZ = previousZone;
    },
  };
}
