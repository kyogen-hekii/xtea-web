import { Hono } from 'hono';
import { checkOperationalPolicy, type ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

export function projectOperationRoutes(store: ProjectStore, sessions: OwnerSessions) {
  return new Hono<AuthEnvironment>()
    .get('/api/projects/:id/operation-history', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(store.operationalHistory(c.req.param('id'), c.req.query('before')));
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
