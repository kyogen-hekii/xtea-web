import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import {
  createProjectUserSchema,
  editProjectUserSchema,
  resetProjectUserSchema,
} from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';
import { createStrongCredential } from './owner-credentials';
import { ProjectUsers } from './project-users';

const body = <T extends z.ZodType>(schema: T) =>
  zValidator('json', schema, (result, c) => {
    if (!result.success) return c.json({ error: '利用者の入力内容を確認してください。' }, 422);
  });

/** Owner-only provisioning; runtime-user login remains disabled until its admission boundary exists. */
export function projectUserRoutes(store: ProjectStore, sessions: OwnerSessions) {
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
    .get('/api/projects/:id/users', (c) => {
      requireCurrentOwner(c, sessions);
      store.get(c.req.param('id'));
      return c.json({ users: users.list(c.req.param('id')) });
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
    .put('/api/projects/:id/users', body(editProjectUserSchema), (c) => {
      const project = c.req.param('id');
      requireCurrentOwner(c, sessions);
      store.get(project);
      const { revision, ...profile } = c.req.valid('json');
      return c.json({ user: users.edit(project, profile, revision) });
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
      return c.json({ user: users.reset(project, id, revision, credential) });
    });
}
