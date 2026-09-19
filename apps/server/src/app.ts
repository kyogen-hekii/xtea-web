import { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  projectInputSchema,
  departmentInputSchema,
  departmentUpdateSchema,
  departmentDeleteSchema,
  legacyImportInputSchema,
  LEGACY_BODY_LIMIT,
  legacyDataInputSchema,
  LEGACY_DATA_BODY_LIMIT,
  runtimeCreateSchema,
  runtimeChangeSchema,
  runtimeDeleteSchema,
  runtimeQuerySchema,
  runtimeLayoutSchema,
  saveApplicationSchema,
  applyApplicationSchema,
  executeQuerySchema,
  recordValuesSchema,
  recordWriteSchema,
} from '@xtea/model';
import { LegacyImportError } from '@xtea/legacy-import';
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
  const standardLimit = bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ error: '入力が大きすぎます。' }, 413),
  });
  const importLimit = bodyLimit({
    maxSize: LEGACY_BODY_LIMIT,
    onError: (c) =>
      c.json({ error: '取り込みファイルが大きすぎます。各5MB以内で選んでください。' }, 413),
  });
  const dataLimit = bodyLimit({
    maxSize: LEGACY_DATA_BODY_LIMIT,
    onError: (c) => c.json({ error: 'データファイルは10MB以内で選んでください。' }, 413),
  });
  app.use('/api/*', (c, next) =>
    (c.req.path === '/api/imports' && c.req.method === 'POST') ||
    (/^\/api\/projects\/[^/]+\/application$/.test(c.req.path) && c.req.method === 'PUT')
      ? importLimit(c, next)
      : /^\/api\/projects\/[^/]+\/legacy-data$/.test(c.req.path) && c.req.method === 'POST'
        ? dataLimit(c, next)
        : standardLimit(c, next),
  );
  app.onError((error, c) => {
    if (error instanceof LegacyImportError) return c.json({ error: error.message }, 422);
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
    .post('/api/imports', jsonBody(legacyImportInputSchema), (c) =>
      c.json({ project: store.importLegacy(c.req.valid('json')) }, 201),
    )
    .post('/api/projects', jsonBody(projectInputSchema), (c) =>
      c.json({ project: store.create(c.req.valid('json')) }, 201),
    )
    .get('/api/projects/:id', (c) =>
      c.json({
        project: store.get(c.req.param('id')),
        definition: store.definition(c.req.param('id')),
      }),
    )
    .get('/api/projects/:id/legacy', (c) => c.json({ bundle: store.legacy(c.req.param('id')) }))
    .get('/api/projects/:id/application', (c) => c.json(store.application(c.req.param('id'))))
    .put('/api/projects/:id/application', jsonBody(saveApplicationSchema), (c) =>
      c.json(
        store.saveApplication(
          c.req.param('id'),
          c.req.valid('json').revision,
          c.req.valid('json').definition,
        ),
      ),
    )
    .get('/api/projects/:id/application/plan/:documentId', (c) =>
      c.json(store.planApplication(c.req.param('id'), c.req.param('documentId'))),
    )
    .post('/api/projects/:id/application/apply', jsonBody(applyApplicationSchema), (c) =>
      c.json(
        store.applyApplication(
          c.req.param('id'),
          c.req.valid('json').revision,
          c.req.valid('json').documentId,
        ),
      ),
    )
    .get('/api/projects/:id/execute', (c) => c.json(store.activeApplication(c.req.param('id'))))
    .get(
      '/api/projects/:id/execute/:functionId/records',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) =>
        c.json(
          store.applicationList(c.req.param('id'), c.req.param('functionId'), c.req.valid('query')),
        ),
    )
    .post('/api/projects/:id/execute/:functionId/record', jsonBody(recordValuesSchema), (c) =>
      c.json(
        store.applicationRecord(c.req.param('id'), c.req.param('functionId'), c.req.valid('json')),
      ),
    )
    .post('/api/projects/:id/execute/:functionId/records', jsonBody(recordWriteSchema), (c) =>
      c.json(
        {
          record: store.writeApplicationRecord(
            c.req.param('id'),
            c.req.param('functionId'),
            'create',
            c.req.valid('json'),
          ),
        },
        201,
      ),
    )
    .put('/api/projects/:id/execute/:functionId/records', jsonBody(recordWriteSchema), (c) =>
      c.json({
        record: store.writeApplicationRecord(
          c.req.param('id'),
          c.req.param('functionId'),
          'update',
          c.req.valid('json'),
        ),
      }),
    )
    .delete('/api/projects/:id/execute/:functionId/records', jsonBody(recordWriteSchema), (c) => {
      store.writeApplicationRecord(
        c.req.param('id'),
        c.req.param('functionId'),
        'delete',
        c.req.valid('json'),
      );
      return c.json({ deleted: true as const });
    })
    .get(
      '/api/projects/:id/execute/:functionId/references/:referenceId',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) =>
        c.json(
          store.applicationReference(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.param('referenceId'),
            c.req.valid('query').search,
            c.req.valid('query').offset,
          ),
        ),
    )
    .get('/api/projects/:id/runtime', (c) => c.json(store.runtimeWorkspace(c.req.param('id'))))
    .get('/api/projects/:id/runtime/layout', (c) => c.json(store.runtimeLayout(c.req.param('id'))))
    .put('/api/projects/:id/runtime/layout', jsonBody(runtimeLayoutSchema), (c) =>
      c.json({ layout: store.saveRuntimeLayout(c.req.param('id'), c.req.valid('json')) }),
    )
    .post('/api/projects/:id/runtime/preview', jsonBody(runtimeLayoutSchema), (c) =>
      c.json(store.previewRuntimeLayout(c.req.param('id'), c.req.valid('json'))),
    )
    .get(
      '/api/projects/:id/runtime/departments',
      zValidator('query', runtimeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) => {
        const query = c.req.valid('query');
        return c.json(
          store.runtimeList(
            c.req.param('id'),
            query.search,
            Number(query.offset ?? '0'),
            query.sort,
            query.direction,
          ),
        );
      },
    )
    .get(
      '/api/projects/:id/runtime/employees',
      zValidator('query', runtimeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) => {
        const query = c.req.valid('query');
        return c.json(
          store.runtimeEmployees(c.req.param('id'), query.search, Number(query.offset ?? '0')),
        );
      },
    )
    .get('/api/projects/:id/runtime/departments/:code', (c) =>
      c.json(store.runtimeDetail(c.req.param('id'), c.req.param('code'))),
    )
    .post('/api/projects/:id/runtime/departments', jsonBody(runtimeCreateSchema), (c) =>
      c.json(
        { record: store.createRuntimeRecord(c.req.param('id'), c.req.valid('json').values) },
        201,
      ),
    )
    .put('/api/projects/:id/runtime/departments/:code', jsonBody(runtimeChangeSchema), (c) =>
      c.json({
        record: store.updateRuntimeRecord(
          c.req.param('id'),
          c.req.param('code'),
          c.req.valid('json').values,
          c.req.valid('json').revision,
        ),
      }),
    )
    .delete('/api/projects/:id/runtime/departments/:code', jsonBody(runtimeDeleteSchema), (c) => {
      store.deleteRuntimeRecord(
        c.req.param('id'),
        c.req.param('code'),
        c.req.valid('json').revision,
      );
      return c.json({ deleted: true as const });
    })
    .get('/api/projects/:id/legacy-data', (c) => c.json(store.legacyDataSummary(c.req.param('id'))))
    .post('/api/projects/:id/legacy-data', jsonBody(legacyDataInputSchema), (c) => {
      const result = store.importLegacyData(c.req.param('id'), c.req.valid('json'));
      return c.json(result, result.unchanged ? 200 : 201);
    })
    .get('/api/projects/:id/legacy-data/original', (c) => {
      c.header('Content-Disposition', 'attachment; filename="department-data.json"');
      c.header('Content-Type', 'application/json; charset=utf-8');
      return c.body(new Uint8Array(store.legacyDataOriginal(c.req.param('id'))));
    })
    .get(
      '/api/projects/:id/legacy-data/tables/:table',
      zValidator(
        'query',
        z.object({
          search: z.string().max(100).optional(),
          offset: z.string().regex(/^\d+$/).optional(),
        }),
        (result, c) => {
          if (!result.success)
            return c.json({ error: '検索条件・ページを確認してください。' }, 422);
        },
      ),
      (c) => {
        const offset = c.req.query('offset') ?? '0';
        if (!/^\d+$/.test(offset)) throw new StorageError('ページを確認してください。', 422);
        return c.json(
          store.legacyDataPage(
            c.req.param('id'),
            c.req.param('table'),
            c.req.query('search') ?? '',
            Number(offset),
          ),
        );
      },
    )
    .get('/api/projects/:id/legacy/:sourceId/original', (c) => {
      const source = store.legacySource(c.req.param('id'), c.req.param('sourceId'));
      const filename = encodeURIComponent(source.filename).replace(
        /['()*]/g,
        (char) => '%' + char.charCodeAt(0).toString(16),
      );
      c.header(
        'Content-Disposition',
        "attachment; filename=source.xml; filename*=UTF-8''" + filename,
      );
      c.header('Content-Type', 'application/octet-stream');
      return c.body(new Uint8Array(source.bytes));
    })
    .get('/api/projects/:id/legacy/:sourceId/nodes/:nodeId', (c) =>
      c.json({
        node: store.legacyNode(c.req.param('id'), c.req.param('sourceId'), c.req.param('nodeId')),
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
