import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { designOutputLabels, modelDocumentSchema } from '@xtea/model';
import { modelerDesignOutput, modelerIOImage, type ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

const outputSchema = z
  .object({
    document: modelDocumentSchema,
    kind: z.enum(
      Object.keys(designOutputLabels) as [
        keyof typeof designOutputLabels,
        ...(keyof typeof designOutputLabels)[],
      ],
    ),
    format: z.enum(['csv', 'xlsx']),
    encoding: z.enum(['utf8', 'cp932']).optional(),
    listLayout: z.enum(['extended', 'native']).optional(),
    folder: z.string().max(1024),
    group: z.string().max(128).optional(),
    roleId: z.string().min(1).max(128).optional(),
    index: z.number().int().min(0).max(4999).optional(),
  })
  .strict()
  .refine((input) => input.format === 'csv' || input.encoding === undefined)
  .refine(
    ({ group, kind }) =>
      group === undefined ||
      !['domains', 'departments', 'task-types', 'table-types', 'function-types'].includes(kind),
  )
  .refine(
    ({ roleId, kind, listLayout }) =>
      roleId === undefined || (kind === 'tasks' && listLayout === 'native'),
  )
  .refine(
    ({ index, kind, listLayout }) =>
      index === undefined ||
      kind === 'table-design' ||
      kind === 'function-design' ||
      kind === 'keys' ||
      kind === 'table-uses' ||
      kind === 'function-io' ||
      (kind === 'fields' && listLayout === 'native'),
  );
const imageSchema = z
  .object({
    functionSortKey: z.string().max(1024),
    ioSortKey: z.string().max(1024),
    formId: z.string().max(1024),
    folder: z.string().max(1024),
  })
  .strict();
function body<T extends z.ZodType>(schema: T) {
  return zValidator('json', schema, (result, c) => {
    if (!result.success) return c.json({ error: '設計出力の入力が不正です。' }, 422);
  });
}

export function modelerOutputRoutes(store: ProjectStore, sessions: OwnerSessions) {
  return new Hono<AuthEnvironment>()
    .post('/api/projects/:id/modeler/design-output', body(outputSchema), async (c) => {
      requireCurrentOwner(c, sessions);
      const id = c.req.param('id');
      store.get(id);
      const { document, ...options } = c.req.valid('json');
      const output = await modelerDesignOutput(document, options, () =>
        store.modelerOutputAssets(id),
      );
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      c.header('Content-Type', output.mime);
      c.header('X-Content-Type-Options', 'nosniff');
      c.header(
        'Content-Disposition',
        `attachment; filename="design.${options.format}"; filename*=UTF-8''${encodeURIComponent(output.name)}`,
      );
      return c.body(new Uint8Array(output.bytes));
    })
    .post('/api/projects/:id/modeler/io-image', body(imageSchema), (c) => {
      requireCurrentOwner(c, sessions);
      const { folder, ...keys } = c.req.valid('json');
      const result = modelerIOImage(keys, folder, store.modelerOutputAssets(c.req.param('id')));
      c.header('Cache-Control', 'no-store');
      return c.json(
        result
          ? { path: result.asset.path, mime: result.asset.mime, base64: result.asset.base64 }
          : null,
      );
    });
}
