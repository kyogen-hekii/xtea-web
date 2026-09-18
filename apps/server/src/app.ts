import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { zValidator } from '@hono/zod-validator';
import type { z } from 'zod';
import {
  projectInputSchema,
  departmentInputSchema,
  departmentUpdateSchema,
  departmentDeleteSchema,
} from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';

function jsonBody<T extends z.ZodType>(schema: T) {
  return zValidator('json', schema, (result, c) => {
    if (!result.success) {
      return c.json(
        {
          error: '入力内容を確認してください。',
          fields: Object.fromEntries(
            result.error.issues.map((issue) => [issue.path.join('.'), issue.message]),
          ),
        },
        422,
      );
    }
  });
}

export function createApp(store: ProjectStore, allowedOrigins: string[]) {
  const app = new Hono();
  const hosts = new Set(allowedOrigins.map((origin) => new URL(origin).host));
  app.use('*', secureHeaders());
  app.use('/api/*', async (c, next) => {
    if (!hosts.has(new URL(c.req.url).host))
      return c.json({ error: 'この接続先は許可されていません。' }, 403);
    const origin = c.req.header('origin');
    if (
      (origin && !allowedOrigins.includes(origin)) ||
      c.req.header('sec-fetch-site') === 'cross-site'
    ) {
      return c.json({ error: '別のサイトからのアクセスは許可されていません。' }, 403);
    }
    if (
      ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method) &&
      c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json'
    ) {
      return c.json({ error: 'JSON形式で送信してください。' }, 415);
    }
    c.header('Cache-Control', 'no-store');
    await next();
  });
  app.use(
    '/api/*',
    bodyLimit({
      maxSize: 64 * 1024,
      onError: (c) => c.json({ error: '入力が大きすぎます。' }, 413),
    }),
  );
  app.onError((error, c) => {
    if (error instanceof HTTPException)
      return c.json({ error: 'リクエストの形式を確認してください。' }, error.status);
    if (error instanceof StorageError) {
      return c.json(
        { error: error.message, fields: error.field ? { [error.field]: error.message } : {} },
        error.status,
      );
    }
    console.error(error);
    return c.json(
      { error: '保存データを読み書きできませんでした。サーバーのログを確認してください。' },
      500,
    );
  });
  return app
    .get('/api/health', (c) => c.json({ status: 'ok' as const }))
    .get('/api/projects', (c) => c.json(store.list()))
    .post('/api/projects', jsonBody(projectInputSchema), (c) =>
      c.json({ project: store.create(c.req.valid('json')) }, 201),
    )
    .get('/api/projects/:id', (c) =>
      c.json({
        project: store.get(c.req.param('id')),
        definition: store.definition(c.req.param('id')),
      }),
    )
    .get('/api/projects/:id/departments', (c) =>
      c.json({ departments: store.departments(c.req.param('id')) }),
    )
    .post('/api/projects/:id/departments', jsonBody(departmentInputSchema), (c) =>
      c.json({ department: store.addDepartment(c.req.param('id'), c.req.valid('json')) }, 201),
    )
    .put('/api/projects/:id/departments/:code', jsonBody(departmentUpdateSchema), (c) =>
      c.json({
        department: store.updateDepartment(
          c.req.param('id'),
          c.req.param('code'),
          c.req.valid('json'),
        ),
      }),
    )
    .delete('/api/projects/:id/departments/:code', jsonBody(departmentDeleteSchema), (c) => {
      store.deleteDepartment(c.req.param('id'), c.req.param('code'), c.req.valid('json').revision);
      return c.json({ deleted: true as const });
    })
    .all('/api/*', (c) => c.json({ error: 'APIが見つかりません。' }, 404));
}
export type AppType = ReturnType<typeof createApp>;
