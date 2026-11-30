import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { assetWriteSchema, portableAssetsSchema } from '@xtea/model';
import { type ProjectStore } from '@xtea/storage';
import { PortableAssetTransfers } from './portable-asset-transfers';
import { readProjectResource } from './project-resource';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

function body<T extends z.ZodType>(schema: T) {
  return zValidator('json', schema, (result, c) => {
    if (!result.success) return c.json({ error: 'ファイル入力の形式を確認してください。' }, 422);
  });
}
export function projectAssetRoutes(
  store: ProjectStore,
  sessions: OwnerSessions,
  registerRevoke?: (callback: (owner: string) => void) => void,
) {
  const transfers = new PortableAssetTransfers(store);
  registerRevoke?.((owner) => transfers.revokeOwner(owner));
  return new Hono<AuthEnvironment>()
    .post(
      '/api/projects/:id/assets/portable/transfers',
      body(
        z
          .object({
            size: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
            revision: z.number().int().nonnegative(),
            definitionRevision: z.number().int().nonnegative(),
          })
          .strict(),
      ),
      (c) =>
        c.json(
          transfers.start(c.req.param('id'), c.req.valid('json'), requireCurrentOwner(c, sessions)),
          201,
        ),
    )
    .put(
      '/api/projects/:id/assets/portable/transfers/:transfer',
      body(
        z
          .object({ offset: z.number().int().nonnegative(), base64: z.string().max(1400000) })
          .strict(),
      ),
      (c) =>
        c.json(
          transfers.append(
            c.req.param('id'),
            c.req.param('transfer'),
            c.req.valid('json'),
            requireCurrentOwner(c, sessions),
          ),
        ),
    )
    .post(
      '/api/projects/:id/assets/portable/transfers/:transfer/finish',
      body(z.object({}).strict()),
      (c) =>
        c.json(
          transfers.finish(
            c.req.param('id'),
            c.req.param('transfer'),
            requireCurrentOwner(c, sessions),
          ),
        ),
    )
    .delete(
      '/api/projects/:id/assets/portable/transfers/:transfer',
      body(z.object({}).strict()),
      (c) =>
        c.json(
          transfers.cancel(
            c.req.param('id'),
            c.req.param('transfer'),
            requireCurrentOwner(c, sessions),
          ),
        ),
    )
    .get('/api/projects/:id/workspace', (c) => c.json(store.workspaceFiles(c.req.param('id'))))
    .put(
      '/api/projects/:id/workspace',
      body(
        z
          .object({
            revision: z.number().int().nonnegative(),
            path: z.string().max(1024),
            base64: z.string().max(11184812),
          })
          .strict(),
      ),
      (c) => {
        const input = c.req.valid('json');
        return c.json(
          store.putWorkspaceFile(c.req.param('id'), input.revision, input.path, input.base64),
        );
      },
    )
    .delete(
      '/api/projects/:id/workspace',
      body(
        z.object({ revision: z.number().int().nonnegative(), path: z.string().max(1024) }).strict(),
      ),
      (c) =>
        c.json({
          deleted: store.deleteWorkspaceFile(
            c.req.param('id'),
            c.req.valid('json').revision,
            c.req.valid('json').path,
          ),
        }),
    )
    .get('/api/projects/:id/workspace/download', (c) => {
      const file = store.readWorkspaceFile(c.req.param('id'), c.req.query('path') ?? '');
      c.header('Content-Type', 'application/octet-stream');
      c.header('Content-Disposition', 'attachment; filename="workspace-file"');
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(file.bytes);
    })
    .get('/api/projects/:id/assets', (c) => c.json(store.assets(c.req.param('id'))))
    .put('/api/projects/:id/assets', body(assetWriteSchema), (c) => {
      const input = c.req.valid('json');
      return c.json(store.putAsset(c.req.param('id'), input.revision, input.asset));
    })
    .patch(
      '/api/projects/:id/assets',
      body(
        z
          .object({
            revision: z.number().int().nonnegative(),
            path: z.string().max(1024),
            metadata: z.record(z.string(), z.unknown()),
          })
          .strict(),
      ),
      (c) => {
        const input = c.req.valid('json');
        const asset = store.projectAsset(c.req.param('id'), input.path);
        return c.json(
          store.putAsset(c.req.param('id'), input.revision, { ...asset, metadata: input.metadata }),
        );
      },
    )
    .delete(
      '/api/projects/:id/assets',
      body(
        z.object({ revision: z.number().int().nonnegative(), path: z.string().max(1024) }).strict(),
      ),
      (c) => {
        const input = c.req.valid('json');
        return c.json(store.removeAsset(c.req.param('id'), input.revision, input.path));
      },
    )
    .get(
      '/api/projects/:id/assets/resolve',
      zValidator('query', z.object({ reference: z.string(), folder: z.string().optional() })),
      (c) =>
        c.json(
          store.resolveProjectAsset(
            c.req.param('id'),
            c.req.valid('query').reference,
            c.req.valid('query').folder ?? '',
          ),
        ),
    )
    .get('/api/projects/:id/assets/download', (c) => {
      const asset = readProjectResource(store, c.req.param('id'), c.req.query('path') ?? '');
      // Never render uploaded HTML/SVG/PDF/fonts in the application origin. All types
      // are inert downloads; preview consumers must opt in with their own sandbox.
      c.header('Content-Type', 'application/octet-stream');
      c.header(
        'Content-Disposition',
        `attachment; filename="asset"; filename*=UTF-8''${encodeURIComponent(asset.name).replaceAll("'", '%27')}`,
      );
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(Buffer.from(asset.base64, 'base64')));
    })
    .get('/api/projects/:id/assets/portable', (c) => c.json(store.exportAssets(c.req.param('id'))))
    .put(
      '/api/projects/:id/assets/portable',
      body(
        z
          .object({
            revision: z.number().int().nonnegative(),
            definitionRevision: z.number().int().nonnegative(),
            bundle: portableAssetsSchema,
          })
          .strict(),
      ),
      (c) => {
        const input = c.req.valid('json');
        return c.json(
          store.importAssets(
            c.req.param('id'),
            input.revision,
            input.definitionRevision,
            input.bundle,
          ),
        );
      },
    );
}
