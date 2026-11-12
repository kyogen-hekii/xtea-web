import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { sqlContextWriteSchema } from '@xtea/model';
import type { ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

export function sqlCompatibilityContextRoutes(store: ProjectStore, sessions: OwnerSessions) {
  return new Hono<AuthEnvironment>()
    .get('/api/projects/:id/sql-context', (c) => {
      requireCurrentOwner(c, sessions);
      return c.json(store.sqlCompatibilityContext(c.req.param('id')));
    })
    .put(
      '/api/projects/:id/sql-context',
      zValidator('json', sqlContextWriteSchema, (result, c) => {
        if (!result.success)
          return c.json({ error: 'SQL互換contextの入力と確認を見直してください。' }, 422);
      }),
      (c) => {
        requireCurrentOwner(c, sessions);
        const { revision, context } = c.req.valid('json');
        return c.json(store.saveSqlCompatibilityContext(c.req.param('id'), revision, context));
      },
    );
}
