import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { hostPolicySchema, StorageError, type ProjectStore } from '@xtea/storage';
import { definitionSecrets, runtimeDisplayText, unsafeHelpUrl } from './runtime-presentation';
import { containsSecret } from './runtime-presentation-service';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

type FeedbackEnvironment = { Variables: AuthEnvironment['Variables'] & { runtimeClient: string } };
/** The cookie/tab namespace is populated by the existing execution middleware;
 * these endpoints never initialize a runtime session or evaluate a definition. */
export function hostFeedbackRoutes(store: ProjectStore) {
  const token = zValidator('param', z.object({ id: z.uuid(), token: z.uuid() }));
  const secrets = (project: string, runtime: boolean) =>
    runtime ? definitionSecrets(store.authorizationDefinition(project).document) : [];
  return new Hono<FeedbackEnvironment>()
    .get('/api/projects/:id/execute/host-feedback', (c) => {
      const project = c.req.param('id'),
        client = c.get('runtimeClient');
      const entries = store.hostFeedback(project, client);
      const hidden = entries.length ? secrets(project, c.get('principal').role === 'runtime') : [];
      return c.json({
        entries: entries.map((item) =>
          item.kind === 'message'
            ? { ...item, message: runtimeDisplayText(item.message, hidden) }
            : item.kind === 'file'
              ? { ...item, name: runtimeDisplayText(item.name, hidden) }
              : unsafeHelpUrl(item.url, hidden)
                ? {
                    id: item.id,
                    expires: item.expires,
                    kind: 'message' as const,
                    message: '外部URLは資格情報を含むため表示できません。',
                  }
                : item,
        ),
      });
    })
    .get('/api/projects/:id/execute/host-feedback/:token/download', token, (c) => {
      const { id, token } = c.req.valid('param');
      const output = store.hostFeedbackFile(id, c.get('runtimeClient'), token);
      const hidden = secrets(id, c.get('principal').role === 'runtime');
      if (containsSecret(Buffer.from(output.bytes), hidden))
        throw new StorageError('出力ファイルを安全に配信できません。', 404);
      c.header('Content-Type', 'application/octet-stream');
      c.header(
        'Content-Disposition',
        'attachment; filename="download.bin"; filename*=UTF-8\'\'' +
          encodeURIComponent(runtimeDisplayText(output.name, hidden)).replace(
            /['()*]/g,
            (char) => '%' + char.charCodeAt(0).toString(16),
          ),
      );
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Security-Policy', 'sandbox');
      return c.body(new Uint8Array(output.bytes).buffer);
    })
    .post(
      '/api/projects/:id/execute/host-feedback/:token/ack',
      token,
      zValidator('json', z.object({}).strict()),
      (c) => {
        const { id, token } = c.req.valid('param');
        store.acknowledgeHostFeedback(id, c.get('runtimeClient'), token);
        return c.json({ acknowledged: true as const });
      },
    );
}

export function hostAccessRoutes(store: ProjectStore, sessions: OwnerSessions) {
  return new Hono<AuthEnvironment>()
    .get('/api/projects/:id/host-access', (c) => {
      requireCurrentOwner(c, sessions);
      const project = c.req.param('id');
      store.get(project);
      return c.json({
        ...store.hostAccess.read(project),
        audit: store.hostAccess.history(project),
      });
    })
    .put(
      '/api/projects/:id/host-access',
      zValidator(
        'json',
        z.object({ revision: z.number().int().nonnegative(), policy: hostPolicySchema }).strict(),
        (result, c) => {
          if (!result.success)
            return c.json({ error: '外部アクセス許可の入力内容を確認してください。' }, 422);
        },
      ),
      (c) => {
        requireCurrentOwner(c, sessions);
        const project = c.req.param('id');
        store.get(project);
        const { revision, policy } = c.req.valid('json');
        const principal = c.get('principal');
        // This sub-app is mounted behind default-deny admission and retains its own
        // current-owner check after body parsing. Imports/restores have no route here.
        const result = store.hostAccess.write(
          project,
          revision,
          policy,
          principal.role === 'owner' ? principal.id : 'invalid',
        );
        return c.json({ ...result, audit: store.hostAccess.history(project) });
      },
    );
}
