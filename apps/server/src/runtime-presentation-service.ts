import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Hono } from 'hono';
import {
  batchFields,
  directlyLaunchableFunctions,
  newTable,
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
  type ExecutionState,
  type AppRecord,
} from '@xtea/model';
import { ProjectStore, StorageError, type SyncRecordOutcome } from '@xtea/storage';
import type { AuthEnvironment, AuthPrincipal } from './auth';
import { FunctionAuthority } from './function-authorization';
import { HelpDocuments } from './help-documents';
import { isRuntimeDirectRoute } from './runtime-route-policy';
import {
  definitionSecrets,
  runtimeDisplayText,
  runtimePresentation,
  unsafeHelpUrl,
} from './runtime-presentation';
import {
  runtimeAggregateAdditionPresentation,
  runtimeAggregatePresentation,
  runtimeAggregatePreviewPresentation,
  runtimeExecutionPagePresentation,
  runtimeExecutionPresentation,
  borrowedRemovalPresentation,
  runtimeFieldOptionsPresentation,
} from './runtime-execution-presentation';

const tag = (document: ModelDocument) =>
  createHash('sha256').update(JSON.stringify(document)).digest('hex');
const raster = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const missing = () => new StorageError('実行資料が見つかりません。', 404);

/** Reference authorization is necessary, but an explicitly linked asset may
 * itself repeat a configured password. Refuse obvious UTF-8/UTF-16 copies;
 * this is not a proof about compressed, encoded or transformed output bytes. */
