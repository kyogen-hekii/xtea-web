import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import {
  batchFields,
  directlyLaunchableFunctions,
  nativeBinaryType,
  recordFieldVisible,
  recordInput,
  resolveAsset,
  safeMenuHelpUrl,
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ProjectAsset,
  type ScreenField,
  type ScriptDialog,
} from '@xtea/model';
import { ProjectStore, StorageError } from '@xtea/storage';
import type { AuthEnvironment, AuthPrincipal } from './auth';
import { FunctionAuthority } from './function-authorization';
import { definitionSecrets, runtimePresentation, unsafeHelpUrl } from './runtime-presentation';
import { runtimeExecutionPresentation } from './runtime-execution-presentation';

const tag = (document: ModelDocument) =>
  createHash('sha256').update(JSON.stringify(document)).digest('hex');
const raster = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const missing = () => new StorageError('実行資料が見つかりません。', 404);

/** Reference authorization is necessary, but an explicitly linked asset may
 * itself repeat a configured password. Refuse obvious UTF-8/UTF-16 copies;
 * this is not a proof about compressed, encoded or transformed output bytes. */
function containsSecret(bytes: Buffer, secrets: readonly string[]) {
  return secrets.some((secret) => {
    const utf16le = Buffer.from(secret, 'utf16le');
    const utf16be = Buffer.from(utf16le).swap16();
    return [Buffer.from(secret, 'utf8'), utf16le, utf16be].some((pattern) =>
      bytes.includes(pattern),
    );
  });
}
function shareableAsset(asset: ProjectAsset, secrets: readonly string[]) {
  // Asset path/name are protocol identifiers, not credential provenance. Never
  // remove or rewrite them merely because a configured value is a substring.
  return !containsSecret(Buffer.from(asset.base64, 'base64'), secrets);
}

/** Interpret only actually rendered IMAGE controls. Lists/filters use FieldDisplay
 * or MetadataFilters rather than RecordInput; a TypeOptions token alone is not
 * authority. References, virtual fields and component precedence use the same
 * model resolvers as the UI. Unknown/ambiguous owners fail closed. */
export function hasImageScreen(document: ModelDocument, fn: ModelFunction, dialog?: ScriptDialog) {
  if (!dialog || ('functionId' in dialog && dialog.functionId !== fn.id)) return false;
  const image = (id: string, item: ScreenField, aggregate = false) => {
    if (!recordFieldVisible(item)) return false;
    const tables = document.tables.filter((table) => table.id === id);
    if (tables.length !== 1) return false;
    const table = tables[0]!;
    const separator = item.source.indexOf('.');
    const qualifier = separator < 0 ? table.id : item.source.slice(0, separator);
    if (
      qualifier !== table.id &&
      table.references.filter((ref) => (ref.alias || ref.target) === qualifier).length !== 1
    )
      return false;
    const resolved = sourceField(document, table, item.source);
    return (
      !!resolved &&
      document.tables.filter((candidate) => candidate.id === resolved.table.id).length === 1 &&
      resolved.table.fields.filter((candidate) => candidate.id === resolved.field.id).length ===
        1 &&
      !(
        resolved.table.id === document.attributes.UserTable &&
        resolved.field.id.toUpperCase() === 'TXPASSWORD'
      ) &&
      // AggregateEditor renders RecordInput only for native binary fields.
      (!aggregate || nativeBinaryType(resolved.field.type)) &&
      recordInput(resolved.field, item).kind === 'image'
    );
  };
  if (fn.type === 'XF200' && dialog.kind === 'record') {
    return fn.fields.some(
      (item) =>
        (item.tab === undefined || (fn.tabs ?? []).some((tab) => tab.id === item.tab)) &&
        dialog.controls[item.source]?.visible === true &&
        !dialog.recordLists?.[item.source] &&
        !dialog.choices[item.source] &&
        image(fn.table, item),
    );
  }
  if (fn.type === 'XF110' && dialog.kind === 'batch' && dialog.stage === 'edit') {
    const batch = dialog.batch;
    if (
      batch &&
      batchFields(document, fn).some(
        (item) =>
          !batch.lists?.[item.source] &&
          !batch.choices[item.source] &&
          image(fn.attributes.BatchTable ?? '', item),
      )
    )
      return true;
    return fn.columns.some(
      (item) =>
        image(fn.table, item) &&
        !dialog.choices[item.source] &&
        dialog.rows.slice(dialog.editOffset, dialog.editOffset + 50).some((row, offset) => {
          const index = dialog.editOffset + offset;
          return (
            !dialog.lists[index]?.[item.source] &&
            !row.fieldStates?.[item.source]?.valueList?.length
          );
        }),
    );
  }
  if (fn.type === 'XF310' && dialog.kind === 'aggregate') {
    if (
      fn.fields.some(
        (item) =>
          !dialog.choices.header[item.source] &&
          !dialog.snapshot.header.fieldStates?.[item.source]?.valueList?.length &&
          image(fn.table, item, true),
      )
    )
      return true;
    const detail = fn.details[0];
    if (!detail) return false;
    const drafts =
      dialog.input?.rows ??
      dialog.snapshot.rows.map((row) => ({ operation: 'update' as const, revision: row.revision }));
    return detail.columns.some(
      (item) =>
        image(detail.table, item, true) &&
        !dialog.choices.details[detail.id]?.[item.source] &&
        drafts.some((row) => {
          if (row.operation === 'delete') return false;
          const preview = 'rowId' in row && row.rowId ? dialog.previews[row.rowId] : undefined;
          const original =
            preview ?? dialog.snapshot.rows.find((item) => item.revision === row.revision);
          return !original?.fieldStates?.[item.source]?.valueList?.length;
        }),
    );
  }
  return false;
}

