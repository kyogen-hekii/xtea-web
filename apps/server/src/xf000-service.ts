import { Hono } from 'hono';
import { zValidator } from '@hono/zod-validator';
import { z } from 'zod';
import { StorageError, serviceFunction, type ProjectStore } from '@xtea/storage';
import { requireCurrentOwner, type AuthEnvironment, type OwnerSessions } from './auth';

const functionId = z.string().min(1).max(128);
const target = '/api/projects/:id/xf000-service' as const;
const policyInput = z
  .object({
    revision: z.number().int().nonnegative(),
    appliedRevision: z.number().int().positive(),
    functions: z.array(functionId).max(100),
  })
  .strict();
const request = z
  .object({
    FUNCTION: functionId,
    arguments: z.record(z.string().min(1).max(128), z.string().max(16000)).default({}),
  })
  .strict()
  .refine(({ arguments: values }) => {
    const keys = Object.keys(values);
    return (
      keys.length <= 100 &&
      !keys.some((key) => ['RESULT', 'RETURN_CODE', 'RETURN_TO', 'RETURN_MESSAGE'].includes(key))
    );
  });

type Policy = {
  revision: number;
  appliedRevision: number;
  documentId: string;
  functions: ReadonlySet<string>;
};

/** Host-local policy, not installed by definitions, restored backups or the guest. */
export function xf000ServiceRoutes(store: ProjectStore, owners: OwnerSessions) {
  const policies = new Map<string, Policy>();
  function read(id: string) {
    const applied = store.authorizationDefinition(id);
    const policy = policies.get(id);
    const available = applied.document.functions
      .filter(serviceFunction)
      .map(({ id, name }) => ({ id, name }));
    const active =
      policy?.appliedRevision === applied.revision && policy.documentId === applied.document.id;
    return {
      revision: policy?.revision ?? 0,
      appliedRevision: applied.revision,
      documentId: applied.document.id,
      available,
      functions: active ? [...policy.functions] : [],
    };
  }
  const routes = new Hono<AuthEnvironment>();
  routes.use(target, async (c, next) => {
    if (owners.devSkipLogin)
      return c.json({ error: '認証が無効なホストではWebサービスを公開できません。' }, 403);
    requireCurrentOwner(c, owners);
    if (
      c.req.method !== 'GET' &&
      c.req.header('content-type')?.split(';')[0]?.trim() !== 'application/json'
    )
      return c.json({ error: 'JSON形式で送信してください。' }, 415);
    return next();
  });
  return routes
    .get(target, (c) => c.json(read(c.req.param('id'))))
    .put(
      target,
      zValidator('json', policyInput, (result, c) => {
        if (!result.success)
          return c.json({ error: 'Webサービス公開設定を確認してください。' }, 400);
      }),
      (c) => {
        requireCurrentOwner(c, owners);
        const id = c.req.param('id');
        const input = c.req.valid('json');
        const state = read(id);
        if (state.revision !== input.revision || state.appliedRevision !== input.appliedRevision)
          throw new StorageError(
            '実行定義または公開設定が変更されました。再読込してください。',
            409,
          );
        const functions = new Set(input.functions);
        if (
          functions.size !== input.functions.length ||
          input.functions.some((id) => !state.available.some((fn) => fn.id === id))
        )
          throw new StorageError('非対話XF000を選んでください。', 422);
        policies.set(id, {
          revision: state.revision + 1,
          appliedRevision: state.appliedRevision,
          documentId: state.documentId,
          functions,
        });
        return c.json({ ...state, revision: state.revision + 1, functions: [...functions] });
      },
    )
    .post(
      target,
      zValidator('json', request, (result, c) => {
        if (!result.success) return c.json({ error: 'FUNCTIONと引数を確認してください。' }, 400);
      }),
      async (c) => {
        const principal = c.get('principal');
        requireCurrentOwner(c, owners);
        const id = c.req.param('id');
        const input = c.req.valid('json');
        const policy = policies.get(id);
        if (!policy?.functions.has(input.FUNCTION))
          throw new StorageError('公開された機能が見つかりません。', 404);
        return c.json(
          await store.invokeXf000Service(
            id,
            {
              revision: policy.appliedRevision,
              documentId: policy.documentId,
              functions: policy.functions,
            },
            input.FUNCTION,
            input.arguments,
            principal.id,
            () => {
              requireCurrentOwner(c, owners);
              if (policy !== policies.get(id))
                throw new StorageError('公開設定が変更されたため呼び出しを取り消しました。', 409);
            },
          ),
        );
      },
    );
}
