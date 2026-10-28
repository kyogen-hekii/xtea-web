import { Hono } from 'hono';
import { randomUUID } from 'node:crypto';
import { getCookie, setCookie } from 'hono/cookie';
import { HTTPException } from 'hono/http-exception';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  projectInputSchema,
  ASSET_BODY_LIMIT,
  PORTABLE_CHUNK_BODY_LIMIT,
  contentPath,
  legacyImportInputSchema,
  LEGACY_BODY_LIMIT,
  legacyDataInputSchema,
  LEGACY_DATA_BODY_LIMIT,
  saveApplicationSchema,
  applyApplicationSchema,
  executeQuerySchema,
  recordValuesSchema,
  recordWriteSchema,
  detailQuerySchema,
  aggregateWriteSchema,
  aggregateAdditionSchema,
  startExecutionSchema,
  executionQuerySchema,
  excelOutputSchema,
  executionReplySchema,
} from '@xtea/model';
import { LegacyImportError } from '@xtea/legacy-import';
import { projectAssetRoutes } from './project-assets';
import { projectBackupRoutes } from './project-backup';
import { projectUserRoutes } from './project-user-routes';
import { RuntimeSessions } from './runtime-auth';
import { FunctionAuthority } from './function-authorization';
import {
  RuntimePresentationService,
  runtimePresentationRoutes,
} from './runtime-presentation-service';
import {
  admission,
  OwnerSessions,
  ownerAuthRoutes,
  unauthenticatedStatus,
  type AuthEnvironment,
} from './auth';
import {
  ProjectStore,
  StorageError,
  checkScriptSyntax,
  SCRIPT_SYNTAX_MAX_TEXT,
  SCRIPT_SYNTAX_BODY_LIMIT,
} from '@xtea/storage';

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