/** Internal service, separate from owner application/assets/workspace routes.
 * In CP2C1 admission denies runtime users before this service is called. */
export class RuntimePresentationService {
  private readonly imageKey = randomBytes(32);
  constructor(
    private readonly store: ProjectStore,
    private readonly authority: FunctionAuthority,
  ) {}

  private snapshot(principal: AuthPrincipal, project: string, client: string) {
    const scope =
      principal.role === 'runtime'
        ? this.authority.presentationScope(principal, project, client)
        : undefined;
    if (principal.role === 'runtime' && !scope) throw missing();
    // LoginScript can itself read a configured legacy credential table. Until
    // CP3 supplies the SQL/output guard, do not even open such a runtime.
    if (scope?.document.attributes.UserTable) throw missing();
    // The identity/grant check above happens before opening a runtime/session.
    const active = this.store.activeApplication(project, client);
    if (
      scope &&
      (scope.revision !== active.revision || scope.definitionTag !== tag(active.document))
    )
      throw missing();
    const document = scope?.document ?? active.document;
    const role =
      principal.role === 'runtime'
        ? { role: 'runtime' as const, menuGrant: scope!.menuGrant }
        : { role: 'owner' as const };
    let children: string[] = [];
    if (active.execution) {
      if (principal.role === 'runtime') {
        const frames = this.authority.presentationFrames(
          principal,
          project,
          client,
          active.execution.id,
        );
        if (!frames || frames[0] !== active.execution.functionId) throw missing();
        children = frames.slice(1);
      } else {
        const run = this.store.authorizationRun(project, active.execution.id, client);
        if (
          !run ||
          run.functionId !== active.execution.functionId ||
          run.revision !== active.revision ||
          run.definitionTag !== tag(document) ||
          run.frames.some((frame, index) => frame.depth !== index)
        )
          throw missing();
        children = run.frames.slice(1).map((frame) => frame.functionId);
      }
    }
    const presentation = runtimePresentation(
      document,
      active.revision,
      role,
      scope?.preload ?? active.preload,
      children,
    );
    if (principal.role === 'runtime') {
      const current = this.authority.presentationScope(principal, project, client);
      if (
        !current ||
        current.revision !== scope!.revision ||
        current.definitionTag !== scope!.definitionTag ||
        current.menuGrant !== scope!.menuGrant
      )
        throw missing();
    }
    return {
      document,
      scope,
      presentation: {
        ...presentation,
        ...(active.execution
          ? {
              execution: runtimeExecutionPresentation(
                active.execution,
                document,
                definitionSecrets(document),
              ),
            }
          : {}),
      },
    };
  }

  view(principal: AuthPrincipal, project: string, client: string) {
    return this.snapshot(principal, project, client).presentation;
  }

