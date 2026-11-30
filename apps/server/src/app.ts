import { Hono, type Context, type ErrorHandler, type MiddlewareHandler } from 'hono';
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
  legacyFileSchema,
  LEGACY_BODY_LIMIT,
  legacyDataInputSchema,
  LEGACY_DATA_BODY_LIMIT,
  saveApplicationSchema,
  modelDocumentSchema,
  modelerDdlSettingsSchema,
  modelerMatrixKinds,
  applyApplicationSchema,
  executeQuerySchema,
  recordValuesSchema,
  recordWriteSchema,
  detailQuerySchema,
  aggregateWriteSchema,
  ownedAggregateApprovalReplySchema,
  primaryKey,
  type AggregateWrite,
  type RecordWrite,
  type ModelDocument,
  type ModelFunction,
  aggregateAdditionSchema,
  startExecutionSchema,
  externalScriptRequestSchema,
  executionQuerySchema,
  excelOutputSchema,
  executionReplySchema,
  retainedAggregateRemovalReplySchema,
  retainedAggregateRemovalRequestSchema,
  retainedAggregateCheckRequestSchema,
  maintenanceBrowseSchema,
  maintenanceCommandSchema,
  maintenancePlanSchema,
  maintenanceSelectionSchema,
} from '@xtea/model';
import {
  LegacyImportError,
  exportLegacyDocument,
  importLegacyFiles,
  applicationFromLegacy,
} from '@xtea/legacy-import';
import { projectAssetRoutes } from './project-assets';
import { modelerProjectRoutes } from './modeler-project';
import { modelerImport, modelerImportSchema } from './modeler-import';
import { modelerOutputRoutes } from './modeler-output-routes';
import { xf000ServiceRoutes } from './xf000-service';
import { projectBackupRoutes } from './project-backup';
import { projectOperationRoutes } from './project-operations';
import { projectUserRoutes } from './project-user-routes';
import { hostAccessRoutes, hostFeedbackRoutes } from './host-access';
import { sqlCompatibilityContextRoutes } from './sql-compatibility-context';
import {
  RuntimeRecoveryStorageError,
  RuntimeSessions,
  type DetachedRecoveryIntent,
} from './runtime-auth';
import { FunctionAuthority } from './function-authorization';
import {
  classifyRuntimeProjectRoute,
  isRuntimeDirectRoute,
  runtimeProjectAllowlist,
} from './runtime-route-policy';
import { definitionSecrets, runtimeDisplayText } from './runtime-presentation';
import {
  ownedAggregateWritePresentation,
  runtimeAggregatePresentation,
} from './runtime-execution-presentation';
import {
  ownedListBypassPresentation,
  RuntimePresentationService,
  RuntimeStartNotDispatched,
  runtimePresentationRoutes,
} from './runtime-presentation-service';
import {
  admission,
  OwnerSessions,
  ownerAuthRoutes,
  unauthenticatedStatus,
  currentPrincipalAfterBody,
  type AuthEnvironment,
} from './auth';
import {
  ProjectStore,
  applyModelerSqlitePreview,
  previewModelerSqlite,
  exportModelerMatrix,
  StorageError,
  SqliteResourceRefusal,
  checkScriptSyntax,
  SCRIPT_SYNTAX_MAX_TEXT,
  SCRIPT_SYNTAX_BODY_LIMIT,
  type SyncAggregateOutcome,
} from '@xtea/storage';

const modelerSqlitePreviewSchema = z
  .object({
    document: modelDocumentSchema,
    settings: modelerDdlSettingsSchema,
    selected: z.array(z.number().int().min(0)).max(2000),
  })
  .strict();