export function createApp(
  store: ProjectStore,
  allowedOrigins: string[],
  options: { devSkipLogin?: boolean } = {},
) {
  const app = new Hono<{ Variables: AuthEnvironment['Variables'] & { runtimeClient: string } }>();
  const revokers: ((owner: string) => void)[] = [];
  const ownerSessions = new OwnerSessions(store.root, {
    devSkipLogin: options.devSkipLogin,
    onRevoke: async (key) => {
      // Install the runtime barrier before awaiting and attempt every cleanup.
      const work: Promise<unknown>[] = [store.revokeAuthenticatedSession(key)];
      for (const revoke of revokers) {
        try {
          revoke(key);
        } catch (error) {
          work.push(Promise.reject(error));
        }
      }
      if ((await Promise.allSettled(work)).some((result) => result.status === 'rejected'))
        throw Error('Owner session cleanup failed.');
    },
  });
  const runtimeSessions = new RuntimeSessions(store);
  const functions = new FunctionAuthority({
    identity: (key) => runtimeSessions.authorizationBySessionKey(key),
    applied: (project) => store.authorizationDefinition(project),
    run: (project, run, client) => store.authorizationRun(project, run, client),
    prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
  });
  store.registerAuthenticatedIdentity((key) => {
    const runtime = runtimeSessions.identityBySessionKey(key);
    if (runtime) return { role: 'runtime', ...runtime };
    if (ownerSessions.resolveSessionKey(key)) return { role: 'owner' };
    return undefined;
  });
  // v1 API clients may omit a token only for the plan already delivered in the
  // save response. Never regenerate a fresh implicit plan at apply time. UI and
  // restart-safe clients use the explicit token from GET plan.
  const issuedPlans = new Map<string, { revision: number; planToken: string }>();
  const planKey = (project: string, document: string) => JSON.stringify([project, document]);
  const issuePlan = (project: string, document: string, remember = false) => {
    const plan = store.planApplication(project, document);
    if (remember) {
      const key = planKey(project, document);
      issuedPlans.delete(key);
      if (issuedPlans.size >= 1000) issuedPlans.delete(issuedPlans.keys().next().value!);
      issuedPlans.set(key, plan);
    }
    return plan;
  };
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
  // All API routes, including sub-apps and unknown paths, pass this boundary
  // before runtime cookies, request bodies or project stores are touched.
  const admit = admission(ownerSessions, allowedOrigins, runtimeSessions);
  app.use('/api/*', admit);
  // Authorize each direct function before allocating a runtime cookie, reading
  // business data, running LoginScript, parsing bodies or emitting outputs.
  // Retained /runs paths have a separate owner check.
  for (const suffix of [
    'start',
    'picker',
    'records',
    'field-options',
    'record',
    'details/:detailId',
    'references/:referenceId',
    'aggregate',
    'aggregate/row',
    'aggregate/add',
    'aggregate/check',
  ])
    app.use(`/api/projects/:id/execute/:functionId/${suffix}`, async (c, next) => {
      const principal = c.get('principal');
      let client = '';
      if (principal.role === 'runtime') {
        const cookie = getCookie(c, 'xtea-runtime');
        const tab = c.req.header('X-Xtea-Tab');
        if (
          cookie &&
          z.uuid().safeParse(cookie).success &&
          (tab === undefined || z.uuid().safeParse(tab).success)
        )
          client =
            `xtea-auth:${principal.sessionKey}:` + (tab ? `xtea-tab:${tab}:${cookie}` : cookie);
      }
      if (
        !functions.authorize(
          principal,
          c.req.param('id'),
          c.req.param('functionId'),
          client,
          c.req.header('x-xtea-delegation'),
        )
      )
        return c.json({ error: 'この機能の実行は許可されていません。' }, 403);
      return next();
    });
  const standardLimit = bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ error: '入力が大きすぎます。' }, 413),
  });
  app.use('/api/projects/:id/execute/*', async (c, next) => {
    let client = getCookie(c, 'xtea-runtime');
    if (!client || !z.uuid().safeParse(client).success) {
      client = randomUUID();
      setCookie(c, 'xtea-runtime', client, {
        httpOnly: true,
        sameSite: 'Strict',
        path: '/',
        secure: new URL(c.req.url).protocol === 'https:',
      });
    }
    const tab = c.req.header('X-Xtea-Tab');
    if (tab !== undefined && !z.uuid().safeParse(tab).success)
      return c.json({ error: 'タブの識別子が不正です。再読み込みしてください。' }, 422);
    const namespace = `xtea-auth:${c.get('principal').sessionKey}:`;
    c.set('runtimeClient', namespace + (tab ? `xtea-tab:${tab}:${client}` : client));
    await next();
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
  const aggregateLimit = bodyLimit({
    maxSize: 2 * 1024 * 1024,
    onError: (c) => c.json({ error: '一括編集の入力が2MBを超えています。' }, 413),
  });
  const syntaxLimit = bodyLimit({
    maxSize: SCRIPT_SYNTAX_BODY_LIMIT,
    onError: (c) => c.json({ error: 'スクリプトが大きすぎて構文検査できません。' }, 413),
  });
  const assetLimit = bodyLimit({
    maxSize: ASSET_BODY_LIMIT,
    onError: (c) => c.json({ error: 'ファイル入力は48MB以内です。' }, 413),
  });
  const portableChunkLimit = bodyLimit({
    maxSize: PORTABLE_CHUNK_BODY_LIMIT,
    onError: (c) => c.json({ error: '取込チャンクは2MB以内です。' }, 413),
  });
  app.use('/api/*', (c, next) =>
    (/^\/api\/projects\/[^/]+\/assets\/portable\/transfers\/[^/]+$/.test(c.req.path) ||
      /^\/api\/restores\/uploads\/[^/]+$/.test(c.req.path)) &&
    c.req.method === 'PUT'
      ? portableChunkLimit(c, next)
      : /^\/api\/projects\/[^/]+\/(?:assets(?:\/portable)?|workspace)$/.test(c.req.path) &&
          c.req.method === 'PUT'
        ? assetLimit(c, next)
        : (/^\/api\/projects\/[^/]+\/content$/.test(c.req.path) && c.req.method === 'PUT') ||
            (c.req.path === '/api/imports' && c.req.method === 'POST') ||
            (/^\/api\/projects\/[^/]+\/application$/.test(c.req.path) && c.req.method === 'PUT')
          ? importLimit(c, next)
          : /^\/api\/projects\/[^/]+\/legacy-data$/.test(c.req.path) && c.req.method === 'POST'
            ? dataLimit(c, next)
            : (/^\/api\/projects\/[^/]+\/execute\/[^/]+\/(?:aggregate(?:\/check)?|records)$/.test(
                  c.req.path,
                ) &&
                  ['PUT', 'POST'].includes(c.req.method)) ||
                (/^\/api\/projects\/[^/]+\/execute\/runs\/[^/]+\/(?:reply|output\/excel)$/.test(
                  c.req.path,
                ) &&
                  c.req.method === 'POST')
              ? aggregateLimit(c, next)
              : c.req.path === '/api/script-syntax' && c.req.method === 'POST'
                ? syntaxLimit(c, next)
                : standardLimit(c, next),
  );
  app.use('/api/*', async (c, next) => {
    if (
      !['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.req.method) ||
      c.req.path.startsWith('/api/auth/')
    )
      return next();
    // A request admitted before logout may still be uploading. Consume its
    // bounded body, then recheck before validation or any control-plane write.
    if (c.req.raw.body) await c.req.text();
    try {
      await ownerSessions.waitForRevocations();
    } catch {
      return c.json({ error: '認証セッションを終了できません。' }, 503);
    }
    if (!ownerSessions.isCurrent(c.get('principal'))) {
      try {
        await ownerSessions.waitForRevocations();
      } catch {
        return c.json({ error: '認証セッションを終了できません。' }, 503);
      }
      return c.json({ error: '認証が必要です。' }, unauthenticatedStatus(c.req.path));
    }
    return next();
  });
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
  // Stateless compile-only diagnostic. It never reads the store, opens an execution frame,
  // or evaluates the submitted text: see checkScriptSyntax in @xtea/storage. The sub-app keeps
  // the route out of the formatted chain and still appears on the AppType for the web client.
  const scriptSyntaxApp = new Hono<{ Variables: { runtimeClient: string } }>().post(
    '/api/script-syntax',
    jsonBody(z.object({ text: z.string().max(SCRIPT_SYNTAX_MAX_TEXT) }).strict()),
    async (c) => {
      const result = await checkScriptSyntax(c.req.valid('json').text);
      if (result.status === 'unavailable') throw new StorageError(result.message, 503);
      return c.json(
        result.status === 'valid'
          ? { ok: true as const }
          : {
              ok: false as const,
              message: result.message,
              line: result.line,
              column: result.column,
              selectionStart: result.selectionStart,
              selectionEnd: result.selectionEnd,
            },
      );
    },
  );
  // Assets have a separate typed client to keep Hono's combined route type bounded.
  app.route(
    '/',
    projectAssetRoutes(store, ownerSessions, (callback) => revokers.push(callback)),
  );
  app.route(
    '/',
    projectBackupRoutes(store, ownerSessions, (callback) => revokers.push(callback)),
  );
  // User administration and safe runtime routes remain owner-only at admission.
  app.route('/', projectUserRoutes(store, ownerSessions));
  app.route('/', runtimePresentationRoutes(new RuntimePresentationService(store, functions)));
  // These routes share the same session service as the default-deny boundary.
  const appWithAuth = app.route(
    '/',
    ownerAuthRoutes(ownerSessions, allowedOrigins, runtimeSessions),
  );
  // The merged value exposes both small sub-apps on the main web client.
  const appWithSyntax = appWithAuth.route('/', scriptSyntaxApp);
  return appWithSyntax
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
    .get('/api/projects/:id/subdb', (c) => c.json({ entries: store.subDbs(c.req.param('id')) }))
    .put(
      '/api/projects/:id/content',
      jsonBody(
        z
          .object({ path: z.string().max(1024), mime: z.string(), base64: z.string().max(1400000) })
          .strict(),
      ),
      (c) => {
        const input = c.req.valid('json');
        return c.json(store.putContent(c.req.param('id'), input.path, input.mime, input.base64));
      },
    )
    .get('/api/projects/:id/content', (c) => {
      const path = c.req.query('path') ?? '';
      if (contentPath(path) !== path) throw new StorageError('安全でないコンテンツパスです', 422);
      return c.json(store.getContent(c.req.param('id'), path));
    })
    .get('/api/projects/:id/legacy', (c) => c.json({ bundle: store.legacy(c.req.param('id')) }))
    .get('/api/projects/:id/application', (c) => c.json(store.application(c.req.param('id'))))
    .put('/api/projects/:id/application', jsonBody(saveApplicationSchema), (c) => {
      const id = c.req.param('id');
      const state = store.saveApplication(
        id,
        c.req.valid('json').revision,
        c.req.valid('json').definition,
      );
      const plans = state.definition.documents
        .filter((document) => document.kind === 'runtime')
        .map((document) => {
          try {
            return issuePlan(id, document.id, true);
          } catch (error) {
            issuedPlans.delete(planKey(id, document.id));
            return {
              documentId: document.id,
              error: error instanceof Error ? error.message : String(error),
            };
          }
        });
      return c.json({ ...state, plans });
    })
    .get('/api/projects/:id/application/plan/:documentId', (c) =>
      c.json(issuePlan(c.req.param('id'), c.req.param('documentId'))),
    )
    .post('/api/projects/:id/application/apply', jsonBody(applyApplicationSchema), (c) => {
      const input = c.req.valid('json');
      const issued = issuedPlans.get(planKey(c.req.param('id'), input.documentId));
      const token =
        input.planToken ?? (issued?.revision === input.revision ? issued.planToken : undefined);
      if (!token) throw new StorageError('適用前に差分を確認してください。', 409);
      return c.json(
        store.applyApplication(c.req.param('id'), input.revision, input.documentId, {
          planToken: token,
          confirmDestructive: input.confirmDestructive,
        }),
      );
    })
    .get('/api/projects/:id/execute', (c) =>
      c.json(store.activeApplication(c.req.param('id'), c.get('runtimeClient'))),
    )
    .post(
      '/api/projects/:id/execute/:functionId/start',
      jsonBody(startExecutionSchema),
      async (c) =>
        c.json(
          await store.startExecution(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('json'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .get('/api/projects/:id/execute/runs/:executionId/outputs/:outputId', (c) => {
      const output = store.executionOutput(
        c.req.param('id'),
        c.req.param('executionId'),
        c.req.param('outputId'),
        c.get('runtimeClient'),
      );
      c.header('Content-Type', output.mime);
      c.header('Content-Disposition', 'attachment; filename="' + output.name + '"');
      c.header('Content-Length', String(output.bytes.length));
      return c.body(new Uint8Array(output.bytes).buffer);
    })
    .get('/api/projects/:id/execute/runs/:executionId', async (c) =>
      c.json(
        await store.awaitExecutionState(
          c.req.param('id'),
          c.req.param('executionId'),
          c.get('runtimeClient'),
        ),
      ),
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/reply',
      jsonBody(executionReplySchema),
      async (c) =>
        c.json(
          await store.replyExecution(
            c.req.param('id'),
            c.req.param('executionId'),
            c.req.valid('json'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/timer/heartbeat',
      jsonBody(z.object({ generation: z.number().int().nonnegative() }).strict()),
      (c) =>
        c.json(
          store.renewTimer(
            c.req.param('id'),
            c.req.param('executionId'),
            c.req.valid('json').generation,
            c.get('runtimeClient'),
          ),
        ),
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/timer/stop',
      jsonBody(z.object({ generation: z.number().int().nonnegative() }).strict()),
      async (c) =>
        c.json(
          await store.stopTimer(
            c.req.param('id'),
            c.req.param('executionId'),
            c.req.valid('json').generation,
            c.get('runtimeClient'),
          ),
        ),
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/output/excel',
      jsonBody(excelOutputSchema),
      (c) => {
        const output = store.outputExecutionExcel(
          c.req.param('id'),
          c.req.param('executionId'),
          c.req.valid('json'),
          c.get('runtimeClient'),
        );
        c.header(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        c.header(
          'Content-Disposition',
          `attachment; filename="Output.xlsx"; filename*=UTF-8''${encodeURIComponent(output.filename)}`,
        );
        c.header('Cache-Control', 'no-store');
        c.header('X-Content-Type-Options', 'nosniff');
        if (output.warnings.length)
          c.header('X-Xtea-Output-Warning', encodeURIComponent(output.warnings.join('\n')));
        return c.body(new Uint8Array(output.bytes));
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/query',
      jsonBody(executionQuerySchema),
      (c) => {
        const { stepId, query } = c.req.valid('json');
        return c.json(
          store.queryExecution(
            c.req.param('id'),
            c.req.param('executionId'),
            stepId,
            query,
            c.get('runtimeClient'),
          ),
        );
      },
    )
    .delete(
      '/api/projects/:id/execute/runs/:executionId',
      jsonBody(z.object({}).strict()),
      async (c) =>
        c.json(
          await store.cancelExecution(
            c.req.param('id'),
            c.req.param('executionId'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .delete('/api/projects/:id/execute/session', jsonBody(z.object({}).strict()), (c) => {
      store.endApplicationSession(c.req.param('id'), c.get('runtimeClient'));
      return c.json({ ended: true as const });
    })
    .post('/api/projects/:id/execute/:functionId/aggregate', jsonBody(recordValuesSchema), (c) =>
      c.json(
        store.applicationAggregate(
          c.req.param('id'),
          c.req.param('functionId'),
          c.req.valid('json'),
          c.get('runtimeClient'),
          c.req.header('x-xtea-restore') === '1',
        ),
      ),
    )
    .post(
      '/api/projects/:id/execute/:functionId/aggregate/row',
      jsonBody(
        z
          .object({
            key: recordValuesSchema,
            revision: z.string().length(64),
            rowId: z.string().uuid(),
            version: z.number().int().positive(),
            values: recordValuesSchema,
            header: recordValuesSchema.optional(),
            offerRevision: z.string().length(64).optional(),
            rows: aggregateWriteSchema.shape.rows.optional(),
          })
          .strict(),
      ),
      (c) =>
        c.json(
          store.previewAggregateRow(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('json'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .post(
      '/api/projects/:id/execute/:functionId/aggregate/add',
      jsonBody(aggregateAdditionSchema),
      async (c) =>
        c.json(
          await store.aggregateAddition(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('json'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .post(
      '/api/projects/:id/execute/:functionId/aggregate/check',
      jsonBody(aggregateWriteSchema),
      (c) =>
        c.json(
          store.writeApplicationAggregate(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('json'),
            c.get('runtimeClient'),
            true,
          ),
        ),
    )
    .put('/api/projects/:id/execute/:functionId/aggregate', jsonBody(aggregateWriteSchema), (c) =>
      c.json(
        store.writeApplicationAggregate(
          c.req.param('id'),
          c.req.param('functionId'),
          c.req.valid('json'),
          c.get('runtimeClient'),
        ),
      ),
    )
    .get(
      '/api/projects/:id/execute/:functionId/picker',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) =>
        c.json(
          store.applicationPicker(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('query'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .get(
      '/api/projects/:id/execute/:functionId/records',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) =>
        c.json(
          store.applicationList(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('query'),
            c.get('runtimeClient'),
          ),
        ),
    )
    .get(
      '/api/projects/:id/execute/:functionId/field-options',
      zValidator('query', z.object({ parameters: z.string().max(20000).optional() })),
      (c) =>
        c.json(
          store.applicationFieldOptions(
            c.req.param('id'),
            c.req.param('functionId'),
            c.get('runtimeClient'),
            c.req.valid('query').parameters,
          ),
        ),
    )
    .post('/api/projects/:id/execute/:functionId/record', jsonBody(recordValuesSchema), (c) =>
      c.json(
        store.applicationRecord(
          c.req.param('id'),
          c.req.param('functionId'),
          c.req.valid('json'),
          c.get('runtimeClient'),
        ),
      ),
    )
    .post(
      '/api/projects/:id/execute/:functionId/details/:detailId',
      jsonBody(detailQuerySchema),
      (c) =>
        c.json(
          store.applicationDetail(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.param('detailId'),
            c.req.valid('json').key,
            c.req.valid('json').query,
            c.get('runtimeClient'),
          ),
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
            c.get('runtimeClient'),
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
          c.get('runtimeClient'),
        ),
      }),
    )
    .delete('/api/projects/:id/execute/:functionId/records', jsonBody(recordWriteSchema), (c) => {
      store.writeApplicationRecord(
        c.req.param('id'),
        c.req.param('functionId'),
        'delete',
        c.req.valid('json'),
        c.get('runtimeClient'),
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
            c.get('runtimeClient'),
          ),
        ),
    )
    .get('/api/projects/:id/legacy-data', (c) => c.json(store.legacyDataSummary(c.req.param('id'))))
    .post('/api/projects/:id/legacy-data', jsonBody(legacyDataInputSchema), (c) => {
      const result = store.importLegacyData(c.req.param('id'), c.req.valid('json'));
      return c.json(result, result.unchanged ? 200 : 201);
    })
    .get('/api/projects/:id/legacy-data/original', (c) => {
      c.header('Content-Disposition', 'attachment; filename="xtea-data.json"');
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
    .all('/api/*', (c) => c.json({ error: 'APIが見つかりません。' }, 404));
}
export type AppType = ReturnType<typeof createApp>;