  private recheck(
    principal: AuthPrincipal,
    project: string,
    client: string,
    snapshot: ReturnType<RuntimePresentationService['snapshot']>,
  ) {
    if (principal.role !== 'runtime') return;
    const current = this.authority.presentationScope(principal, project, client);
    if (
      !current ||
      current.revision !== snapshot.scope?.revision ||
      current.definitionTag !== snapshot.scope.definitionTag ||
      current.menuGrant !== snapshot.scope.menuGrant
    )
      throw missing();
  }

  private retainedScope(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const scoped =
      principal.role === 'runtime'
        ? this.authority.presentationScope(principal, project, client)
        : undefined;
    if (principal.role === 'runtime' && !scoped) throw missing();
    const applied = scoped ?? this.store.authorizationDefinition(project);
    const definitionTag = scoped?.definitionTag ?? tag(applied.document);
    const run = this.store.authorizationRetainedRun(project, runId, client);
    if (
      !run ||
      run.revision !== applied.revision ||
      run.definitionTag !== definitionTag ||
      (principal.role === 'runtime' &&
        (!!applied.document.attributes.UserTable ||
          !directlyLaunchableFunctions(applied.document, {
            role: 'runtime',
            menuGrant: scoped!.menuGrant,
          }).has(run.functionId)))
    )
      throw missing();
    return {
      document: applied.document,
      revision: applied.revision,
      definitionTag,
      run,
      grant: scoped?.menuGrant,
    };
  }

  /** Own live/replayed reply and output IDs, separately from the owner raw run
   * API. Recheck the principal, root grant and applied bytes after any wait. */
  async retained(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.awaitExecutionState(project, runId, client);
    const after = this.retainedScope(principal, project, client, runId);
    if (
      state.id !== runId ||
      state.functionId !== before.run.functionId ||
      after.run.functionId !== before.run.functionId ||
      after.revision !== before.revision ||
      after.definitionTag !== before.definitionTag ||
      after.grant !== before.grant
    )
      throw missing();
    if (
      principal.role === 'runtime' &&
      state.pending?.dialog &&
      'functionId' in state.pending.dialog
    ) {
      const frames = this.authority.presentationFrames(principal, project, client, runId);
      if (!frames?.includes(state.pending.dialog.functionId)) throw missing();
    }
    return {
      execution: runtimeExecutionPresentation(
        state,
        before.document,
        definitionSecrets(before.document),
      ),
    };
  }

  output(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    outputId: string,
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const output = this.store.executionOutput(project, runId, outputId, client);
    const after = this.retainedScope(principal, project, client, runId);
    if (
      after.run.functionId !== before.run.functionId ||
      after.revision !== before.revision ||
      after.definitionTag !== before.definitionTag ||
      after.grant !== before.grant
    )
      throw missing();
    const secrets = definitionSecrets(before.document);
    if (containsSecret(Buffer.from(output.bytes), secrets)) throw missing();
    return output;
  }

  private menu(principal: AuthPrincipal, project: string, client: string, menuId: string) {
    const snapshot = this.snapshot(principal, project, client);
    const permitted = snapshot.presentation.menus.filter((item) => item.id === menuId);
    const menus = snapshot.document.menus.filter((item) => item.id === menuId);
    // Duplicate IDs cannot select an arbitrary help document, including under ALL.
    if (permitted.length !== 1 || menus.length !== 1 || !menus[0]!.helpUrl) throw missing();
    return { menu: menus[0]!, secrets: definitionSecrets(snapshot.document), snapshot };
  }

  help(principal: AuthPrincipal, project: string, client: string, menuId: string) {
    const { menu, secrets, snapshot } = this.menu(principal, project, client, menuId);
    const reference = menu.helpUrl!;
    const remote = safeMenuHelpUrl(reference);
    if (remote) {
      this.recheck(principal, project, client, snapshot);
      return unsafeHelpUrl(remote, secrets)
        ? { status: 'blocked' as const }
        : { status: 'external' as const, url: remote };
    }
    const resolved = this.store.resolveProjectAsset(project, reference);
    const available =
      resolved.status === 'resolved'
        ? shareableAsset(this.store.projectAsset(project, resolved.path), secrets)
        : false;
    this.recheck(principal, project, client, snapshot);
    return resolved.status === 'resolved'
      ? { status: available ? ('available' as const) : ('blocked' as const) }
      : { status: resolved.status };
  }

