import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';
import { externalModel, externalTableUsage } from './modeler-external-model';
import {
  manualCatalog,
  publishManual,
  readManual,
  rebuildHistoricalManual,
  revokeManual,
} from './modeler-manual';

const manualDigest = z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) });

export function modelerProjectRoutes(store: ProjectStore, sessions: OwnerSessions) {
  return new Hono<AuthEnvironment>()
    .get(
      '/api/projects/:id/modeler/external',
      zValidator(
        'query',
        z.object({
          reference: z.string().min(1).max(1024),
          table: z.string().min(1).max(128).optional(),
        }),
      ),
      (c) => {
        requireCurrentOwner(c, sessions);
        const { reference, table } = c.req.valid('query');
        return c.json(externalModel(store, c.req.param('id'), reference, table));
      },
    )
    .get(
      '/api/projects/:id/modeler/external-uses',
      zValidator(
        'query',
        z.object({ document: z.string().min(1).max(128), table: z.string().min(1).max(128) }),
      ),
      (c) => {
        requireCurrentOwner(c, sessions);
        const { document, table } = c.req.valid('query');
        return c.json(externalTableUsage(store, c.req.param('id'), document, table));
      },
    )
    .get('/api/projects/:id/modeler/manual', (c) => {
      requireCurrentOwner(c, sessions);
      c.header('Cache-Control', 'no-store');
      return c.json(manualCatalog(store, c.req.param('id')));
    })
    .delete(
      '/api/projects/:id/modeler/manual/:digest',
      zValidator('param', manualDigest),
      zValidator('json', z.object({ revision: z.number().int().nonnegative() }).strict()),
      (c) => {
        requireCurrentOwner(c, sessions);
        revokeManual(
          store,
          c.req.param('id'),
          c.req.valid('json').revision,
          c.req.valid('param').digest,
        );
        return c.json(manualCatalog(store, c.req.param('id')));
      },
    )
    .post(
      '/api/projects/:id/modeler/manual',
      zValidator(
        'json',
        z
          .object({ documentId: z.string().min(1).max(128), revision: z.number().int().positive() })
          .strict(),
      ),
      (c) => {
        requireCurrentOwner(c, sessions);
        const { documentId, revision } = c.req.valid('json');
        const result = publishManual(store, c.req.param('id'), documentId, revision);
        return c.json({
          path: result.path,
          revision: result.revision,
          digest: result.digest,
          href: `/api/projects/${encodeURIComponent(c.req.param('id'))}/modeler/manual/${result.digest}`,
        });
      },
    )
    .post(
      '/api/projects/:id/modeler/manual/rebuild',
      zValidator(
        'json',
        z
          .object({
            documentId: z.string().min(1).max(128),
            revision: z.number().int().positive(),
            expected: z.number().int().positive(),
          })
          .strict(),
      ),
      (c) => {
        requireCurrentOwner(c, sessions);
        const project = c.req.param('id');
        const { documentId, revision, expected } = c.req.valid('json');
        const result = rebuildHistoricalManual(store, project, documentId, revision, expected);
        return c.json({
          ...result,
          href: `/api/projects/${encodeURIComponent(project)}/modeler/manual/${result.digest}`,
        });
      },
    )
    .get('/api/projects/:id/modeler/manual/:digest', zValidator('param', manualDigest), (c) => {
      requireCurrentOwner(c, sessions);
      const html = readManual(store, c.req.param('id'), c.req.valid('param').digest);
      // Workspace bytes remain user-controlled. Never run scripts or share the app's origin.
      c.header(
        'Content-Security-Policy',
        "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-src 'self' about:; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
      );
      c.header('Cache-Control', 'no-store');
      c.header('Referrer-Policy', 'no-referrer');
      c.header('X-Content-Type-Options', 'nosniff');
      if (c.req.query('download') === '1')
        c.header('Content-Disposition', 'attachment; filename="index.html"');
      return c.html(html);
    });
}
