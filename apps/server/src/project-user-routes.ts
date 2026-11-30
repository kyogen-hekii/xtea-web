import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  createProjectUserSchema,
  editProjectUserSchema,
  resetProjectUserSchema,
  newProjectPasswordSchema,
} from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers, legacyCharsets } from './project-users';
import type { RuntimeSessions } from './runtime-auth';

const body = <T extends z.ZodType>(schema: T) =>
  zValidator('json', schema, (result, c) => {
    if (!result.success) return c.json({ error: '利用者の入力内容を確認してください。' }, 422);
  });

/** Owner-only provisioning, recovery and project-wide runtime admission control. */
export function projectUserRoutes(
  store: ProjectStore,
  sessions: OwnerSessions,
  runtime: RuntimeSessions,
) {
  const users = new ProjectUsers(store.root);
  let deriving = 0;
  async function derive(password: string) {
    if (deriving >= 2) throw new StorageError('認証情報の処理が混み合っています。', 503);
    deriving++;
    try {
      return await createStrongCredential(password);
    } finally {
      deriving--;
    }
  }
  return new Hono<AuthEnvironment>()
    .get('/api/projects/:id/users/login-policy', (c) => {
      requireCurrentOwner(c, sessions);
      const project = c.req.param('id');
      store.get(project);
      c.header('Cache-Control', 'no-store');
      return c.json(users.loginPolicy(project));
    })
    .put(
      '/api/projects/:id/users/login-policy',
      body(
        z
          .object({
            enabled: z.boolean(),
            revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
          })
          .strict(),
      ),
      (c) => {
        requireCurrentOwner(c, sessions);
        const project = c.req.param('id');
        store.get(project);
        const { enabled, revision } = c.req.valid('json');
        const policy = users.setLoginPolicy(project, enabled, revision);
        if (!policy.enabled) runtime.revokeProjectAccess(project);
        c.header('Cache-Control', 'no-store');
        return c.json(policy);
      },
    )
    .get('/api/projects/:id/users', (c) => {
      requireCurrentOwner(c, sessions);
      store.get(c.req.param('id'));
      const project = c.req.param('id');
      return c.json({
        users: users.list(project).map((user) => {
          const origin = users.authentication(project, user.id)?.legacySource;
          if (!origin) return user;
          const source = store.legacyAccount(project, user.id);
          if (!source || source.source !== origin)
            throw new StorageError('旧利用者の対応を確認してください。', 409);
          return { ...source.profile, enabled: user.enabled, revision: user.revision };
        }),
      });
    })
    .post('/api/projects/:id/users', body(createProjectUserSchema), async (c) => {
      const project = c.req.param('id');
      requireCurrentOwner(c, sessions);
      store.get(project);
      const { password, confirmation, ...profile } = c.req.valid('json');
      if (password !== confirmation) throw new StorageError('パスワードが一致しません。', 422);
      const credential = await derive(password);
      // Body parsing and scrypt yield; a logged-out/recovered owner must not create a user.
      requireCurrentOwner(c, sessions);
      store.get(project);
      return c.json({ user: users.create(project, profile, credential) }, 201);
    })
    .get('/api/projects/:id/users/legacy', (c) => {
      requireCurrentOwner(c, sessions);
      const project = c.req.param('id');
      store.get(project);
      const registered = new Set(users.list(project).map((user) => user.id));
      return c.json({
        charset: users.legacyCharset(project) ?? '',
        accounts:
          store.application(project).activeRevision === null
            ? []
            : store.legacyAccounts(project).filter((user) => !registered.has(user.id)),
      });
    })
    .put(
      '/api/projects/:id/users/legacy',
      body(z.object({ charset: z.enum(legacyCharsets) }).strict()),
      (c) => {
        requireCurrentOwner(c, sessions);
        const project = c.req.param('id');
        store.get(project);
        users.setLegacyCharset(project, c.req.valid('json').charset);
        return c.json({ saved: true });
      },
    )
    .post(
      '/api/projects/:id/users/legacy/reset',
      body(
        z
          .object({
            id: z.string().min(1).max(256),
            password: newProjectPasswordSchema,
            confirmation: newProjectPasswordSchema,
          })
          .strict(),
      ),
      async (c) => {
        requireCurrentOwner(c, sessions);
        const project = c.req.param('id');
        store.get(project);
        const { id, password, confirmation } = c.req.valid('json');
        if (password !== confirmation) throw new StorageError('パスワードが一致しません。', 422);
        if (users.authentication(project, id))
          throw new StorageError('移行済みの利用者は通常の再設定を使ってください。', 409);
        const source = store.legacyAccount(project, id);
        if (!source) throw new StorageError('旧利用者が見つかりません。', 404);
        const credential = await derive(password);
        requireCurrentOwner(c, sessions);
        const user = store.upgradeLegacyAccount(project, id, source.tag, (current) => {
          requireCurrentOwner(c, sessions);
          return users.create(project, current.profile, credential, current.source);
        });
        return c.json({ user });
      },
    )
    .put('/api/projects/:id/users', body(editProjectUserSchema), (c) => {
      const project = c.req.param('id');
      requireCurrentOwner(c, sessions);
      store.get(project);
      const { revision, ...profile } = c.req.valid('json');
      if (users.authentication(project, profile.id)?.legacySource) {
        const source = store.legacyAccount(project, profile.id);
        if (
          !source ||
          Object.entries(source.profile).some(
            ([key, value]) => key !== 'enabled' && profile[key as keyof typeof profile] !== value,
          )
        )
          throw new StorageError(
            '旧利用者の属性とメニューは適用済み利用者テーブルで編集してください。有効・無効とパスワードはここで変更できます。',
            409,
          );
      }
      const user = users.edit(project, profile, revision);
      runtime.revokeProjectAccess(project, user.id);
      return c.json({ user });
    })
    .post('/api/projects/:id/users/reset', body(resetProjectUserSchema), async (c) => {
      const project = c.req.param('id');
      requireCurrentOwner(c, sessions);
      store.get(project);
      const { id, revision, password, confirmation } = c.req.valid('json');
      if (password !== confirmation) throw new StorageError('パスワードが一致しません。', 422);
      const credential = await derive(password);
      requireCurrentOwner(c, sessions);
      store.get(project);
      const user = users.reset(project, id, revision, credential);
      runtime.revokeProjectAccess(project, user.id);
      return c.json({ user });
    });
}
