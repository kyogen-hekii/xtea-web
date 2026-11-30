import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import type { ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';
import { externalModel, externalTableUsage } from './modeler-external-model';
import { publishManual, readManual } from './modeler-manual';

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
          href: `/api/projects/${encodeURIComponent(c.req.param('id'))}/modeler/manual/${result.digest}`,
        });
      },
    )
    .get(
      '/api/projects/:id/modeler/manual/:digest',
      zValidator('param', z.object({ digest: z.string().regex(/^[0-9a-f]{64}$/) })),
      (c) => {
        requireCurrentOwner(c, sessions);
        const html = readManual(store, c.req.param('id'), c.req.valid('param').digest);
        // Workspace bytes remain user-controlled. Never run scripts or share the app's origin.
        c.header(
          'Content-Security-Policy',
          "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        );
        c.header('Referrer-Policy', 'no-referrer');
        c.header('X-Content-Type-Options', 'nosniff');
        if (c.req.query('download') === '1')
          c.header('Content-Disposition', 'attachment; filename="index.html"');
        return c.html(html);
      },
    );
}
