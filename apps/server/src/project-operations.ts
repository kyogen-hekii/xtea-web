import { Hono } from 'hono';
import { checkOperationalPolicy, type ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

export function projectOperationRoutes(store: ProjectStore, sessions: OwnerSessions) {
  return new Hono<AuthEnvironment>()
    .get('/api/projects/:id/operation-history', (c) => {
      const key = requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(
        store.operationalHistory(
          c.req.param('id'),
          c.req.query('before'),
          sessions.resolveSessionKey(key)?.id,
        ),
      );
    })
    .get('/api/projects/:id/operation-history/downloads/:run/:output', (c) => {
      const key = requireCurrentOwner(c, sessions);
      const result = store.retainedDownload(
        c.req.param('id'),
        sessions.resolveSessionKey(key)!.id,
        c.req.param('run'),
        c.req.param('output'),
      );
      c.header('Content-Type', result.mime);
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Disposition', `attachment; filename="${result.name}"`);
      c.header('Cache-Control', 'no-store');
      return c.body(new Uint8Array(result.bytes));
    })
    .get('/api/projects/:id/operation-history/legacy', (c) => {
      requireCurrentOwner(c, sessions);
      return c.json({ tables: store.legacyOperationalHistory(c.req.param('id')) });
    })
    .get('/api/projects/:id/operation-history/legacy/managed', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(store.managedLegacyOperationalHistory(c.req.param('id')) ?? null);
    })
    .post('/api/projects/:id/operation-history/legacy/managed', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(store.managedLegacyOperationalHistory(c.req.param('id'), true));
    })
    .get('/api/projects/:id/operation-history/definition/:revision', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(
        store.operationalDefinition(
          c.req.param('id'),
          Number(c.req.param('revision')),
          c.req.query('document') ?? '',
        ),
      );
    })
    .put('/api/projects/:id/operation-history/retention', async (c) => {
      // Unlike the GET, recheck after waiting for body parsing.
      requireCurrentOwner(c, sessions);
      const policy = await c.req.json().catch(() => undefined);
      requireCurrentOwner(c, sessions);
      return c.json({
        policy: store.configureOperationalRetention(
          c.req.param('id'),
          checkOperationalPolicy(policy),
        ),
      });
    });
}