function jsonBody<T extends z.ZodType>(schema: T) {
  return zValidator('json', schema, (result, c) => {
    const admitted = c as unknown as Context<ApplicationEnvironment>;
    if (admitted.get('logoutBlocked')?.() && !admitted.get('logoutCancel'))
      return c.json({ error: 'ログアウトのため実行を停止しました。' }, 409);
    admitted.get('checkSessionEnd')?.();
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

/** A retained validator must not consume a direct function's differently shaped
 * body when Hono matches both paths. The direct route still validates its own
 * body, and the paired retained handler also falls through for that same path. */
function retainedJsonBody<T extends z.ZodType>(
  schema: T,
  directAlias?: (method: string, path: string) => boolean,
) {
  const validator = jsonBody(schema);
  const middleware: typeof validator = (c, next) => {
    // This validator runs only after admission populates the principal;
    // zValidator's generic environment does not carry application variables.
    const principal = (c as unknown as Context<ApplicationEnvironment>).get('principal');
    return isRuntimeDirectRoute(principal, c.req.method, c.req.url) ||
      directAlias?.(c.req.method, c.req.path)
      ? next()
      : validator(c, next);
  };
  return middleware;
}

/** Pre-cookie ownership guard for an authenticated runtime principal. */
export function runtimeRetainedGuard(
  service: RuntimePresentationService,
  privateRecordPatch = false,
  privateCheckpointRetry = false,
): MiddlewareHandler<AuthEnvironment> {
  return async (c, next) => {
    const principal = c.get('principal');
    if (
      principal.role === 'runtime' &&
      !isRuntimeDirectRoute(
        principal,
        c.req.method,
        c.req.url,
        privateRecordPatch,
        privateCheckpointRetry,
      )
    ) {
      const cookie = getCookie(c, 'xtea-runtime');
      const tab = c.req.header('X-Xtea-Tab');
      if (
        !cookie ||
        !z.uuid().safeParse(cookie).success ||
        (tab !== undefined && !z.uuid().safeParse(tab).success)
      )
        return c.json({ error: '実行中の処理が見つかりません。' }, 404);
      const client =
        `xtea-auth:${principal.sessionKey}:` + (tab ? `xtea-tab:${tab}:${cookie}` : cookie);
      service.requireRetained(
        principal,
        c.req.param('id') ?? '',
        client,
        c.req.param('executionId') ?? '',
      );
    }
    return next();
  };
}

/** A stale shell may survive a different tab changing the shared auth cookie.
 * Compare a non-credential lifetime label only after authenticating the cookie;
 * the label can never create a principal, a grant or a retained run. */
export function runtimeLifetimeGuard(runtime: RuntimeSessions): MiddlewareHandler<AuthEnvironment> {
  return async (c, next) => {
    const principal = c.get('principal');
    const supplied = c.req.header('x-xtea-runtime-lifetime');
    if (
      supplied === undefined &&
      (principal?.role !== 'runtime' || !c.req.path.startsWith('/api/projects/'))
    )
      return next();
    if (principal?.role === 'runtime') {
      const lifetime = runtime.sessionLifetime(principal);
      if (lifetime && supplied === lifetime) return next();
    }
    // A stale runtime shell can also carry its old label after another tab has
    // replaced the shared cookie with an owner cookie. Never dispatch that
    // request as the owner; only ordinary, unlabelled owner traffic may pass.
    return c.json(
      { error: '認証セッションが変更されました。再ログインしてください。' },
      unauthenticatedStatus(c.req.path),
    );
  };
}

/** A principal may be revoked while an awaited handler or projection is in
 * flight. Replace its entire response before delivery; auth endpoints need to
 * report their own successful logout/password change instead. */
export function runtimeResponseGuard(
  sessions: OwnerSessions,
  runtime: RuntimeSessions,
): MiddlewareHandler<AuthEnvironment> {
  return async (c, next) => {
    await next();
    const principal = c.get('principal');
    if (!principal || principal.role !== 'runtime' || c.req.path.startsWith('/api/auth/')) return;
    const replace = (status: number, error: string) => {
      // Hono's response setter merges old headers, so clear them before replacing
      // the response. Never retain a pre-revocation cookie or output metadata.
      // eslint-disable-next-line unicorn/no-useless-spread -- deletion needs a stable snapshot.
      for (const name of [...c.res.headers.keys()]) c.res.headers.delete(name);
      c.res = new Response(JSON.stringify({ error }), {
        status,
        headers: { 'Content-Type': 'application/json; charset=UTF-8', 'Cache-Control': 'no-store' },
      });
    };
    try {
      if (!(await currentPrincipalAfterBody(sessions, runtime, principal)))
        replace(unauthenticatedStatus(c.req.path), '認証が必要です。');
    } catch {
      replace(503, '認証セッションを終了できません。');
    }
  };
}

type ApplicationEnvironment = {
  Variables: AuthEnvironment['Variables'] & {
    runtimeClient: string;
    logoutBlocked?: () => boolean;
    logoutCancel?: string;
    checkSessionEnd?: () => void;
  };
};

/** Owner errors preserve existing detail. A runtime diagnostic is display text,
 * not an opportunity to reveal applied credentials or arbitrary exception logs. */
export function runtimeErrorHandler(
  authority: FunctionAuthority,
): ErrorHandler<ApplicationEnvironment> {
  return (error, c) => {
    // Only the host-owned SQLite refusal type gets a public diagnostic. Use
    // the same scope proof and redaction as other actionable storage errors.
    if (error instanceof SqliteResourceRefusal) error = new StorageError(error.message, 422);
    const principal = c.get('principal');
    if (principal?.role === 'runtime') {
      if (error instanceof HTTPException)
        return c.json({ error: 'リクエストの形式を確認してください。' }, error.status);
      if (error instanceof RuntimeRecoveryStorageError)
        return c.json({ error: error.message }, 503);
      if (error instanceof StorageError) {
        try {
          const scope = authority.presentationScope(
            principal,
            c.req.param('id') ?? '',
            c.get('runtimeClient') ?? '',
          );
          if (scope) {
            const message = runtimeDisplayText(error.message, definitionSecrets(scope.document));
            return c.json(
              { error: message, fields: error.field ? { [error.field]: message } : {} },
              error.status,
            );
          }
        } catch {
          // An unprovable scope cannot return a partially redacted diagnostic.
        }
        return c.json({ error: '実行を完了できません。', fields: {} }, error.status);
      }
      // Never log the exception message: it can contain rule values or secrets.
      console.error('Runtime operation failed.');
      return c.json({ error: '実行を完了できません。' }, 500);
    }
    if (error instanceof LegacyImportError) return c.json({ error: error.message }, 422);
    if (error instanceof HTTPException)
      return c.json({ error: 'リクエストの形式を確認してください。' }, error.status);
    if (error instanceof StorageError)
      return c.json(
        { error: error.message, fields: error.field ? { [error.field]: error.message } : {} },
        error.status,
      );
    console.error(error);
    return c.json(
      { error: '保存データを読み書きできませんでした。サーバーのログを確認してください。' },
      500,
    );
  };
}

type SyncAggregateRegistration = Extract<
  ReturnType<ProjectStore['openApplicationAggregateOnOwner']>,
  { kind: 'read' }
>['value'];
type AppOptions = {
  devSkipLogin?: boolean;
  runtimeSessions?: RuntimeSessions;
  /** Trusted resolver for an exact owner tab/function/search. No shipped registration. */
  directListBypass?: (
    project: string,
    client: string,
    functionId: string,
    searchId: string,
  ) => ReturnType<ProjectStore['openApplicationListBypassOnOwner']> | undefined;
  /** Host injection only. No shipped resolver or client header grants an owner. */
  directRecord?: (
    project: string,
    client: string,
    functionId: string,
    authorize: () => void,
  ) => ReturnType<ProjectStore['openApplicationRecordOnOwner']> | undefined;
  /** Private host registration keyed by exact project, authenticated client (including tab),
   * and function. No shipped server installs a resolver. */
  directAggregate?: (
    project: string,
    client: string,
    functionId: string,
  ) =>
    | {
        owner: SyncAggregateRegistration;
        document: ModelDocument;
        fn: ModelFunction;
      }
    | undefined;
};

/** The public graph is selected before any route or runtime Session exists. */
export function createApp(store: ProjectStore, allowedOrigins: string[], options: AppOptions = {}) {
  if (!store.sessionWorkspaceRootsEnabled) store.enableSessionWorkspaceRoots();
  return buildApp(store, allowedOrigins, options);
}

/** Explicit legacy control for adapter/compatibility tests; never called by startup. */
export function createLegacyTestApp(
  store: ProjectStore,
  allowedOrigins: string[],
  options: AppOptions = {},
) {
  if (store.sessionWorkspaceRootsEnabled) throw new Error('Expected an unswitched fixture host.');
  return buildApp(store, allowedOrigins, options);
}

function buildApp(store: ProjectStore, allowedOrigins: string[], options: AppOptions) {
  store.bindRuntimeHost();
  const app = new Hono<ApplicationEnvironment>();
  const revokers: ((owner: string) => void)[] = [];
  const ownerSessions = new OwnerSessions(store.root, {
    devSkipLogin: options.devSkipLogin,
    isolateRevocationDrains: store.sessionWorkspaceRootsEnabled,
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
  const runtimeSessions = options.runtimeSessions ?? new RuntimeSessions(store);
  const functions = new FunctionAuthority({
    identity: (key) => runtimeSessions.authorizationBySessionKey(key),
    applied: (project) => store.authorizationDefinition(project),
    run: (project, run, client) => store.authorizationRun(project, run, client),
    prepare: (project, user, grant) => store.authorizationPreparation(project, user, grant),
  });
  const runtimePresentation = new RuntimePresentationService(store, functions);
  // A lease cannot migrate to another tab, owner, or search. Keep the first
  // trusted binding with the lease, without retaining dead lease objects.
  const bypassBindings = new WeakMap<object, string>();
  const workspaceAggregate = (c: Context<ApplicationEnvironment>) => {
    const project = c.req.param('id')!,
      fn = c.req.param('functionId')!,
      client = c.get('runtimeClient');
    const principal = c.get('principal');
    const authorize = () => {
      if (!functions.authorize(principal, project, fn, client))
        throw new StorageError('一括編集の機能が見つかりません。', 404);
    };
    authorize();
    return { project, fn, client, authorize };
  };
  const workspaceAggregateOwner = (c: Context<ApplicationEnvironment>) => {
    const scope = workspaceAggregate(c);
    const entry = store.workspaceAggregate(scope.project, scope.client, scope.fn);
    if (!entry || c.req.header('x-xtea-aggregate-owner') !== entry.frameId)
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    return { ...scope, entry };
  };
  const workspaceAggregateResult = (
    entry: NonNullable<ReturnType<ProjectStore['workspaceAggregate']>>,
    perform: () => SyncAggregateOutcome,
  ) => {
    const result = entry.perform(perform);
    const view = ownedAggregateWritePresentation(result, entry.document, entry.fn);
    return result.kind === 'checkpoint-conflict'
      ? { ...view, checkpointId: result.conflict.checkpoint.checkpointId }
      : view;
  };
  const directAggregate = (c: Context<ApplicationEnvironment>) => {
    if (c.get('principal').role !== 'owner') return;
    const project = c.req.param('id')!;
    const fn = c.req.param('functionId')!;
    const registered = options.directAggregate?.(project, c.get('runtimeClient'), fn);
    if (
      registered?.owner.projectId === project &&
      registered.owner.functionId === fn &&
      registered.fn.id === fn
    )
      return registered;
  };
  const requireDirectRegistration = (c: Context<ApplicationEnvironment>) => {
    if (c.req.header('x-xtea-aggregate-owner') !== undefined)
      throw new StorageError('表示された同期編集の登録は終了しています。', 409);
  };
  const guardUnportedAggregateOperation = (c: Context<ApplicationEnvironment>) => {
    if (directAggregate(c)) throw new StorageError('この同期編集ではこの操作は未対応です。', 422);
    requireDirectRegistration(c);
  };
  type DirectAggregatePayload = Parameters<
    ProjectStore['writeRetainedDirectAggregate']
  >[4] extends infer T
    ? T extends { stepId: string }
      ? Omit<T, 'stepId'>
      : never
    : never;
  const retainedDirectAction = async (
    c: Context<ApplicationEnvironment>,
    input: DirectAggregatePayload,
    approvalStep?: string,
  ) => {
    const runId = c.req.header('x-xtea-aggregate-owner');
    const step = c.req.header('x-xtea-aggregate-step');
    if (!store.sessionWorkspaceRootsEnabled || step === undefined) return;
    const { project, client, fn } = workspaceAggregate(c);
    const ids = z.object({ runId: z.uuid(), stepId: z.uuid(), attemptId: z.uuid() }).safeParse({
      runId,
      stepId: step,
      attemptId: c.req.header('x-xtea-aggregate-attempt'),
    });
    const retryId = c.req.header('x-xtea-aggregate-retry'),
      checkpointId = c.req.header('x-xtea-aggregate-checkpoint');
    const retry = z
      .object({ retryId: z.uuid(), checkpointId: z.uuid() })
      .safeParse({ retryId, checkpointId });
    if (!ids.success || ((retryId !== undefined || checkpointId !== undefined) && !retry.success))
      throw new StorageError('一括編集の操作IDが必要です。', 422);
    if (approvalStep !== undefined && approvalStep !== ids.data.stepId)
      throw new StorageError('明細削除の確認が一致しません。', 409);
    if (c.req.header('x-xtea-detached-request') !== undefined)
      throw new StorageError('保持された一括編集では子処理の終了応答を使用できません。', 422);
    const attempt = { stepId: ids.data.stepId, ...input };
    const recoverOnly = c.req.header('x-xtea-aggregate-recover') === '1';
    const principal = c.get('principal');
    const state =
      principal.role === 'runtime'
        ? await runtimePresentation.writeRetainedDirectAggregate(
            principal,
            project,
            client,
            fn,
            ids.data.runId,
            ids.data.attemptId,
            attempt,
            retry.data,
            recoverOnly,
          )
        : await store.writeRetainedDirectAggregate(
            project,
            fn,
            ids.data.runId,
            ids.data.attemptId,
            attempt,
            retry.data,
            client,
            recoverOnly,
          );
    return c.json(
      { kind: 'retained' as const, execution: state },
      state.checkpointConflict ? 409 : 200,
    );
  };
  const ownedWrite = (
    c: Context<ApplicationEnvironment>,
    action: 'check' | 'save' | 'delete',
    input: AggregateWrite,
  ) => {
    if (store.sessionWorkspaceRootsEnabled) {
      const { entry, project, client, fn } = workspaceAggregateOwner(c);
      const attempt = z.uuid().safeParse(c.req.header('x-xtea-aggregate-attempt'));
      const checkpoint = c.req.header('x-xtea-aggregate-checkpoint');
      const retry = c.req.header('x-xtea-aggregate-retry');
      const retryInput = z
        .object({ checkpointId: z.uuid(), retryId: z.uuid() })
        .safeParse({ checkpointId: checkpoint, retryId: retry });
      if (
        !attempt.success ||
        ((checkpoint !== undefined || retry !== undefined) && !retryInput.success)
      )
        throw new StorageError('一括編集の操作IDが必要です。', 422);
      return workspaceAggregateResult(entry, () =>
        retryInput.success
          ? entry.owner.retry(
              attempt.data,
              {
                ...retryInput.data,
                authorize: (conflict) =>
                  store.authorizeWorkspaceAggregateRetry(project, client, fn, conflict),
              },
              { action, input },
            )
          : entry.owner.run(action, attempt.data, input),
      );
    }
    const registered = directAggregate(c);
    if (!registered) {
      requireDirectRegistration(c);
      if (c.req.header('x-xtea-aggregate-attempt') !== undefined)
        throw new StorageError('表示された同期編集の登録は終了しています。', 409);
      return;
    }
    const attempt = z.uuid().safeParse(c.req.header('x-xtea-aggregate-attempt'));
    if (!attempt.success) throw new StorageError('一括編集の操作IDが必要です。', 422);
    const result = registered.owner.run(
      action,
      attempt.data,
      input,
      c.req.header('x-xtea-aggregate-recover') === '1',
    );
    return ownedAggregateWritePresentation(result, registered.document, registered.fn);
  };
  const directRecordAuthority = (c: Context<ApplicationEnvironment>) => {
    const project = c.req.param('id')!;
    const functionId = c.req.param('functionId')!;
    const client = c.get('runtimeClient');
    if (c.get('logoutBlocked')?.())
      throw new StorageError('ログアウトのため実行を停止しました。', 409);
    const principal = c.get('principal');
    const authorize = () => {
      if (!functions.authorize(principal, project, functionId, client))
        throw new StorageError('この機能の実行は許可されていません。', 401);
    };
    return { project, functionId, client, principal, authorize };
  };
  const ownedRecord = async (
    c: Context<ApplicationEnvironment>,
    operation: 'create' | 'update' | 'delete',
    input: RecordWrite,
  ) => {
    if (!options.directRecord && !store.sessionWorkspaceRootsEnabled) return; // Public handlers ignore private headers.
    const { project, functionId, client, principal, authorize } = directRecordAuthority(c);
    const attempt = c.req.header('x-xtea-record-attempt');
    const retry = c.req.header('x-xtea-record-retry');
    const checkpoint = c.req.header('x-xtea-record-checkpoint');
    const real = store.sessionWorkspaceRootsEnabled;
    const id = z.uuid().safeParse(attempt);
    const retryId = z.uuid().safeParse(retry);
    const checkpointId = z.uuid().safeParse(checkpoint);
    if (
      real &&
      (!id.success ||
        ((retry !== undefined || checkpoint !== undefined) &&
          (!retryId.success || !checkpointId.success)))
    )
      throw new StorageError('単票の操作IDを確認してください。', 422);
    const registered = real
      ? store.openWorkspaceDirectRecord(
          project,
          client,
          functionId,
          authorize,
          input.definitionRevision,
          retry !== undefined,
          id.data!,
        )
      : options.directRecord?.(project, client, functionId, authorize);
    if (
      !registered ||
      registered.projectId !== project ||
      registered.functionId !== functionId ||
      registered.client !== client
    ) {
      if (attempt !== undefined || retry !== undefined)
        throw new StorageError('同期単票の登録は終了しています。', 409);
      return;
    }
    const registration = store.authorizationDefinition(project);
    if (
      registration?.revision !== registered.definitionRevision ||
      registration.document.id !== registered.definitionId ||
      input.definitionRevision !== registered.definitionRevision
    )
      throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
    if (!id.success || (!real && retry !== undefined && retry !== '1'))
      throw new StorageError('単票の操作IDを確認してください。', 422);
    const run = () =>
      registered.run(
        operation,
        id.data,
        input,
        real
          ? retryId.success && checkpointId.success
            ? { retryId: retryId.data, checkpointId: checkpointId.data }
            : false
          : retry === '1',
      );
    const result = await (principal.role === 'runtime'
      ? runtimePresentation.writeRecordOnOwner(
          principal,
          project,
          client,
          functionId,
          registered.definitionRevision,
          run,
        )
      : run());
    if (result.kind === 'checkpoint-conflict')
      return c.json(
        {
          kind: 'checkpoint-conflict' as const,
          ...(real && { checkpointId: result.conflict.checkpoint.checkpointId }),
          error: '確定できませんでした。未確定の変更は保持されています。',
        },
        409,
      );
    if (result.kind === 'closed') {
      const code = result.returnMap.RETURN_CODE;
      return c.json(
        {
          kind: 'closed' as const,
          error: '単票の処理を終了しました。保存完了としては扱いません。',
          ...(['01', '11', '21', '99'].some((known) => known === code) ? { returnCode: code } : {}),
        },
        409,
      );
    }
    if (!result.receipt) throw new Error('Missing direct record write receipt.');
    return operation === 'delete'
      ? c.json({ deleted: true as const })
      : c.json({ record: result.value.record }, operation === 'create' ? 201 : 200);
  };
  store.registerAuthenticatedIdentity((key) => {
    const runtime = runtimeSessions.identityBySessionKey(key);
    if (runtime) return { role: 'runtime', ...runtime };
    const owner = ownerSessions.resolveSessionKey(key);
    if (owner) return { role: 'owner', user: { ID: owner.id } };
    return undefined;
  });
  // Frame delegation is host-managed; a client-supplied parent is never authority.
  store.registerExecutionFrameObserver(({ project, client, executionId }) => {
    const key = /^xtea-auth:([0-9a-f]{64}):/.exec(client)?.[1];
    const principal = key && runtimeSessions.authorizationBySessionKey(key)?.principal;
    if (!principal || principal.project !== project) return undefined;
    return functions.observeFrames(principal, project, client, executionId);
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
  const admit = admission(
    ownerSessions,
    allowedOrigins,
    runtimeSessions,
    !!options.directRecord,
    store.sessionWorkspaceRootsEnabled,
  );
  app.use('/api/*', admit);
  // Defense in depth: runtime admission and this independent middleware both
  // enforce the exact project-route allowlist before any allocation.
  app.use(
    '/api/*',
    runtimeProjectAllowlist(!!options.directRecord, store.sessionWorkspaceRootsEnabled),
  );
  // A supplied runtime label must never be accepted under an owner cookie on
  // any API path, including project creation or other control-plane routes.
  app.use('/api/*', runtimeLifetimeGuard(runtimeSessions));
  app.use('/api/*', runtimeResponseGuard(ownerSessions, runtimeSessions));
  if (store.sessionWorkspaceRootsEnabled)
    app.use('/api/*', async (c, next) => {
      const principal = c.get('principal');
      if (
        !principal ||
        (c.req.method === 'GET' && c.req.path === '/api/auth/session') ||
        (c.req.method === 'POST' && c.req.path === '/api/auth/logout')
      )
        return next();
      const blocked = () => !!store.workspaceLogoutStatus(principal.sessionKey);
      const cancel =
        c.req.method === 'DELETE' &&
        /^\/api\/projects\/([^/]+)\/execute\/runs\/([^/]+)$/.exec(c.req.path);
      if (cancel && z.uuid().safeParse(cancel[2]).success) {
        const cookie = getCookie(c, 'xtea-runtime');
        const tab = c.req.header('X-Xtea-Tab');
        if (
          cookie &&
          z.uuid().safeParse(cookie).success &&
          (tab === undefined || z.uuid().safeParse(tab).success)
        ) {
          const client =
            `xtea-auth:${principal.sessionKey}:` + (tab ? `xtea-tab:${tab}:${cookie}` : cookie);
          if (store.authorizationRun(cancel[1]!, cancel[2]!, client)) {
            c.set('logoutBlocked', blocked);
            c.set('logoutCancel', cancel[2]);
            return next();
          }
        }
      }
      if (blocked()) return c.json({ error: 'ログアウトのため実行を停止しました。' }, 409);
      c.set('logoutBlocked', blocked);
      return next();
    });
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
    ...(options.directAggregate || store.sessionWorkspaceRootsEnabled
      ? ['aggregate/check/approval']
      : []),
    ...(store.sessionWorkspaceRootsEnabled
      ? ['aggregate/open', 'aggregate/delete', 'aggregate/close', 'record/cancel']
      : []),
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
      // Child calls use the owning run's retained reply, never an HTTP-provided
      // delegation token or parent. A direct route needs its own menu grant.
      if (
        (principal.role === 'runtime' && c.req.header('x-xtea-delegation') !== undefined) ||
        !functions.authorize(principal, c.req.param('id'), c.req.param('functionId'), client)
      )
        return suffix === 'aggregate/close'
          ? c.json({ error: '一括編集の機能が見つかりません。' }, 404)
          : c.json({ error: 'この機能の実行は許可されていません。' }, 403);
      if (suffix === 'aggregate/close') {
        const cookie = getCookie(c, 'xtea-runtime');
        if (!cookie || !z.uuid().safeParse(cookie).success)
          return c.json({ error: '表示された一括編集画面が見つかりません。' }, 404);
      }
      if (principal.role === 'runtime' && c.req.method === 'POST') {
        const record = runtimeSessions.detachedRecoveryRecord(principal);
        if (record && (suffix === 'start' || suffix === 'aggregate/open'))
          return c.json({ error: '前のセッションを確認してください。' }, 409);
        if (record && suffix === 'aggregate/add') {
          const intent = record.intent;
          if (
            intent.functionId !== c.req.param('functionId') ||
            runtimeSessions.sessionLifetime(principal) !== intent.lifetime ||
            c.req.header('X-Xtea-Detached-Request') !== intent.attemptId
          )
            return c.json({ error: '前のセッションを確認してください。' }, 409);
        }
      }
      return next();
    });
  // The runtime cookie is not an identity. Prove exact tab ownership before
  // allocating/replacing it.
  const retainedGuard = runtimeRetainedGuard(
    runtimePresentation,
    !!options.directRecord,
    store.sessionWorkspaceRootsEnabled,
  );
  app.use('/api/projects/:id/execute/runs/:executionId', retainedGuard);
  app.use('/api/projects/:id/execute/runs/:executionId/*', retainedGuard);
  const standardLimit = bodyLimit({
    maxSize: 64 * 1024,
    onError: (c) => c.json({ error: '入力が大きすぎます。' }, 413),
  });
  app.use('/api/projects/:id/execute/*', async (c, next) => {
    const principal = c.get('principal');
    const recoveryProject = principal.role === 'runtime' ? principal.project : c.req.param('id');
    const classified = classifyRuntimeProjectRoute(
      c.req.method,
      new URL(c.req.url).pathname,
      recoveryProject,
    );
    if (classified?.kind === 'recovery') {
      if (classified.operation !== 'confirm' || principal.role !== 'runtime') return next();
      const cookie = getCookie(c, 'xtea-runtime');
      const tab = c.req.header('X-Xtea-Tab');
      if (
        !cookie ||
        !z.uuid().safeParse(cookie).success ||
        (tab !== undefined && !z.uuid().safeParse(tab).success)
      )
        return c.json({ error: '前の処理を確認できません。' }, 404);
      c.set(
        'runtimeClient',
        `xtea-auth:${principal.sessionKey}:` + (tab ? `xtea-tab:${tab}:${cookie}` : cookie),
      );
      return next(); // Never allocate a cookie when confirming an existing run.
    }
    const sessionEnd = c.req.method === 'DELETE' && classified?.kind === 'session';
    const tabRelease = classified?.kind === 'session' && classified.operation === 'tab-release';
    let client = getCookie(c, 'xtea-runtime');
    if (tabRelease && (!client || !z.uuid().safeParse(client).success)) return c.body(null, 204);
    if (classified?.kind === 'feedback' && (!client || !z.uuid().safeParse(client).success))
      return c.json({ error: '外部処理の通知が見つかりません。' }, 404);
    if (!client || !z.uuid().safeParse(client).success) {
      // Switched Session End/discard operates on an existing client only. Run
      // the bounded body/authorization middleware, but never allocate here.
      if (store.sessionWorkspaceRootsEnabled && sessionEnd) return next();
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
    const runtimeClient = namespace + (tab ? `xtea-tab:${tab}:${client}` : client);
    c.set('runtimeClient', runtimeClient);
    const tabPage = c.req.header('X-Xtea-Tab-Page');
    if (tabRelease) {
      if (tab && tabPage && z.uuid().safeParse(tabPage).success)
        store.releaseTabPage(runtimeClient, tabPage);
      return c.body(null, 204);
    }
    if (tab && tabPage && z.uuid().safeParse(tabPage).success)
      store.observeTabPage(runtimeClient, tabPage);
    if (!tab) store.observeUnlabelledClient(runtimeClient);
    if (store.sessionWorkspaceRootsEnabled && !sessionEnd) {
      const guard = () => store.assertSessionNotEnding(c.req.param('id'), runtimeClient);
      guard();
      c.set('checkSessionEnd', guard);
    }
    const observesSession =
      store.sessionWorkspaceRootsEnabled && principal.role === 'owner' && !sessionEnd;
    const observedBefore = observesSession
      ? store.observedApplicationSession(c.req.param('id'), runtimeClient)
      : undefined;
    await next();
    if (observesSession) {
      const sessionId = store.observedApplicationSession(c.req.param('id'), runtimeClient);
      if (sessionId && (!observedBefore || sessionId === observedBefore))
        c.header('X-Xtea-Session-Id', sessionId);
    }
    c.header(
      'X-Xtea-Host-Feedback',
      store.hasHostFeedback(c.req.param('id'), c.get('runtimeClient')) ? '1' : '0',
    );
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
  const exchangeLimit = 8 * 1024 * 1024;
  const exchangeBase64Limit = Math.ceil(exchangeLimit / 3) * 4;
  const exchangeBody = bodyLimit({
    maxSize: exchangeBase64Limit + 4096,
    onError: (c) => c.json({ error: '交換ファイルは8MiB以内です。' }, 413),
  });
  const exchangeOptions = z
    .object({
      document: z.string().min(1).max(128),
      table: z.string().min(1).max(128),
      format: z.enum(['tsv', 'xlsx']),
      charset: z.string().max(32),
      dialect: z.enum(['quoted', 'raw']).optional(),
      headings: z.enum(['id', 'name']).optional(),
    })
    .strict();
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
  app.use('/api/projects/:id/maintenance/exchange', async (c, next) => {
    if (c.get('principal').role !== 'owner') return c.json({ error: '権限がありません。' }, 404);
    return c.req.method === 'POST' ? exchangeBody(c, next) : next();
  });
  app.use('/api/*', (c, next) => {
    if (/^\/api\/projects\/[^/]+\/maintenance\/exchange$/.test(c.req.path)) return next();
    return (/^\/api\/projects\/[^/]+\/assets\/portable\/transfers\/[^/]+$/.test(c.req.path) ||
      /^\/api\/restores\/uploads\/[^/]+$/.test(c.req.path)) &&
      c.req.method === 'PUT'
      ? portableChunkLimit(c, next)
      : /^\/api\/projects\/[^/]+\/(?:assets(?:\/portable)?|workspace)$/.test(c.req.path) &&
          c.req.method === 'PUT'
        ? assetLimit(c, next)
        : (/^\/api\/projects\/[^/]+\/content$/.test(c.req.path) && c.req.method === 'PUT') ||
            ((c.req.path === '/api/imports' ||
              /^\/api\/projects\/[^/]+\/application\/xeaf-source$/.test(c.req.path)) &&
              c.req.method === 'POST') ||
            (/^\/api\/projects\/[^/]+\/application$/.test(c.req.path) && c.req.method === 'PUT') ||
            (/^\/api\/projects\/[^/]+\/application\/save-as$/.test(c.req.path) &&
              c.req.method === 'POST') ||
            (/^\/api\/projects\/[^/]+\/modeler\/(?:sqlite-(?:preview|compare)|design-output|matrix-export|import-preview)$/.test(
              c.req.path,
            ) &&
              c.req.method === 'POST')
          ? importLimit(c, next)
          : /^\/api\/projects\/[^/]+\/legacy-data$/.test(c.req.path) && c.req.method === 'POST'
            ? dataLimit(c, next)
            : (/^\/api\/projects\/[^/]+\/execute\/[^/]+\/(?:aggregate(?:\/check)?|records)$/.test(
                  c.req.path,
                ) &&
                  (['PUT', 'POST'].includes(c.req.method) ||
                    (!!options.directRecord &&
                      c.req.method === 'PATCH' &&
                      c.req.path.endsWith('/records')))) ||
                (/^\/api\/projects\/[^/]+\/execute\/runs\/[^/]+\/(?:reply|output\/excel)$/.test(
                  c.req.path,
                ) &&
                  c.req.method === 'POST')
              ? aggregateLimit(c, next)
              : c.req.path === '/api/script-syntax' && c.req.method === 'POST'
                ? syntaxLimit(c, next)
                : standardLimit(c, next);
  });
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
      if (!(await currentPrincipalAfterBody(ownerSessions, runtimeSessions, c.get('principal'))))
        return c.json({ error: '認証が必要です。' }, unauthenticatedStatus(c.req.path));
    } catch {
      return c.json({ error: '認証セッションを終了できません。' }, 503);
    }
    if (c.get('logoutBlocked')?.() && !c.get('logoutCancel'))
      return c.json({ error: 'ログアウトのため実行を停止しました。' }, 409);
    return next();
  });
  app.onError(runtimeErrorHandler(functions));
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
          ? {
              ok: true as const,
              line: result.line,
              column: result.column,
              selectionStart: result.selectionStart,
              selectionEnd: result.selectionEnd,
            }
          : {
              ok: result.status === 'web-only',
              classification: result.status,
              message: result.message,
              line: result.line,
              column: result.column,
              selectionStart: result.selectionStart,
              selectionEnd: result.selectionEnd,
            },
      );
    },
  );
  app.route('/', modelerProjectRoutes(store, ownerSessions));
  app.route('/', modelerOutputRoutes(store, ownerSessions));
  // Assets have a separate typed client to keep Hono's combined route type bounded.
  app.route(
    '/',
    projectAssetRoutes(store, ownerSessions, (callback) => revokers.push(callback)),
  );
  app.route(
    '/',
    projectBackupRoutes(store, ownerSessions, (callback) => revokers.push(callback)),
  );
  app.route('/', projectOperationRoutes(store, ownerSessions));
  // Only a real, currently authenticated owner can attest a predecessor's
  // death. The revision binds the confirmation to the displayed blocked state.
  const ownerHostRecovery = new Hono<ApplicationEnvironment>()
    .get('/api/owner/runtime-host', async (c) => {
      const principal = c.get('principal');
      if (
        principal.role !== 'owner' ||
        ownerSessions.devSkipLogin ||
        !ownerSessions.isCurrent(principal)
      )
        return c.json({ error: '認証が必要です。' }, 403);
      c.header('Cache-Control', 'no-store');
      return c.json(await runtimeSessions.ownerRecoveryStatus());
    })
    .post(
      '/api/owner/runtime-host/attest',
      jsonBody(z.object({ revision: z.uuid(), confirm: z.literal(true) }).strict()),
      async (c) => {
        const principal = c.get('principal');
        if (
          principal.role !== 'owner' ||
          ownerSessions.devSkipLogin ||
          !ownerSessions.isCurrent(principal)
        )
          return c.json({ error: '認証が必要です。' }, 403);
        const ok = await runtimeSessions.attestStopped(
          c.req.valid('json').revision,
          principal.id,
          () => ownerSessions.isCurrent(principal),
        );
        if (!ok)
          return c.json(
            { error: 'サーバーの状態が変わりました。停止状況を再確認してください。' },
            409,
          );
        return c.json({ confirmed: true as const });
      },
    );
  app.route('/', ownerHostRecovery);
  // Recovery reads only the authenticated principal's durable registry row.
  // An opaque client attempt ID selects that row; it is never authority.
  const intentBody = z
    .object({ requestId: z.uuid(), functionId: z.string().min(1).max(128) })
    .strict();
  const recoveryBody = z.object({ attemptId: z.uuid() }).strict();
  const unavailable = { error: '前のセッションを確認できません。' };
  const recovery = new Hono<ApplicationEnvironment>()
    .post('/api/projects/:id/execute/session-recovery/intent', jsonBody(intentBody), (c) => {
      const principal = c.get('principal');
      if (principal.role !== 'runtime' || principal.project !== c.req.param('id'))
        return c.json(unavailable, 404);
      const input = c.req.valid('json');
      if (runtimeSessions.detachedRecoveryRecord(principal))
        return c.json({ error: '前のセッションを確認してください。' }, 409);
      if (!functions.authorize(principal, principal.project, input.functionId, ''))
        return c.json(unavailable, 404);
      const intent = runtimeSessions.detachedRecoveryIntent(
        principal,
        input.requestId,
        input.functionId,
      );
      if (!intent) return c.json({ error: '前のセッションを確認してください。' }, 409);
      return c.json(intent);
    })
    .post(
      '/api/projects/:id/execute/session-recovery/marker',
      jsonBody(z.object({}).strict()),
      (c) => {
        const principal = c.get('principal');
        if (principal.role !== 'runtime' || principal.project !== c.req.param('id'))
          return c.json(unavailable, 404);
        const record = runtimeSessions.detachedRecoveryRecord(principal);
        return c.json({
          marker: record?.intent ?? null,
          acknowledged: record?.acknowledged ?? false,
        });
      },
    )
    .post(
      '/api/projects/:id/execute/session-recovery/confirm',
      jsonBody(recoveryBody.extend({ runId: z.uuid() })),
      (c) => {
        const principal = c.get('principal');
        if (principal.role !== 'runtime' || principal.project !== c.req.param('id'))
          return c.json(unavailable, 404);
        const { runId, attemptId } = c.req.valid('json');
        const record = runtimeSessions.detachedRecoveryRecord(principal);
        if (
          !record ||
          record.intent.attemptId !== attemptId ||
          !['child', 'run'].includes(record.state) ||
          record.childId !== runId ||
          runtimeSessions.sessionLifetime(principal) !== record.intent.lifetime
        )
          return c.json(unavailable, 404);
        const run = store.authorizationRetainedRun(
          principal.project,
          runId,
          c.get('runtimeClient'),
        );
        if (!run || !run.aggregateOwned || run.authorityRoot !== record.intent.functionId)
          return c.json(unavailable, 404);
        if (!runtimeSessions.clearDetachedRecovery(principal, record.intent))
          return c.json(unavailable, 409);
        return c.json({
          confirmed: true as const,
          attemptId,
          runId,
        });
      },
    )
    .post('/api/projects/:id/execute/session-recovery/acknowledge', jsonBody(recoveryBody), (c) => {
      const principal = c.get('principal');
      if (principal.role !== 'runtime' || principal.project !== c.req.param('id'))
        return c.json(unavailable, 404);
      const { attemptId } = c.req.valid('json');
      const record = runtimeSessions.detachedRecoveryRecord(principal);
      if (
        !record ||
        record.intent.attemptId !== attemptId ||
        !runtimeSessions.acknowledgeDetachedRecovery(principal, record.intent)
      )
        return c.json(unavailable, 404);
      return c.json({ acknowledged: true as const, attemptId });
    })
    .post('/api/projects/:id/execute/session-recovery/check', jsonBody(recoveryBody), async (c) => {
      const principal = c.get('principal');
      if (principal.role !== 'runtime' || principal.project !== c.req.param('id'))
        return c.json(unavailable, 404);
      const { attemptId } = c.req.valid('json');
      const record = runtimeSessions.detachedRecoveryRecord(principal);
      if (!record || record.intent.attemptId !== attemptId) return c.json(unavailable, 404);
      const status = await runtimeSessions.recoverDetached(principal, attemptId, false);
      if (status === 'ended' && !runtimeSessions.clearDetachedRecovery(principal, record.intent))
        return c.json(unavailable, 409);
      return status ? c.json({ status, attemptId }) : c.json(unavailable, 404);
    })
    .post('/api/projects/:id/execute/session-recovery/end', jsonBody(recoveryBody), async (c) => {
      const principal = c.get('principal');
      if (principal.role !== 'runtime' || principal.project !== c.req.param('id'))
        return c.json(unavailable, 404);
      const { attemptId } = c.req.valid('json');
      const record = runtimeSessions.detachedRecoveryRecord(principal);
      if (!record || record.intent.attemptId !== attemptId) return c.json(unavailable, 404);
      const status = await runtimeSessions.recoverDetached(principal, attemptId, true);
      if (status === 'ended' && !runtimeSessions.clearDetachedRecovery(principal, record.intent))
        return c.json(unavailable, 409);
      return status ? c.json({ status, attemptId }) : c.json(unavailable, 404);
    });
  app.route('/', recovery);
  app.route('/', projectUserRoutes(store, ownerSessions, runtimeSessions));
  app.route('/', hostAccessRoutes(store, ownerSessions));
  app.route('/', xf000ServiceRoutes(store, ownerSessions));
  app.route('/', sqlCompatibilityContextRoutes(store, ownerSessions));
  app.route('/', hostFeedbackRoutes(store));
  app.route('/', runtimePresentationRoutes(runtimePresentation));
  // These routes share the same session service as the default-deny boundary.
  const appWithAuth = app.route(
    '/',
    ownerAuthRoutes(
      ownerSessions,
      allowedOrigins,
      runtimeSessions,
      store.sessionWorkspaceRootsEnabled ? store : undefined,
    ),
  );
  // The merged value exposes both small sub-apps on the main web client.
  const appWithSyntax = appWithAuth.route('/', scriptSyntaxApp);
  // Keep private method/path pairs out of the production router. Their RPC
  // shape is still available to the trusted, host-injected editor.
  const approvalRoutes = new Hono<ApplicationEnvironment>().post(
    '/api/projects/:id/execute/:functionId/aggregate/check/approval',
    async (c, next) => {
      if (!store.sessionWorkspaceRootsEnabled && !directAggregate(c)) return c.notFound();
      return next();
    },
    jsonBody(ownedAggregateApprovalReplySchema),
    async (c) => {
      const { stepId, ...approval } = c.req.valid('json');
      const retained = await retainedDirectAction(c, { action: 'approval', ...approval }, stepId);
      if (retained) return retained;
      if (store.sessionWorkspaceRootsEnabled) {
        const { entry } = workspaceAggregateOwner(c);
        const result = workspaceAggregateResult(entry, () =>
          entry.owner.resume(c.req.valid('json')),
        );
        return c.json(result, result.kind === 'checkpoint-conflict' ? 409 : 200);
      }
      const registered = directAggregate(c);
      if (!registered) return c.notFound();
      const result = ownedAggregateWritePresentation(
        registered.owner.resume(c.req.valid('json')),
        registered.document,
        registered.fn,
      );
      return c.json(result, result.kind === 'checkpoint-conflict' ? 409 : 200);
    },
  );
  const openRetainedAggregate = async (
    c: Context<ApplicationEnvironment>,
    input: z.output<typeof startExecutionSchema>,
  ) => {
    const { project, client, fn } = workspaceAggregate(c);
    const principal = c.get('principal');
    if (principal.role === 'runtime' && runtimeSessions.detachedRecoveryRecord(principal))
      throw new StorageError('前のセッションを確認してください。', 409);
    if (principal.role === 'runtime') {
      try {
        return c.json(await runtimePresentation.start(principal, project, client, fn, input, true));
      } catch (error) {
        if (error instanceof RuntimeStartNotDispatched)
          return c.json(
            {
              error: error.message,
              start: { requestId: error.requestId, disposition: 'not-dispatched' as const },
            },
            409,
          );
        throw error;
      }
    }
    return c.json(await store.startExecution(project, fn, input, client, false, true));
  };
  const aggregateOpenRoutes = new Hono<ApplicationEnvironment>().post(
    '/api/projects/:id/execute/:functionId/aggregate/open',
    jsonBody(startExecutionSchema),
    (c) => openRetainedAggregate(c, c.req.valid('json')),
  );
  const aggregateDeleteRoutes = new Hono<ApplicationEnvironment>().post(
    '/api/projects/:id/execute/:functionId/aggregate/delete',
    jsonBody(aggregateWriteSchema),
    async (c) => {
      const retained = await retainedDirectAction(c, {
        action: 'delete',
        draft: c.req.valid('json'),
      });
      if (retained) return retained;
      const result = ownedWrite(c, 'delete', c.req.valid('json'))!;
      return c.json(result, result.kind === 'checkpoint-conflict' ? 409 : 200);
    },
  );
  const aggregateCloseRoutes = new Hono<ApplicationEnvironment>().post(
    '/api/projects/:id/execute/:functionId/aggregate/close',
    async (c) => {
      const retained = await retainedDirectAction(c, { action: 'close' });
      if (retained) return retained;
      const { entry, project, client, fn } = workspaceAggregateOwner(c);
      store.closeWorkspaceAggregate(project, client, fn, entry.frameId);
      return c.json({ closed: true as const });
    },
  );
  const recordCancelRoutes = new Hono<ApplicationEnvironment>().post(
    '/api/projects/:id/execute/:functionId/record/cancel',
    jsonBody(z.object({ attemptId: z.uuid(), checkpointId: z.uuid() }).strict()),
    async (c) => {
      const { project, functionId, client, authorize } = directRecordAuthority(c);
      authorize();
      const { attemptId, checkpointId } = c.req.valid('json');
      return c.json(
        await store.cancelWorkspaceDirectRecord(
          project,
          client,
          functionId,
          attemptId,
          checkpointId,
        ),
      );
    },
  );
  const recordPatchRoutes = new Hono<ApplicationEnvironment>().patch(
    '/api/projects/:id/execute/:functionId/records',
    jsonBody(recordWriteSchema),
    async (c) => (await ownedRecord(c, 'update', c.req.valid('json'))) ?? c.notFound(),
  );
  return appWithSyntax
    .route(
      '/',
      options.directAggregate || store.sessionWorkspaceRootsEnabled
        ? approvalRoutes
        : new Hono<ApplicationEnvironment>(),
    )
    .route('/', options.directRecord ? recordPatchRoutes : new Hono<ApplicationEnvironment>())
    .route(
      '/',
      store.sessionWorkspaceRootsEnabled ? recordCancelRoutes : new Hono<ApplicationEnvironment>(),
    )
    .route(
      '/',
      store.sessionWorkspaceRootsEnabled
        ? aggregateCloseRoutes
        : new Hono<ApplicationEnvironment>(),
    )
    .route(
      '/',
      store.sessionWorkspaceRootsEnabled ? aggregateOpenRoutes : new Hono<ApplicationEnvironment>(),
    )
    .route(
      '/',
      store.sessionWorkspaceRootsEnabled
        ? aggregateDeleteRoutes
        : new Hono<ApplicationEnvironment>(),
    )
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
    .get('/api/projects/:id/subdb', (c) => {
      const id = c.req.param('id');
      const entries = store.subDbs(id);
      return c.json({
        entries,
        ...(store.externalRecoveryPending(id) ? { recoveryPending: true as const } : {}),
      });
    })
    .post('/api/projects/:id/subdb/recover', (c) =>
      c.json(store.recoverExternalDatabase(c.req.param('id'))),
    )
    .put(
      '/api/projects/:id/content',
      jsonBody(
        z
          .object({
            path: z.string().max(1024),
            mime: z.string(),
            base64: z.string().max(1400000),
          })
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
    .get('/api/projects/:id/maintenance/exchange', zValidator('query', exchangeOptions), (c) => {
      const options = c.req.valid('query');
      const bytes = store.exportMaintenance(c.req.param('id'), options);
      c.header('Content-Disposition', `attachment; filename="maintenance.${options.format}"`);
      c.header('Cache-Control', 'no-store');
      c.header(
        'Content-Type',
        options.format === 'tsv'
          ? 'application/octet-stream'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      return c.body(new Uint8Array(bytes));
    })
    .post(
      '/api/projects/:id/maintenance/export-list',
      jsonBody(
        maintenanceSelectionSchema.extend({
          ...exchangeOptions.shape,
          fields: z.array(z.string().min(1).max(256)).min(1).max(256).optional(),
        }),
      ),
      (c) => {
        const { format, charset, dialect, headings, fields, ...selection } = c.req.valid('json');
        const bytes = store.exportMaintenance(
          c.req.param('id'),
          {
            document: selection.document,
            table: selection.table,
            format,
            charset,
            dialect,
            headings,
            fields,
          },
          selection,
        );
        c.header('Content-Disposition', `attachment; filename="maintenance-list.${format}"`);
        c.header('Cache-Control', 'no-store');
        c.header(
          'Content-Type',
          format === 'tsv'
            ? 'application/octet-stream'
            : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        return c.body(new Uint8Array(bytes));
      },
    )
    .post(
      '/api/projects/:id/maintenance/exchange',
      jsonBody(
        exchangeOptions.extend({
          confirmed: z.literal(true),
          base64: z.string().min(1).max(exchangeBase64Limit),
        }),
      ),
      (c) => {
        const { base64, ...options } = c.req.valid('json');
        const bytes = Buffer.from(base64, 'base64');
        if (bytes.length > exchangeLimit || bytes.toString('base64') !== base64)
          throw new StorageError('8MiB以内の正規base64が必要です。', 422);
        return c.json(store.importMaintenance(c.req.param('id'), options, bytes, c.req.raw.signal));
      },
    )
    .get('/api/projects/:id/maintenance/tables', (c) =>
      c.json(store.maintenanceTables(c.req.param('id'))),
    )
    .post('/api/projects/:id/maintenance/browse', jsonBody(maintenanceBrowseSchema), (c) =>
      c.json(store.maintenanceBrowse(c.req.param('id'), c.req.valid('json'))),
    )
    .post('/api/projects/:id/maintenance/preview', jsonBody(maintenancePlanSchema), (c) =>
      c.json(store.maintenancePreview(c.req.param('id'), c.req.valid('json'))),
    )
    .post('/api/projects/:id/maintenance/commit', jsonBody(maintenanceCommandSchema), (c) => {
      if (!ownerSessions.isCurrent(c.get('principal')))
        throw new StorageError('認証セッションが終了しました。', 401);
      return c.json(store.maintenanceCommand(c.req.param('id'), c.req.valid('json')));
    })
    .get('/api/projects/:id/sql/databases', (c) =>
      c.json(store.consoleDatabases(c.req.param('id'))),
    )
    .post(
      '/api/projects/:id/sql/modules',
      jsonBody(z.object({ document: z.string().max(128), id: z.string().max(128) }).strict()),
      async (c) =>
        c.json(
          await store.consoleModules(c.req.param('id'), c.req.valid('json'), {
            owner: c.get('principal').sessionKey,
            authorize: () => ownerSessions.isCurrent(c.get('principal')),
            signal: c.req.raw.signal,
          }),
        ),
    )
    .post(
      '/api/projects/:id/sql/execute',
      jsonBody(
        z
          .object({
            document: z.string().max(128),
            id: z.string().max(128),
            sql: z.string().min(1).max(100000),
            confirmed: z.boolean(),
          })
          .strict(),
      ),
      async (c) => {
        const input = c.req.valid('json');
        return c.json(
          await store.consoleSQL(c.req.param('id'), input, input.sql, input.confirmed, {
            owner: c.get('principal').sessionKey,
            authorize: () => ownerSessions.isCurrent(c.get('principal')),
            signal: c.req.raw.signal,
          }),
        );
      },
    )
    .post('/api/projects/:id/modeler/import-preview', jsonBody(modelerImportSchema), (c) => {
      if (c.get('principal').role !== 'owner')
        throw new StorageError('設計モデルが見つかりません。', 404);
      store.get(c.req.param('id'));
      return c.json(modelerImport(c.req.valid('json')));
    })
    .post('/api/projects/:id/modeler/sqlite-preview', jsonBody(modelerSqlitePreviewSchema), (c) => {
      store.get(c.req.param('id'));
      const input = c.req.valid('json');
      return c.json(previewModelerSqlite(input.document, input.settings, input.selected));
    })
    .post(
      '/api/projects/:id/modeler/sqlite-compare',
      jsonBody(modelerSqlitePreviewSchema.extend({ sql: z.string().max(5000000) })),
      (c) => {
        // Owner-only authoring route; never accepts arbitrary SQL or a target DB path.
        store.get(c.req.param('id'));
        const input = c.req.valid('json');
        return c.json(
          applyModelerSqlitePreview(input.document, input.sql, input.settings, input.selected),
        );
      },
    )
    .post(
      '/api/projects/:id/modeler/matrix-export',
      jsonBody(
        z
          .object({
            document: modelDocumentSchema,
            kind: z.enum(modelerMatrixKinds).optional(),
            kinds: z
              .array(z.enum(modelerMatrixKinds))
              .min(1)
              .max(modelerMatrixKinds.length)
              .optional(),
          })
          .strict()
          .refine(({ kind, kinds }) => Boolean(kind) !== Boolean(kinds)),
      ),
      (c) => {
        store.get(c.req.param('id'));
        const { document, kind, kinds } = c.req.valid('json');
        const bytes = exportModelerMatrix(document, kinds ?? [kind!]);
        c.header('Cache-Control', 'no-store');
        c.header('Content-Disposition', `attachment; filename="${kind ?? 'matrices'}.xlsx"`);
        c.header(
          'Content-Type',
          'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        );
        return c.body(new Uint8Array(bytes));
      },
    )
    .get('/api/projects/:id/application', (c) => c.json(store.application(c.req.param('id'))))
    .post(
      '/api/projects/:id/application/save-as',
      jsonBody(
        projectInputSchema
          .pick({ name: true })
          .extend({
            revision: saveApplicationSchema.shape.revision,
            document: modelDocumentSchema,
          })
          .strict(),
      ),
      (c) => {
        if (c.get('principal').role !== 'owner')
          throw new StorageError('設計モデルが見つかりません。', 404);
        const { revision, name, document } = c.req.valid('json');
        return c.json(
          { project: store.saveDesignAs(c.req.param('id'), revision, name, document) },
          201,
        );
      },
    )
    .post('/api/projects/:id/application/xeaf-source', jsonBody(legacyFileSchema), (c) => {
      store.get(c.req.param('id'));
      const file = c.req.valid('json');
      if (!/\.xeaf$/i.test(file.name))
        throw new StorageError('実行定義 (.xeaf) を選択してください。', 422);
      const { bundle, sources } = importLegacyFiles({ name: '選択マージ', files: [file] });
      const document = applicationFromLegacy(
        bundle,
        Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
      ).documents[0]!;
      c.header('Cache-Control', 'no-store');
      return c.json({ document });
    })
    .get(
      '/api/projects/:id/application/export/:documentId',
      zValidator(
        'query',
        z.object({
          encoding: z.literal('utf8').optional(),
          version: z.literal('active').optional(),
          revision: z.string().regex(/^\d+$/).optional(),
        }),
      ),
      (c) => {
        const id = c.req.param('id');
        const query = c.req.valid('query');
        const documentId = c.req.param('documentId');
        const active = query.version === 'active' ? store.authorizationDefinition(id) : undefined;
        const state = active ? undefined : store.application(id);
        const revision = active?.revision ?? state!.revision;
        if (query.revision !== undefined && query.revision !== String(revision))
          throw new StorageError('定義の版が変わりました。再読込してから出力してください。', 409);
        const document = active
          ? active.document.id === documentId
            ? active.document
            : undefined
          : state?.definition.documents.find((item) => item.id === documentId);
        if (!document) throw new StorageError('定義が見つかりません。', 404);
        const encoding = c.req.query('encoding');
        if (encoding !== undefined && encoding !== 'utf8')
          throw new StorageError('出力文字コードが不正です。', 422);
        let bytes: Uint8Array;
        try {
          let original: Uint8Array | undefined;
          if (document.sourceHash && encoding !== 'utf8') {
            try {
              original = store.legacySource(id, document.id).bytes;
            } catch (error) {
              // JSON-imported provenance may have no original-byte asset. It exports as UTF-8.
              if (!(error instanceof StorageError) || error.status !== 404) throw error;
            }
          }
          bytes = exportLegacyDocument(document, original);
        } catch (error) {
          throw new StorageError(
            '旧形式を出力できません: ' + (error instanceof Error ? error.message : String(error)),
            422,
          );
        }
        c.header('Cache-Control', 'no-store');
        c.header(
          'Content-Disposition',
          `attachment; filename="edited.${document.kind === 'design' ? 'xead' : 'xeaf'}"`,
        );
        c.header('Content-Type', 'application/octet-stream');
        c.header('X-Xtea-Definition-Revision', String(revision));
        return c.body(new Uint8Array(bytes));
      },
    )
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
    .post(
      '/api/projects/:id/application/plan/:documentId',
      jsonBody(saveApplicationSchema),
      (c) => {
        const { revision, definition } = c.req.valid('json');
        return c.json(
          store.inspectUnsavedApplication(
            c.req.param('id'),
            revision,
            definition,
            c.req.param('documentId'),
          ),
        );
      },
    )
    .post(
      '/api/projects/:id/application/schema-comparison',
      jsonBody(
        z
          .object({
            documentId: z.string().min(1).max(128),
            revision: z.number().int().nonnegative(),
          })
          .strict(),
      ),
      (c) => {
        const { documentId, revision } = c.req.valid('json');
        c.header('Cache-Control', 'no-store');
        return c.json(store.inspectEditorSchema(c.req.param('id'), documentId, revision));
      },
    )
    .post(
      '/api/projects/:id/application/module-archive',
      jsonBody(
        z
          .object({
            documentId: z.string().min(1).max(128),
            table: z.string().min(1).max(128),
            revision: z.number().int().positive(),
            token: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .optional(),
            deactivate: z.boolean().optional(),
            mode: z.enum(['archive', 'drop']).optional(),
          })
          .strict(),
      ),
      (c) => {
        const { documentId, table, revision, token, deactivate, mode } = c.req.valid('json');
        c.header('Cache-Control', 'no-store');
        return c.json(
          store.archiveEditorModule(
            c.req.param('id'),
            documentId,
            table,
            revision,
            token,
            deactivate,
            mode,
          ),
        );
      },
    )
    .post(
      '/api/projects/:id/application/archived-module',
      jsonBody(
        z
          .object({
            documentId: z.string().min(1).max(128),
            archive: z.string().uuid(),
            revision: z.number().int().positive(),
            action: z.enum(['restore', 'drop']),
            token: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .optional(),
          })
          .strict(),
      ),
      (c) => {
        const { documentId, archive, revision, action, token } = c.req.valid('json');
        if (!ownerSessions.isCurrent(c.get('principal')))
          throw new StorageError('認証セッションが終了しました。', 401);
        c.header('Cache-Control', 'no-store');
        return c.json(
          store.changeEditorArchive(
            c.req.param('id'),
            documentId,
            archive,
            revision,
            action,
            token,
          ),
        );
      },
    )
    .post(
      '/api/projects/:id/application/module-create',
      jsonBody(
        z
          .object({
            documentId: z.string().min(1).max(128),
            table: z.string().min(1).max(128),
            revision: z.number().int().positive(),
            mode: z.enum(['create', 'alter']).optional(),
            token: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .optional(),
          })
          .strict(),
      ),
      (c) => {
        const { documentId, table, revision, token, mode } = c.req.valid('json');
        c.header('Cache-Control', 'no-store');
        return c.json(
          store.createEditorModule(c.req.param('id'), documentId, table, revision, token, mode),
        );
      },
    )
    .get('/api/projects/:id/application/plan/:documentId', async (c) =>
      c.json(await store.inspectApplicationPlan(c.req.param('id'), c.req.param('documentId'))),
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
    .get('/api/projects/:id/execute/progress/:by/:token', (c) => {
      const by = c.req.param('by');
      const token = c.req.param('token');
      if ((by !== 'request' && by !== 'run') || !z.uuid().safeParse(token).success)
        throw new StorageError('実行中の処理が見つかりません。', 404);
      const project = c.req.param('id');
      const client = c.get('runtimeClient');
      const principal = c.get('principal');
      const run = by === 'run' ? token : store.executionRunForRequest(project, token, client);
      c.header('Cache-Control', 'no-store');
      return c.json({
        progress: !run
          ? []
          : principal.role === 'runtime'
            ? runtimePresentation.progress(principal, project, client, run)
            : store.executionProgress(project, run, client),
      });
    })
    .get('/api/projects/:id/execute', (c) => {
      // The raw owner definition/session must never become a runtime DTO.
      if (c.get('principal').role === 'runtime')
        throw new StorageError('実行資料が見つかりません。', 404);
      return c.json(store.activeApplication(c.req.param('id'), c.get('runtimeClient')));
    })
    .post(
      '/api/projects/:id/execute/:functionId/start',
      jsonBody(startExecutionSchema),
      async (c) => {
        const principal = c.get('principal');
        if (principal.role === 'runtime') {
          try {
            return c.json(
              await runtimePresentation.start(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('json'),
              ),
            );
          } catch (error) {
            if (error instanceof RuntimeStartNotDispatched)
              return c.json(
                {
                  error: error.message,
                  start: { requestId: error.requestId, disposition: 'not-dispatched' as const },
                },
                409,
              );
            throw error;
          }
        }
        return c.json(
          await store.startExecution(
            c.req.param('id'),
            c.req.param('functionId'),
            c.req.valid('json'),
            c.get('runtimeClient'),
          ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/external',
      jsonBody(externalScriptRequestSchema),
      async (c) => {
        // This is an authenticated owner integration, not a new public grant or
        // an alias of the runtime function routes.
        if (c.get('principal').role !== 'owner') throw new StorageError('機能がありません。', 404);
        const { FUNCTION, ...input } = c.req.valid('json');
        const project = c.req.param('id');
        // Keep this request lane separate from a browser's pending Session image.
        // The authenticated prefix is unchanged so logout still drains both lanes.
        const client = c.get('runtimeClient') + ':external';
        const result = await store.startExecution(project, FUNCTION, input, client, true);
        if (result.status === 'completed')
          return c.json({
            // Do not echo the entire Map: XF000 starts with a copy of its input.
            RESULT: result.result?.RESULT ?? null,
            RETURN_CODE: result.result?.RETURN_CODE,
            commits: result.commits,
            diagnostics: result.errorDiagnostics,
          });
        if (result.status === 'waiting' || result.status === 'running') {
          await store.cancelExecution(project, result.id, client);
          throw new StorageError('外部実行は対話状態を返せません。', 422);
        }
        return c.json(
          { error: result.error ?? '外部実行を終了しました。', commits: result.commits },
          422,
        );
      },
    )
    .get('/api/projects/:id/execute/runs/:executionId/outputs/:outputId', (c) => {
      // Runtime uses the separately scoped and scanned presentation output.
      if (c.get('principal').role === 'runtime')
        throw new StorageError('出力ファイルが見つかりません。', 404);
      const output = store.executionOutput(
        c.req.param('id'),
        c.req.param('executionId'),
        c.req.param('outputId'),
        c.get('runtimeClient'),
      );
      c.header('Content-Type', output.mime);
      c.header(
        'Content-Disposition',
        output.mime === 'application/pdf'
          ? 'attachment; filename="' + output.name + '"'
          : 'attachment; filename="download.bin"; filename*=UTF-8\'\'' +
              encodeURIComponent(output.name),
      );
      c.header('Content-Length', String(output.bytes.length));
      return c.body(new Uint8Array(output.bytes).buffer);
    })
    .get('/api/projects/:id/execute/runs/:executionId', async (c, next) => {
      const principal = c.get('principal');
      // Static `runs` also matches a direct function with that exact ID. Let
      // its function route handle the request rather than interpreting its
      // operation name as a retained run selector.
      if (isRuntimeDirectRoute(principal, c.req.method, c.req.url)) return next();
      return c.json(
        principal.role === 'runtime'
          ? (
              await runtimePresentation.retained(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
              )
            ).execution
          : await store.awaitOwnerExecutionState(
              c.req.param('id'),
              c.req.param('executionId'),
              c.get('runtimeClient'),
            ),
      );
    })
    .post(
      '/api/projects/:id/execute/runs/:executionId/host-chooser',
      retainedJsonBody(
        z
          .object({
            stepId: z.string().max(128),
            field: z.string().max(128),
            path: z.string().max(2048).optional(),
            select: z.string().max(10000).optional(),
            filter: z.number().int().min(-1).max(1000).optional(),
          })
          .strict(),
      ),
      (c, next) => {
        const principal = c.get('principal');
        if (isRuntimeDirectRoute(principal, c.req.method, c.req.url)) return next();
        const { stepId, field, ...input } = c.req.valid('json');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.chooseHost(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
                stepId,
                field,
                input,
              )
            : store.chooseExecutionHost(
                c.req.param('id'),
                c.req.param('executionId'),
                stepId,
                field,
                input,
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/reply',
      async (c, next) => {
        const principal = c.get('principal');
        if (
          !store.sessionWorkspaceRootsEnabled ||
          isRuntimeDirectRoute(principal, c.req.method, c.req.url)
        )
          return next();
        if (c.get('logoutBlocked')?.())
          throw new StorageError('ログアウトのため実行を停止しました。', 409);
        c.get('checkSessionEnd')?.();
        const schema = z.union([
          retainedAggregateRemovalReplySchema,
          retainedAggregateRemovalRequestSchema,
          retainedAggregateCheckRequestSchema,
        ]);
        const body = await c.req.json().catch(() => undefined);
        if (executionReplySchema.safeParse(body).success && !schema.safeParse(body).success)
          return next();
        const parsed = schema.safeParse(body);
        if (c.get('logoutBlocked')?.())
          throw new StorageError('ログアウトのため実行を停止しました。', 409);
        c.get('checkSessionEnd')?.();
        if (!parsed.success) return c.json({ error: '入力内容を確認してください。' }, 422);
        const project = c.req.param('id');
        const run = c.req.param('executionId');
        const client = c.get('runtimeClient');
        const state =
          principal.role === 'runtime'
            ? await runtimePresentation.replyWorkspace(principal, project, client, run, parsed.data)
            : await store.replyWorkspaceAggregate(project, run, parsed.data, client);
        return c.json(state, state.checkpointConflict ? 409 : 200);
      },
      retainedJsonBody(executionReplySchema),
      async (c, next) => {
        const principal = c.get('principal');
        if (isRuntimeDirectRoute(principal, c.req.method, c.req.url)) return next();
        const state =
          principal.role === 'runtime'
            ? await runtimePresentation.reply(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
                c.req.valid('json'),
              )
            : await store.replyExecution(
                c.req.param('id'),
                c.req.param('executionId'),
                c.req.valid('json'),
                c.get('runtimeClient'),
              );
        return c.json(
          state,
          store.sessionWorkspaceRootsEnabled && state.checkpointConflict ? 409 : 200,
        );
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/checkpoint/retry',
      async (c, next) =>
        store.sessionWorkspaceRootsEnabled
          ? next()
          : c.json({ error: 'APIが見つかりません。' }, 404),
      retainedJsonBody(z.object({ checkpointId: z.uuid(), retryId: z.uuid() }).strict()),
      async (c) => {
        const principal = c.get('principal');
        const project = c.req.param('id');
        const run = c.req.param('executionId');
        const client = c.get('runtimeClient');
        const input = c.req.valid('json');
        const state =
          principal.role === 'runtime'
            ? await runtimePresentation.retryCheckpoint(principal, project, client, run, input)
            : await store.retryExecutionCheckpoint(project, run, input, client);
        return c.json(state, state.checkpointConflict ? 409 : 200);
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/timer/heartbeat',
      jsonBody(z.object({ generation: z.number().int().nonnegative() }).strict()),
      (c) => {
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.heartbeat(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
                c.req.valid('json').generation,
              )
            : store.renewTimer(
                c.req.param('id'),
                c.req.param('executionId'),
                c.req.valid('json').generation,
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/timer/stop',
      jsonBody(z.object({ generation: z.number().int().nonnegative() }).strict()),
      async (c) => {
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? await runtimePresentation.stopTimer(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
                c.req.valid('json').generation,
              )
            : await store.stopTimer(
                c.req.param('id'),
                c.req.param('executionId'),
                c.req.valid('json').generation,
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/output/excel',
      jsonBody(excelOutputSchema),
      (c) => {
        const principal = c.get('principal');
        const output =
          principal.role === 'runtime'
            ? runtimePresentation.excel(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
                c.req.valid('json'),
              )
            : store.outputExecutionExcel(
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
        const warnings = [...output.warnings];
        if (principal.role === 'owner') {
          try {
            store.retainExecutionOutput(
              c.req.param('id'),
              c.req.param('executionId'),
              principal.id,
              'Output.xlsx',
              output.bytes,
            );
          } catch {
            warnings.push('この出力は再ダウンロード用に保持できませんでした。');
          }
        }
        if (warnings.length)
          c.header('X-Xtea-Output-Warning', encodeURIComponent(warnings.join('\n')));
        return c.body(new Uint8Array(output.bytes));
      },
    )
    .post(
      '/api/projects/:id/execute/runs/:executionId/query',
      retainedJsonBody(executionQuerySchema),
      async (c, next) => {
        const principal = c.get('principal');
        if (isRuntimeDirectRoute(principal, c.req.method, c.req.url)) return next();
        const { stepId, query } = c.req.valid('json');
        if (store.sessionWorkspaceRootsEnabled) {
          const project = c.req.param('id');
          const client = c.get('runtimeClient');
          const run = c.req.param('executionId');
          const page =
            principal.role === 'runtime'
              ? await runtimePresentation.workspaceQuery(
                  principal,
                  project,
                  client,
                  run,
                  stepId,
                  query,
                )
              : await store.workspaceExecutionQuery(project, run, stepId, client).page(query);
          return c.json(page, 'kind' in page && page.kind === 'checkpoint-conflict' ? 409 : 200);
        }
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.query(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
                stepId,
                query,
              )
            : store.queryExecution(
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
      retainedJsonBody(
        z.object({}).strict(),
        (method, path) =>
          store.sessionWorkspaceRootsEnabled &&
          method === 'DELETE' &&
          path.endsWith('/execute/runs/records'),
      ),
      async (c, next) => {
        const principal = c.get('principal');
        if (
          isRuntimeDirectRoute(principal, c.req.method, c.req.url) ||
          (store.sessionWorkspaceRootsEnabled && c.req.param('executionId') === 'records')
        )
          return next();
        if (c.get('logoutBlocked')?.() && c.get('logoutCancel') !== c.req.param('executionId'))
          throw new StorageError('ログアウトのため実行を停止しました。', 409);
        return c.json(
          principal.role === 'runtime'
            ? await runtimePresentation.cancel(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('executionId'),
              )
            : await store.cancelExecution(
                c.req.param('id'),
                c.req.param('executionId'),
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .delete(
      '/api/projects/:id/execute/session',
      jsonBody(
        store.sessionWorkspaceRootsEnabled
          ? z.object({ discard: z.literal(true).optional() }).strict()
          : z.object({}).strict(),
      ),
      async (c) => {
        const input = c.req.valid('json');
        const client = c.get('runtimeClient');
        const project = c.req.param('id');
        if ('discard' in input && input.discard) {
          if (c.get('principal').role !== 'owner')
            return c.json({ error: 'この操作は許可されていません。' }, 403);
          const observed = z.uuid().safeParse(c.req.header('X-Xtea-Session-Id'));
          if (!client || !observed.success)
            return c.json({ error: '終了するセッションを確認できません。' }, 409);
          return c.json(await store.discardApplicationSession(project, client, observed.data));
        }
        if (!client && store.sessionWorkspaceRootsEnabled) {
          store.get(project);
          return c.json({ ended: true as const });
        }
        return c.json(await store.endApplicationSession(project, client));
      },
    )
    .post(
      '/api/projects/:id/execute/:functionId/aggregate',
      jsonBody(z.union([startExecutionSchema, recordValuesSchema])),
      async (c) => {
        const input = c.req.valid('json');
        const requestId = c.req.header('x-xtea-aggregate-open');
        const revisionHeader = c.req.header('x-xtea-definition-revision');
        const restoreChild = c.req.header('x-xtea-aggregate-restore');
        const frame = c.req.header('x-xtea-aggregate-owner');
        if (
          store.sessionWorkspaceRootsEnabled &&
          c.req.header('x-xtea-aggregate-step') !== undefined
        ) {
          if (
            typeof input.definitionRevision === 'number' ||
            requestId !== undefined ||
            revisionHeader !== undefined ||
            restoreChild !== undefined
          )
            throw new StorageError('一括編集の起動形式を確認してください。', 422);
          return (await retainedDirectAction(c, {
            action: 'reload',
            key: recordValuesSchema.parse(input),
          }))!;
        }
        if (typeof input.definitionRevision === 'number') {
          if (!store.sessionWorkspaceRootsEnabled)
            throw new StorageError('保持可能な一括編集の機能が見つかりません。', 404);
          if (
            requestId !== undefined ||
            revisionHeader !== undefined ||
            restoreChild !== undefined ||
            frame !== undefined
          )
            throw new StorageError('一括編集の起動形式を確認してください。', 422);
          return openRetainedAggregate(c, startExecutionSchema.parse(input));
        }
        const key = recordValuesSchema.parse(input);
        if (requestId !== undefined || revisionHeader !== undefined) {
          // Flat-key clients can migrate without changing the business-key body.
          // Selecting the retained protocol must never fall through to the sync frame.
          if (!store.sessionWorkspaceRootsEnabled)
            throw new StorageError('保持可能な一括編集の機能が見つかりません。', 404);
          const { project, fn } = workspaceAggregate(c);
          const launch = startExecutionSchema.safeParse({
            requestId,
            definitionRevision: /^[1-9]\d*$/.test(revisionHeader ?? '')
              ? Number(revisionHeader)
              : undefined,
            parameters: key,
          });
          if (!launch.success || restoreChild !== undefined || frame !== undefined)
            throw new StorageError('一括編集の起動IDと定義版を確認してください。', 422);
          const { document } = store.authorizationDefinition(project);
          const target = document.functions.find(
            (candidate) => candidate.id === fn && candidate.type === 'XF310',
          );
          const table = document.tables.find((candidate) => candidate.id === target?.table);
          if (!target || !table) throw new StorageError('一括編集の機能が見つかりません。', 404);
          const fields = target.headerKeys.length ? target.headerKeys : primaryKey(table);
          if (
            !fields.length ||
            Object.keys(key).length !== fields.length ||
            fields.some(
              (field) => !Object.hasOwn(key, field) || key[field] == null || key[field] === '',
            )
          )
            throw new StorageError('見出しキーをすべて指定してください。', 422);
          return openRetainedAggregate(c, launch.data);
        }
        if (store.sessionWorkspaceRootsEnabled) {
          const { project, client, fn, authorize } = workspaceAggregate(c);
          const runId =
            restoreChild === undefined
              ? store.lookupRetainedDirectAggregate(project, client, fn, key, frame)
              : undefined;
          if (runId) {
            const principal = c.get('principal');
            const execution =
              principal.role === 'runtime'
                ? (await runtimePresentation.retained(principal, project, client, runId)).execution
                : await store.awaitExecutionState(project, runId, client);
            return c.json(
              { kind: 'retained' as const, execution },
              execution.checkpointConflict ? 409 : 200,
            );
          }
          // A supplied owner is a binding, not permission to start a different
          // frame. The compatibility editor may open again after SAVE using
          // its exact ended registration, but a retired or foreign ID cannot
          // fall through to a fresh synchronous read.
          const restoring =
            restoreChild !== undefined ||
            (frame !== undefined && c.req.header('x-xtea-restore') === '1');
          const existing =
            frame !== undefined || restoring
              ? store.workspaceAggregate(project, client, fn)
              : undefined;
          if (
            (frame !== undefined && existing?.frameId !== frame) ||
            (restoreChild !== undefined && existing?.child()?.state.id !== restoreChild) ||
            (restoring && (!existing || existing.owner.ended))
          )
            throw new StorageError('表示された一括編集画面が見つかりません。', 404);
          const registered =
            existing && !existing.owner.ended
              ? existing
              : store.openWorkspaceAggregate(project, client, fn, key, authorize);
          return c.json({
            ...runtimeAggregatePresentation(
              registered.owner.offer(key),
              registered.document,
              registered.fn,
              definitionSecrets(registered.document),
            ),
            frameId: registered.frameId,
            directWrite: true as const,
          });
        }
        const registered = directAggregate(c);
        if (registered) {
          const offer = registered.owner.offer(key);
          return c.json({
            ...runtimeAggregatePresentation(
              offer,
              registered.document,
              registered.fn,
              definitionSecrets(registered.document),
            ),
            directWrite: true as const,
          });
        }
        requireDirectRegistration(c);
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.aggregate(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                key,
                c.req.header('x-xtea-restore') === '1',
              )
            : store.applicationAggregate(
                c.req.param('id'),
                c.req.param('functionId'),
                key,
                c.get('runtimeClient'),
                c.req.header('x-xtea-restore') === '1',
              ),
        );
      },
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
      async (c) => {
        const { key, revision, rows, ...row } = c.req.valid('json');
        const retained = await retainedDirectAction(c, { action: 'row', key, revision, rows, row });
        if (retained) return retained;
        const principal = c.get('principal');
        if (store.sessionWorkspaceRootsEnabled) {
          const { project, client, fn, entry } = workspaceAggregateOwner(c);
          const preview = () => entry.preview(c.req.valid('json'));
          return c.json(
            principal.role === 'runtime'
              ? runtimePresentation.workspaceAggregatePreview(
                  principal,
                  project,
                  client,
                  fn,
                  preview,
                )
              : preview(),
          );
        }
        guardUnportedAggregateOperation(c);
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.aggregatePreview(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('json'),
              )
            : store.previewAggregateRow(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('json'),
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/:functionId/aggregate/add',
      jsonBody(aggregateAdditionSchema),
      async (c) => {
        const input = c.req.valid('json');
        const retained = await retainedDirectAction(c, { action: 'add', input });
        if (retained) return retained;
        const workspace = store.sessionWorkspaceRootsEnabled
          ? workspaceAggregateOwner(c)
          : undefined;
        if (!workspace) guardUnportedAggregateOperation(c);
        const principal = c.get('principal');
        const attempt = z.uuid().safeParse(c.req.header('x-xtea-aggregate-attempt'));
        if (
          workspace &&
          (!attempt.success ||
            (input.action === 'prompt' && input.frameId !== workspace.entry.frameId))
        )
          throw new StorageError('行追加の操作IDまたは画面を確認してください。', 422);
        let claimed: DetachedRecoveryIntent | undefined;
        if (principal.role === 'runtime') {
          const record = runtimeSessions.detachedRecoveryRecord(principal);
          const startsChild = ['call', 'prompt'].includes(c.req.valid('json').action);
          if (!record && startsChild)
            return c.json({ error: '子処理の起動状況を確認してください。' }, 409);
          if (record) {
            if (
              !startsChild ||
              c.req.header('X-Xtea-Detached-Request') !== record.intent.attemptId ||
              record.intent.functionId !== c.req.param('functionId') ||
              runtimeSessions.sessionLifetime(principal) !== record.intent.lifetime ||
              !runtimeSessions.claimDetachedRecovery(principal, record.intent)
            )
              return c.json({ error: '前のセッションを確認してください。' }, 409);
            claimed = record.intent;
          }
        }
        const result = workspace
          ? principal.role === 'runtime'
            ? await runtimePresentation.workspaceAddition(
                principal,
                workspace.project,
                workspace.client,
                workspace.fn,
                () => workspace.entry.add(input, attempt.data!),
              )
            : await workspace.entry.add(input, attempt.data!)
          : principal.role === 'runtime'
            ? await runtimePresentation.aggregateAddition(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('json'),
              )
            : await store.aggregateAddition(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('json'),
                c.get('runtimeClient'),
              );
        if (
          claimed &&
          principal.role === 'runtime' &&
          result.child?.id &&
          !runtimeSessions.recordDetachedChild(
            principal,
            claimed,
            result.child.id,
            !['running', 'waiting'].includes(result.child.status),
          )
        )
          throw new StorageError('子処理の起動状況を確認できません。', 503);
        return c.json(result, workspace && result.child?.checkpointConflict ? 409 : 200);
      },
    )
    .post(
      '/api/projects/:id/execute/:functionId/aggregate/check',
      jsonBody(aggregateWriteSchema),
      async (c) => {
        const retained = await retainedDirectAction(c, {
          action: 'check',
          draft: c.req.valid('json'),
        });
        if (retained) return retained;
        const owned = ownedWrite(c, 'check', c.req.valid('json'));
        if (owned) return c.json(owned, owned.kind === 'checkpoint-conflict' ? 409 : 200);
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.aggregateWrite(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('json'),
                true,
              )
            : store.writeApplicationAggregate(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('json'),
                c.get('runtimeClient'),
                true,
              ),
        );
      },
    )
    .put(
      '/api/projects/:id/execute/:functionId/aggregate',
      jsonBody(aggregateWriteSchema),
      async (c) => {
        const retained = await retainedDirectAction(c, {
          action: 'save',
          draft: c.req.valid('json'),
        });
        if (retained) return retained;
        const owned = ownedWrite(c, 'save', c.req.valid('json'));
        if (owned) return c.json(owned, owned.kind === 'checkpoint-conflict' ? 409 : 200);
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.aggregateWrite(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('json'),
                false,
              )
            : store.writeApplicationAggregate(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('json'),
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .get(
      '/api/projects/:id/execute/:functionId/picker',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      async (c) => {
        const principal = c.get('principal');
        const handoff = store.runtimeReadAdmission(c.req.param('id'), c.get('runtimeClient'));
        if (handoff) {
          await handoff;
          if (principal.role === 'owner' && !ownerSessions.isCurrent(principal))
            throw new StorageError('認証セッションが終了しました。', 401);
        }
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.picker(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('query'),
              )
            : store.applicationPicker(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('query'),
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .get(
      '/api/projects/:id/execute/:functionId/records',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      async (c) => {
        const principal = c.get('principal');
        const query = c.req.valid('query');
        const project = c.req.param('id');
        const client = c.get('runtimeClient');
        const functionId = c.req.param('functionId');
        const lease =
          (c.req.method === 'GET' ||
            (store.sessionWorkspaceRootsEnabled && c.req.method === 'HEAD')) &&
          principal.role === 'owner' &&
          query.refresh
            ? options.directListBypass?.(project, client, functionId, query.refresh)
            : undefined;
        const operation = c.req.header('x-xtea-list-operation');
        // Owner HEAD has the same admitted read turn as GET; Hono suppresses
        // only the body. Runtime HEAD is denied upstream by the route policy.
        if (store.sessionWorkspaceRootsEnabled) {
          const retryId = c.req.header('x-xtea-list-retry');
          const checkpointId = c.req.header('x-xtea-list-checkpoint');
          if (
            (retryId !== undefined || checkpointId !== undefined) &&
            (!retryId || !checkpointId || !operation)
          )
            throw new StorageError('一覧の操作IDを確認してください。', 422);
          const retry = retryId && checkpointId ? { id: retryId, checkpointId } : undefined;
          const result = await runtimePresentation.workspaceList(
            principal,
            project,
            client,
            functionId,
            query,
            operation ?? randomUUID(),
            retry,
            () => {
              if (principal.role !== 'owner' || !ownerSessions.isCurrent(principal))
                throw new StorageError('認証セッションが終了しました。', 401);
            },
          );
          if (result) return 'kind' in result ? c.json(result, 409) : c.json(result);
        }
        if (lease) {
          if (lease.functionId !== functionId)
            throw new StorageError('一覧の機能が一致しません。', 409);
          const binding = JSON.stringify([
            principal.sessionKey,
            project,
            client,
            functionId,
            query.refresh,
          ]);
          const previous = bypassBindings.get(lease);
          if (previous === undefined) bypassBindings.set(lease, binding);
          let revoked = false;
          const authorizeDelivery = () => {
            if (
              revoked ||
              bypassBindings.get(lease) !== binding ||
              !ownerSessions.isCurrent(principal) ||
              c.req.raw.signal.aborted ||
              options.directListBypass?.(project, client, functionId, query.refresh!) !== lease
            ) {
              revoked = true;
              throw new StorageError('一覧の読取権限が終了しました。', 404);
            }
          };
          const result = await ownedListBypassPresentation(
            lease,
            query,
            operation ?? randomUUID(),
            authorizeDelivery,
          );
          return 'kind' in result ? c.json(result, 409) : c.json(result);
        }
        if (options.directListBypass && operation !== undefined)
          throw new StorageError('一覧の読取が登録されていません。', 404);
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.list(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('query'),
              )
            : store.applicationList(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('query'),
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .get(
      '/api/projects/:id/execute/:functionId/field-options',
      zValidator('query', z.object({ parameters: z.string().max(20000).optional() })),
      (c) => {
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.fieldOptions(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('query').parameters ?? '',
              )
            : store.applicationFieldOptions(
                c.req.param('id'),
                c.req.param('functionId'),
                c.get('runtimeClient'),
                c.req.valid('query').parameters,
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/:functionId/record',
      jsonBody(recordValuesSchema),
      async (c) => {
        const principal = c.get('principal');
        if (store.sessionWorkspaceRootsEnabled) {
          const project = c.req.param('id');
          const functionId = c.req.param('functionId');
          const client = c.get('runtimeClient');
          const applied = store.authorizationDefinition(project);
          if (
            applied.document.functions.some(
              (fn) => fn.id === functionId && ['XF200', 'XF300', 'XF310'].includes(fn.type),
            )
          ) {
            const authorize = () => {
              if (
                c.get('logoutBlocked')?.() ||
                !functions.authorize(principal, project, functionId, client)
              )
                throw new StorageError('この機能の実行は許可されていません。', 401);
            };
            const attempt = z
              .uuid()
              .safeParse(c.req.header('x-xtea-record-attempt') ?? randomUUID());
            const retry = c.req.header('x-xtea-record-retry');
            const checkpoint = c.req.header('x-xtea-record-checkpoint');
            const request = z
              .object({ retryId: z.uuid(), checkpointId: z.uuid() })
              .safeParse({ retryId: retry, checkpointId: checkpoint });
            if (
              !attempt.success ||
              ((retry !== undefined || checkpoint !== undefined) &&
                (!request.success || !c.req.header('x-xtea-record-attempt')))
            )
              throw new StorageError('単票の操作IDを確認してください。', 422);
            const run = () =>
              store
                .openWorkspaceDirectRecord(
                  project,
                  client,
                  functionId,
                  authorize,
                  applied.revision,
                  request.success,
                  attempt.data,
                )!
                .read(attempt.data, c.req.valid('json'), request.data);
            const result =
              principal.role === 'runtime'
                ? await runtimePresentation.workspaceRecord(
                    principal,
                    project,
                    client,
                    functionId,
                    run,
                  )
                : await run();
            if (result.kind === 'checkpoint-conflict')
              return c.json(
                {
                  kind: result.kind,
                  checkpointId: result.conflict.checkpoint.checkpointId,
                  error: '確定できませんでした。未確定の変更は保持されています。',
                },
                409,
              );
            if (result.kind === 'closed')
              return c.json(
                {
                  kind: result.kind,
                  ...(result.returnMap.RETURN_CODE === '99' && { returnCode: '99' }),
                },
                409,
              );
            return c.json(result.record);
          }
        }
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.record(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.valid('json'),
              )
            : store.applicationRecord(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.valid('json'),
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/:functionId/details/:detailId',
      jsonBody(detailQuerySchema),
      (c) => {
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.detail(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.param('detailId'),
                c.req.valid('json').key,
                c.req.valid('json').query,
              )
            : store.applicationDetail(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.param('detailId'),
                c.req.valid('json').key,
                c.req.valid('json').query,
                c.get('runtimeClient'),
              ),
        );
      },
    )
    .post(
      '/api/projects/:id/execute/:functionId/records',
      jsonBody(recordWriteSchema),
      async (c) => {
        const owned = await ownedRecord(c, 'create', c.req.valid('json'));
        if (owned) return owned;
        const principal = c.get('principal');
        const record =
          principal.role === 'runtime'
            ? runtimePresentation.writeRecord(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                'create',
                c.req.valid('json'),
              )
            : store.writeApplicationRecord(
                c.req.param('id'),
                c.req.param('functionId'),
                'create',
                c.req.valid('json'),
                c.get('runtimeClient'),
              );
        return c.json({ record }, 201);
      },
    )
    .put(
      '/api/projects/:id/execute/:functionId/records',
      jsonBody(recordWriteSchema),
      async (c) => {
        const owned = await ownedRecord(c, 'update', c.req.valid('json'));
        if (owned) return owned;
        const principal = c.get('principal');
        const record =
          principal.role === 'runtime'
            ? runtimePresentation.writeRecord(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                'update',
                c.req.valid('json'),
              )
            : store.writeApplicationRecord(
                c.req.param('id'),
                c.req.param('functionId'),
                'update',
                c.req.valid('json'),
                c.get('runtimeClient'),
              );
        return c.json({ record });
      },
    )
    .delete(
      '/api/projects/:id/execute/:functionId/records',
      jsonBody(recordWriteSchema),
      async (c) => {
        const owned = await ownedRecord(c, 'delete', c.req.valid('json'));
        if (owned) return owned;
        const principal = c.get('principal');
        if (principal.role === 'runtime')
          runtimePresentation.writeRecord(
            principal,
            c.req.param('id'),
            c.get('runtimeClient'),
            c.req.param('functionId'),
            'delete',
            c.req.valid('json'),
          );
        else
          store.writeApplicationRecord(
            c.req.param('id'),
            c.req.param('functionId'),
            'delete',
            c.req.valid('json'),
            c.get('runtimeClient'),
          );
        return c.json({ deleted: true as const });
      },
    )
    .get(
      '/api/projects/:id/execute/:functionId/references/:referenceId',
      zValidator('query', executeQuerySchema, (result, c) => {
        if (!result.success) return c.json({ error: '検索条件を確認してください。' }, 422);
      }),
      (c) => {
        const principal = c.get('principal');
        return c.json(
          principal.role === 'runtime'
            ? runtimePresentation.reference(
                principal,
                c.req.param('id'),
                c.get('runtimeClient'),
                c.req.param('functionId'),
                c.req.param('referenceId'),
                c.req.valid('query').search,
                c.req.valid('query').offset,
              )
            : store.applicationReference(
                c.req.param('id'),
                c.req.param('functionId'),
                c.req.param('referenceId'),
                c.req.valid('query').search,
                c.req.valid('query').offset,
                c.get('runtimeClient'),
              ),
        );
      },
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