export function containsSecret(bytes: Buffer, secrets: readonly string[]) {
  return secrets.some((secret) => {
    const utf16le = Buffer.from(secret, 'utf16le');
    const utf16be = Buffer.from(utf16le).swap16();
    return [Buffer.from(secret, 'utf8'), utf16le, utf16be].some((pattern) =>
      bytes.includes(pattern),
    );
  });
}
/** JSON escaping is transport encoding, not redaction: inspect decoded strings. */
export function containsSecretStrings(value: unknown, secrets: readonly string[]): boolean {
  if (typeof value === 'string') return secrets.some((secret) => value.includes(secret));
  if (Array.isArray(value)) return value.some((item) => containsSecretStrings(item, secrets));
  return (
    !!value &&
    typeof value === 'object' &&
    Object.values(value).some((item) => containsSecretStrings(item, secrets))
  );
}
export function hostChooserPresentation(
  result: ReturnType<ProjectStore['chooseExecutionHost']>,
  secrets: readonly string[],
) {
  if (containsSecretStrings(result, secrets)) throw missing();
  return result;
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
  const image = (id: string, item: ScreenField) => {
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
          image(fn.table, item),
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
        image(detail.table, item) &&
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

/** Only this specific attempt was refused before calling the execution store.
 * This does not attest to any earlier attempt with the same request ID. */
export class RuntimeStartNotDispatched extends Error {
  constructor(readonly requestId: string) {
    super('実行定義が変更されています。再読み込みしてください。');
  }
}

/** Internal service, separate from owner application/assets/workspace routes.
 * In CP2C1 admission denies runtime users before this service is called. */
type OwnedListBypass = ReturnType<ProjectStore['openApplicationListBypassOnOwner']>;

/** Private owner-only transport. Never send the live Maps, graph or internal
 * diagnostics through the public records response. */
export async function ownedListBypassPresentation(
  lease: OwnedListBypass,
  {
    refresh: _refresh,
    remember: _remember,
    ...query
  }: Parameters<ProjectStore['applicationList']>[2],
  operationId: string,
  authorizeDelivery: () => void,
) {
  const result = await lease.query(query, operationId, authorizeDelivery);
  authorizeDelivery();
  return result.kind === 'page'
    ? result.page
    : {
        kind: 'closed' as const,
        error: '一覧の読取が終了しました。再検索してください。',
      };
}

export class RuntimePresentationService {
  private readonly imageKey = randomBytes(32);
  private readonly helpDocuments: HelpDocuments;
  constructor(
    private readonly store: ProjectStore,
    private readonly authority: FunctionAuthority,
  ) {
    this.helpDocuments = new HelpDocuments(store);
  }

  private directScope(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
  ) {
    if (
      principal.role !== 'runtime' ||
      !this.authority.authorize(principal, project, functionId, client)
    )
      throw missing();
    const scope = this.authority.presentationScope(principal, project, client);
    if (!scope) throw missing();
    const functions = scope.document.functions.filter((fn) => fn.id === functionId);
    if (functions.length !== 1) throw missing();
    return { ...scope, fn: functions[0]! };
  }

  private sameDirect(
    before: ReturnType<RuntimePresentationService['directScope']>,
    after: ReturnType<RuntimePresentationService['directScope']>,
  ) {
    return (
      before.revision === after.revision &&
      before.definitionTag === after.definitionTag &&
      before.menuGrant === after.menuGrant &&
      before.fn.id === after.fn.id
    );
  }

  private directOperation<T>(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    action: (scope: ReturnType<RuntimePresentationService['directScope']>) => T,
  ) {
    const before = this.directScope(principal, project, client, functionId);
    const result = action(before);
    const after = this.directScope(principal, project, client, functionId);
    if (!this.sameDirect(before, after)) throw missing();
    return { result, before };
  }

  private async directOperationAsync<T>(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    action: (scope: ReturnType<RuntimePresentationService['directScope']>) => Promise<T>,
  ) {
    const before = this.directScope(principal, project, client, functionId);
    const result = await action(before);
    const after = this.directScope(principal, project, client, functionId);
    if (!this.sameDirect(before, after)) throw missing();
    return { result, before };
  }

  private directRecord(
    record: AppRecord,
    before: ReturnType<RuntimePresentationService['directScope']>,
    table: string,
  ) {
    return runtimeExecutionPagePresentation(
      { records: [record], total: 1, offset: 0, limit: 1 },
      before.document,
      table,
      definitionSecrets(before.document),
    ).records[0]!;
  }

  async workspaceList(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    query: Parameters<ProjectStore['applicationList']>[2],
    operation: string,
    retry: { id: string; checkpointId: string } | undefined,
    authorizeOwner: () => void,
  ) {
    const runtime = principal.role === 'runtime' ? principal : undefined;
    const before = runtime ? this.directScope(runtime, project, client, functionId) : undefined;
    const authorize = () => {
      if (!runtime || !before) authorizeOwner();
      else if (!this.authority.recheckDirectScope(runtime, project, client, functionId, before))
        throw missing();
    };
    const result = await this.store.applicationWorkspaceList(
      project,
      client,
      functionId,
      query,
      operation,
      retry,
      authorize,
    );
    if (!result) return;
    if (
      runtime &&
      !this.sameDirect(before!, this.directScope(runtime, project, client, functionId))
    )
      throw missing();
    if (result.kind === 'checkpoint-conflict')
      return {
        ...result,
        error: '確定できませんでした。未確定の変更は保持されています。',
      };
    if (result.kind === 'closed')
      return { kind: 'closed' as const, error: '一覧の読取が終了しました。再検索してください。' };
    return before
      ? runtimeExecutionPagePresentation(
          result.page,
          before.document,
          before.fn.table,
          definitionSecrets(before.document),
        )
      : result.page;
  }

  list(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    query: Parameters<ProjectStore['applicationList']>[2],
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.applicationList(project, functionId, query, client),
    );
    return runtimeExecutionPagePresentation(
      result,
      before.document,
      before.fn.table,
      definitionSecrets(before.document),
    );
  }

  picker(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    query: Parameters<ProjectStore['applicationPicker']>[2],
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.applicationPicker(project, functionId, query, client),
    );
    return runtimeExecutionPagePresentation(
      result,
      before.document,
      before.fn.table,
      definitionSecrets(before.document),
    );
  }

  record(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    key: Parameters<ProjectStore['applicationRecord']>[2],
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.applicationRecord(project, functionId, key, client),
    );
    return this.directRecord(result, before, before.fn.table);
  }

  async workspaceRecord(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    action: () => ReturnType<
      NonNullable<ReturnType<ProjectStore['openWorkspaceDirectRecord']>>['read']
    >,
  ) {
    const { result, before } = await this.directOperationAsync(
      principal,
      project,
      client,
      functionId,
      (scope) => {
        if (!['XF200', 'XF300', 'XF310'].includes(scope.fn.type)) throw missing();
        return action();
      },
    );
    if (result.kind !== 'read') return result;
    return { ...result, record: this.directRecord(result.record, before, before.fn.table) };
  }

  fieldOptions(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    parameters: string,
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.applicationFieldOptions(project, functionId, client, parameters),
    );
    return runtimeFieldOptionsPresentation(
      result,
      before.document,
      before.fn,
      definitionSecrets(before.document),
    );
  }

  detail(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    detailId: string,
    key: Parameters<ProjectStore['applicationDetail']>[3],
    query: Parameters<ProjectStore['applicationDetail']>[4],
  ) {
    let table = '';
    const { result, before } = this.directOperation(
      principal,
      project,
      client,
      functionId,
      (scope) => {
        const details = scope.fn.details.filter((detail) => detail.id === detailId);
        if (
          details.length !== 1 ||
          scope.document.tables.filter((item) => item.id === details[0]!.table).length !== 1
        )
          throw missing();
        table = details[0]!.table;
        return this.store.applicationDetail(project, functionId, detailId, key, query, client);
      },
    );
    return runtimeExecutionPagePresentation(
      result,
      before.document,
      table,
      definitionSecrets(before.document),
    );
  }

  writeRecord(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    operation: Parameters<ProjectStore['writeApplicationRecord']>[2],
    input: Parameters<ProjectStore['writeApplicationRecord']>[3],
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.writeApplicationRecord(project, functionId, operation, input, client),
    );
    return result ? this.directRecord(result, before, before.fn.table) : null;
  }

  async writeRecordOnOwner(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    revision: number,
    action: () => Promise<SyncRecordOutcome>,
  ) {
    const { result, before } = await this.directOperationAsync(
      principal,
      project,
      client,
      functionId,
      (scope) => {
        if (scope.revision !== revision || scope.fn.type !== 'XF200') throw missing();
        return action();
      },
    );
    if (result.kind !== 'action' || result.value.kind !== 'written' || !result.value.record)
      return result;
    return {
      ...result,
      value: {
        ...result.value,
        record: this.directRecord(result.value.record, before, before.fn.table),
      },
    };
  }

  private aggregateChild(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    child: ExecutionState,
  ) {
    const before = this.retainedScope(principal, project, client, child.id);
    if (!before.run.aggregateOwned || before.run.authorityRoot !== functionId) throw missing();
    return this.projectRetained(principal, project, client, child.id, child, before);
  }

  aggregate(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    key: Parameters<ProjectStore['applicationAggregate']>[2],
    restore = false,
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.applicationAggregate(project, functionId, key, client, restore),
    );
    const projected = runtimeAggregatePresentation(
      result,
      before.document,
      before.fn,
      definitionSecrets(before.document),
    );
    if (result.rowAddition?.child && projected.rowAddition)
      projected.rowAddition.child = this.aggregateChild(
        principal,
        project,
        client,
        functionId,
        result.rowAddition.child,
      );
    return projected;
  }

  workspaceAggregatePreview(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    preview: () => ReturnType<ProjectStore['previewAggregateRow']>,
  ) {
    const { before, result } = this.directOperation(
      principal,
      project,
      client,
      functionId,
      preview,
    );
    return runtimeAggregatePreviewPresentation(
      result,
      before.document,
      before.fn,
      definitionSecrets(before.document),
    );
  }

  aggregatePreview(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    input: Parameters<ProjectStore['previewAggregateRow']>[2],
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      this.store.previewAggregateRow(project, functionId, input, client),
    );
    return runtimeAggregatePreviewPresentation(
      result,
      before.document,
      before.fn,
      definitionSecrets(before.document),
    );
  }

  async workspaceAddition(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    action: () => ReturnType<ProjectStore['aggregateAddition']>,
  ) {
    const { result, before } = await this.directOperationAsync(
      principal,
      project,
      client,
      functionId,
      action,
    );
    const projected = runtimeAggregateAdditionPresentation(
      result,
      before.document,
      before.fn,
      definitionSecrets(before.document),
    );
    if (result.child)
      projected.child = this.aggregateChild(principal, project, client, functionId, result.child);
    return projected;
  }

  async aggregateAddition(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    input: Parameters<ProjectStore['aggregateAddition']>[2],
  ) {
    const { result, before } = await this.directOperationAsync(
      principal,
      project,
      client,
      functionId,
      () => this.store.aggregateAddition(project, functionId, input, client),
    );
    const projected = runtimeAggregateAdditionPresentation(
      result,
      before.document,
      before.fn,
      definitionSecrets(before.document),
    );
    if (result.child)
      projected.child = this.aggregateChild(principal, project, client, functionId, result.child);
    return projected;
  }

  aggregateWrite(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    input: Parameters<ProjectStore['writeApplicationAggregate']>[2],
    checkOnly: boolean,
  ) {
    const { result, before } = this.directOperation(principal, project, client, functionId, () =>
      checkOnly
        ? this.store.writeApplicationAggregate(project, functionId, input, client, true)
        : this.store.writeApplicationAggregate(project, functionId, input, client),
    );
    if ('checked' in result) return { checked: true as const };
    const projected = this.directRecord(
      { key: result.key, revision: '', values: {} },
      before,
      before.fn.table,
    );
    return { key: projected.key, updated: true as const };
  }

  private snapshot(principal: AuthPrincipal, project: string, client: string) {
    const scope =
      principal.role === 'runtime'
        ? this.authority.presentationScope(principal, project, client)
        : undefined;
    if (principal.role === 'runtime' && !scope) throw missing();
    // Storage installs the persistent credential SQL policy before LoginScript.
    // Credential-source reads are denied before bytes can reach VM/output.
    // The identity/grant check above happens before opening a runtime/session.
    const active = this.store.activeApplication(project, client, principal.role === 'runtime');
    if (
      scope &&
      (scope.revision !== active.revision || scope.definitionTag !== tag(active.document))
    )
      throw missing();
    const document = scope?.document ?? active.document;
    const presentRun = this.store.sessionWorkspaceRootsEnabled
      ? borrowedRemovalPresentation
      : runtimeExecutionPresentation;
    const role =
      principal.role === 'runtime'
        ? { role: 'runtime' as const, menuGrant: scope!.menuGrant }
        : { role: 'owner' as const };
    let children: string[] = [];
    let aggregateRestore: ExecutionState['aggregateOwner'];
    let aggregateRestoreRunId: string | undefined;
    if (!active.execution && principal.role === 'runtime') {
      const terminal = this.store.terminalAggregateRestore(project, client);
      if (terminal) {
        if (terminal.revision !== active.revision || terminal.definitionTag !== tag(document))
          throw missing();
        const projected = runtimeExecutionPresentation(
          terminal.execution,
          document,
          definitionSecrets(document),
        );
        if (
          !projected.aggregateOwner ||
          !this.authority.authorize(principal, project, projected.aggregateOwner.functionId, client)
        )
          throw missing();
        aggregateRestore = projected.aggregateOwner;
        if (this.store.sessionWorkspaceRootsEnabled) aggregateRestoreRunId = projected.id;
      }
    }
    if (active.execution) {
      if (principal.role === 'runtime') {
        const frames = this.authority.presentationFrames(
          principal,
          project,
          client,
          active.execution.id,
        );
        const run = this.store.authorizationRun(project, active.execution.id, client);
        if (
          !frames ||
          !run ||
          frames[0] !== active.execution.functionId ||
          !!run.aggregateOwner !== !!active.execution.aggregateOwner ||
          (run.aggregateOwner &&
            run.aggregateOwner.functionId !== active.execution.aggregateOwner?.functionId)
        )
          throw missing();
        children = run.aggregateOwner ? frames : frames.slice(1);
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
        children = run.frames.slice(run.aggregateOwner ? 0 : 1).map((frame) => frame.functionId);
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
        ...(aggregateRestore ? { aggregateRestore } : {}),
        ...(aggregateRestoreRunId ? { aggregateRestoreRunId } : {}),
        ...(this.store.sessionWorkspaceRootsEnabled && { retainedAggregateOpen: true as const }),
        ...(active.execution
          ? {
              execution: presentRun(active.execution, document, definitionSecrets(document)),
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
        !directlyLaunchableFunctions(applied.document, {
          role: 'runtime',
          menuGrant: scoped!.menuGrant,
        }).has(run.authorityRoot))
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

  /** For a pre-cookie runtime route guard: a guessed run ID never allocates a
   * namespace and is not an authority in its own right. */
  requireRetained(principal: AuthPrincipal, project: string, client: string, runId: string) {
    this.retainedScope(principal, project, client, runId);
  }

  private sameRetained(
    before: ReturnType<RuntimePresentationService['retainedScope']>,
    after: ReturnType<RuntimePresentationService['retainedScope']>,
  ) {
    return (
      after.run.functionId === before.run.functionId &&
      after.run.authorityRoot === before.run.authorityRoot &&
      after.run.aggregateOwned === before.run.aggregateOwned &&
      after.revision === before.revision &&
      after.definitionTag === before.definitionTag &&
      after.grant === before.grant
    );
  }

  private projectRetained(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    state: ExecutionState,
    before: ReturnType<RuntimePresentationService['retainedScope']>,
    allowConflictReplay = false,
    checkpointRetry = false,
  ) {
    const after = this.retainedScope(principal, project, client, runId);
    if (
      state.id !== runId ||
      state.functionId !== before.run.functionId ||
      !this.sameRetained(before, after)
    )
      throw missing();
    if (principal.role === 'runtime') {
      // A replayed reply can be a legitimate cached result for a prior step,
      // but it is not authority to present a screen after the run has advanced.
      // Compare with the owning server run after the awaited operation.
      const historicalConflict =
        allowConflictReplay &&
        state.checkpointConflict &&
        state.status === 'waiting' &&
        !state.pending &&
        !state.result &&
        !state.outputs;
      const advanced =
        state.sequence !== after.run.sequence ||
        state.status !== after.run.status ||
        state.pending?.stepId !== after.run.pendingStep;
      if (advanced && !historicalConflict) {
        if (
          !checkpointRetry ||
          state.commits < 1 ||
          state.sequence === undefined ||
          after.run.sequence === undefined ||
          state.sequence >= after.run.sequence
        )
          throw missing();
        // The exact retry still acknowledges the accepted checkpoint. Its old
        // screen, Maps and frame-scoped capabilities are not transferable.
        state = {
          id: state.id,
          functionId: state.functionId,
          status: state.status,
          sequence: state.sequence,
          commits: state.commits,
          logs: [],
        };
      }
      if (state.pending?.dialog && 'functionId' in state.pending.dialog) {
        const frames = this.authority.presentationFrames(principal, project, client, runId);
        if (frames?.at(-1) !== state.pending.dialog.functionId) throw missing();
      }
    }
    const present = this.store.sessionWorkspaceRootsEnabled
      ? borrowedRemovalPresentation
      : runtimeExecutionPresentation;
    const secrets = definitionSecrets(before.document);
    // Seal only the currently admitted terminal delivery, before the user has
    // to open any download. Replays still use the same run/output identity.
    if (principal.role === 'runtime' && state.status === 'completed') {
      for (const item of state.outputs ?? []) {
        try {
          const file = this.store.executionOutput(project, runId, item.id, client);
          if (file.mime === 'application/pdf' && !containsSecret(Buffer.from(file.bytes), secrets))
            this.retainRuntimeOutput(
              principal,
              project,
              runId,
              after,
              file.name,
              file.bytes,
              item.id,
            );
        } catch {
          // Retention is supplementary and must not change the settled transaction.
        }
      }
    }
    return present(state, before.document, secrets);
  }

  progress(principal: AuthPrincipal, project: string, client: string, runId: string) {
    this.retainedScope(principal, project, client, runId);
    // Only counters go over the polling channel; script-authored text and nested
    // function names are not needed to convey the current count.
    return this.store.executionProgress(project, runId, client).map(({ frameId, max, value }) => ({
      frameId,
      functionId: '',
      text: '',
      max,
      value,
    }));
  }

  /** Own live/replayed reply and output IDs, separately from the owner raw run
   * API. Recheck the principal, root grant and applied bytes after any wait. */
  async retained(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.awaitExecutionState(project, runId, client);
    return { execution: this.projectRetained(principal, project, client, runId, state, before) };
  }

  /** Trusted adapters for eventual runtime routes. These are deliberately not
   * mounted while admission is closed. Authorization precedes LoginScript and
   * execution; all returned states use the same explicit projection as retained. */
  async start(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    input: Parameters<ProjectStore['startExecution']>[2],
    retainedAggregate = false,
  ) {
    if (
      principal.role !== 'runtime' ||
      !this.authority.authorize(principal, project, functionId, client)
    )
      throw missing();
    const scope = this.authority.presentationScope(principal, project, client);
    if (!scope) throw missing();
    // The scope lookup is read-only; in particular, no runtime session or
    // LoginScript has opened. No other 4xx is evidence of non-dispatch.
    if (input.definitionRevision !== scope.revision)
      throw new RuntimeStartNotDispatched(input.requestId);
    const state = await this.store.startExecution(
      project,
      functionId,
      input,
      client,
      false,
      retainedAggregate,
    );
    const before = this.retainedScope(principal, project, client, state.id);
    if (
      before.run.functionId !== functionId ||
      before.run.authorityRoot !== functionId ||
      before.run.aggregateOwned ||
      before.revision !== scope.revision ||
      before.definitionTag !== scope.definitionTag ||
      before.grant !== scope.menuGrant
    )
      throw missing();
    return this.projectRetained(principal, project, client, state.id, state, before, true);
  }

  chooseHost(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    stepId: string,
    field: string,
    input: Parameters<ProjectStore['chooseExecutionHost']>[4],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const result = this.store.chooseExecutionHost(project, runId, stepId, field, input, client);
    // A canonical host path cannot be redacted into a different path.
    return hostChooserPresentation(result, definitionSecrets(before.document));
  }

  async reply(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    input: Parameters<ProjectStore['replyExecution']>[2],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.replyExecution(project, runId, input, client);
    return this.projectRetained(principal, project, client, runId, state, before, true);
  }

  async writeRetainedDirectAggregate(
    principal: AuthPrincipal,
    project: string,
    client: string,
    fn: string,
    runId: string,
    attempt: string,
    input: Parameters<ProjectStore['writeRetainedDirectAggregate']>[4],
    retry: Parameters<ProjectStore['writeRetainedDirectAggregate']>[5],
    recoverOnly = false,
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    if (
      before.run.authorityRoot !== fn ||
      before.run.functionId !== fn ||
      before.run.aggregateOwned
    )
      throw missing();
    const state = await this.store.writeRetainedDirectAggregate(
      project,
      fn,
      runId,
      attempt,
      input,
      retry,
      client,
      recoverOnly,
    );
    return this.projectRetained(principal, project, client, runId, state, before, true, !!retry);
  }

  async replyWorkspace(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    input: Parameters<ProjectStore['replyWorkspaceAggregate']>[2],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.replyWorkspaceAggregate(project, runId, input, client);
    return this.projectRetained(principal, project, client, runId, state, before, true);
  }

  async retryCheckpoint(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    input: Parameters<ProjectStore['retryExecutionCheckpoint']>[2],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.retryExecutionCheckpoint(project, runId, input, client);
    return this.projectRetained(principal, project, client, runId, state, before, true, true);
  }

  async cancel(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.cancelExecution(project, runId, client);
    return this.projectRetained(principal, project, client, runId, state, before);
  }

  heartbeat(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    generation: number,
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = this.store.renewTimer(project, runId, generation, client);
    return this.projectRetained(principal, project, client, runId, state, before);
  }

  async stopTimer(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    generation: number,
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = await this.store.stopTimer(project, runId, generation, client);
    return this.projectRetained(principal, project, client, runId, state, before);
  }

  /** Reference result metadata previously contained full table definitions and
   * scripts. Return only rendering/relationship data and explicit record DTOs. */
  reference(
    principal: AuthPrincipal,
    project: string,
    client: string,
    functionId: string,
    referenceId: string,
    search: string,
    offset: number,
  ) {
    const before = this.directScope(principal, project, client, functionId);
    const source = before.document.tables.filter((table) => table.id === before.fn.table);
    const refs =
      source.length === 1 ? source[0]!.references.filter((ref) => ref.id === referenceId) : [];
    const targets =
      refs.length === 1
        ? before.document.tables.filter((table) => table.id === refs[0]!.target)
        : [];
    if (refs.length !== 1 || targets.length !== 1) throw missing();
    const target = targets[0]!,
      ref = refs[0]!;
    const result = this.store.applicationReference(
      project,
      functionId,
      referenceId,
      search,
      offset,
      client,
    );
    const after = this.directScope(principal, project, client, functionId);
    if (
      !this.sameDirect(before, after) ||
      result.table.id !== target.id ||
      result.reference.id !== ref.id
    )
      throw missing();
    const secrets = definitionSecrets(before.document);
    const text = (value: string) => runtimeDisplayText(value, secrets);
    const attrs = (source: Record<string, string>, names: readonly string[]) =>
      Object.fromEntries(
        names.flatMap((name) => (source[name] === undefined ? [] : [[name, source[name]!]])),
      );
    const table = {
      ...newTable(target.id, text(target.name)),
      fields: target.fields
        .filter((field) => result.table.fields.some((selected) => selected.id === field.id))
        .map((field) => ({
          id: field.id,
          name: text(field.name),
          description: text(field.description),
          type: field.type,
          size: field.size,
          scale: field.scale,
          nullable: field.nullable,
          virtual: field.virtual,
          attributes: attrs(field.attributes, [
            'TypeOptions',
            'ByteaTypeField',
            'EditCode',
            'ColumnName',
          ]),
        })),
      keys: target.keys
        .filter((key) => key.type === 'PK')
        .map((key) => ({ type: key.type, fields: [...key.fields] })),
      attributes: attrs(target.attributes, ['DetailRowNumberAuto']),
    };
    const reference = {
      id: ref.id,
      target: ref.target,
      alias: ref.alias,
      fields: [...ref.fields],
      targetFields: [...ref.targetFields],
      displayFields: [...ref.displayFields],
      enforce: ref.enforce,
      attributes: {},
    };
    const page = runtimeExecutionPagePresentation(
      { records: result.records, total: result.total, offset: result.offset, limit: 50 },
      before.document,
      target.id,
      secrets,
    );
    return { table, reference, records: page.records, total: page.total, offset: page.offset };
  }

  async workspaceQuery(
    principal: Extract<AuthPrincipal, { role: 'runtime' }>,
    project: string,
    client: string,
    runId: string,
    stepId: string,
    query: Parameters<ReturnType<ProjectStore['workspaceExecutionQuery']>['page']>[0],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const turn = this.store.workspaceExecutionQuery(project, runId, stepId, client);
    const functions = before.document.functions.filter((fn) => fn.id === turn.functionId);
    const state = this.store.executionState(project, runId, client);
    const pending = state.pending;
    if (functions.length !== 1) throw missing();
    // The store admits either this live step or an exact retained query replay.
    // A consumed list query no longer has a pending dialog, but its saved page
    // is still bound to the original function. References require a live offer.
    const offered =
      pending?.stepId === stepId &&
      pending.dialog.kind === 'selection' &&
      pending.dialog.functionId === turn.functionId
        ? pending.dialog
        : undefined;
    const referenceId = offered?.referenceId;
    let tableId = functions[0]!.table;
    if (referenceId) {
      const source = before.document.tables.filter((table) => table.id === tableId);
      const references =
        source.length === 1
          ? source[0]!.references.filter((reference) => reference.id === referenceId)
          : [];
      const target =
        references.length === 1
          ? before.document.tables.filter((table) => table.id === references[0]!.target)
          : [];
      if (functions[0]!.type !== 'XF200' || target.length !== 1) throw missing();
      tableId = target[0]!.id;
    } else if (!['XF100', 'XF110'].includes(functions[0]!.type)) throw missing();
    if (
      before.run.pendingStep === stepId &&
      this.authority.presentationFrames(principal, project, client, runId)?.at(-1) !==
        turn.functionId
    )
      throw missing();
    const result = await turn.page(query);
    if (!this.sameRetained(before, this.retainedScope(principal, project, client, runId)))
      throw missing();
    if ('kind' in result) return result;
    return runtimeExecutionPagePresentation(
      result,
      before.document,
      tableId,
      definitionSecrets(before.document),
      !referenceId,
    );
  }

  /** Selection queries can execute read rules. Recheck the actual current frame
   * before dispatch and project the standalone page with the retained schema. */
  query(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    stepId: string,
    query: Parameters<ProjectStore['queryExecution']>[3],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const state = this.store.executionState(project, runId, client);
    const pending = state.pending;
    if (!pending || pending.stepId !== stepId || pending.dialog.kind !== 'selection')
      throw missing();
    const dialog = pending.dialog;
    const functions = before.document.functions.filter((fn) => fn.id === dialog.functionId);
    if (functions.length !== 1) throw missing();
    if (principal.role === 'runtime') {
      const frames = this.authority.presentationFrames(principal, project, client, runId);
      if (frames?.at(-1) !== dialog.functionId) throw missing();
    }
    let table = functions[0]!.table;
    if (dialog.referenceId) {
      const source = before.document.tables.filter((item) => item.id === table);
      const refs =
        source.length === 1
          ? source[0]!.references.filter((ref) => ref.id === dialog.referenceId)
          : [];
      if (
        refs.length !== 1 ||
        before.document.tables.filter((item) => item.id === refs[0]!.target).length !== 1
      )
        throw missing();
      table = refs[0]!.target;
    }
    const page = this.store.queryExecution(project, runId, stepId, query, client);
    const after = this.retainedScope(principal, project, client, runId);
    if (!this.sameRetained(before, after)) throw missing();
    return runtimeExecutionPagePresentation(
      page,
      before.document,
      table,
      definitionSecrets(before.document),
      !dialog.referenceId,
    );
  }

  /** Excel remains an owned, current waiting-run operation. Literal scanning is
   * defense-in-depth only; CP3 is required for encoded or generated secrets. */
  excel(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    input: Parameters<ProjectStore['outputExecutionExcel']>[2],
  ) {
    const before = this.retainedScope(principal, project, client, runId);
    const output = this.store.outputExecutionExcel(project, runId, input, client);
    const after = this.retainedScope(principal, project, client, runId);
    if (!this.sameRetained(before, after)) throw missing();
    const secrets = definitionSecrets(before.document);
    if (containsSecret(Buffer.from(output.bytes), secrets)) throw missing();
    const warnings = output.warnings.map((warning) => runtimeDisplayText(warning, secrets));
    if (!this.retainRuntimeOutput(principal, project, runId, before, 'Output.xlsx', output.bytes))
      warnings.push('この出力は再ダウンロード用に保持できませんでした。');
    return { bytes: output.bytes, filename: 'Output.xlsx', warnings };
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
    if (!this.sameRetained(before, after)) throw missing();
    const secrets = definitionSecrets(before.document);
    if (containsSecret(Buffer.from(output.bytes), secrets)) throw missing();
    const retained =
      output.mime === 'application/pdf' &&
      this.retainRuntimeOutput(
        principal,
        project,
        runId,
        before,
        output.name,
        output.bytes,
        outputId,
      );
    return { ...output, name: runtimeDisplayText(output.name, secrets), retained };
  }

  private retainRuntimeOutput(
    principal: AuthPrincipal,
    project: string,
    run: string,
    scope: ReturnType<RuntimePresentationService['retainedScope']>,
    name: string,
    bytes: Uint8Array,
    output?: string,
  ) {
    if (principal.role !== 'runtime') return false;
    try {
      this.store.retainExecutionOutput(
        project,
        run,
        JSON.stringify([principal.id, principal.revision]),
        name,
        bytes,
        output,
        {
          revision: scope.revision,
          definitionTag: scope.definitionTag,
          functionId: scope.run.authorityRoot,
        },
      );
      return true;
    } catch {
      return false;
    }
  }

  private permittedLibrary(
    principal: AuthPrincipal,
    project: string,
    client: string,
    target?: { run: string; output: string },
  ) {
    if (principal.role !== 'runtime') throw missing();
    const scope = this.authority.presentationScope(principal, project, client);
    if (!scope) throw missing();
    const permit = directlyLaunchableFunctions(scope.document, {
      role: 'runtime',
      menuGrant: scope.menuGrant,
    });
    return this.store
      .runtimeOutputLibrary(project, JSON.stringify([principal.id, principal.revision]), target)
      .filter(
        ({ binding, bytes }) =>
          binding &&
          binding.revision === scope.revision &&
          binding.definitionTag === scope.definitionTag &&
          permit.has(binding.functionId) &&
          (!bytes || !containsSecret(Buffer.from(bytes), definitionSecrets(scope.document))),
      );
  }

  library(principal: AuthPrincipal, project: string, client: string) {
    return this.permittedLibrary(principal, project, client).map(
      ({ run, output, expiresAt, name }) => ({ run, output, expiresAt, name }),
    );
  }

  libraryOutput(
    principal: AuthPrincipal,
    project: string,
    client: string,
    run: string,
    output: string,
  ) {
    const file = this.permittedLibrary(principal, project, client, { run, output })[0];
    if (!file?.bytes) throw missing();
    return { ...file, bytes: file.bytes };
  }

  private menu(principal: AuthPrincipal, project: string, client: string, menuId: string) {
    const snapshot = this.snapshot(principal, project, client);
    const permitted = snapshot.presentation.menus.filter((item) => item.id === menuId);
    const menus = snapshot.document.menus.filter((item) => item.id === menuId);
    // Duplicate IDs cannot select an arbitrary help document, including under ALL.
    if (permitted.length !== 1 || menus.length !== 1 || !menus[0]!.helpUrl) throw missing();
    return { menu: menus[0]!, secrets: definitionSecrets(snapshot.document), snapshot };
  }

  helpDocument(
    principal: AuthPrincipal,
    project: string,
    client: string,
    menuId: string,
    reference: string,
    token: string,
    link: string,
  ) {
    const current =
      principal.role === 'runtime' ? this.menu(principal, project, client, menuId) : undefined;
    const applied = current?.snapshot ?? this.store.authorizationDefinition(project);
    const source = current ? current.menu.helpUrl! : reference;
    if (!source) throw missing();
    const scope = JSON.stringify([
      project,
      principal.sessionKey,
      client,
      menuId,
      source,
      tag(applied.document),
    ]);
    const result = this.helpDocuments.read(project, principal.id, scope, source, token, link);
    if (current) {
      this.recheck(principal, project, client, current.snapshot);
      if (
        result.kind === 'document' &&
        (containsSecret(Buffer.from(result.base64, 'base64'), current.secrets) ||
          containsSecret(Buffer.from(result.fragment ?? ''), current.secrets))
      )
        throw missing();
      if (result.kind === 'external' && unsafeHelpUrl(result.url, current.secrets)) throw missing();
      if (result.kind === 'document')
        return { ...result, name: runtimeDisplayText(result.name, current.secrets) };
    }
    if (result.kind === 'file') throw missing();
    return result;
  }

  help(principal: AuthPrincipal, project: string, client: string, menuId: string) {
    const { menu, secrets, snapshot } = this.menu(principal, project, client, menuId);
    const reference = menu.helpUrl!;
    const remote = safeMenuHelpUrl(reference);
    if (remote) {
      this.store.hostAccess.help(project, principal.id, remote);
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
  private liveAssetFrame(principal: AuthPrincipal, project: string, client: string, runId: string) {
    if (!runId || !client.startsWith(`xtea-auth:${principal.sessionKey}:`)) throw missing();
    const scope =
      principal.role === 'runtime'
        ? this.authority.presentationScope(principal, project, client)
        : undefined;
    if (principal.role === 'runtime' && !scope) throw missing();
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
      (dialog && 'functionId' in dialog && dialog.functionId !== frame.functionId)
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
      fn: functions[0]!,
      dialog,
      stepId: state.pending?.stepId,
    };
  }

  private imageScope(principal: AuthPrincipal, project: string, client: string, runId: string) {
    const scope = this.liveAssetFrame(principal, project, client, runId);
    if (!hasImageScreen(scope.document, scope.fn, scope.dialog)) throw missing();
    return scope;
  }

  /** No inventory or path input: the currently offered XF300 node is the selector. */
  treeIcon(
    principal: AuthPrincipal,
    project: string,
    client: string,
    runId: string,
    nodeId: string,
  ) {
    const offered = () => {
      const scope = this.liveAssetFrame(principal, project, client, runId);
      if (!scope.stepId || scope.fn.type !== 'XF300' || scope.dialog?.kind !== 'header')
        throw missing();
      const root = scope.dialog.tree?.root;
      const nodes = root ? [root] : [];
      for (let node; (node = nodes.pop());) {
        if (node.id === nodeId && node.icon) return { scope, reference: node.icon };
        for (const child of node.children ?? []) nodes.push(child);
      }
      throw missing();
    };
    const { scope, reference } = offered();
    const folder = scope.document.attributes.ImageFileFolder ?? '';
    const candidates = this.store.runtimeImageAssets(project, folder).map(({ asset }) => asset);
    const resolved = resolveAsset(reference, candidates, folder);
    const asset =
      resolved.status === 'resolved' && candidates.find(({ path }) => path === resolved.path);
    if (
      !asset ||
      !raster.has(asset.mime) ||
      !shareableAsset(asset, definitionSecrets(scope.document))
    )
      throw missing();
    const after = offered();
    if (
      scope.frameId !== after.scope.frameId ||
      scope.stepId !== after.scope.stepId ||
      scope.definitionTag !== after.scope.definitionTag ||
      scope.revision !== after.scope.revision ||
      scope.grant !== after.scope.grant ||
      reference !== after.reference
    )
      throw missing();
    return asset;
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
    .get('/api/projects/:id/execute/output-library', (c) => {
      c.header('Cache-Control', 'no-store');
      return c.json(service.library(c.get('principal'), c.req.param('id'), c.get('runtimeClient')));
    })
    .get('/api/projects/:id/execute/output-library/:run/:output', (c) => {
      const file = service.libraryOutput(
        c.get('principal'),
        c.req.param('id'),
        c.get('runtimeClient'),
        c.req.param('run'),
        c.req.param('output'),
      );
      c.header('Cache-Control', 'no-store');
      c.header('X-Content-Type-Options', 'nosniff');
      c.header(
        'Content-Type',
        file.name.endsWith('.xlsx')
          ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
          : 'application/pdf',
      );
      c.header(
        'Content-Disposition',
        `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
      );
      return c.body(new Uint8Array(file.bytes));
    })
    .get('/api/projects/:id/execute/runs/:executionId/presentation', async (c, next) => {
      const principal = c.get('principal');
      if (isRuntimeDirectRoute(principal, c.req.method, c.req.url)) return next();
      return c.json(
        await service.retained(
          principal,
          c.req.param('id'),
          c.get('runtimeClient'),
          c.req.param('executionId'),
        ),
      );
    })
    .get('/api/projects/:id/execute/runs/:executionId/presentation/outputs/:outputId', (c) => {
      const output = service.output(
        c.get('principal'),
        c.req.param('id'),
        c.get('runtimeClient'),
        c.req.param('executionId'),
        c.req.param('outputId'),
      );
      c.header('Content-Type', output.mime);
      c.header(
        'Content-Disposition',
        output.mime === 'application/pdf'
          ? 'attachment; filename="output.pdf"'
          : 'attachment; filename="download.bin"; filename*=UTF-8\'\'' +
              encodeURIComponent(output.name),
      );
      c.header('Content-Length', String(output.bytes.length));
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(output.bytes).buffer);
    })
    .get('/api/projects/:id/execute/presentation/help/document', (c) =>
      c.json(
        service.helpDocument(
          c.get('principal'),
          c.req.param('id'),
          c.get('runtimeClient'),
          c.req.query('menu') ?? '',
          c.req.query('reference') ?? '',
          c.req.query('token') ?? '',
          c.req.query('link') ?? '',
        ),
      ),
    )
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
      const selector = c.req.query('treeNode');
      const args = [
        c.get('principal'),
        c.req.param('id'),
        c.get('runtimeClient'),
        c.req.query('run') ?? '',
      ] as const;
      const asset =
        selector === undefined
          ? service.imageFile(...args, c.req.query('token') ?? '')
          : service.treeIcon(...args, selector);
      if (selector !== undefined) c.header('Cache-Control', 'no-store');
      // Older migrated image-category entries can have unsupported active MIME
      // types. Keep them selectable/downloadable, but never render them here.
      c.header('Content-Type', raster.has(asset.mime) ? asset.mime : 'application/octet-stream');
      c.header('Content-Disposition', 'attachment; filename="image"');
      c.header('Content-Security-Policy', "default-src 'none'; sandbox");
      c.header('X-Content-Type-Options', 'nosniff');
      return c.body(new Uint8Array(Buffer.from(asset.base64, 'base64')));
    });
}