  helpFile(principal: AuthPrincipal, project: string, client: string, menuId: string) {
    const { menu, secrets, snapshot } = this.menu(principal, project, client, menuId);
    if (safeMenuHelpUrl(menu.helpUrl!)) throw missing();
    const resolved = this.store.resolveProjectAsset(project, menu.helpUrl!);
    if (resolved.status !== 'resolved') throw missing();
    const asset = this.store.projectAsset(project, resolved.path);
    this.recheck(principal, project, client, snapshot);
    if (!shareableAsset(asset, secrets)) throw missing();
    return asset;
  }

  /** A run ID is only a selector. Authority comes from the current authenticated
   * principal, exact project/tab/run and the actual live top frame. */
  private imageScope(principal: AuthPrincipal, project: string, client: string, runId: string) {
    if (!runId || !client.startsWith(`xtea-auth:${principal.sessionKey}:`)) throw missing();
    const scope =
      principal.role === 'runtime'
        ? this.authority.presentationScope(principal, project, client)
        : undefined;
    if (principal.role === 'runtime' && (!scope || scope.document.attributes.UserTable))
      throw missing();
    const applied = scope ?? this.store.authorizationDefinition(project);
    const definitionTag = scope?.definitionTag ?? tag(applied.document);
    const run = this.store.authorizationRun(project, runId, client);
    if (
      !run ||
      run.revision !== applied.revision ||
      run.definitionTag !== definitionTag ||
      !run.frames.length ||
      run.frames.some((frame, index) => frame.depth !== index)
    )
      throw missing();
    if (principal.role === 'runtime') {
      const frames = this.authority.presentationFrames(principal, project, client, runId);
      if (
        !frames ||
        frames.length !== run.frames.length ||
        frames.some((id, index) => id !== run.frames[index]?.functionId)
      )
        throw missing();
    }
    const frame = run.frames.at(-1)!;
    const functions = applied.document.functions.filter((fn) => fn.id === frame.functionId);
    const state = this.store.executionState(project, runId, client);
    const dialog = state.pending?.dialog;
    if (
      !['running', 'waiting'].includes(state.status) ||
      functions.length !== 1 ||
      (dialog && 'functionId' in dialog && dialog.functionId !== frame.functionId) ||
      !hasImageScreen(applied.document, functions[0]!, dialog)
    )
      throw missing();
    return {
      document: applied.document,
      revision: applied.revision,
      definitionTag,
      grant: scope?.menuGrant,
      frameId: frame.frameId,
      functionId: frame.functionId,
      runId,
    };
  }

  private imageAssets(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const before = this.imageScope(principal, project, client, runId);
    const secrets = definitionSecrets(before.document);
    const candidates = this.store
      .runtimeImageAssets(project, before.document.attributes.ImageFileFolder ?? '')
      .filter(({ asset }) => asset.kind === 'image');
    // A partial success would silently alter the promised category inventory.
    // If the defensive byte scan rejects any image, refuse the request instead.
    if (candidates.some(({ asset }) => !shareableAsset(asset, secrets)))
      throw new StorageError('画像を安全に表示できません。', 409);
    const after = this.imageScope(principal, project, client, runId);
    if (
      before.frameId !== after.frameId ||
      before.functionId !== after.functionId ||
      before.revision !== after.revision ||
      before.definitionTag !== after.definitionTag ||
      before.grant !== after.grant
    )
      throw missing();
    return { scope: after, candidates };
  }

  private imageToken(
    principal: AuthPrincipal,
    project: string,
    client: string,
    scope: ReturnType<RuntimePresentationService['imageScope']>,
    asset: ProjectAsset,
  ) {
    const content = createHash('sha256').update(asset.base64).digest('hex');
    return createHmac('sha256', this.imageKey)
      .update(
        JSON.stringify([
          principal.sessionKey,
          project,
          client,
          scope.runId,
          scope.frameId,
          scope.definitionTag,
          asset.path,
          asset.name,
          asset.mime,
          content,
        ]),
      )
      .digest('base64url');
  }

  private imagePreview(project: string, runId: string, token: string) {
    return `/api/projects/${encodeURIComponent(project)}/execute/presentation/images/download?run=${encodeURIComponent(runId)}&token=${token}`;
  }

  images(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const { scope, candidates } = this.imageAssets(principal, project, client, runId);
    return {
      images: candidates.map(({ asset, name }) => ({
        name,
        preview: this.imagePreview(
          project,
          runId,
          this.imageToken(principal, project, client, scope, asset),
        ),
      })),
    };
  }

