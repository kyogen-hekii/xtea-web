import { Hono } from 'hono';
import { z } from 'zod';
import { checkOperationalPolicy, type ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

const archiveOutput = z
  .object({
    destination: z.string().min(1).max(1024),
    target: z.enum(['attachment', 'workspace']).optional(),
  })
  .strict();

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
    .post('/api/projects/:id/operation-history/downloads/:run/:output/archive', async (c) => {
      requireCurrentOwner(c, sessions);
      const input = archiveOutput.safeParse(await c.req.json().catch(() => undefined));
      const owner = requireCurrentOwner(c, sessions);
      if (!input.success) return c.json({ error: '出力先を確認してください。' }, 422);
      c.header('Cache-Control', 'no-store');
      return c.json(
        store.archiveExecutionOutput(
          c.req.param('id'),
          sessions.resolveSessionKey(owner)!.id,
          c.req.param('run'),
          c.req.param('output'),
          input.data.destination,
          input.data.target,
        ),
        201,
      );
    })
    .get('/api/projects/:id/operation-history/legacy', (c) => {
      const owner = requireCurrentOwner(c, sessions);
      const offset = Number(c.req.query('offset') ?? 0);
      c.header('Cache-Control', 'no-store');
      return c.json(
        store.legacyOperationalHistoryPage(c.req.param('id'), owner, offset, c.req.query('cursor')),
      );
    })
    .get('/api/projects/:id/operation-history/legacy/managed', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      const offset = Number(c.req.query('offset') ?? 0);
      const page = store.managedLegacyOperationalHistoryPage(c.req.param('id'), false, offset);
      return c.json(page && { ...page, offset });
    })
    .post('/api/projects/:id/operation-history/legacy/managed', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      const page = store.managedLegacyOperationalHistoryPage(c.req.param('id'), true, 0);
      return c.json(page && { ...page, offset: 0 });
    })
    .get('/api/projects/:id/operation-history/legacy/managed/download', (c) => {
      requireCurrentOwner(c, sessions);
      const archive = store.managedLegacyOperationalHistory(c.req.param('id'));
      c.header('Cache-Control', 'no-store');
      if (!archive) return c.json({ error: '移行済み履歴はありません。' }, 404);
      c.header('Content-Disposition', 'attachment; filename="xtea-control-history.json"');
      c.header('X-Content-Type-Options', 'nosniff');
      return c.json({ format: 'xtea-control-history', version: 1, ...archive });
    })
    .get('/api/projects/:id/operation-history/definition/:revision', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(
        store.operationalDefinition(
          c.req.param('id'),
          Number(c.req.param('revision')),
          c.req.query('document') ?? '',
          c.req.query('source') === 'managed',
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