  /** Existing record/virtual/stateless values can have an alternate safe spelling;
   * resolve them only within the current image-category candidates. */
  resolveImage(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    reference: string,
  ) {
    const { scope, candidates } = this.imageAssets(principal, project, client, runId);
    const resolved = resolveAsset(
      reference,
      candidates.map(({ asset }) => asset),
      scope.document.attributes.ImageFileFolder ?? '',
    );
    if (resolved.status !== 'resolved') throw missing();
    const item = candidates.find(({ asset }) => asset.path === resolved.path);
    if (!item) throw missing();
    return {
      preview: this.imagePreview(
        project,
        runId,
        this.imageToken(principal, project, client, scope, item.asset),
      ),
    };
  }

  imageFile(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    token: string,
  ) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw missing();
    const supplied = Buffer.from(token, 'ascii');
    const { scope, candidates } = this.imageAssets(principal, project, client, runId);
    const found = candidates.find(({ asset }) =>
      timingSafeEqual(
        supplied,
        Buffer.from(this.imageToken(principal, project, client, scope, asset), 'ascii'),
      ),
    );
    if (!found) throw missing();
    return found.asset;
  }
}

/** These endpoints are additive and are still behind owner-only admission. */
export function runtimePresentationRoutes(service: RuntimePresentationService) {
  return new Hono<{ Variables: AuthEnvironment['Variables'] & { runtimeClient: string } }>()
    .get('/api/projects/:id/execute/presentation', (c) =>
      c.json(service.view(c.get('principal'), c.req.param('id'), c.get('runtimeClient'))),
    )
    .get('/api/projects/:id/execute/runs/:executionId/presentation', async (c) =>
      c.json(
        await service.retained(
          c.get('principal'),
          c.req.param('id'),
          c.get('runtimeClient'),
          c.req.param('executionId'),
        ),
      ),
    )
    .get('/api/projects/:id/execute/runs/:executionId/presentation/outputs/:outputId', (c) => {
      const output = service.output(
        c.get('principal'),
        c.req.param('id'),
        c.get('runtimeClient'),
        c.req.param('executionId'),
        c.req.param('outputId'),
      );
      c.header('Content-Type', output.mime);
      c.header('Content-Disposition', 'attachment; filename="output.pdf"');
      c.header('Content-Length', String(output.bytes.length));
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(output.bytes).buffer);
    })
    .get('/api/projects/:id/execute/presentation/help', (c) =>
      c.json(
        service.help(
          c.get('principal'),
          c.req.param('id'),
          c.get('runtimeClient'),
          c.req.query('menu') ?? '',
        ),
      ),
    )
    .get('/api/projects/:id/execute/presentation/help/download', (c) => {
      const asset = service.helpFile(
        c.get('principal'),
        c.req.param('id'),
        c.get('runtimeClient'),
        c.req.query('menu') ?? '',
      );
      c.header('Content-Type', 'application/octet-stream');
      c.header('Content-Disposition', 'attachment; filename="help"');
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(Buffer.from(asset.base64, 'base64')));
    })
    .get('/api/projects/:id/execute/presentation/images', (c) =>
      c.json(
        service.images(
          c.get('principal'),
          c.req.param('id'),
          c.get('runtimeClient'),
          c.req.query('run') ?? '',
        ),
      ),
    )
    .get('/api/projects/:id/execute/presentation/images/resolve', (c) =>
      c.json(
        service.resolveImage(
          c.get('principal'),
          c.req.param('id'),
          c.get('runtimeClient'),
          c.req.query('run') ?? '',
          c.req.query('reference') ?? '',
        ),
      ),
    )
    .get('/api/projects/:id/execute/presentation/images/download', (c) => {
      const asset = service.imageFile(
        c.get('principal'),
        c.req.param('id'),
        c.get('runtimeClient'),
        c.req.query('run') ?? '',
        c.req.query('token') ?? '',
      );
      // Older migrated image-category entries can have unsupported active MIME
      // types. Keep them selectable/downloadable, but never render them here.
      c.header('Content-Type', raster.has(asset.mime) ? asset.mime : 'application/octet-stream');
      c.header('Content-Disposition', 'attachment; filename="image"');
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(Buffer.from(asset.base64, 'base64')));
    });
}
