export {
  previewModelerSqlite,
  applyModelerSqlitePreview,
  compareModelerSqlite,
} from './modeler-sqlite';
export { exportModelerMatrix } from './modeler-matrix-export';
import { createHash, randomUUID } from 'node:crypto';
import { readSqlContext, writeSqlContext } from './sql-compatibility-context';
import { sqlContextCandidates, type SqlCompatibilityContext } from '@xtea/model';
import { HostAccessPolicy, bindHostProject, presentHostAccess } from './host-access';
import { HostFeedbackJournal } from './host-feedback';
import {
  bindRuntimeOperatorStatements,
  classifyTableOperatorConstruction,
} from './application-table-operator';
import { ApplicationSessionWorkspaces } from './application-session-workspaces';
import { WorkspaceExecution } from './application-workspace-execution';
import { ExecutionActivity } from './execution-activity';
import {
  OperationalJournal,
  operationalSegmentKiB,
  retainedOutputMime,
  type RuntimeOutputBinding,
} from './operational-journal';
import { routeConfiguredOutput } from './configured-output-folder';
import type { ActivityRecord, OperationalHistory, OperationalPolicy } from '@xtea/model';
export { checkOperationalPolicy } from './operational-journal';
import { serviceFunction } from './xf000-service';
export { serviceFunction } from './xf000-service';
import { resolveOutputAssetFromAssets } from './runtime-output-assets';
import type { WorkspaceMergeConflict } from './application-workspace-port';
import {
  LegacyHistoryBrowse,
  legacyHistoryMigrationLimit,
  legacyHistoryPageSize,
  legacySessionHistory,
} from './legacy-session-history';
export { ApplicationSessionWorkspaces } from './application-session-workspaces';
type LogoutSessionOutcome = Readonly<{
  project: string;
  name: string;
  status: 'ended' | 'committed-with-issues' | 'conflict' | 'busy' | 'failed' | 'pending';
  closingScript?: 'ran' | 'failed' | 'not-run';
  closingScriptFailed?: true;
  cleanupFailed?: true;
}>;
type LogoutSettlement = Readonly<{ complete: boolean; sessions: LogoutSessionOutcome[] }>;
type WorkspaceListEntry = {
  client: string;
  sessionId: string;
  searchId: string;
  reader: OwnedListInvocation;
  ownership: CachedListOwner;
  operations: Set<string>;
  readerOperations: Set<string>;
  retryDeliveries: Map<string, WorkspaceListRetryDelivery>;
  dispatch: (
    input: CachedListRequest['query'],
    operationId: string,
    ownership: CachedListOwner,
    retry: { id: string; checkpointId: string } | undefined,
    remember: boolean,
  ) => { result: Promise<WorkspaceListReply>; conflict: WorkspaceMergeConflict | undefined };
  turn?: object;
  expiry?: ReturnType<typeof setTimeout>;
  disposal?: Promise<void>;
};

type WorkspaceListRetryDelivery = {
  operationId: string;
  input: CachedListRequest['query'];
  remember: boolean;
  conflict: WorkspaceMergeConflict;
  reply: WorkspaceListReply;
};

type LogoutState = {
  remaining: { key: string; client: string; project: string; sessionId: string }[];
  outcomes: Map<string, LogoutSessionOutcome>;
  attempts: Map<string, LogoutSettlement>;
  latest?: LogoutSettlement;
  settling?: { attempt: string; result: Promise<LogoutSettlement> };
  releasing?: Promise<number>;
};
type WorkspaceRetryAuthority = (
  request: Readonly<{
    project: string;
    client: string;
    functionId: string;
    conflict: WorkspaceMergeConflict;
  }>,
) => boolean;
export { HostAccessPolicy, hostPolicySchema } from './host-access';
export { hostPathWithin, hostPathLexicallyWithin } from './host-path';
import { HostChooser, type HostChooserInput } from './host-chooser';
import {
  workspaceInventory,
  putWorkspaceFile,
  readWorkspaceFile,
  removeWorkspaceFile,
} from './workspace-files';
import { claimExecutionRequest, executionRequestClaimed } from './execution-requests';
import {
  consoleDatabases,
  prepareConsoleModules,
  prepareConsoleSQL,
  type ConsoleDatabase,
} from './sql-console';
import { ConsoleProcessError, runConsoleProcess, type ConsoleModule } from './sql-console-process';
import type { ConsoleResult } from './sql-console-statement';
import {
  maintenanceBrowse,
  maintenanceCommand,
  maintenancePreview,
  maintenanceTables,
} from './table-maintenance';
import type { MaintenanceBrowse, MaintenanceCommand, MaintenancePlan } from '@xtea/model';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { sqlitePath } from './sqlite-path';
import { isDeepStrictEqual } from 'node:util';
import { DatabaseSync } from 'node:sqlite';
import {
  projectIdSchema,
  autoNumberId,
  applicationSchema,
  editorSystemOf,
  contentPath,
  assetIdentity,
  assetPath,
  assetReference,
  resolveAsset,
  assetDiagnostics,
  portableAssetsSchema,
  type ProjectAsset,
  type PortableAssets,
  projectSchema,
  projectInputSchema,
  definitionSchema,
  legacyBundleSchema,
  recordValuesSchema,
  type Project,
  type ProjectInput,
  type Definition,
  type LegacyImportInput,
  type LegacyBundle,
  type XmlNode,
  type LegacyDataInput,
  type ApplicationDefinition,
  type RecordValues,
  type RecordWrite,
  type AggregateWrite,
  type AggregateAdditionInput,
  type ScriptParameters,
  type ExecutionReply,
  type ExecutionState,
  type ModelDocument,
  type ApplicationState,
  type MenuPreparation,
} from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import {
  applicationState,
  savedApplicationDefinition,
  saveApplication,
  applyApplication,
  planApplication,
  applicationPlanToken,
  applicationDefinitionDifferences,
  applicationPublicationIssues,
  inspectUnsavedApplication,
  activeApplication,
  migrateDetailDefinitions,
} from './application-store';
import { inspectDocumentStartIssues } from './application-script-source';
import {
  archiveEditorModule,
  changeEditorArchive,
  createEditorModule,
  inspectEditorSchema,
} from './editor-schema';
import {
  applicationList,
  applicationPicker,
  applicationFieldOptions,
  applicationRecord,
  applicationDetail,
  applicationSyncRead,
  openSyncAggregateOwner,
  openSyncRecordOwner,
  type SyncAggregateOutcome,
  type WorkspaceAggregateRowInput,
  type WorkspaceAdditionChild,
  type ApplicationSyncRead,
  AggregateFrame,
  writeApplicationRecord,
  referenceOptions,
} from './application-runtime';
import { bindTransactionGuard, closeDatabase, openDatabase, transaction } from './sqlite';
import { extendTransactionGuard } from './connection-authorization';
import {
  bindPersistentDataScope,
  persistentDataChange,
  registerPersistentDataScope,
  type PersistentDataScope,
} from './connection-persistence';
import { bindSubDb, unbindSubDb, subDbBindings, checkSubDbFile, subDbPath } from './subdb';
import { externalDialect } from './external-database';
import {
  assertExternalPublicationSettled,
  externalConfigured,
  externalPublicationPending,
  externalPublicationToken,
  recoverExternalPublication,
} from './external-publication';
import { captureProjectBackup, ProjectRestores } from './project-backup';
import { StorageError } from './errors';
import type { RuntimeUser } from './application-filter-history';
export type { RuntimeUser } from './application-filter-history';
/** Host-provided authentication, independent of runtime cookies and request parameters. */
export type AuthenticatedIdentity =
  | { role: 'owner'; user: RuntimeUser }
  | { role: 'runtime'; project: string; user: RuntimeUser; menuGrant?: unknown };
import { importData, dataReport, dataPage, dataOriginal, dataSummary } from './legacy-data';
import {
  exportMaintenance,
  importMaintenance,
  type MaintenanceOptions,
} from './maintenance-exchange';
import { applicationFromV1 } from './application-v1';
import {
  bindSession,
  newRuntimeSession,
  runtimeApplication,
  runtimeSession,
  type RuntimeSession,
} from './application-session';
import { evaluateLoginScript, loginScriptSources } from './application-rules';
import { SessionLoginScriptLifecycle } from './application-session-login-script';
import type { TransactionOwner } from './application-transaction-coordinator';
import type { WorkspaceIndependentReceipt } from './application-workspace-port';

import type { SyncReadOwner } from './application-rule-execution';
import { runtimeLoginAllowed } from './runtime-login-policy';
import {
  legacyRuntimeAccount,
  legacyRuntimeAccountIds,
  type LegacyRuntimeAccount,
} from './legacy-runtime-account';
export type { LegacyRuntimeAccount } from './legacy-runtime-account';
import { bindCredentialSqlPolicy } from './connection-sql-policy';
import {
  ScriptExecution,
  type ExecutionFrameObserver,
  type TimerExecutionLimits,
} from './application-execution';
import { assertExternalScriptFunction } from './application-external-script';
export type { ExecutionFrame, ExecutionFrameObserver } from './application-execution';

type ObserveIndependentReceipt = (receipt: WorkspaceIndependentReceipt) => void;

/** Only trusted host adapters receive lifecycle events. Request bodies, function
 * definitions and cookies cannot register an observer. */
export type ExecutionFrameContext = {
  project: string;
  client: string;
  executionId: string;
  rootFunctionId: string;
  aggregateOwner?: { functionId: string; key: RecordValues };
};
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';
import {
  ListInvocation,
  OwnedListInvocation,
  type BypassListControls,
  type CachedListOwner,
  type CachedListReply,
  type CachedListRequest,
  type WorkspaceListReply,
} from './application-list-invocation';
import { workspaceAccounting } from './sqlite-workspace-view';
import { runtimePreparation, runtimeUserPreparation } from './application-preparation';
import { getFilterValueMap, saveFilterValues } from './application-filter-history';
import type { ReportAdapters } from './application-report-text';
import { defaultReportAdapters } from './application-report-adapters';
export { defaultReportAdapters, formatReportData } from './application-report-adapters';
export { renderReportGraphic } from './application-report-graphics';
export type { ReportAdapters, ReportFormatProvider } from './application-report-text';
export { renderReportPdf, resolveReportFont } from './application-report-pdf';
export type {
  RenderReportInput,
  ReportGraphicRenderer,
  ReportGraphic,
  ReportText,
} from './application-report-pdf';
import { CheckList } from './application-check-list';
import { aggregateRowAddition } from './application-row-addition';
import {
  assetInventory,
  assetInventoryOf,
  readAssets,
  readCommittedAssetSnapshot,
  writeAsset,
  deleteAsset,
  replaceAssets,
  migrateAssets,
} from './project-assets';

export { backupDatabase } from './sqlite';
export { sqlitePath, SQLitePathError } from './sqlite-path';

export { StorageError, SqliteResourceRefusal } from './errors';
export { modelerDesignOutput, modelerIOImage } from './modeler-design-output';
export { renderModelerCanvas } from './modeler-canvas-image';
export type { SyncAggregateOutcome, SyncRecordOutcome } from './application-runtime';

export {
  checkScriptSyntax,
  syntaxSelection,
  SCRIPT_SYNTAX_MAX_TEXT,
  SCRIPT_SYNTAX_BODY_LIMIT,
  type ScriptSyntaxResult,
} from './application-script-syntax';

export class ProjectStore {
  private restoreManager?: ProjectRestores;
  private restores() {
    return (this.restoreManager ??= new ProjectRestores(this.root, (parent, id) => {
      new ProjectStore(parent).application(id);
    }));
  }
  previewBackup(bytes: Buffer, owner?: string) {
    return this.restores().preview(bytes, owner);
  }
  confirmRestore(id: string, owner?: string) {
    return this.restores().confirm(id, owner);
  }
  cancelRestore(id: string, owner?: string) {
    return this.restores().cancel(id, owner);
  }
  revokeRestoreOwner(owner: string) {
    this.restoreManager?.revokeOwner(owner);
  }
  exportBackup(id: string) {
    try {
      return this.withApplication(
        id,
        (db, initial) => {
          db.exec('BEGIN IMMEDIATE');
          try {
            assertExternalPublicationSettled(db);
            return captureProjectBackup(this.directory(id), db, initial);
          } finally {
            if (db.isTransaction) db.exec('ROLLBACK');
          }
        },
        false,
        false,
      );
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError(
        'バックアップを取得できません。書込中の場合は完了・中止後に再試行してください。原因: ' +
          (error instanceof Error ? error.message : String(error)),
        409,
      );
    }
  }
  /** Read the same canonical draft without running migrations or recovery on a status GET. */
  private subDbApplication(id: string, db: DatabaseSync) {
    const project = this.get(id);
    let initial: ApplicationDefinition;
    if (project.template === 'legacy') {
      const bundle = this.legacy(id);
      const trees = Object.fromEntries(
        bundle.documents.map((source) => [
          source.id,
          JSON.parse(
            readFileSync(join(this.directory(id), 'sources', source.id + '.json'), 'utf8'),
          ) as XmlNode,
        ]),
      );
      initial = applicationFromLegacy(bundle, trees);
    } else initial = applicationFromV1(db, this.definition(id), project);
    if (existsSync(join(this.directory(id), 'initial.json')))
      initial = applicationSchema.parse(
        JSON.parse(readFileSync(join(this.directory(id), 'initial.json'), 'utf8')),
      );
    return applicationState(db, initial);
  }
  /** Read-only state for the Web; source paths and credentials never leave the host. */
  subDbs(id: string) {
    const file = sqlitePath(join(this.directory(id), 'data.sqlite3'));
    this.get(id);
    if (!existsSync(file)) throw new StorageError('プロジェクトのDBがありません。', 422);
    const db = new DatabaseSync(sqlitePath(file), { readOnly: true, timeout: 5000 });
    try {
      db.exec('BEGIN');
      const state = this.subDbApplication(id, db);
      const bindings = subDbBindings(db);
      return state.definition.documents
        .filter((document) => document.kind === 'runtime')
        .flatMap((document) =>
          editorSystemOf(document).subDBs.map((entry) => {
            const name = entry.attributes.Name ?? '';
            const subId = entry.attributes.ID ?? entry.id;
            const binding = bindings.find(
              (item) => item.document === document.id && item.id === subId,
            );
            if (!binding && externalDialect(document, subId) === 'postgresql')
              return {
                document: document.id,
                id: subId,
                status: externalConfigured(this.directory(id), document.id, subId)
                  ? ('postgresql' as const)
                  : ('postgresql-unconfigured' as const),
              };
            if (binding) {
              try {
                checkSubDbFile(this.directory(id), binding);
                return {
                  document: document.id,
                  id: subId,
                  status: 'bound' as const,
                  file: subDbPath(binding),
                  size: binding.size,
                };
              } catch {
                return { document: document.id, id: subId, status: 'missing' as const };
              }
            }
            return {
              document: document.id,
              id: subId,
              status:
                name && !/^jdbc:sqlite:/i.test(name)
                  ? ('unsupported' as const)
                  : ('missing' as const),
            };
          }),
        );
    } finally {
      closeDatabase(db);
    }
  }
  externalRecoveryPending(id: string) {
    this.get(id);
    const db = new DatabaseSync(sqlitePath(join(this.directory(id), 'data.sqlite3')), {
      readOnly: true,
    });
    try {
      return externalPublicationPending(db);
    } finally {
      db.close();
    }
  }
  recoverExternalDatabase(id: string) {
    return this.withApplication(
      id,
      (db) => {
        recoverExternalPublication(db);
        this.invalidateListingCache(id);
        this.closeAggregateFrames(id);
        return { recovered: true as const };
      },
      false,
      false,
    );
  }
  /** Resolve bind and unbind against the same consistent draft, not bound-row count. */
  private subDbTarget(id: string, subId: string, document?: string) {
    this.get(id);
    const file = sqlitePath(join(this.directory(id), 'data.sqlite3'));
    if (!existsSync(file)) throw new StorageError('プロジェクトのDBがありません。', 422);
    const db = new DatabaseSync(sqlitePath(file), { readOnly: true, timeout: 5000 });
    try {
      db.exec('BEGIN');
      const state = this.subDbApplication(id, db);
      const definitions = state.definition.documents
        .filter(
          (item) => item.kind === 'runtime' && (document === undefined || item.id === document),
        )
        .flatMap((item) =>
          editorSystemOf(item)
            .subDBs.filter((entry) => (entry.attributes.ID ?? entry.id) === subId)
            .map(() => item.id),
        );
      if (definitions.length !== 1)
        throw new StorageError(
          'サブDBのIDが未定義または重複しています: ' + subId + '（必要なら --document を指定）',
          422,
        );
      return { document: definitions[0]!, revision: state.revision };
    } finally {
      closeDatabase(db);
    }
  }
  /** Local-only operations; deliberately not exposed by an HTTP mutation route. */
  bindSubDb(id: string, subId: string, source: string, document?: string) {
    this.assertBindingIdle(id);
    const target = this.subDbTarget(id, subId, document);
    const binding = bindSubDb(this.directory(id), target.document, subId, source, target.revision);
    this.closeAggregateFrames(id);
    this.invalidateListingCache(id);
    return binding;
  }
  unbindSubDb(id: string, subId: string, document?: string) {
    this.assertBindingIdle(id);
    const target = this.subDbTarget(id, subId, document);
    const removed = unbindSubDb(this.directory(id), subId, target.document, target.revision);
    if (removed) {
      this.closeAggregateFrames(id);
      this.invalidateListingCache(id);
    }
    return removed;
  }
  private assertBindingIdle(id: string) {
    this.assertAcceptingWork();
    if (this.projectBusy(id))
      throw new StorageError('実行中の処理を終了してからサブDBの接続先を変更してください。', 409);
  }

  readonly hostAccess: HostAccessPolicy;
  private readonly hostChooser: HostChooser;
  private readonly hostFeedbackJournal = new HostFeedbackJournal();
  private readonly hostFeedbackGenerations = new Map<string, number>();
  private bindStandaloneHostFeedback(
    db: DatabaseSync,
    project: string,
    client: string,
    statements = true,
  ) {
    const generation = this.hostFeedbackGenerations.get(project) ?? 0;
    const authorize = () => {
      this.assertAcceptingWork();
      this.authenticatedContext(project, client);
      if ((this.hostFeedbackGenerations.get(project) ?? 0) !== generation)
        throw new StorageError('実行定義が変更されたため外部処理を停止しました。', 409);
    };
    const authorizeExternal = () => {
      authorize();
      this.hostFeedbackJournal.assertAvailable(project, client);
    };
    authorizeExternal();
    presentHostAccess(
      db,
      (item) => {
        authorizeExternal();
        this.hostFeedbackJournal.add(project, client, item);
      },
      authorizeExternal,
    );
    if (statements)
      bindRuntimeOperatorStatements(db, (message) => {
        authorize();
        this.recordStatementNotice(project, client, message);
      });
  }
  private bindWorkspaceHostFeedback(view: DatabaseSync, project: string, client: string) {
    bindHostProject(view, this.hostAccess, project);
    this.bindStandaloneHostFeedback(view, project, client, false);
  }
  private recordStatementNotice(project: string, client: string, message: string) {
    try {
      this.hostFeedbackJournal.add(project, client, { message });
    } catch (error) {
      // Existing notice delivery is best-effort after the statement rolled back.
      if (!(error instanceof StorageError) || error.status !== 503) throw error;
    }
  }
  hasHostFeedback(project: string, client: string) {
    return this.hostFeedbackJournal.list(project, client).length > 0;
  }
  hostFeedback(project: string, client: string) {
    this.get(project);
    this.authenticatedContext(project, client);
    return this.hostFeedbackJournal.list(project, client);
  }
  hostFeedbackFile(project: string, client: string, token: string) {
    this.get(project);
    this.authenticatedContext(project, client);
    return this.hostFeedbackJournal.file(project, client, token);
  }
  acknowledgeHostFeedback(project: string, client: string, token: string) {
    this.get(project);
    this.authenticatedContext(project, client);
    this.hostFeedbackJournal.acknowledge(project, client, token);
  }
  private readonly sessions = new Map<string, RuntimeSession>();
  private readonly cancelledWorkspaceAcknowledgements = new WeakSet<WorkspaceExecution>();
  private readonly ownerlessLoginProjects = new Map<
    string,
    ObserveIndependentReceipt | undefined
  >();
  /** Host-only 7d registration; an optional observer receives committed W4 receipts. */
  registerOwnerlessLoginScript(project: string, observe?: ObserveIndependentReceipt) {
    this.ownerlessLoginProjects.set(project, observe);
    return () => this.ownerlessLoginProjects.delete(project);
  }
  private readonly authenticatedIdentities = new Set<
    (sessionKey: string) => AuthenticatedIdentity | undefined
  >();
  /** Register only trusted host adapters; no HTTP route accepts identity bindings. */
  registerAuthenticatedIdentity(
    resolve: (sessionKey: string) => AuthenticatedIdentity | undefined,
  ) {
    this.authenticatedIdentities.add(resolve);
    return () => this.authenticatedIdentities.delete(resolve);
  }
  private readonly executionFrameObservers = new Set<
    (context: ExecutionFrameContext) => ExecutionFrameObserver | undefined
  >();
  /** Install a host-only observer factory; this never creates an HTTP grant. */
  registerExecutionFrameObserver(
    factory: (context: ExecutionFrameContext) => ExecutionFrameObserver | undefined,
  ) {
    this.executionFrameObservers.add(factory);
    return () => this.executionFrameObservers.delete(factory);
  }
  private executionFrameObserver(context: ExecutionFrameContext, runtime: boolean) {
    if (!runtime) return undefined;
    const observers = [...this.executionFrameObservers].flatMap((factory) => {
      const observer = factory(context);
      return observer ? [observer] : [];
    });
    if (this.executionFrameObservers.size && observers.length !== 1)
      throw new StorageError('実行権限を確認できません。', 404);
    return observers[0];
  }
  private readonly revokedAuthSessions = new Set<string>();
  private readonly tabPages = new Map<string, { page: string; timer?: NodeJS.Timeout }>();
  private readonly releasingTabs = new Map<string, Promise<void>>();
  private readonly unlabelledLeases = new Map<string, NodeJS.Timeout>();
  private readonly operationalSweep: NodeJS.Timeout;
  private operationalSweepTurn?: NodeJS.Immediate;
  // While the first pass is pending, a history read can reconcile just its project.
  private operationalRecovery: Set<string> | undefined = new Set();
  /** The implicit embedded client has no browser page or logout signal. */
  private observeLocalClient(client: string) {
    if (client === this.localClient) this.renewClientLease(client);
  }
  /** Cookie-scoped HTTP clients cannot send a dependable page-close signal. */
  observeUnlabelledClient(client: string) {
    if (!/^xtea-auth:[0-9a-f]{64}:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(client))
      return;
    this.renewClientLease(client);
  }
  private renewClientLease(client: string) {
    this.assertRuntimeClient(client);
    const previous = this.unlabelledLeases.get(client);
    if (!previous && ![...this.sessions.keys()].some((key) => key.startsWith(client + ':'))) return;
    clearTimeout(previous);
    const lease = setTimeout(() => {
      if (this.unlabelledLeases.get(client) !== lease) return;
      this.unlabelledLeases.delete(client);
      this.releaseRuntimeClient(client);
    }, 30 * 60_000).unref();
    this.unlabelledLeases.set(client, lease);
  }
  private releaseRuntimeClient(client: string) {
    this.fenceAuthenticatedClients(client);
    const releasing = Promise.resolve().then(() => this.drainAuthenticatedClients(client, false));
    this.releasingTabs.set(client, releasing);
    void releasing
      .catch((error: unknown) => this.recordDisposalFailure('idle client', error))
      .finally(() => this.releasingTabs.delete(client));
  }
  /** A reload claiming the same tab supersedes its old page's release notice. */
  observeTabPage(client: string, page: string) {
    this.assertRuntimeClient(client);
    if (!this.tabPages.has(client) && this.tabPages.size >= 4096) return;
    clearTimeout(this.tabPages.get(client)?.timer);
    this.tabPages.set(client, { page });
  }
  releaseTabPage(client: string, page: string) {
    const lease = this.tabPages.get(client);
    if (lease?.page !== page || lease.timer) return;
    lease.timer = setTimeout(() => {
      if (this.tabPages.get(client) !== lease) return;
      this.tabPages.delete(client);
      this.releaseRuntimeClient(client);
    }, 60_000).unref();
  }
  private assertRuntimeClient(client: string) {
    if (this.releasingTabs.has(client))
      throw new StorageError('タブの旧セッションを終了中です。再試行してください。', 409);
    const key = /^xtea-auth:([0-9a-f]{64}):/.exec(client)?.[1];
    if (key && this.revokedAuthSessions.has(key))
      throw new StorageError('認証セッションが終了しました。', 401);
  }
  private readonly preparedApplications = new Map<
    string,
    { fingerprint: string; document: ModelDocument }
  >();
  private cachedAppliedApplication(id: string, active: ReturnType<typeof activeApplication>) {
    // Revisions are immutable in normal editing/imports. Also compare content so a
    // restored backup with reused revision numbers cannot reuse a different plan.
    const fingerprint = JSON.stringify(active);
    let cached = this.preparedApplications.get(id);
    if (cached?.fingerprint !== fingerprint) {
      cached = { fingerprint, document: active.document };
      this.preparedApplications.set(id, cached);
    }
    return { ...active, document: cached.document };
  }
  private preparationFor(
    project: string,
    active: ReturnType<typeof activeApplication>,
    identity: { user?: RuntimeUser; runtime: boolean; menuGrant?: unknown },
  ) {
    return identity.runtime
      ? runtimeUserPreparation(active.document, {
          project,
          user: identity.user!.ID,
          revision: active.revision,
          menuGrant: identity.menuGrant,
        })
      : runtimePreparation(active.document);
  }
  /** Host-only applied definition read. No LoginScript, session, preload or business
   * operation is run; the returned document cannot mutate the shared snapshot. */
  authorizationDefinition(id: string) {
    this.assertAcceptingWork();
    this.get(id);
    const db = new DatabaseSync(sqlitePath(join(this.directory(id), 'data.sqlite3')), {
      readOnly: true,
      timeout: 0,
    });
    try {
      db.exec('BEGIN');
      const active = activeApplication(db);
      return { revision: active.revision, document: structuredClone(active.document) };
    } finally {
      closeDatabase(db);
    }
  }
  /** Fresh non-retained session. The server owns exposure and rechecks its grant before commit. */
  async invokeXf000Service(
    id: string,
    expected: { revision: number; documentId: string; functions: ReadonlySet<string> },
    functionId: string,
    parameters: import('@xtea/model').ScriptParameters,
    owner: string,
    authorize: () => void,
  ) {
    const guard = () => {
      this.assertAcceptingWork();
      authorize();
    };
    guard();
    if (this.projectBusy(id))
      throw new StorageError('このプロジェクトは処理の実行・入力待ちです。', 409);
    this.get(id);
    const db = this.openProjectDatabase(id);
    try {
      const { revision, document } = activeApplication(db);
      if (revision !== expected.revision || document.id !== expected.documentId)
        throw new StorageError('実行定義が変更されました。Webサービスを再設定してください。', 409);
      if (
        !expected.functions.has(functionId) ||
        !document.functions.some((fn) => fn.id === functionId && serviceFunction(fn))
      )
        throw new StorageError('公開された機能が見つかりません。', 404);
      const session = newRuntimeSession(db, document, revision);
      // The first engine authorization occurs under BEGIN IMMEDIATE. Close
      // the inter-process race with publish between the initial read and BEGIN.
      let checked = false;
      let listingsInvalidated = false;
      const authorizeTurn = (phase: string) => {
        guard();
        if (!checked) {
          const current = activeApplication(db);
          if (current.revision !== revision || current.document.id !== document.id)
            throw new StorageError('実行定義が変更されました。', 409);
          checked = true;
        }
        if (phase === 'commit' && !listingsInvalidated) {
          this.invalidateListingCache(id);
          listingsInvalidated = true;
        }
      };
      session.user = { ID: owner };
      session.principalRole = 'owner';
      const execution = new ScriptExecution(
        db,
        document,
        session,
        functionId,
        parameters,
        () => {},
        () => {},
        undefined,
        undefined,
        undefined,
        true,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        authorizeTurn,
        undefined,
        undefined,
        { functions: expected.functions },
      );
      this.runningProjects.add(id);
      let completion: Promise<ExecutionState> | undefined;
      try {
        completion = execution.start();
        this.serviceTurns.add(completion);
        const state = await completion;
        if (state.status !== 'completed' || typeof state.result?.RESULT !== 'string') {
          guard();
          throw new StorageError(state.error ?? 'XF000の呼び出しに失敗しました。', 422);
        }
        return { RESULT: state.result.RESULT };
      } finally {
        if (completion) this.serviceTurns.delete(completion);
        this.runningProjects.delete(id);
      }
    } finally {
      closeDatabase(db);
    }
  }
  private readonly serviceTurns = new Set<Promise<ExecutionState>>();

  /** Server-internal preparation for a freshly authenticated scope. This method
   * does not authorize callers or expose a runtime DTO. */
  authorizationPreparation(id: string, user: string, menuGrant: unknown) {
    this.assertAcceptingWork();
    this.get(id);
    const db = new DatabaseSync(sqlitePath(join(this.directory(id), 'data.sqlite3')), {
      readOnly: true,
      timeout: 0,
    });
    try {
      db.exec('BEGIN');
      const active = this.cachedAppliedApplication(id, activeApplication(db));
      const preparation = runtimeUserPreparation(active.document, {
        project: id,
        user,
        revision: active.revision,
        menuGrant,
      });
      return {
        revision: active.revision,
        definitionTag: createHash('sha256').update(JSON.stringify(active.document)).digest('hex'),
        preload: structuredClone(preparation.summary),
      };
    } finally {
      closeDatabase(db);
    }
  }
  private readonly listingCache = new Map<
    string,
    {
      project: string;
      client: string;
      functionId: string;
      db: DatabaseSync;
      reader: ListInvocation;
      nonceFree: boolean;
      session: RuntimeSession;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  // Host-injected 7a cache. Public HTTP cache and expiry remain independent.
  private readonly ownedListingCache = new Map<
    CachedListOwner['coordinator'],
    {
      searchId: string;
      reader: OwnedListInvocation;
      inFlight?: Promise<CachedListReply>;
    }
  >();
  private readonly ownedListingSearches = new WeakMap<
    CachedListOwner['coordinator'],
    Set<string>
  >();

  /** Expiry/eviction must not turn a redraw into silent BR/AR replay. */
  private readonly retiredListings = new Map<string, { project: string; client: string }>();
  private retireListing(key: string) {
    const entry = this.listingCache.get(key);
    if (!entry) return;
    this.listingCache.delete(key);
    clearTimeout(entry.timer);
    this.retiredListings.set(key, { project: entry.project, client: entry.client });
    try {
      entry.reader.close();
    } catch (error) {
      this.recordDisposalFailure('list:' + key, error);
      throw new StorageError(
        '一覧の終了処理に失敗しました。再実行せず状態を確認してください。',
        503,
      );
    }
  }
  private readonly persistentScopes = new Map<
    string,
    PersistentDataScope & { observed?: object }
  >();
  private persistentScope(project: string) {
    let scope = this.persistentScopes.get(project);
    if (!scope) {
      scope = {};
      this.persistentScopes.set(project, scope);
    }
    return scope;
  }
  /** Every live-project recovery open installs host/scope ownership first. */
  private openProjectDatabase(id: string, file = join(this.directory(id), 'data.sqlite3')) {
    const scope = this.persistentScope(id);
    // Unpublished creation files use the same ownership hook, but are not live aliases.
    if (file === join(this.directory(id), 'data.sqlite3')) registerPersistentDataScope(file, scope);
    return openDatabase(file, false, (db) => {
      bindHostProject(db, this.hostAccess, id);
      bindPersistentDataScope(db, scope);
    });
  }
  private invalidatePersistedListings(
    project: string,
    db: DatabaseSync,
    commit = false,
    origin?: string,
  ) {
    const scope = this.persistentScope(project);
    const change = persistentDataChange(db, scope);
    if (!commit && change === scope.observed) return;
    // A list's own rules keep their VM/cursor; only peer cached reads become stale.
    this.invalidateListings((entry, key) => entry.project === project && key !== origin);
    scope.observed = change;
  }
  private invalidateListingCache(
    project: string,
    client?: string,
    rebasedOrigin?: CachedListOwner['coordinator'],
  ) {
    // Mark the W2 reader, rather than dropping its frozen cursor, retry or
    // last delivery. A distinct head read below starts a new snapshot.
    if (this.#workspaceEnabled) {
      for (const [key, session] of this.sessions) {
        if (client ? key !== client + ':' + project : !key.endsWith(':' + project)) continue;
        const workspace = this.sessionWorkspaces.lookup(session.id);
        if (!workspace || !this.workspaceListSearches.has(workspace.coordinator)) continue;
        if (workspace.coordinator === rebasedOrigin)
          this.staleWorkspaceListImages.delete(workspace.coordinator);
        else this.staleWorkspaceListImages.add(workspace.coordinator);
      }
    }
    this.invalidateListings(
      (entry) => entry.project === project && (!client || entry.client === client),
    );
  }
  private invalidateListings(
    matches: (entry: { project: string; client: string }, key: string) => boolean,
  ) {
    let failure: unknown;
    for (const [key, entry] of this.listingCache)
      if (matches(entry, key)) {
        try {
          this.retireListing(key);
        } catch (error) {
          failure ??= error;
        }
      }
    // Explicit data/session changes authorize a new search, not a continuation.
    for (const [key, entry] of this.retiredListings)
      if (matches(entry, key)) this.retiredListings.delete(key);
    if (failure) throw failure;
  }
  private readonly checkLists = new Map<string, { sessionId: string; dialog: CheckList }>();
  private readonly localClient = randomUUID();
  private readonly aggregateFrames = new Map<
    string,
    {
      project: string;
      client: string;
      frameId: string;
      frame: AggregateFrame;
      sessionBaseline: RuntimeSession;
      expires: number;
    }
  >();
  private aggregateFrameKey(id: string, client: string, functionId: string, key: RecordValues) {
    return JSON.stringify([
      id,
      client,
      functionId,
      Object.entries(key).sort(([a], [b]) => a.localeCompare(b)),
    ]);
  }
  private readonly aggregateExpiryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly aggregateClosures = new Map<Promise<void>, { client: string }>();
  /** Sticky shutdown proof, not an admission barrier or public replay history.
   * Retired owners cannot resume; unrelated owners must remain usable. Keep only
   * bounded text samples, not Error/cause graphs or an ever-growing owner set. */
  private readonly disposalFailures = {
    count: 0,
    recent: [] as { owner: string; message: string }[],
  };
  private recordDisposalFailure(owner: string, error: unknown) {
    this.disposalFailures.count = Math.min(
      Number.MAX_SAFE_INTEGER,
      this.disposalFailures.count + 1,
    );
    this.disposalFailures.recent.push({
      owner,
      message: (error instanceof Error
        ? error.message
        : typeof error === 'string'
          ? error
          : 'Unknown disposal failure.'
      ).slice(0, 1024),
    });
    if (this.disposalFailures.recent.length > 32) this.disposalFailures.recent.shift();
  }
  private forgetAggregateFrame(key: string) {
    clearTimeout(this.aggregateExpiryTimers.get(key));
    this.aggregateExpiryTimers.delete(key);
    this.aggregateFrames.delete(key);
  }
  private retireAggregateFrame(key: string) {
    const entry = this.aggregateFrames.get(key);
    if (!entry) return;
    this.forgetAggregateFrame(key);
    let work: Promise<void> | undefined;
    try {
      work = aggregateRowAddition(entry.frame).close();
    } catch (error) {
      this.recordDisposalFailure('aggregate:' + entry.frameId, error);
      throw error;
    }
    if (work) {
      this.aggregateClosures.set(work, { client: entry.client });
      void work.then(
        () => this.aggregateClosures.delete(work),
        (error) => {
          this.aggregateClosures.delete(work);
          this.recordDisposalFailure('aggregate:' + entry.frameId, error);
        },
      );
    }
    return work;
  }
  private scheduleAggregateExpiry(key: string) {
    clearTimeout(this.aggregateExpiryTimers.get(key));
    const entry = this.aggregateFrames.get(key)!;
    this.aggregateExpiryTimers.set(
      key,
      setTimeout(
        () => {
          try {
            this.retireAggregateFrame(key);
          } catch {
            // retireAggregateFrame already recorded the failure. Contain the
            // background exception without counting the same owner twice.
          }
        },
        Math.max(1, entry.expires - Date.now()),
      ).unref(),
    );
  }
  private closeAggregateFrames(id: string, client?: string) {
    const errors: unknown[] = [];
    for (const [key, entry] of this.aggregateFrames)
      if (entry.project === id && (!client || entry.client === client)) {
        try {
          this.retireAggregateFrame(key);
        } catch (error) {
          errors.push(error);
        }
      }
    if (errors.length) throw new AggregateError(errors, 'Aggregate disposal failed.');
  }
  private async drainOwners(
    executions: (ScriptExecution | WorkspaceExecution)[],
    aggregateKeys: string[],
    message: string,
    scope: 'shutdown' | { clientPrefix: string },
  ) {
    const results = await Promise.allSettled([
      ...executions.map(async (execution) => {
        await execution.cancel(message);
        // finishExecution records the failure once, before history can vanish.
        if (execution.disposalFailure) throw execution.disposalFailure;
      }),
      ...aggregateKeys.map(async (key) => this.retireAggregateFrame(key)),
      ...[...this.aggregateClosures]
        .filter(([, owner]) => scope === 'shutdown' || owner.client.startsWith(scope.clientPrefix))
        .map(([work]) => work),
    ]);
    const errors = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (scope === 'shutdown' && this.disposalFailures.count)
      errors.push(
        new AggregateError(
          this.disposalFailures.recent.map(
            ({ owner, message }) => new Error(owner + ': ' + message),
          ),
          `${this.disposalFailures.count} owner disposal failures recorded; samples limited to 32.`,
        ),
      );
    if (errors.length) throw new AggregateError(errors, 'Runtime connection disposal failed.');
  }
  private readonly runningProjects = new Set<string>();
  private readonly workspaceTurns = new Map<string, string>();
  readonly sessionWorkspaces = new ApplicationSessionWorkspaces();
  #workspaceEnabled = false;
  #authorizeWorkspaceRetry?: WorkspaceRetryAuthority;
  get sessionWorkspaceRootsEnabled() {
    return this.#workspaceEnabled;
  }
  #runtimeHostBound = false;

  /** Select the graph before mounting routes or admitting any execution. A
   * deploy starts with a fresh store; it cannot reinterpret live legacy state. */
  enableSessionWorkspaceRoots(authorizeRetry?: WorkspaceRetryAuthority) {
    if (
      this.#runtimeHostBound ||
      this.sessions.size ||
      this.runningProjects.size ||
      this.executions.size ||
      this.listingCache.size ||
      this.aggregateFrames.size
    )
      throw new Error('Enable workspace roots before serving runtime requests.');
    this.#workspaceEnabled = true;
    this.#authorizeWorkspaceRetry = authorizeRetry;
  }

  bindRuntimeHost() {
    this.#runtimeHostBound = true;
  }
  private workspaceProjectBusy(project: string) {
    return (
      [...this.workspaceTurns.values()].includes(project) ||
      [...this.workspaceAggregates.values()].some(
        (entry) => entry.project === project && !entry.owner.ended,
      )
    );
  }
  private projectBusy(project: string) {
    return this.runningProjects.has(project) || this.workspaceProjectBusy(project);
  }
  private shuttingDown = false;
  private assertAcceptingWork() {
    if (this.shuttingDown)
      throw new StorageError(
        'サーバーを終了しています。保存済みデータを確認してから再接続してください。',
        503,
      );
  }
  private readonly executions = new Map<
    string,
    {
      project: string;
      client: string;
      user?: RuntimeUser;
      requestId: string;
      execution: ScriptExecution | WorkspaceExecution;
      /** Immutable first delivery of a retained direct XF310 open attempt. */
      aggregateOpen?: Promise<ExecutionState>;
      /** Original keys for keyed lookup before the first aggregate offer. */
      aggregateOpenKeys?: RecordValues;
      finishedAt?: number;
      outputSeconds?: number;
      outputExpiresAt?: number;
      durableOutputOwner?: string;
      fingerprint: string;
      /** Host-recorded launch anchor, never a request-supplied parent. */
      authorityRoot: string;
      aggregateOwned: boolean;
      design: ApplicationState;
      active: {
        document: ModelDocument;
        revision: number;
        session: { id: string; startedAt: string; attributes: RecordValues };
      };
    }
  >();
  constructor(
    readonly root: string,
    private readonly resolveUser?: (project: string, client: string) => RuntimeUser | undefined,
    private readonly reportAdapters: ReportAdapters = {},
    /** Injectable server clock and lease for deterministic scheduler tests. */
    private readonly timerClock: () => number = Date.now,
    private readonly timerLeaseMs: number = 300000,
    private readonly timerLimits: TimerExecutionLimits = {},
  ) {
    sqlitePath(root); // Validate configured roots before creating any files/directories.
    if (!Number.isSafeInteger(timerLeaseMs) || timerLeaseMs <= 0)
      throw new RangeError('Timer lease must be a positive integer.');
    for (const [name, value, min, max] of [
      ['operations', timerLimits.operations, 1, 10000],
      ['stepMs', timerLimits.stepMs, 1, SCRIPT_STEP_BUDGET_MS],
      ['lines', timerLimits.lines, 2, 200],
    ] as const)
      if (value !== undefined && (!Number.isSafeInteger(value) || value < min || value > max))
        throw new RangeError('Invalid timer limit: ' + name);
    this.timerLimits = { ...timerLimits };
    this.hostAccess = new HostAccessPolicy(root);
    this.hostChooser = new HostChooser(this.hostAccess);
    this.reportAdapters = { ...defaultReportAdapters, ...reportAdapters };
    mkdirSync(root, { recursive: true });
    this.scheduleOperationalSweep(true);
    this.operationalSweep = setInterval(() => this.scheduleOperationalSweep(), 5 * 60_000).unref();
  }

  private journal(id: string) {
    return new OperationalJournal(this.directory(id), id);
  }

  operationalHistory(id: string, before?: string, owner?: string): OperationalHistory {
    this.get(id);
    const journal = this.journal(id);
    if (this.operationalRecovery) this.maintainOperationalJournal(id, journal, true);
    return {
      ...journal.list(before),
      policy: journal.policy(),
      ...(owner && { downloads: journal.downloads(owner) }),
    };
  }

  retainedDownload(id: string, owner: string, run: string, output: string) {
    this.get(id);
    const result = this.journal(id).downloads(owner, { run, output })[0];
    if (!result?.bytes) throw new StorageError('出力ファイルが見つかりません。', 404);
    return { name: result.name, bytes: result.bytes, mime: retainedOutputMime(result.name) };
  }

  runtimeOutputLibrary(id: string, user: string, target?: { run: string; output: string }) {
    this.get(id);
    return this.journal(id).downloads(user, target, true);
  }

  archiveExecutionOutput(
    id: string,
    owner: string,
    run: string,
    output: string,
    destination: string,
    target: 'attachment' | 'workspace' = 'attachment',
  ) {
    this.assertAcceptingWork();
    const result = this.retainedDownload(id, owner, run, output);
    const suffix = result.name.toLowerCase().endsWith('.xlsx') ? '.xlsx' : '.pdf';
    if (assetPath(destination) !== destination || !destination.toLowerCase().endsWith(suffix))
      throw new StorageError(
        `出力先にはプロジェクト内の相対パス（${suffix}）を指定してください。`,
        422,
      );
    if (target === 'workspace') {
      const main = join(this.directory(id), 'data.sqlite3');
      const { revision } = workspaceInventory(main);
      return putWorkspaceFile(main, revision, destination, result.bytes.toString('base64'), true);
    }
    return this.withApplication(id, (db) => {
      const current = readAssets(db);
      const saved = writeAsset(
        db,
        current.revision,
        {
          path: destination,
          name: destination.split('/').at(-1)!,
          kind: 'attachment',
          mime: result.mime,
          metadata: {},
          base64: result.bytes.toString('base64'),
        },
        true,
      );
      return { path: destination, revision: saved.revision };
    });
  }

  retainExecutionOutput(
    id: string,
    run: string,
    owner: string,
    name: string,
    bytes: Uint8Array,
    output = randomUUID() as string,
    binding?: RuntimeOutputBinding,
  ) {
    const journal = this.journal(id);
    journal.retainOutput(
      owner,
      { run, output, name, expiresAt: Date.now() + journal.policy().outputSeconds * 1000 },
      bytes,
      binding,
    );
  }

  configureOperationalRetention(id: string, policy: OperationalPolicy) {
    this.assertAcceptingWork();
    this.get(id);
    return this.journal(id).configure(policy);
  }

  legacyOperationalHistory(id: string, offset = 0) {
    return this.withApplication(id, (db) => legacySessionHistory(db, false, offset), false, false);
  }

  private readonly legacyBrowse = new LegacyHistoryBrowse();

  legacyOperationalHistoryPage(id: string, owner: string, offset: number, cursor?: string) {
    this.assertAcceptingWork();
    this.get(id);
    return this.legacyBrowse.page(id, owner, offset, cursor, () =>
      this.withApplication(
        id,
        (db) => transaction(db, () => legacySessionHistory(db, false, 0, true), 'DEFERRED'),
        false,
        false,
      ),
    );
  }

  managedLegacyOperationalHistoryPage(id: string, migrate: boolean, offset: number) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > 100_000)
      throw new StorageError('旧履歴のページ位置が不正です。', 422);
    const snapshot = this.managedLegacyOperationalHistory(id, migrate);
    if (!snapshot) return null;
    const end = offset + legacyHistoryPageSize;
    return {
      ...snapshot,
      tables: snapshot.tables.map((table) => ({
        ...table,
        rows: table.rows.slice(offset, end),
        more: table.rows.length > end,
      })),
    };
  }

  managedLegacyOperationalHistory(id: string, migrate = false) {
    this.get(id);
    const journal = this.journal(id);
    if (!migrate) return journal.legacySnapshot();
    this.assertAcceptingWork();
    return this.withApplication(
      id,
      (db) => {
        const snapshot = transaction(
          db,
          () => {
            const active = activeApplication(db);
            const tables = legacySessionHistory(db, true);
            if (!tables.length || tables.some((table) => table.more))
              throw new StorageError(
                `旧制御表の履歴を移行できません（対象なし、または各表${legacyHistoryMigrationLimit}件を超えています）。`,
                422,
              );
            const row = db
              .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
              .get(active.revision)!;
            return {
              revision: active.revision,
              document: active.document.id,
              definitionSha256: createHash('sha256').update(String(row.definition)).digest('hex'),
              tables,
            };
          },
          'DEFERRED',
        );
        return journal.saveLegacySnapshot(snapshot);
      },
      false,
      false,
    );
  }

  operationalDefinition(id: string, revision: number, documentId: string, managed = false) {
    if (!Number.isSafeInteger(revision) || revision <= 0)
      throw new StorageError('履歴の定義版が不正です。', 422);
    return this.withApplication(
      id,
      (db) => {
        if (
          !db
            .prepare(
              "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_definition_versions'",
            )
            .get()
        )
          throw new StorageError('履歴の定義版は保存されていません。', 404);
        const row = db
          .prepare('SELECT definition, created FROM xtea_definition_versions WHERE revision=?')
          .get(revision);
        if (managed) {
          const snapshot = this.journal(id).legacySnapshot();
          if (
            !row ||
            !snapshot?.definitionSha256 ||
            snapshot.revision !== revision ||
            snapshot.document !== documentId ||
            snapshot.definitionSha256 !==
              createHash('sha256').update(String(row.definition)).digest('hex')
          )
            throw new StorageError('移行時の定義版を確認できません。', 404);
        }
        const document =
          row &&
          applicationSchema
            .parse(JSON.parse(String(row.definition)))
            .documents.find((item) => item.id === documentId);
        if (!row || !document) throw new StorageError('履歴の定義版は保存されていません。', 404);
        return {
          revision,
          created: String(row.created),
          documentId,
          name: document.name,
          functions: document.functions.map(({ id, name, type, table }) => ({
            id,
            name,
            type,
            table,
          })),
          tables: document.tables.map(({ id, name, fields }) => ({
            id,
            name,
            fields: fields.map(({ id, name, type, virtual }) => ({ id, name, type, virtual })),
          })),
        };
      },
      false,
      false,
    );
  }

  private *operationalProjects() {
    try {
      for (const entry of readdirSync(this.root, { withFileTypes: true }))
        if (entry.isDirectory() && projectIdSchema.safeParse(entry.name).success) yield entry.name;
    } catch (error) {
      // The project root may have been removed after its runtime handles closed.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
  }

  private maintainOperationalJournal(id: string, journal: OperationalJournal, recover: boolean) {
    if (recover && this.operationalRecovery) {
      if (this.operationalRecovery.has(id)) return;
      this.operationalRecovery.add(id);
    }
    try {
      journal.sweep();
      if (recover) journal.recoverInterrupted();
    } catch {
      // Damaged/inaccessible operational storage is not business data. Leave
      // it intact; an explicit log read or the next execution reports it.
      console.warn('Operational history cleanup failed for project ' + id);
    }
  }

  private sweepOperationalProject(id: string, recover: boolean) {
    try {
      this.get(id);
    } catch (error) {
      if (!(error instanceof StorageError && error.status === 404))
        console.warn('Operational history cleanup failed for project ' + id);
      return;
    }
    this.maintainOperationalJournal(id, this.journal(id), recover);
  }

  private scheduleOperationalSweep(recover = false) {
    if (this.shuttingDown || this.operationalSweepTurn) return;
    const projects = this.operationalProjects();
    const next = () => {
      try {
        const item = projects.next();
        if (!item.done) {
          this.sweepOperationalProject(item.value, recover);
          this.operationalSweepTurn = setImmediate(next).unref();
          return;
        }
      } catch {
        console.warn('Operational history cleanup could not list the project root.');
      }
      if (recover) this.operationalRecovery = undefined;
      this.operationalSweepTurn = undefined;
    };
    // Never hold HTTP startup (or every request in a timer turn) behind every
    // journal on disk. Short-lived local commands need not scan unrelated projects.
    this.operationalSweepTurn = setImmediate(next).unref();
  }

  private logSession(
    id: string,
    session: RuntimeSession,
    event: NonNullable<ActivityRecord['sessionEvent']>,
    failed = false,
  ) {
    const journal = this.journal(id);
    try {
      journal.append(
        {
          actor: `${session.principalRole ?? 'local'}:${session.user?.ID ?? session.id}`,
          sessionEvent: event,
          startedAt: session.startedAt,
          ...(event !== 'ACT' && { endedAt: new Date().toISOString() }),
          outcome:
            failed || event === 'ERR' || event === 'START_FAILED'
              ? 'failed'
              : event === 'ACT'
                ? 'running'
                : 'completed',
          documentId: session.document,
          revision: session.revision,
          functionId: '',
          sessionId: session.id,
          executionId: '',
          ...(failed && { error: 'セッション終了スクリプトまたは終了処理に失敗しました。' }),
        },
        journal.policy().segmentKiB,
      );
    } catch {
      console.warn('Session history could not be saved for project ' + id);
    }
  }

  private runDirectActivity<T>(
    project: string,
    session: RuntimeSession,
    functionId: string,
    phase: NonNullable<ActivityRecord['phase']>,
    execute: () => T,
  ) {
    const journal = this.journal(project);
    const executionId = randomUUID();
    const activity = new ExecutionActivity(
      {
        actor: `${session.principalRole ?? 'local'}:${session.user?.ID ?? session.id}`,
        sessionId: session.id,
        documentId: session.document,
        revision: session.revision,
        executionId,
        functionId,
        phase,
      },
      (row) => journal.append(row, journal.policy().segmentKiB),
    );
    return activity.invokeSync({ frameId: executionId, functionId, depth: 0 }, execute);
  }

  private beginExecutionActivity(
    id: string,
    session: RuntimeSession,
    execution: ScriptExecution | WorkspaceExecution,
  ) {
    const entry = this.executions.get(execution.state.id)!;
    const journal = this.journal(id);
    execution.activity = new ExecutionActivity(
      {
        actor: `${session.principalRole ?? 'local'}:${session.user?.ID ?? session.id}`,
        sessionId: session.id,
        executionId: execution.state.id,
        documentId: entry.active.document.id,
        revision: entry.active.revision,
        functionId: execution.state.functionId,
      },
      (row) => {
        const policy = journal.policy();
        journal.append(
          row,
          operationalSegmentKiB(policy, entry.active.document.attributes.LoggingSize),
        );
      },
    );
    try {
      entry.outputSeconds = journal.policy().outputSeconds;
    } catch {
      // Keep default in-memory retention on policy failure; the log write
      // reports the underlying operational storage problem on the run.
    }
    if (session.principalRole === 'owner') entry.durableOutputOwner = session.user?.ID;
    execution.activity.start();
  }

  private authenticatedContext(project: string, client: string) {
    this.assertRuntimeClient(client);
    // Authentication and tab namespaces isolate executions; neither is a
    // substitute for the trusted user adapter's attributes.
    this.observeLocalClient(client);
    const authentication = /^xtea-auth:([0-9a-f]{64}):(.+)$/i.exec(client);
    if (
      client.toLowerCase().startsWith('xtea-auth:') &&
      !authentication &&
      this.authenticatedIdentities.size
    )
      throw new StorageError('認証セッションを確認できません。', 401);
    const scoped = authentication?.[2] ?? client;
    const identity = /^xtea-tab:[0-9a-f-]{36}:(.+)$/i.exec(scoped)?.[1] ?? scoped;
    let user: RuntimeUser | undefined;
    let runtime = false;
    let principalRole: 'owner' | 'runtime' | undefined;
    let menuGrant: unknown;
    if (authentication && this.authenticatedIdentities.size) {
      const matches = [...this.authenticatedIdentities].flatMap((resolve) => {
        const found = resolve(authentication[1]!);
        return found ? [found] : [];
      });
      if (matches.length !== 1) throw new StorageError('認証セッションが終了しました。', 401);
      const authenticated = matches[0]!;
      principalRole = authenticated.role;
      if (authenticated.role === 'runtime') {
        if (authenticated.project !== project)
          throw new StorageError('プロジェクトが見つかりません。', 404);
        user = authenticated.user;
        runtime = true;
        menuGrant = authenticated.menuGrant;
      } else user = authenticated.user;
    } else user = this.resolveUser?.(project, identity);
    if (
      user &&
      (typeof user.ID !== 'string' ||
        !user.ID.trim() ||
        user.ID.length > 256 ||
        [user.Name, user.EmployeeNo, user.EmailAddress].some(
          (value) => value != null && typeof value !== 'string',
        ))
    )
      throw new StorageError('認証済み利用者の属性を確認してください。', 422);
    // The adapter may carry credentials or other host-only fields. Never retain them
    // in a runtime session, checkpoint or execution snapshot.
    const sanitized = user
      ? {
          ID: user.ID,
          Name: user.Name,
          EmployeeNo: user.EmployeeNo,
          EmailAddress: user.EmailAddress,
        }
      : undefined;
    if (runtime && !sanitized) throw new StorageError('認証済み利用者を確認してください。', 401);
    return { user: sanitized, runtime, menuGrant, principalRole };
  }
  private authenticatedUser(project: string, client: string) {
    return this.authenticatedContext(project, client).user;
  }

  /** A runtime invocation retains a trusted authentication snapshot, never a
   * request-supplied user or grant. Recheck it at engine dispatch/checkpoints;
   * owner/local execution remains on its existing path. This is not a root or
   * child function authorization decision. */
  private executionAuthorization(
    project: string,
    client: string,
    expected = this.authenticatedContext(project, client),
  ) {
    if (!expected.runtime) return undefined;
    const snapshot = structuredClone(expected);
    return () => {
      const current = this.authenticatedContext(project, client);
      if (!current.runtime || !isDeepStrictEqual(current, snapshot))
        throw new StorageError('認証セッションが終了しました。', 401);
    };
  }

  /** Keep writes to the asset store out of a switched project's maintenance barrier. */
  assertAssetMaintenance(id: string) {
    if (this.#workspaceEnabled && this.projectBusy(id))
      throw new StorageError('このプロジェクトは処理の実行・入力待ちです。', 409);
  }

  /** Explicitly imported project assets only; no access to arbitrary host paths. */
  putContent(id: string, path: string, mime: string, base64: string) {
    this.get(id);
    this.assertAssetMaintenance(id);
    if (contentPath(path) !== path) throw new StorageError('安全でないコンテンツパスです', 422);
    if (
      !['text/html', 'text/css', 'image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(
        mime,
      )
    )
      throw new StorageError('対応していない形式です', 422);
    const bytes = Buffer.from(base64, 'base64');
    if (!bytes.length || bytes.length > 1024 * 1024 || bytes.toString('base64') !== base64)
      throw new StorageError('コンテンツのサイズまたは形式が不正です', 422);
    const db = this.openProjectDatabase(id);
    try {
      const current = readAssets(db);
      writeAsset(db, current.revision, {
        path,
        name: path.split('/').at(-1)!,
        kind: mime.startsWith('image/') ? 'image' : 'attachment',
        mime,
        base64,
        metadata: current.assets.find((asset) => asset.path === path)?.metadata ?? {},
      });
    } finally {
      db.close();
    }
    return { path, mime };
  }

  getContent(id: string, path: string) {
    this.get(id);
    if (contentPath(path) !== path) throw new StorageError('安全でないコンテンツパスです', 422);
    const db = this.openProjectDatabase(id);
    try {
      const row = readAssets(db).assets.find((asset) => asset.path === path);
      if (!row) throw new StorageError('関連付けられたコンテンツが見つかりません', 404);
      return { path, mime: row.mime, base64: row.base64 };
    } finally {
      db.close();
    }
  }

  workspaceFiles(id: string) {
    this.get(id);
    return workspaceInventory(join(this.directory(id), 'data.sqlite3'));
  }
  putWorkspaceFile(id: string, revision: number, path: string, base64: string) {
    this.get(id);
    return putWorkspaceFile(join(this.directory(id), 'data.sqlite3'), revision, path, base64);
  }
  readWorkspaceFile(id: string, path: string) {
    this.get(id);
    return readWorkspaceFile(join(this.directory(id), 'data.sqlite3'), path);
  }
  deleteWorkspaceFile(id: string, revision: number, path: string) {
    this.get(id);
    return removeWorkspaceFile(join(this.directory(id), 'data.sqlite3'), revision, path);
  }

  private readProjectAssets(id: string) {
    this.get(id);
    // Only live-execution asset reads use a committed, read-only snapshot. In
    // particular they must not recover durable numbers into a locked main DB.
    if (this.projectBusy(id))
      return readCommittedAssetSnapshot(join(this.directory(id), 'data.sqlite3'));
    return this.withApplication(id, (db) => readAssets(db));
  }
  /** Host-only category read for an independently authorized runtime frame.
   * The returned candidates are never the owner inventory or its metadata DTO. */
  runtimeImageAssets(id: string, folder: string) {
    const { assets } = this.readProjectAssets(id);
    return assets.flatMap((asset) => {
      if (asset.kind !== 'image') return [];
      // Preserve the scalar reference accepted by IMAGE fields; a CURRENT-rooted
      // spelling makes image assets outside the configured folder selectable.
      const name = assetReference(asset.path, assets, folder) ?? `<CURRENT>/${asset.path}`;
      const resolved = resolveAsset(name, assets, folder);
      return resolved.status === 'resolved' && resolved.path === asset.path
        ? [{ name, asset }]
        : [];
    });
  }
  assets(id: string) {
    const inventory = assetInventoryOf(this.readProjectAssets(id));
    const state = this.application(id);
    return {
      ...inventory,
      definitionRevision: state.revision,
      diagnostics: assetDiagnostics(state.definition, inventory.assets),
    };
  }
  putAsset(id: string, revision: number, asset: ProjectAsset) {
    return this.withApplication(id, (db) => writeAsset(db, revision, asset));
  }
  removeAsset(id: string, revision: number, path: string) {
    if (assetIdentity(path) !== path) throw new StorageError('安全でないパスです', 422);
    return this.withApplication(id, (db) => deleteAsset(db, revision, path));
  }
  /** Owner-side design presentation uses exact legacy filename precedence over a single snapshot. */
  modelerOutputAssets(id: string) {
    return new Map(this.readProjectAssets(id).assets.map((asset) => [asset.path, asset]));
  }
  resolveProjectAsset(id: string, reference: string, folder = '') {
    return resolveAsset(reference, this.readProjectAssets(id).assets, folder);
  }
  projectAsset(id: string, path: string) {
    const { assets } = this.readProjectAssets(id);
    const resolved = resolveAsset(path, assets);
    if (resolved.status !== 'resolved')
      throw new StorageError(resolved.reason, resolved.status === 'missing' ? 404 : 422);
    return assets.find((asset) => asset.path === resolved.path)!;
  }
  exportAssets(id: string): PortableAssets {
    return this.withApplication(id, (db, initial) => ({
      format: 'xtea-project-assets',
      version: 1,
      definition: { ...applicationState(db, initial).definition, referenceOrderVersion: 1 },
      ...((readSqlContext(db).context ??
      applicationState(db, initial).definition.sqlContextCandidate)
        ? {
            sqlContext: (readSqlContext(db).context ??
              applicationState(db, initial).definition.sqlContextCandidate)!,
          }
        : {}),
      assets: readAssets(db).assets,
    }));
  }
  importAssets(id: string, revision: number, definitionRevision: number, input: PortableAssets) {
    const bundle = portableAssetsSchema.safeParse(input);
    if (!bundle.success) throw new StorageError('対応していない可搬パッケージです', 422);
    return this.withApplication(id, (db, initial) => {
      migrateAssets(db);
      const state = saveApplication(
        db,
        initial,
        definitionRevision,
        {
          ...bundle.data.definition,
          ...(bundle.data.sqlContext ? { sqlContextCandidate: bundle.data.sqlContext } : {}),
        },
        () => replaceAssets(db, revision, bundle.data.assets, true),
        { restoreNativeOwners: true },
      );
      return { revision: state.revision, assets: assetInventory(db) };
    });
  }

  sqlCompatibilityContext(id: string) {
    return this.withApplication(id, (db, initial) => ({
      ...readSqlContext(db),
      candidates: sqlContextCandidates(applicationState(db, initial).definition.documents),
      portableCandidate: applicationState(db, initial).definition.sqlContextCandidate ?? null,
    }));
  }
  saveSqlCompatibilityContext(
    id: string,
    revision: number,
    context: SqlCompatibilityContext | null,
  ) {
    const result = this.withApplication(id, (db) => writeSqlContext(db, revision, context));
    this.invalidateListingCache(id);
    this.closeAggregateFrames(id);
    return result;
  }

  private directory(id: string): string {
    if (!projectIdSchema.safeParse(id).success)
      throw new StorageError('プロジェクトが見つかりません。', 404);
    return join(this.root, id);
  }

  get(id: string): Project {
    const file = join(this.directory(id), 'project.json');
    if (!existsSync(file)) throw new StorageError('プロジェクトが見つかりません。', 404);
    const project = projectSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (project.id !== id) throw new StorageError('プロジェクトの識別子が一致しません。', 500);
    return project;
  }

  definition(id: string): Definition {
    this.get(id);
    return definitionSchema.parse(
      JSON.parse(readFileSync(join(this.directory(id), 'definition.json'), 'utf8')),
    );
  }

  list(): { projects: Project[]; unreadable: string[] } {
    const projects: Project[] = [];
    const unreadable: string[] = [];
    for (const entry of readdirSync(this.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || !projectIdSchema.safeParse(entry.name).success) continue;
      try {
        projects.push(this.get(entry.name));
      } catch {
        unreadable.push(entry.name);
      }
    }
    projects.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { projects, unreadable };
  }

  create(input: ProjectInput): Project {
    const values = projectInputSchema.parse(input);
    const project = projectSchema.parse({
      ...values,
      id: randomUUID(),
      formatVersion: 1,
      createdAt: new Date().toISOString(),
    });
    return this.publish(project);
  }

  private publish(project: Project, writeExtras?: (directory: string) => void): Project {
    sqlitePath(this.root); // Recheck at creation/import, before staging or metadata I/O.
    // Publish the directory only after JSON and the SQLite transaction are complete.
    const staging = join(this.root, '.creating-' + project.id);
    mkdirSync(staging);
    writeFileSync(join(staging, 'project.json'), JSON.stringify(project, null, 2) + '\n', {
      flag: 'wx',
    });
    writeFileSync(
      join(staging, 'definition.json'),
      JSON.stringify({ formatVersion: 1, tables: [] }, null, 2) + '\n',
      { flag: 'wx' },
    );
    const db = this.openProjectDatabase(project.id, join(staging, 'data.sqlite3'));
    try {
      transaction(db, () => {
        db.exec('PRAGMA user_version = 1');
      });
    } finally {
      db.close();
    }
    writeExtras?.(staging);
    const destination = this.directory(project.id);
    // Windows scanners may briefly hold a newly written source/SQLite file after close.
    // Retry only transient sharing errors; never replace an existing project.
    for (let attempt = 0; ; attempt++) {
      try {
        renameSync(staging, destination);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (
          process.platform !== 'win32' ||
          attempt >= 7 ||
          !['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') ||
          existsSync(destination)
        )
          throw error;
        Atomics.wait(
          new Int32Array(new SharedArrayBuffer(4)),
          0,
          0,
          Math.min(25 * 2 ** attempt, 250),
        );
      }
    }
    return project;
  }

  importLegacy(input: LegacyImportInput): Project {
    // Parse and validate every file before publishing any project or touching existing projects.
    const { bundle, sources } = importLegacyFiles(input);
    const project = projectSchema.parse({
      id: randomUUID(),
      formatVersion: 1,
      name: input.name,
      template: 'legacy',
      description: '旧X-TEAの定義を取り込んだプロジェクト',
      createdAt: new Date().toISOString(),
    });
    return this.publish(project, (directory) => {
      mkdirSync(join(directory, 'sources'));
      writeFileSync(join(directory, 'legacy.json'), JSON.stringify(bundle, null, 2) + '\n', {
        flag: 'wx',
      });
      for (const source of sources) {
        const prefix = join(directory, 'sources', source.document.id);
        writeFileSync(
          prefix + (source.document.kind === 'design' ? '.xead' : '.xeaf'),
          source.bytes,
          { flag: 'wx' },
        );
        writeFileSync(prefix + '.json', JSON.stringify(source.tree), { flag: 'wx' });
      }
    });
  }

  legacy(id: string): LegacyBundle {
    if (this.get(id).template !== 'legacy')
      throw new StorageError('取り込まれた定義はありません。', 404);
    return legacyBundleSchema.parse(
      JSON.parse(readFileSync(join(this.directory(id), 'legacy.json'), 'utf8')),
    );
  }

  private withLegacyData<T>(id: string, action: (db: DatabaseSync, bundle: LegacyBundle) => T): T {
    if (this.projectBusy(id))
      throw new StorageError('このプロジェクトは処理の実行・入力待ちです。', 409);
    const bundle = this.legacy(id);
    const file = sqlitePath(join(this.directory(id), 'data.sqlite3'));
    if (!existsSync(file)) throw new StorageError('データベースが見つかりません。', 500);
    const db = this.openProjectDatabase(id);
    try {
      return action(db, bundle);
    } finally {
      db.close();
    }
  }

  importLegacyData(id: string, input: LegacyDataInput) {
    return this.withLegacyData(id, (db, bundle) => {
      // Refresh derived metadata from preserved originals, including projects imported by older versions.
      const files = bundle.documents
        .filter((doc) => doc.kind === 'runtime')
        .map((doc) => ({
          name: doc.filename,
          base64: this.legacySource(id, doc.id).bytes.toString('base64'),
        }));
      if (!files.length)
        throw new StorageError('実行仕様（xeaf）のあるプロジェクトへ取り込んでください。', 422);
      return importData(db, importLegacyFiles({ name: 'データ照合', files }).bundle, input);
    });
  }

  legacyDataReport(id: string) {
    return this.withLegacyData(id, (db) => dataReport(db));
  }
  legacyDataSummary(id: string) {
    return this.withLegacyData(id, (db) => dataSummary(db));
  }

  legacyDataPage(id: string, table: string, search = '', offset = 0) {
    return this.withLegacyData(id, (db) => dataPage(db, table, search, offset));
  }

  legacyDataOriginal(id: string) {
    return this.withLegacyData(id, (db) => dataOriginal(db));
  }

  private withApplication<T>(
    id: string,
    action: (db: DatabaseSync, initial: ApplicationDefinition) => T,
    allowIdleAggregate = false,
    initialize = true,
    workspaceRuntime = false,
  ): T {
    this.assertAcceptingWork();
    if (
      (this.runningProjects.has(id) && !allowIdleAggregate) ||
      (!workspaceRuntime && this.workspaceProjectBusy(id))
    )
      throw new StorageError(
        'このプロジェクトは処理の実行・入力待ちです。実行中の処理を完了または中止してください。',
        409,
      );
    const project = this.get(id);
    let initial!: ApplicationDefinition;
    if (project.template === 'legacy') {
      const bundle = this.legacy(id);
      const trees = Object.fromEntries(
        bundle.documents.map((source) => [
          source.id,
          JSON.parse(
            readFileSync(join(this.directory(id), 'sources', source.id + '.json'), 'utf8'),
          ) as XmlNode,
        ]),
      );
      initial = applicationFromLegacy(bundle, trees);
    }
    const db = this.openProjectDatabase(id);
    try {
      if (project.template !== 'legacy')
        initial = applicationFromV1(db, this.definition(id), project);
      // Restored unsaved/design-only projects retain the original initial document identities.
      if (existsSync(join(this.directory(id), 'initial.json')))
        initial = applicationSchema.parse(
          JSON.parse(readFileSync(join(this.directory(id), 'initial.json'), 'utf8')),
        );
      // Complete additive platform initialization before issuing application
      // snapshots. Later asset/preview reads must not invalidate an inspected
      // plan by creating their own schema; actual asset writes still do.
      if (!allowIdleAggregate && initialize) {
        migrateAssets(db);
        migrateDetailDefinitions(db, initial, this.directory(id));
      }
      return action(db, initial);
    } finally {
      closeDatabase(db);
    }
  }

  /** Host-only legacy credential/profile reads never initialize runtime or run scripts. */
  legacyAccount(id: string, user: string): LegacyRuntimeAccount | undefined {
    return this.withLegacyAccounts(id, false, (db, document) =>
      legacyRuntimeAccount(db, document, user),
    );
  }
  legacyAccounts(id: string) {
    return this.withLegacyAccounts(id, false, (db, document) =>
      legacyRuntimeAccountIds(db, document).map(
        (user) => legacyRuntimeAccount(db, document, user)!.profile,
      ),
    );
  }
  /** Hold the source writer lock through the synchronous strong-store commit.
   * No original row is updated; a stale verification may not install an upgrade. */
  upgradeLegacyAccount<T>(
    id: string,
    user: string,
    tag: string,
    action: (account: LegacyRuntimeAccount) => T,
  ): T {
    return this.withLegacyAccounts(id, true, (db, document) => {
      const current = legacyRuntimeAccount(db, document, user);
      if (!current || current.tag !== tag)
        throw new StorageError('旧利用者が変更されています。再試行してください。', 409);
      return action(current);
    });
  }
  private withLegacyAccounts<T>(
    id: string,
    writeLock: boolean,
    action: (db: DatabaseSync, document: ModelDocument) => T,
  ): T {
    this.assertAcceptingWork();
    this.get(id);
    const db = new DatabaseSync(sqlitePath(join(this.directory(id), 'data.sqlite3')), {
      readOnly: !writeLock,
      timeout: 0,
    });
    try {
      db.exec(writeLock ? 'BEGIN IMMEDIATE' : 'BEGIN');
      const result = action(db, activeApplication(db).document);
      if (result instanceof Promise) throw new Error('Legacy account commit must be synchronous.');
      db.exec('COMMIT');
      return result;
    } finally {
      closeDatabase(db);
    }
  }

  /** A new runtime login reads the applied control metadata without allocating a runtime. */
  runtimeLoginAllowed(id: string, userId: string): boolean {
    try {
      this.assertAcceptingWork();
      this.get(id);
      const db = new DatabaseSync(sqlitePath(join(this.directory(id), 'data.sqlite3')), {
        readOnly: true,
        timeout: 0,
      });
      try {
        db.exec('BEGIN');
        const allowed = runtimeLoginAllowed(db, activeApplication(db).document, userId);
        db.exec('COMMIT');
        return allowed;
      } finally {
        closeDatabase(db);
      }
    } catch {
      return false;
    }
  }

  application(id: string) {
    if (this.projectBusy(id)) {
      const running = [...this.executions.values()].find(
        (entry) =>
          entry.project === id && ['running', 'waiting'].includes(entry.execution.state.status),
      );
      if (running) return structuredClone(running.design);
    }
    return this.withApplication(
      id,
      (db, initial) => applicationState(db, initial),
      false,
      !this.workspaceProjectBusy(id),
      this.#workspaceEnabled,
    );
  }
  savedApplicationDefinition(id: string, revision: number) {
    return this.withApplication(id, (db) => savedApplicationDefinition(db, revision), false, false);
  }
  saveApplication(id: string, revision: number, definition: ApplicationDefinition) {
    return this.withApplication(id, (db, initial) =>
      saveApplication(db, initial, revision, definition),
    );
  }
  exportMaintenance(
    id: string,
    options: MaintenanceOptions,
    selection?: Omit<MaintenanceBrowse, 'offset'>,
  ) {
    return this.withApplication(
      id,
      (db) => exportMaintenance(db, options, selection),
      false,
      false,
    );
  }
  importMaintenance(
    id: string,
    options: MaintenanceOptions,
    bytes: Uint8Array,
    signal?: AbortSignal,
  ) {
    return this.withApplication(
      id,
      (db) => importMaintenance(db, options, bytes, signal),
      false,
      false,
    );
  }
  maintenanceTables(id: string) {
    return this.withApplication(id, maintenanceTables, false, false);
  }
  maintenanceBrowse(id: string, input: MaintenanceBrowse) {
    return this.withApplication(id, (db) => maintenanceBrowse(db, input), false, false);
  }
  maintenancePreview(id: string, input: MaintenancePlan) {
    return this.withApplication(id, (db) => maintenancePreview(db, input), false, false);
  }
  maintenanceCommand(id: string, input: MaintenanceCommand) {
    const result = this.withApplication(id, (db) => maintenanceCommand(db, input), false, false);
    if (result.changed || input.operation === 'compact') {
      try {
        try {
          this.invalidateListingCache(id);
        } finally {
          this.closeAggregateFrames(id);
        }
      } catch {
        throw new StorageError(
          '保守は確定しましたが保持中の画面を終了できませんでした。再実行せずデータを確認してください。',
          503,
        );
      }
    }
    return result;
  }
  saveDesignAs(id: string, revision: number, name: string, document: ModelDocument) {
    if (document.kind !== 'design') throw new StorageError('設計モデルのみ別名保存できます。', 422);
    // Read the revision and portable content together. Never save or apply the source draft.
    const { baseline, assets } = this.withApplication(
      id,
      (db, initial) => {
        db.exec('BEGIN');
        try {
          const current = applicationState(db, initial);
          if (current.revision !== revision)
            throw new StorageError(
              '別の画面で設計が変更されています。最新版を確認してください。',
              409,
            );
          const original = current.definition.documents.find((item) => item.id === document.id);
          if (original && original.kind !== 'design')
            throw new StorageError('設計モデルのみ別名保存できます。', 422);
          if (
            original &&
            (original.sourceTree !== document.sourceTree ||
              original.sourceHash !== document.sourceHash)
          )
            throw new StorageError(
              '取込元の定義が変わっています。別の設計モデルとして取り込んでください。',
              422,
            );
          return { baseline: original, assets: readAssets(db).assets };
        } finally {
          // The asset reader can migrate a pre-portable schema on read; don't commit it here.
          db.exec('ROLLBACK');
        }
      },
      false,
      false,
    );
    // Keep the matching original design archive (and its encoding), never a paired runtime source.
    const original =
      this.get(id).template === 'legacy'
        ? this.legacy(id).documents.find(
            (item) =>
              item.kind === 'design' &&
              item.id === document.id &&
              item.sha256 === document.sourceHash,
          )
        : undefined;
    const source = original && {
      bytes: this.legacySource(id, original.id).bytes,
      tree: readFileSync(join(this.directory(id), 'sources', original.id + '.json')),
    };
    const values = projectInputSchema.parse({ name });
    const project = projectSchema.parse({
      ...values,
      ...(source ? { template: 'legacy' } : {}),
      id: randomUUID(),
      formatVersion: 1,
      createdAt: new Date().toISOString(),
    });
    const initial: ApplicationDefinition = {
      formatVersion: 2,
      documents: baseline ? [baseline] : [],
      mappings: [],
    };
    try {
      return this.publish(project, (directory) => {
        if (source && original) {
          mkdirSync(join(directory, 'sources'));
          const prefix = join(directory, 'sources', original.id);
          writeFileSync(prefix + '.xead', source.bytes, { flag: 'wx' });
          writeFileSync(prefix + '.json', source.tree, { flag: 'wx' });
          const bundle: LegacyBundle = {
            formatVersion: 1,
            documents: [original],
            mappingCandidates: [],
          };
          writeFileSync(join(directory, 'legacy.json'), JSON.stringify(bundle, null, 2) + '\n', {
            flag: 'wx',
          });
        }
        const db = this.openProjectDatabase(project.id, join(directory, 'data.sqlite3'));
        try {
          if (assets.length) migrateAssets(db);
          saveApplication(
            db,
            initial,
            0,
            { ...initial, documents: [document] },
            assets.length ? () => replaceAssets(db, 0, assets, true) : undefined,
          );
        } finally {
          db.close();
        }
      });
    } catch (error) {
      try {
        rmSync(join(this.root, '.creating-' + project.id), { recursive: true, force: true });
      } catch {
        /* A failed staging directory is never published. */
      }
      throw error;
    }
  }
  consoleDatabases(id: string) {
    return this.withApplication(id, (db) => consoleDatabases(db), false, false);
  }
  private readonly consoleJobs = new Map<
    string,
    { controller: AbortController; owner?: string; work: Promise<unknown> }
  >();
  private consoleWork<T>(
    id: string,
    action: (signal: AbortSignal) => Promise<T>,
    owner?: string,
  ): Promise<T> {
    this.assertAcceptingWork();
    if (owner && this.revokedAuthSessions.has(owner))
      throw new StorageError('認証セッションが終了しました。', 401);
    if (this.consoleJobs.size >= 2)
      throw new StorageError('SQLコンソールは同時に2件までです。', 409);
    const controller = new AbortController();
    const pending = action(controller.signal); // Existing project-idle checks run before reserving.
    this.runningProjects.add(id);
    const work = pending.finally(() => {
      this.consoleJobs.delete(id);
      this.runningProjects.delete(id);
    });
    this.consoleJobs.set(id, { controller, owner, work });
    return work;
  }
  consoleModules(
    id: string,
    selected: ConsoleDatabase,
    options: { owner?: string; authorize?: () => boolean; signal?: AbortSignal } = {},
  ) {
    return this.consoleWork(
      id,
      (signal) => {
        const job = this.withApplication(
          id,
          (db, initial) => prepareConsoleModules(db, initial, this.directory(id), selected),
          false,
          false,
        );
        return runConsoleProcess(job, {
          authorize: options.authorize,
          signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
        }) as Promise<ConsoleModule[]>;
      },
      options.owner,
    );
  }
  consoleSQL(
    id: string,
    selected: ConsoleDatabase,
    sql: string,
    confirmed: boolean,
    options: { owner?: string; authorize?: () => boolean; signal?: AbortSignal } = {},
  ) {
    return this.consoleWork(
      id,
      (signal) => {
        const job = this.withApplication(
          id,
          (db) => prepareConsoleSQL(db, this.directory(id), selected, sql, confirmed),
          false,
          false,
        );
        // The parent connection is closed before any child can mutate data.
        return (
          runConsoleProcess(job, {
            authorize: options.authorize,
            signal: options.signal ? AbortSignal.any([signal, options.signal]) : signal,
          }) as Promise<ConsoleResult>
        ).then(
          (result) => {
            if (result.updateCount !== null) {
              this.invalidateListingCache(id);
              try {
                this.closeAggregateFrames(id);
              } catch {
                throw new ConsoleProcessError(
                  'SQLの更新は確定しましたが、保持中の画面を正常に終了できませんでした。再実行せずデータを確認してください。',
                  503,
                  'committed',
                );
              }
            }
            return result;
          },
          (error: unknown) => {
            if (error instanceof ConsoleProcessError && error.outcome !== 'rolled-back') {
              // A lost post-COMMIT reply cannot leave a five-minute listing or
              // an editable aggregate based on the old data. Retire before
              // consoleWork releases the project's execution reservation.
              this.invalidateListingCache(id);
              try {
                this.closeAggregateFrames(id);
              } catch {
                // Retirement already evicted every frame and recorded cleanup
                // failures. Preserve the truthful commit-uncertain diagnostic.
              }
            }
            throw error;
          },
        );
      },
      options.owner,
    );
  }
  inspectUnsavedApplication(
    id: string,
    revision: number,
    definition: ApplicationDefinition,
    documentId: string,
  ) {
    return this.withApplication(id, (db, initial) =>
      inspectUnsavedApplication(db, initial, revision, definition, documentId),
    );
  }
  inspectEditorSchema(id: string, documentId: string, revision: number) {
    return this.withApplication(
      id,
      (db, initial) => {
        db.exec('BEGIN');
        try {
          return inspectEditorSchema(db, initial, documentId, revision, this.directory(id));
        } finally {
          db.exec('ROLLBACK');
        }
      },
      false,
      false,
    );
  }
  archiveEditorModule(
    id: string,
    documentId: string,
    table: string,
    revision: number,
    token?: string,
    deactivate = false,
    mode: 'archive' | 'drop' = 'archive',
  ) {
    const result = this.withApplication(
      id,
      (db, initial) =>
        archiveEditorModule(
          db,
          initial,
          this.directory(id),
          documentId,
          table,
          revision,
          token,
          deactivate,
          () => {
            if (
              [...this.sessions.keys()].some((key) => key.endsWith(':' + id)) ||
              [...this.aggregateFrames.values()].some((entry) => entry.project === id) ||
              this.aggregateClosures.size > 0
            )
              throw new StorageError(
                'Driverのセッションをすべて終了してから実行定義を停止してください。',
                409,
              );
          },
          mode,
        ),
      false,
      false,
    );
    if (token && result.deactivates) {
      this.preparedApplications.delete(id);
      this.hostFeedbackGenerations.set(id, (this.hostFeedbackGenerations.get(id) ?? 0) + 1);
      this.hostFeedbackJournal.clearProject(id);
    }
    return result;
  }
  changeEditorArchive(
    id: string,
    documentId: string,
    archive: string,
    revision: number,
    action: 'restore' | 'drop',
    token?: string,
  ) {
    return this.withApplication(
      id,
      (db, initial) =>
        changeEditorArchive(
          db,
          initial,
          this.directory(id),
          documentId,
          archive,
          revision,
          action,
          token,
        ),
      false,
      false,
    );
  }
  createEditorModule(
    id: string,
    documentId: string,
    table: string,
    revision: number,
    token?: string,
    mode?: 'create' | 'alter',
  ) {
    return this.withApplication(
      id,
      (db, initial) =>
        createEditorModule(
          db,
          initial,
          this.directory(id),
          documentId,
          table,
          revision,
          token,
          mode,
        ),
      false,
      false,
    );
  }
  planApplication(id: string, documentId: string) {
    return this.collectApplicationPlan(id, documentId).plan;
  }
  async inspectApplicationPlan(id: string, documentId: string) {
    const { plan, document } = this.collectApplicationPlan(id, documentId);
    const startIssues = await inspectDocumentStartIssues(document);
    return {
      ...plan,
      blockingIssues: [
        ...plan.blockingIssues,
        ...startIssues.filter((issue) => issue.severity === 'error'),
      ],
      issues: [...plan.issues, ...startIssues],
    };
  }
  private collectApplicationPlan(id: string, documentId: string) {
    return this.withApplication(id, (db, initial) =>
      transaction(db, () => {
        const state = applicationState(db, initial);
        const document = state.definition.documents.find((item) => item.id === documentId);
        if (!document || document.kind !== 'runtime')
          throw new StorageError('実行用の定義を選択してください。', 422);
        const blockingIssues = applicationPublicationIssues(db, state, document);
        const invalidSql = blockingIssues.some((issue) => issue.code === 'sql-predicate');
        const changes = invalidSql ? [] : planApplication(db, document, initial);
        return {
          document,
          plan: {
            revision: state.revision,
            documentId,
            // Invalid SQL is inspectable, but no data fingerprint or schema rehearsal runs.
            planToken: invalidSql
              ? ''
              : externalPublicationToken(
                  db,
                  document,
                  applicationPlanToken(db, state.revision, documentId),
                  changes,
                ),
            definitionChanges: applicationDefinitionDifferences(db, document),
            blockingIssues,
            changes,
            issues: state.issues.filter((issue) => issue.document === documentId),
          },
        };
      }),
    );
  }
  applyApplication(
    id: string,
    revision: number,
    document: string,
    options: { planToken?: string; confirmDestructive?: boolean } = { confirmDestructive: true },
  ) {
    try {
      const result = this.withApplication(id, (db, initial) =>
        applyApplication(db, initial, revision, document, this.directory(id), options),
      );
      // Captured feedback belongs to the applied definition's logical session;
      // never scan old bytes/messages using a replacement definition's secrets.
      this.hostFeedbackGenerations.set(id, (this.hostFeedbackGenerations.get(id) ?? 0) + 1);
      this.hostFeedbackJournal.clearProject(id);
      this.invalidateListingCache(id);
      this.closeAggregateFrames(id);
      return result;
    } catch (error) {
      if (error instanceof StorageError) throw error;
      throw new StorageError(
        'DB適用を取り消しました。以前の有効版とデータは保持されています。原因: ' +
          (error instanceof Error ? error.message : String(error)),
        422,
      );
    }
  }
  private withRuntime<T>(
    id: string,
    client: string | undefined,
    action: (
      db: DatabaseSync,
      session: RuntimeSession,
      preparation: ReturnType<typeof runtimePreparation>,
    ) => T,
  ): T {
    const sessionKey = (client ?? this.localClient) + ':' + id;
    this.assertNotLoggingOut(client ?? this.localClient);
    this.assertRuntimeClient(client ?? this.localClient);
    if (this.workspaceTurns.has(sessionKey))
      throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
    this.assertSessionNotEnding(id, client ?? this.localClient);
    return this.withApplication(
      id,
      (db) => {
        assertExternalPublicationSettled(db);
        // Opening a connection may have committed recovery of an independent journal.
        this.invalidatePersistedListings(id, db);
        const active = this.cachedAppliedApplication(id, activeApplication(db));
        const key = (client ?? this.localClient) + ':' + id;
        const previous = this.sessions.get(key);
        const owner = client ?? this.localClient;
        const identity = this.authenticatedContext(id, owner);
        const authorize = this.executionAuthorization(id, owner, identity);
        authorize?.();
        bindTransactionGuard(db, authorize);
        const user = identity.user;
        const preparation = this.preparationFor(id, active, identity);
        const reusable =
          previous?.document === active.document.id &&
          previous.revision === active.revision &&
          isDeepStrictEqual(previous.user, user) &&
          previous.principalRole === identity.principalRole;
        if (!previous && this.sessions.size >= 1000)
          throw new StorageError(
            '実行セッション数の上限です。不要なセッションを終了してください。',
            422,
          );
        // A new revision/principal may fail startup. Retire the stale lifetime
        // first, rather than leaving metadata pointing at a disposed workspace.
        if (previous && !reusable) this.retireApplicationSession(id, owner);
        bindCredentialSqlPolicy(db, active.document, identity.runtime);
        const session = reusable
          ? structuredClone(previous)
          : newRuntimeSession(db, active.document, active.revision);
        session.user = user;
        session.principalRole = identity.principalRole;
        bindSession(db, session, active.document, preparation);
        this.bindStandaloneHostFeedback(db, id, owner);
        // Publish only after the complete request succeeds. Failed reads/writes also discard attributes.
        try {
          if (!reusable) {
            const registration = this.#workspaceEnabled
              ? this.sessionWorkspaces.register(
                  join(this.directory(id), 'data.sqlite3'),
                  {
                    projectId: id,
                    sessionId: session.id,
                    definitionId: session.document,
                    definitionRevision: session.revision,
                  },
                  identity.runtime,
                  (receipt) => {
                    if (receipt.changedRows) this.invalidateListingCache(id);
                    this.ownerlessLoginProjects.get(id)?.(receipt);
                  },
                )
              : undefined;
            if (!registration) {
              if (loginScriptSources(active.document).length)
                this.runDirectActivity(id, session, '', 'login-start', () =>
                  evaluateLoginScript(db, active.document, this.ownerlessLoginProjects.has(id)),
                );
            } else if (loginScriptSources(active.document).length) {
              // The request DB closes on return. This idle connection carries only
              // the retained LoginScript's Session context, not a workspace writer.
              const loginDb = this.openProjectDatabase(id);
              const loginState = structuredClone(session);
              let origin: TransactionOwner | 'startup' = 'startup';
              const check = () => {
                this.assertAcceptingWork();
                authorize?.();
              };
              try {
                bindSession(loginDb, loginState, active.document, preparation);
                bindTransactionGuard(loginDb, check);
                this.bindStandaloneHostFeedback(loginDb, id, owner);
                const lifecycle = this.runDirectActivity(
                  id,
                  session,
                  '',
                  'login-start',
                  () =>
                    new SessionLoginScriptLifecycle(
                      loginDb,
                      active.document,
                      registration.independent(
                        () => origin,
                        check,
                        check,
                        identity.runtime ? undefined : { logicalReadIds: true },
                      ),
                    ),
                );
                registration.login = {
                  lifecycle,
                  prepareEnd: (latest, ending) => {
                    Object.assign(loginState, structuredClone(latest));
                    origin = ending;
                  },
                  prepareForcedClose: (latest) =>
                    Object.assign(loginState, structuredClone(latest)),
                  close: () => {
                    try {
                      lifecycle.discard();
                    } finally {
                      closeDatabase(loginDb);
                    }
                  },
                };
                session.attributes = { ...loginState.attributes };
              } catch (error) {
                if (!registration.login) closeDatabase(loginDb);
                throw error;
              }
            }
          }
          this.invalidatePersistedListings(id, db);
          const result = action(db, session, preparation);
          authorize?.();
          if (this.#workspaceEnabled)
            this.sessionWorkspaces.register(
              join(this.directory(id), 'data.sqlite3'),
              {
                projectId: id,
                sessionId: session.id,
                definitionId: session.document,
                definitionRevision: session.revision,
              },
              identity.runtime,
            );
          this.sessions.set(key, session);
          this.observeUnlabelledClient(owner);
          this.observeLocalClient(owner);
          if (!reusable) this.logSession(id, session, 'ACT');
          return result;
        } catch (error) {
          if (!reusable) this.logSession(id, session, 'START_FAILED');
          if (!reusable && this.#workspaceEnabled) this.sessionWorkspaces.discard(session.id);
          throw error;
        } finally {
          this.invalidatePersistedListings(id, db);
        }
      },
      [...this.executions.values()].some(
        (entry) => entry.project === id && entry.execution.runtimeIdleAggregate === true,
      ),
      true,
      true,
    );
  }
  /** Return a caller-owned snapshot. Mutating it must not poison prepared runtime plans. */
  activeApplication(id: string, client?: string, restoreDetachedAggregate = false) {
    return structuredClone(this.runtimeState(id, client, restoreDetachedAggregate).state);
  }
  private runtimeState(
    id: string,
    client?: string,
    restoreDetachedAggregate = false,
  ): {
    state: {
      document: ModelDocument;
      revision: number;
      session: { id: string; startedAt: string; attributes: RecordValues };
      preload: MenuPreparation;
      execution?: ExecutionState;
    };
    preparation: ReturnType<typeof runtimePreparation>;
  } {
    this.assertRuntimeClient(client ?? this.localClient);
    if (this.projectBusy(id)) {
      const running = [...this.executions.values()].find(
        (entry) =>
          entry.project === id &&
          entry.client === (client ?? this.localClient) &&
          ['running', 'waiting'].includes(entry.execution.state.status),
      );
      // The detached child can be terminal while the sync parent still holds
      // the turn awaiting `/aggregate/add` finish. Project its pinned metadata
      // without starting another Session/SQL turn or publishing it as a live run.
      const terminal =
        !running &&
        restoreDetachedAggregate &&
        client &&
        this.workspaceAggregates.get(client + ':' + id)?.owner.additionPending()
          ? this.terminalAggregateRestore(id, client)
          : undefined;
      const display = running ?? (terminal && this.executions.get(terminal.execution.id));
      if (display) {
        const owner = client ?? this.localClient;
        this.assertNotLoggingOut(owner);
        this.assertSessionNotEnding(id, owner);
        const identity = this.authenticatedContext(id, owner);
        if (!isDeepStrictEqual(display.user, identity.user))
          throw new StorageError('実行中の処理が見つかりません。', 404);
        // The launch snapshot predates child/explicit checkpoints. Expose only
        // the owner's published session, never the retained VM's pending effects.
        const session = this.sessions.get(owner + ':' + id)!;
        const preparation = this.preparationFor(id, display.active, identity);
        return {
          preparation,
          state: {
            ...display.active,
            preload: structuredClone(preparation.summary),
            session: {
              id: session.id,
              startedAt: session.startedAt,
              attributes: { ...session.attributes },
            },
            ...(running && { execution: running.execution.snapshot() }),
          },
        };
      }
    }
    return this.withRuntime(id, client, (db, session, preparation) => ({
      preparation,
      state: {
        ...runtimeApplication(db),
        preload: structuredClone(preparation.summary),
        session: {
          id: session.id,
          startedAt: session.startedAt,
          attributes: { ...session.attributes },
        },
      },
    }));
  }
  /** Check only the already admitted client/project; never start a Session here. */
  assertSessionNotEnding(project: string, client: string) {
    const current = this.sessions.get(client + ':' + project);
    if (current && this.sessionWorkspaces.lookup(current.id)?.endConflict)
      throw new StorageError(
        'セッション終了の競合を解決してください。変更は確定していません。',
        409,
      );
  }

  endApplicationSession(id: string, client: string = this.localClient) {
    const finish = () => {
      this.assertNotLoggingOut(client);
      const { closingScript: _closingScript, ...result } = this.settleApplicationSession(
        id,
        client,
      );
      return result;
    };
    this.assertNotLoggingOut(client);
    const drain = this.stopIdleSessionTimers(id, client);
    return drain ? drain.then(finish) : finish();
  }

  /** Observe an existing Session for the authenticated caller, without booting one. */
  observedApplicationSession(id: string, client: string) {
    return this.sessions.get(client + ':' + id)?.id;
  }

  /** Explicit host disposal, not W5 Session End: discard without a checkpoint.
   * Only the exact idle client can use it. */
  async discardApplicationSession(id: string, client: string, observedSessionId: string) {
    this.assertAcceptingWork();
    this.assertRuntimeClient(client);
    this.assertNotLoggingOut(client);
    this.get(id);
    const key = client + ':' + id;
    const session = this.sessions.get(key);
    const identity = this.authenticatedContext(id, client);
    if (
      !this.#workspaceEnabled ||
      identity.principalRole !== 'owner' ||
      (session && !isDeepStrictEqual(session.user, identity.user))
    )
      throw new StorageError('認証セッションが終了しました。', 401);
    if (!session || session.id !== observedSessionId)
      throw new StorageError('終了するセッションが変更されました。', 409);
    await this.stopIdleSessionTimers(id, client);
    this.assertRuntimeClient(client);
    this.assertNotLoggingOut(client);
    if (!isDeepStrictEqual(identity, this.authenticatedContext(id, client)))
      throw new StorageError('認証セッションが終了しました。', 401);
    if (
      this.workspaceTurns.has(key) ||
      this.runningProjects.has(id) ||
      this.sessions.get(key) !== session ||
      this.workspaceAggregates.get(key)?.owner.additionActive()
    )
      throw new StorageError('実行中の処理を中止してからセッションを終了してください。', 409);
    this.retireWorkspaceAggregate(key);
    this.forceCloseLogin(id, session);
    this.retireApplicationSession(id, client);
    return { ended: true as const };
  }

  /** T2 owns the timer state machine. Here a finished replay is live only
   * while its exact Session still owns a wake or hidden tick. An active tick
   * keeps its turn; only an explicit busy release cancels that continuation. */
  private stopIdleSessionTimers(project: string, client: string) {
    if (!this.#workspaceEnabled) return;
    const key = client + ':' + project;
    if (this.runningProjects.has(project) || this.workspaceTurns.has(key)) return;
    const session = this.sessions.get(key);
    if (!session) return;
    const timers = [...this.executions.values()].flatMap((entry) =>
      entry.project === project &&
      entry.client === client &&
      entry.active.session.id === session.id &&
      entry.execution instanceof WorkspaceExecution &&
      entry.execution.hasDetachedTimer
        ? [entry.execution]
        : [],
    );
    if (!timers.length) return;
    this.workspaceTurns.set(key, project);
    return Promise.allSettled(timers.map((timer) => timer.retireTimers())).then((results) => {
      this.workspaceTurns.delete(key);
      if (results.some(({ status }) => status === 'rejected'))
        throw new StorageError('実行を安全に解除できませんでした。', 503);
      if (this.sessions.get(key)?.id !== session.id)
        throw new StorageError('認証セッションが終了しました。', 401);
    });
  }

  private settleApplicationSession(id: string, client: string, retryId?: string) {
    this.assertRuntimeClient(client);
    this.get(id);
    const key = client + ':' + id;
    const session = this.sessions.get(key);
    const registration = session && this.sessionWorkspaces.lookup(session.id);
    const conflict = () =>
      new StorageError('セッションを終了できません。変更は確定していません。', 409);
    const blocked = registration?.endConflict;
    if (blocked && !retryId) throw conflict();
    if (this.runningProjects.has(id) || this.workspaceTurns.has(key))
      throw new StorageError('実行中の処理を中止してからセッションを終了してください。', 409);
    let closingScriptFailed = false;
    let closingScript: LogoutSessionOutcome['closingScript'] = 'not-run';
    let cleanupFailed = false;
    let closingStatus: 'END' | 'ERR' = 'END';
    let durable = false;
    let changed = false;
    if (this.#workspaceEnabled && session) {
      this.assertAcceptingWork();
      if (!registration) throw new Error('Session workspace registration is missing.');
      const identity = this.authenticatedContext(id, client);
      if (
        session.principalRole !== identity.principalRole ||
        !isDeepStrictEqual(session.user, identity.user)
      )
        throw new StorageError('認証セッションが終了しました。', 401);
      const { coordinator, login } = registration;
      let owner: TransactionOwner;
      let result;
      if (blocked) {
        owner = blocked.owner;
        result = coordinator.retryCheckpoint(
          owner,
          retryId!,
          blocked.conflict,
          () =>
            this.#authorizeWorkspaceRetry?.({
              project: id,
              client,
              functionId: '',
              conflict: blocked.conflict,
            }) === true && isDeepStrictEqual(identity, this.authenticatedContext(id, client)),
        );
        if (result.kind === 'refused') {
          this.assertRuntimeClient(client);
          throw conflict();
        }
      } else {
        // W2's idle listing can hold a parked borrow between windows. Return
        // that borrow without settling SQL before asking for exclusive end.
        // Active requests were rejected above, and the W2 adapter independently
        // refuses eviction of an in-flight reader.
        this.evictWorkspaceList(id, client);
        this.retireWorkspaceAggregate(key);
        this.assertRuntimeClient(client);
        const ending = coordinator.beginEnd(randomUUID());
        if (ending.kind === 'refused')
          throw new StorageError('実行中の処理を中止してからセッションを終了してください。', 409);
        if (ending.kind !== 'owned')
          throw new Error('Session end admission failed.', { cause: ending });
        owner = ending.owner;
        result = coordinator.checkpoint(owner, randomUUID(), { kind: 'explicit-end' });
        if (result.kind === 'refused') this.assertRuntimeClient(client);
      }
      if (result.kind === 'merge-conflict') {
        registration.endConflict = { owner, conflict: result };
        throw conflict();
      }
      registration.endConflict = undefined;
      if (result.kind === 'committed') {
        durable = true;
        changed = result.receipt.changedRows > 0;
        try {
          this.assertRuntimeClient(client);
          login?.prepareEnd(session, owner);
          if (login) {
            const close = login.lifecycle.completeEnd(result.receipt, (evaluate) =>
              this.runDirectActivity(id, session, '', 'login-end', evaluate),
            );
            closingStatus = close.status;
            closingScriptFailed = !!close.diagnostic;
            closingScript = closingScriptFailed ? 'failed' : 'ran';
          }
        } catch {
          closingScriptFailed = true;
        } finally {
          if (coordinator.finishEnd(owner).kind !== 'ended') cleanupFailed = true;
        }
      } else if (result.kind === 'terminal' && result.receipt) {
        // Commit succeeded but rebase did not: never start the closing script
        // on an unadmitted view or report acknowledged writes as rolled back.
        durable = true;
        changed = result.receipt.changedRows > 0;
        cleanupFailed = true;
      } else {
        // A failed ending turn may have been disposed by the port. Retire its
        // VM and metadata, but do not report a committed Session end.
        this.retireApplicationSession(id, client);
        throw new Error('Session end checkpoint failed.', { cause: result });
      }
    }
    try {
      this.retireApplicationSession(id, client);
    } catch (error) {
      if (!durable) throw error;
      cleanupFailed = true;
    }
    if (changed) {
      try {
        this.invalidateListingCache(id);
      } catch {
        cleanupFailed = true;
      }
    }
    if (session) this.logSession(id, session, closingStatus, closingScriptFailed || cleanupFailed);
    return {
      ended: true as const,
      ...(closingScriptFailed ? { closingScriptFailed: true as const } : {}),
      ...(cleanupFailed ? { cleanupFailed: true as const } : {}),
      closingScript,
    };
  }

  #logoutSettlements = new Map<string, LogoutState>();

  workspaceLogoutStatus(authKey: string) {
    return this.#logoutSettlements.get(authKey)?.latest;
  }

  /** Auth route only. Raise the barrier and enumerate lifetimes before any
   * timer drain can yield; serialize settlement and busy release. */
  async settleAuthenticatedLogout(
    authKey: string,
    projectScope?: string,
    retryId?: string,
  ): Promise<LogoutSettlement> {
    this.assertAcceptingWork();
    if (
      !this.#workspaceEnabled ||
      !/^[0-9a-f]{64}$/.test(authKey) ||
      this.revokedAuthSessions.has(authKey)
    )
      throw new StorageError('認証セッションが終了しました。', 401);
    let state = this.#logoutSettlements.get(authKey);
    const attempt = retryId ?? 'initial';
    if (!state) {
      if (retryId) throw new StorageError('ログアウトを開始してください。', 409);
      const prefix = `xtea-auth:${authKey}:`;
      const remaining = [...this.sessions].flatMap(([key, session]) => {
        if (!key.startsWith(prefix)) return [];
        const split = key.lastIndexOf(':');
        const project = key.slice(split + 1);
        return projectScope && projectScope !== project
          ? []
          : [{ key, project, client: key.slice(0, split), sessionId: session.id }];
      });
      state = { remaining, outcomes: new Map(), attempts: new Map() };
      this.#logoutSettlements.set(authKey, state);
      for (const entry of remaining)
        state.outcomes.set(entry.key, {
          project: entry.project,
          name: this.get(entry.project).name,
          status: 'pending',
        });
    }
    const prior = state.attempts.get(attempt);
    if (prior) return prior;
    if (state.settling?.attempt === attempt) return state.settling.result;
    if (state.settling || state.releasing) throw new StorageError('ログアウト処理中です。', 409);
    if (state.attempts.size >= 128) throw new StorageError('確定の再試行回数が上限です。', 409);
    const result = this.finishAuthenticatedLogout(state, retryId, attempt);
    state.settling = { attempt, result };
    try {
      return await result;
    } finally {
      state.settling = undefined;
    }
  }

  private async finishAuthenticatedLogout(
    state: LogoutState,
    retryId: string | undefined,
    attempt: string,
  ): Promise<LogoutSettlement> {
    for (const entry of state.remaining) {
      const { key, project, client, sessionId } = entry;
      const base = state.outcomes.get(key)!;
      if (
        base.status === 'ended' ||
        base.status === 'committed-with-issues' ||
        base.status === 'failed'
      )
        continue;
      let outcome: LogoutSessionOutcome;
      if (this.sessions.get(key)?.id !== sessionId) outcome = { ...base, status: 'failed' };
      else {
        try {
          const drain = this.stopIdleSessionTimers(project, client);
          if (drain) await drain;
          const end = this.settleApplicationSession(project, client, retryId);
          outcome = {
            ...base,
            status:
              end.cleanupFailed || end.closingScriptFailed ? 'committed-with-issues' : 'ended',
            closingScript: end.closingScript,
            closingScriptFailed: end.closingScriptFailed,
            cleanupFailed: end.cleanupFailed,
          };
        } catch (error) {
          const conflict = this.sessionWorkspaces.lookup(sessionId)?.endConflict;
          outcome = {
            ...base,
            status: conflict
              ? 'conflict'
              : error instanceof StorageError && error.status === 409
                ? 'busy'
                : 'failed',
          };
        }
      }
      state.outcomes.set(key, outcome);
    }
    const sessions = [...state.outcomes.values()];
    const result = {
      complete: sessions.every(
        ({ status }) => status === 'ended' || status === 'committed-with-issues',
      ),
      sessions,
    };
    state.attempts.set(attempt, result);
    state.latest = result;
    return result;
  }

  /** Explicitly abandon only executions belonging to the busy lifetimes of this logout. */
  async releaseAuthenticatedLogout(authKey: string, projectScope?: string) {
    const state = this.#logoutSettlements.get(authKey);
    if (!state || this.revokedAuthSessions.has(authKey)) return 0;
    if (state.releasing) return state.releasing;
    if (state.settling) throw new StorageError('ログアウト処理中です。', 409);
    const release = this.releaseLogoutContinuations(state, projectScope);
    state.releasing = release;
    try {
      return await release;
    } finally {
      state.releasing = undefined;
    }
  }

  private async releaseLogoutContinuations(state: LogoutState, projectScope?: string) {
    const releases: Promise<unknown>[] = [];
    for (const { key, project, client, sessionId } of state.remaining) {
      if (
        (projectScope && project !== projectScope) ||
        state.outcomes.get(key)?.status !== 'busy' ||
        this.sessions.get(key)?.id !== sessionId
      )
        continue;
      for (const entry of this.executions.values()) {
        if (
          entry.project !== project ||
          entry.client !== client ||
          entry.active.session.id !== sessionId
        )
          continue;
        if (
          !entry.finishedAt ||
          (entry.execution instanceof WorkspaceExecution && entry.execution.hasDetachedTimer)
        )
          releases.push(Promise.resolve().then(() => entry.execution.cancel()));
      }
      const aggregate = this.workspaceAggregates.get(key);
      if (aggregate?.sessionId === sessionId && aggregate.reserved())
        releases.push(
          Promise.resolve().then(async () => {
            if (this.workspaceAggregates.get(key) === aggregate)
              await this.drainWorkspaceAggregate(key, aggregate);
          }),
        );
      const list = this.workspaceLists.get(key);
      if (list?.sessionId === sessionId && list.turn)
        releases.push(this.disposeWorkspaceList(key, list));
      const direct = this.workspaceDirectRecords.get(key);
      if (direct?.sessionId === sessionId) {
        this.workspaceDirectRecords.delete(key);
        for (const owner of direct.functions.values())
          releases.push(Promise.resolve().then(() => owner.close()));
      }
    }
    const results = await Promise.allSettled(releases);
    if (results.some((result) => result.status === 'rejected'))
      throw new StorageError('実行を安全に解除できませんでした。', 503);
    return results.length;
  }

  private isLoggingOut(client: string) {
    const key = /^xtea-auth:([0-9a-f]{64}):/.exec(client)?.[1];
    return key !== undefined && this.#logoutSettlements.has(key);
  }

  private assertNotLoggingOut(client: string) {
    if (this.isLoggingOut(client))
      throw new StorageError('ログアウトのため実行を停止しました。', 409);
  }

  private forceCloseLogin(project: string, session: RuntimeSession) {
    const login = this.sessionWorkspaces.lookup(session.id)?.login;
    let failed = false;
    if (login) {
      try {
        login.prepareForcedClose(session);
        failed = !!login.lifecycle.forceClose((evaluate) =>
          this.runDirectActivity(project, session, '', 'login-end', evaluate),
        )?.diagnostic;
      } catch {
        failed = true;
      }
    }
    this.logSession(project, session, 'ERR', failed);
  }

  private retireApplicationSession(id: string, client: string) {
    const key = client + ':' + id;
    this.evictWorkspaceList(id, client);
    const session = this.sessions.get(key);
    const registration = session && this.sessionWorkspaces.lookup(session.id);
    if (registration) {
      // An acknowledged end must never leave stale Session metadata available,
      // even when disposing a cache or the engine fails.
      const cache = this.ownedListingCache.get(registration.coordinator);
      this.ownedListingCache.delete(registration.coordinator);
      this.ownedListingSearches.delete(registration.coordinator);
      const failures: unknown[] = [];
      for (const dispose of [
        () => cache?.reader.close(),
        () => this.sessionWorkspaces.discard(session!.id),
        () => this.invalidateListingCache(id, client),
        () => this.closeAggregateFrames(id, client),
      ]) {
        try {
          dispose();
        } catch (error) {
          failures.push(error);
        }
      }
      this.sessions.delete(key);
      this.workspaceDirectRecords.delete(key);
      this.hostFeedbackJournal.clearClient(id, client);
      this.checkLists.delete(key);
      if (failures.length) throw new AggregateError(failures, 'Session disposal failed.');
      for (const entry of this.executions.values()) {
        if (
          entry.project === id &&
          entry.client === client &&
          entry.active.session.id === session!.id &&
          entry.execution instanceof WorkspaceExecution &&
          entry.execution.state.status === 'cancelled'
        )
          this.cancelledWorkspaceAcknowledgements.add(entry.execution);
      }
    } else {
      this.invalidateListingCache(id, client);
      this.closeAggregateFrames(id, client);
      this.sessions.delete(key);
      this.workspaceDirectRecords.delete(key);
      this.hostFeedbackJournal.clearClient(id, client);
      this.checkLists.delete(key);
    }
    // Explicit End should release a cookie's timer, not leave a no-op lease
    // around for half an hour. Do not touch other projects on the same cookie.
    const lease = this.unlabelledLeases.get(client);
    if (lease && ![...this.sessions.keys()].some((other) => other.startsWith(client + ':'))) {
      clearTimeout(lease);
      this.unlabelledLeases.delete(client);
    }
  }
  startExecution(
    id: string,
    functionId: string,
    input: {
      requestId: string;
      definitionRevision: number;
      parameters: ScriptParameters;
    },
    client: string = this.localClient,
    externalScript = false,
    retainedAggregate = false,
  ): Promise<ExecutionState> {
    try {
      return this.startExecutionAdmitted(
        id,
        functionId,
        input,
        client,
        externalScript,
        retainedAggregate,
      );
    } catch (error) {
      if (error instanceof StorageError && (error.status === 409 || error.status === 422)) {
        try {
          const session = this.sessions.get(client + ':' + id);
          const active = this.authorizationDefinition(id);
          const identity = this.authenticatedContext(id, client);
          const at = new Date().toISOString();
          const journal = this.journal(id);
          journal.append(
            {
              actor: `${identity.principalRole ?? 'local'}:${identity.user?.ID ?? session?.id ?? 'unbound'}`,
              sessionId: session?.id ?? '',
              executionId: randomUUID(),
              documentId: active.document.id,
              revision: active.revision,
              functionId: active.document.functions.some((fn) => fn.id === functionId)
                ? functionId
                : '',
              phase: 'admission',
              startedAt: at,
              endedAt: at,
              outcome: 'rejected',
              error: '機能は開始されませんでした。',
            },
            journal.policy().segmentKiB,
          );
        } catch {
          /* Refusal is authoritative even if its journal is unavailable. */
        }
      }
      throw error;
    }
  }

  private startExecutionAdmitted(
    id: string,
    functionId: string,
    input: Parameters<ProjectStore['startExecution']>[2],
    client: string,
    externalScript: boolean,
    retainedAggregate: boolean,
  ): Promise<ExecutionState> {
    this.assertAcceptingWork();
    this.assertRuntimeClient(client);
    this.get(id);
    const authorize = this.executionAuthorization(id, client);
    if (retainedAggregate && !this.#workspaceEnabled)
      throw new StorageError('保持可能な一括編集の機能が見つかりません。', 404);
    if (externalScript) {
      if (authorize) throw new StorageError('機能がありません。', 404);
      this.assertNotLoggingOut(client);
      this.assertSessionNotEnding(id, client);
    }
    const fingerprint = JSON.stringify([
      functionId,
      input.definitionRevision,
      input.parameters,
      externalScript,
      retainedAggregate,
    ]);
    for (const [key, entry] of this.executions) {
      if (entry.finishedAt && Date.now() - entry.finishedAt > 600000) this.expireExecution(key);
      else if (
        entry.project === id &&
        entry.client === client &&
        entry.requestId === input.requestId
      ) {
        if (!isDeepStrictEqual(entry.user, this.authenticatedUser(id, client)))
          throw new StorageError('実行中の処理が見つかりません。', 404);
        if (entry.fingerprint !== fingerprint)
          throw new StorageError('同じ実行IDで異なる処理は要求できません。', 409);
        if (entry.aggregateOpen && entry.execution instanceof WorkspaceExecution) {
          entry.execution.assertPresentation();
          // Owner callers may recover the exact initial delivery. The runtime
          // projector independently fences offers after the run has advanced.
          return entry.aggregateOpen.then((state) => structuredClone(state));
        }
        return entry.execution instanceof WorkspaceExecution
          ? entry.execution.replayStart()
          : entry.execution.nextState();
      }
    }
    if (this.runningProjects.has(id) || this.workspaceTurns.has(client + ':' + id))
      throw new StorageError('このプロジェクトは処理の実行・入力待ちです。', 409);
    if ([...this.executions.values()].filter((entry) => !entry.finishedAt).length >= 100)
      throw new StorageError(
        '同時に実行できる処理の上限です。入力待ちの処理を終了してください。',
        409,
      );
    // Replay history belongs to its authenticated project/owner. Completed runs in
    // unrelated applications must not prevent a fresh invocation, or be evicted
    // early and lose the ten-minute replay guarantee to make room for it.
    if (
      [...this.executions.values()].filter(
        (entry) => entry.project === id && entry.client === client,
      ).length >= 100
    )
      throw new StorageError('処理履歴の上限です。しばらく待ってから実行してください。', 409);
    const design = this.application(id);
    const { state: active, preparation } = this.runtimeState(id, client);
    if (active.revision !== input.definitionRevision)
      throw new StorageError('実行定義が変更されています。再読み込みしてください。', 409);
    if (
      !active.document.functions.some(
        (fn) =>
          fn.id === functionId &&
          ['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(
            fn.type,
          ),
      )
    )
      throw new StorageError('この経路で起動できる機能がありません。', 422);
    if (
      retainedAggregate &&
      !active.document.functions.some((fn) => fn.id === functionId && fn.type === 'XF310')
    )
      throw new StorageError('保持可能な一括編集の機能が見つかりません。', 404);
    if (externalScript)
      assertExternalScriptFunction(active.document.functions.find((fn) => fn.id === functionId)!);
    const sessionKey = client + ':' + id;
    const session = structuredClone(this.sessions.get(sessionKey)!);
    if (this.#workspaceEnabled) {
      const fn = active.document.functions.find(({ id }) => id === functionId)!;
      const identity = this.authenticatedContext(id, client);
      if (
        !['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(fn.type)
      )
        throw new StorageError('この機能はワークスペース実行に未対応です。', 422);
      const registration = this.sessionWorkspaces.lookup(session.id);
      if (!registration) throw new Error('Authenticated Session has no workspace registration.');
      const { coordinator } = registration;
      // The projection can retain a physical scope. Return an idle offer
      // before borrowing the Session for a new root; live approvals were
      // refused above. The old frame never authorizes a subsequent write.
      const idleAggregate = this.workspaceAggregates.get(sessionKey);
      if (idleAggregate && !idleAggregate.owner.ended) this.retireWorkspaceAggregate(sessionKey);
      // A displayed list can likewise keep a physical cursor between windows.
      // Active/conflicted reads were refused before reaching this handoff.
      if (this.workspaceLists.get(sessionKey)?.reader.needsReturn)
        this.evictWorkspaceList(id, client);
      if (coordinator.idleSnapshot) registration.port.refreshIdleSqlContext(coordinator.session);
      let detachedTimerBound = false;
      const appliedGeneration = this.hostFeedbackGenerations.get(id);
      const authorizeWorkspace = () => {
        this.assertAcceptingWork();
        this.assertRuntimeClient(client);
        if (externalScript) this.assertNotLoggingOut(client);
        authorize?.();
        if (
          this.sessions.get(sessionKey)?.id !== session.id ||
          !isDeepStrictEqual(identity, this.authenticatedContext(id, client))
        )
          throw new StorageError('認証セッションが終了しました。', 401);
      };
      const authorizeTimer = () => {
        authorizeWorkspace();
        const current = this.authorizationDefinition(id);
        if (
          this.hostFeedbackGenerations.get(id) !== appliedGeneration ||
          current.revision !== active.revision ||
          current.document.id !== active.document.id
        )
          throw new StorageError('実行定義が変更されています。', 409);
      };
      const workspaceNumbers = {
        getNextNumber: (numberId: unknown) =>
          registration.getNextNumber(numberId, authorizeWorkspace),
        setNextNumber: (numberId: unknown, value: unknown) =>
          registration.setNextNumber(numberId, value, authorizeWorkspace),
      };
      const execution = new WorkspaceExecution(
        {
          independentOperators: registration.independent,
          assertAggregateOffer: (rows: Parameters<typeof registration.assertOffer>[0]) => {
            if (!registration.assertOffer(rows))
              throw new StorageError(
                '見出しまたは明細が別の画面で変更されています。入力は保持しています。最新版を確認してください。',
                409,
              );
          },
          nativeFunctionCloseObserver: registration.login?.lifecycle.observeFunctionClose.bind(
            registration.login.lifecycle,
          ),
          document: active.document,
          coordinator,
          reserveRecordNumbers: (functionId) =>
            registration.reserveRecordNumbers(functionId, authorizeWorkspace),
          reserveBatchNumbers: (functionId) =>
            registration.reserveBatchNumbers(functionId, authorizeWorkspace),
          getNextNumber: (numberId) => registration.getNextNumber(numberId, authorizeWorkspace),
          sessionNumbers: workspaceNumbers,
          hostActor: `${session.principalRole ?? 'local'}:${session.user?.ID ?? session.id}`,
          reports: true,
          publicRaw: true,
          externalScript,
          consoleClock: {
            now: this.timerClock,
            timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          },
          bindDetachedTimer: (view) => {
            authorizeWorkspace();
            const current = this.sessions.get(sessionKey)!;
            bindSession(view, current, active.document, preparation, workspaceNumbers);
            detachedTimerBound = true;
            bindTransactionGuard(view, authorizeWorkspace);
            this.bindWorkspaceHostFeedback(view, id, client);
          },
          classifyOperator: (view, document, request) =>
            classifyTableOperatorConstruction(view, document, request, {
              logicalReadIds: true,
              logicalWriteIds: true,
              publicRaw: true,
            }),
          generatedListReadGuard: authorizeWorkspace,
          authorize: (phase, functionId, conflict) => {
            if (phase === 'timer') authorizeTimer();
            else authorizeWorkspace();
            if (
              phase === 'retry' &&
              (!conflict ||
                this.#authorizeWorkspaceRetry?.({
                  project: id,
                  client,
                  functionId,
                  conflict,
                }) !== true)
            )
              throw new StorageError('確定の再試行は許可されていません。', 401);
          },
          bindRoot: (view) => {
            bindSession(view, session, active.document, preparation, workspaceNumbers);
            bindTransactionGuard(view, authorizeWorkspace);
            this.bindWorkspaceHostFeedback(view, id, client);
          },
        },
        functionId,
        input.parameters,
        (state) => {
          this.workspaceTurns.delete(sessionKey);
          if (this.sessions.get(sessionKey)?.id === session.id && !this.shuttingDown)
            this.sessions.set(sessionKey, session);
          this.finishExecution(state.id);
        },
        (receipt) => {
          if (receipt.changedRows) this.invalidateListingCache(id);
          // Publish a foreground snapshot only at a real receipt. A detached
          // timer already borrows the live Session: replacing it here would
          // orphan attributes written by the guest after commit returns.
          if (
            !detachedTimerBound &&
            this.sessions.get(sessionKey)?.id === session.id &&
            !this.shuttingDown
          )
            this.sessions.set(sessionKey, structuredClone(session));
        },
        () => {
          authorizeWorkspace();
          if (
            this.isLoggingOut(client) ||
            this.workspaceTurns.has(sessionKey) ||
            this.runningProjects.has(id)
          )
            return;
          this.workspaceTurns.set(sessionKey, id);
          return () => this.workspaceTurns.delete(sessionKey);
        },
        (acknowledgeDisposal) => {
          const executionId = execution.state.id;
          const entry = this.executions.get(executionId);
          if (!entry?.finishedAt || Date.now() - entry.finishedAt <= 600000) return;
          if (acknowledgeDisposal) {
            // Keep the final acknowledgement available to the HTTP projector.
            // Old start/reply history remains expired.
            entry.finishedAt = Date.now();
            setTimeout(() => this.expireExecution(executionId), 600001).unref();
          } else this.expireExecution(executionId);
        },
      );
      execution.observer = this.executionFrameObserver(
        { project: id, client, executionId: execution.state.id, rootFunctionId: functionId },
        !!authorize,
      );
      claimExecutionRequest(
        join(this.directory(id), '.execution-requests.sqlite3'),
        client,
        session.user?.ID,
        input.requestId,
      );
      const entry: typeof this.executions extends Map<string, infer Entry> ? Entry : never = {
        project: id,
        client,
        user: session.user,
        requestId: input.requestId,
        execution,
        fingerprint,
        authorityRoot: functionId,
        aggregateOwned: false,
        ...(retainedAggregate && {
          aggregateOpenKeys: recordValuesSchema.safeParse(input.parameters).data,
        }),
        active,
        design,
      };
      this.executions.set(execution.state.id, entry);
      this.beginExecutionActivity(id, session, execution);
      this.workspaceTurns.set(sessionKey, id);
      const delivery = execution.start();
      if (!retainedAggregate) return delivery;
      entry.aggregateOpen = delivery.then((state) => structuredClone(state));
      return entry.aggregateOpen.then((state) => structuredClone(state));
    }
    let publishedBaseline = structuredClone(session);
    if (this.checkLists.get(sessionKey)?.sessionId !== session.id)
      this.checkLists.set(sessionKey, { sessionId: session.id, dialog: new CheckList() });
    const db = this.openProjectDatabase(id);
    // Initialize the additive asset table before the VM holds a write transaction.
    // Read-only preview requests must not try to migrate via a second connection.
    try {
      this.bindStandaloneHostFeedback(db, id, client);
      migrateAssets(db);
      claimExecutionRequest(
        join(this.directory(id), '.execution-requests.sqlite3'),
        client,
        session.user?.ID,
        input.requestId,
      );
    } catch (error) {
      db.close();
      throw error;
    }
    this.runningProjects.add(id);
    let observer: ExecutionFrameObserver | undefined;
    let execution!: ScriptExecution;
    try {
      execution = new ScriptExecution(
        db,
        active.document,
        session,
        functionId,
        input.parameters,
        (state, reason) => {
          // Ordinary commits and independent durable effects can both stale lists.
          // Keep this independent of session CAS: a stale session cannot undo data.
          this.invalidatePersistedListings(id, db, reason === 'commit');
          // A detached XF310 wait permits runtime requests. Cancel/failure must not
          // publish an obsolete session over attributes another request committed.
          if (!isDeepStrictEqual(structuredClone(this.sessions.get(sessionKey)), publishedBaseline))
            return;
          this.sessions.set(sessionKey, state);
          publishedBaseline = structuredClone(state);
        },
        () => {
          this.runningProjects.delete(id);
          this.finishExecution(execution.state.id);
        },
        this.checkLists.get(sessionKey)!.dialog,
        () => this.sessions.get(sessionKey),
        (state) => {
          publishedBaseline = structuredClone(state);
        },
        false,
        this.reportAdapters,
        preparation,
        this.timerClock,
        this.timerLeaseMs,
        this.timerLimits,
        authorize,
        authorize
          ? {
              enter: (frame) => observer?.enter(frame),
              leave: (frame) => observer?.leave(frame),
            }
          : undefined,
        undefined,
        undefined,
        externalScript,
      );
      observer = this.executionFrameObserver(
        { project: id, client, executionId: execution.state.id, rootFunctionId: functionId },
        !!authorize,
      );
      // Register before start: trusted frame observers must see the real run,
      // including a child that executes and returns without waiting for input.
      this.executions.set(execution.state.id, {
        project: id,
        client,
        user: session.user ? { ...session.user } : undefined,
        requestId: input.requestId,
        execution,
        fingerprint,
        authorityRoot: functionId,
        aggregateOwned: false,
        active,
        design,
      });
      this.beginExecutionActivity(id, session, execution);
      return execution.start();
    } catch (error) {
      if (execution) this.executions.delete(execution.state.id);
      this.runningProjects.delete(id);
      closeDatabase(db);
      throw error;
    }
  }
  private finishExecution(executionId: string) {
    const entry = this.executions.get(executionId);
    if (!entry) return;
    if (entry.execution.disposalFailure) {
      this.recordDisposalFailure('execution:' + executionId, entry.execution.disposalFailure);
      // A borrowed child and its retained parent share the same SQL owner. Do
      // not let the parent reuse a connection whose child failed to dispose.
      const owner = entry.execution.state.aggregateOwner;
      if (owner && entry.execution instanceof ScriptExecution) {
        const key = this.aggregateFrameKey(
          entry.project,
          entry.client,
          owner.functionId,
          owner.key,
        );
        const parent = this.aggregateFrames.get(key);
        if (parent && aggregateRowAddition(parent.frame).ownsExecution(entry.execution)) {
          try {
            this.retireAggregateFrame(key);
          } catch {
            // Recorded by retirement; never strand the terminal child's waiter.
          }
        }
      }
    }
    const firstSettlement = entry.finishedAt === undefined;
    let outputWarning: string | undefined;
    entry.finishedAt = Date.now();
    const lifetime = (entry.outputSeconds ?? 600) * 1000;
    entry.outputExpiresAt = entry.finishedAt + lifetime;
    const owner = entry.durableOutputOwner;
    if (owner && entry.execution.state.status === 'completed') {
      for (const item of entry.execution.state.outputs ?? []) {
        try {
          const result = entry.execution.output(item.id);
          if (result.mime !== 'application/pdf') continue;
          try {
            const code = entry.execution.state.result?.RETURN_CODE;
            if (firstSettlement && !entry.aggregateOwned && (code === '00' || code === '10'))
              routeConfiguredOutput(
                join(this.directory(entry.project), 'data.sqlite3'),
                entry.active.document.attributes.OutputFolder,
                executionId,
                item.id,
                result.name,
                result.bytes,
              );
          } catch {
            outputWarning =
              '設定された出力フォルダに自動保存できませんでした。出力は個別にダウンロードしてください。';
          }
          this.journal(entry.project).retainOutput(
            owner,
            {
              run: executionId,
              output: item.id,
              name: result.name,
              expiresAt: entry.outputExpiresAt,
            },
            result.bytes,
          );
        } catch {
          // Persistent recovery is supplementary; the original download is still live.
          if (entry.execution.activity) entry.execution.activity.failure = true;
        }
      }
    }
    entry.execution.activity?.finish(entry.execution.state, outputWarning);
    if (lifetime < 600000 && entry.execution.state.outputs?.length) {
      setTimeout(() => {
        if (
          this.executions.get(executionId) === entry &&
          !(entry.execution instanceof WorkspaceExecution && entry.execution.hasDetachedTimer)
        )
          entry.execution.releaseOutputs();
      }, lifetime + 1).unref();
    }
    // Reclaim replay graphs/VM state even if no subsequent request arrives.
    setTimeout(() => this.expireExecution(executionId), 600001).unref();
  }
  private expireExecution(executionId: string) {
    const entry = this.executions.get(executionId);
    if (!entry?.finishedAt || Date.now() - entry.finishedAt <= 600000) return;
    if (entry.execution instanceof WorkspaceExecution && entry.execution.hasDetachedTimer) {
      entry.execution.expireReplayHistory();
      return;
    }
    this.executions.delete(executionId);
  }
  private execution(id: string, executionId: string, client: string = this.localClient) {
    this.assertRuntimeClient(client);
    this.get(id);
    const entry = this.executions.get(executionId);
    if (
      !entry ||
      entry.project !== id ||
      entry.client !== client ||
      (entry.execution instanceof WorkspaceExecution &&
        this.sessions.get(client + ':' + id)?.id !== entry.active.session.id) ||
      !isDeepStrictEqual(entry.user, this.authenticatedUser(id, client))
    )
      throw new StorageError('実行中の処理が見つかりません。', 404);
    if (entry.finishedAt && Date.now() - entry.finishedAt > 600000) {
      this.expireExecution(executionId);
      if (!this.executions.has(executionId))
        throw new StorageError(
          '処理の有効時間が終了しました。再実行前に保存済みデータを確認してください。',
          404,
        );
    }
    if (entry.execution instanceof WorkspaceExecution) entry.execution.assertPresentation();
    return entry.execution;
  }
  /** Host-only check of a live retained execution. A request-supplied run ID is
   * never enough: project, exact authenticated client, user and liveness match. */
  authorizationRun(id: string, executionId: string, client: string) {
    this.assertRuntimeClient(client);
    const entry = this.executions.get(executionId);
    if (
      !entry ||
      entry.project !== id ||
      entry.client !== client ||
      entry.finishedAt ||
      !['running', 'waiting'].includes(entry.execution.state.status) ||
      !isDeepStrictEqual(entry.user, this.authenticatedUser(id, client))
    )
      return undefined;
    const frames = entry.execution.authorizationFrames();
    if (frames[0]?.functionId !== entry.execution.state.functionId || frames[0]?.depth !== 0)
      return undefined;
    const owner = entry.execution.state.aggregateOwner;
    let aggregateOwner: { functionId: string; frameId: string } | undefined;
    if (owner && entry.execution instanceof WorkspaceExecution) {
      const parent = this.workspaceAggregates.get(client + ':' + id);
      if (
        !parent ||
        parent.functionId !== owner.functionId ||
        parent.sessionId !== entry.active.session.id ||
        !parent.owner.ownsAddition(entry.execution)
      )
        return undefined;
      aggregateOwner = { functionId: owner.functionId, frameId: parent.frameId };
    } else if (owner) {
      const parent = this.aggregateFrames.get(
        this.aggregateFrameKey(id, client, owner.functionId, owner.key),
      );
      if (
        !parent ||
        parent.expires < Date.now() ||
        parent.frame.snapshot.definitionRevision !== entry.active.revision ||
        !isDeepStrictEqual(parent.sessionBaseline.user, entry.user) ||
        !(entry.execution instanceof ScriptExecution) ||
        !aggregateRowAddition(parent.frame).ownsExecution(entry.execution)
      )
        return undefined;
      aggregateOwner = { functionId: owner.functionId, frameId: parent.frameId };
    }
    return {
      functionId: entry.execution.state.functionId,
      ...(aggregateOwner ? { aggregateOwner } : {}),
      revision: entry.active.revision,
      definitionTag: createHash('sha256')
        .update(JSON.stringify(entry.active.document))
        .digest('hex'),
      frames,
    };
  }
  /** Host-only ownership metadata for live and retained runs, including the
   * same expiry/session rule as output downloads. No frame IDs or result data. */
  authorizationRetainedRun(id: string, executionId: string, client: string) {
    try {
      this.execution(id, executionId, client);
      const entry = this.executions.get(executionId)!;
      if (entry.finishedAt && this.sessions.get(client + ':' + id)?.id !== entry.active.session.id)
        return undefined;
      if (entry.aggregateOwned && !entry.finishedAt) {
        const live = this.authorizationRun(id, executionId, client);
        if (!live?.aggregateOwner || live.aggregateOwner.functionId !== entry.authorityRoot)
          return undefined;
      }
      // Host-only current response identity. A cached reply may describe an
      // earlier step even while this same owned run remains live.
      const current = entry.execution.snapshot();
      return {
        functionId: entry.execution.state.functionId,
        authorityRoot: entry.authorityRoot,
        aggregateOwned: entry.aggregateOwned,
        sequence: current.sequence,
        status: current.status,
        pendingStep: current.pending?.stepId,
        revision: entry.active.revision,
        definitionTag: createHash('sha256')
          .update(JSON.stringify(entry.active.document))
          .digest('hex'),
      };
    } catch {
      return undefined;
    }
  }

  /** A read-only hint to the exact retained aggregate frame after its child
   * became terminal. This is not a live execution or delegation capability. */
  terminalAggregateRestore(id: string, client: string) {
    this.assertRuntimeClient(client);
    const session = this.sessions.get(client + ':' + id);
    if (!session) return undefined;
    const user = this.authenticatedUser(id, client);
    const candidates: { execution: ExecutionState; revision: number; definitionTag: string }[] = [];
    const workspace = this.workspaceAggregates.get(client + ':' + id);
    const child = workspace?.owner.terminalAddition();
    const run = child && this.executions.get(child.state.id);
    if (
      child &&
      workspace?.sessionId === session.id &&
      run?.execution === child &&
      run?.finishedAt &&
      Date.now() - run.finishedAt <= 600000 &&
      run.aggregateOwned &&
      run.client === client &&
      run.project === id &&
      run.authorityRoot === workspace.functionId &&
      run.active.session.id === session.id &&
      isDeepStrictEqual(run.user, user)
    ) {
      candidates.push({
        execution: child.snapshot(),
        revision: run.active.revision,
        definitionTag: createHash('sha256')
          .update(JSON.stringify(run.active.document))
          .digest('hex'),
      });
    }
    for (const [key, parent] of this.aggregateFrames) {
      if (
        parent.project !== id ||
        parent.client !== client ||
        parent.expires < Date.now() ||
        parent.sessionBaseline.id !== session.id ||
        !isDeepStrictEqual(parent.sessionBaseline.user, user)
      )
        continue;
      const execution = aggregateRowAddition(parent.frame).terminalExecution();
      const owner = execution?.state.aggregateOwner;
      const run = execution && this.executions.get(execution.state.id);
      if (
        !execution ||
        !owner ||
        !run ||
        run.execution !== execution ||
        !run.aggregateOwned ||
        run.project !== id ||
        run.client !== client ||
        !isDeepStrictEqual(run.user, user) ||
        run.active.session.id !== session.id ||
        run.authorityRoot !== owner.functionId ||
        parent.frame.functionId !== owner.functionId ||
        key !== this.aggregateFrameKey(id, client, owner.functionId, owner.key) ||
        run.active.revision !== parent.frame.snapshot.definitionRevision ||
        !run.finishedAt ||
        Date.now() - run.finishedAt > 600000
      )
        continue;
      candidates.push({
        execution: execution.snapshot(),
        revision: run.active.revision,
        definitionTag: createHash('sha256')
          .update(JSON.stringify(run.active.document))
          .digest('hex'),
      });
    }
    if (candidates.length > 1)
      throw new StorageError('復元する一括編集画面を特定できません。', 409);
    return candidates[0];
  }

  /** Revoke every runtime namespace belonging to one server-authenticated session. */
  async revokeAuthenticatedSession(sessionKey: string) {
    if (!/^[0-9a-f]{64}$/.test(sessionKey)) throw new Error('Invalid auth session key.');
    // Install the barrier before the first await, including for already-admitted
    // request bodies. Never evict a barrier while such a request may still exist.
    this.revokedAuthSessions.add(sessionKey);
    const prefix = `xtea-auth:${sessionKey}:`;
    // A request already inside checkpoint preflight can detect revocation and
    // return straight to the merge fence, without yielding to this drain.
    this.fenceAuthenticatedClients(prefix);
    for (const [client, lease] of this.tabPages) {
      if (!client.startsWith(prefix)) continue;
      clearTimeout(lease.timer);
      this.tabPages.delete(client);
    }
    for (const [client, timer] of this.unlabelledLeases) {
      if (!client.startsWith(prefix)) continue;
      clearTimeout(timer);
      this.unlabelledLeases.delete(client);
    }
    const releasing = [...this.releasingTabs]
      .filter(([client]) => client.startsWith(prefix))
      .map(([, work]) => work);
    this.#logoutSettlements.delete(sessionKey);
    const consoles = [...this.consoleJobs.values()].filter((job) => job.owner === sessionKey);
    for (const job of consoles) job.controller.abort();
    try {
      await this.drainAuthenticatedClients(
        prefix,
        this.revokedAuthSessions.size > 50000,
        releasing,
      );
    } finally {
      await Promise.allSettled(consoles.map((job) => job.work));
    }
  }

  private fenceAuthenticatedClients(prefix: string) {
    if (this.#workspaceEnabled)
      for (const [key, session] of this.sessions)
        if (key.startsWith(prefix))
          this.sessionWorkspaces.lookup(session.id)?.coordinator.fenceForRevocation();
  }

  private async drainAuthenticatedClients(
    prefix: string,
    limitReached: boolean,
    releasing: Promise<void>[] = [],
  ) {
    // Synchronous HTTP readers have no pending guest turn. Close them before
    // waiting for any tab release, even when a tab is still draining its owners.
    const failures: unknown[] = [];
    try {
      this.invalidateListings((entry) => entry.client.startsWith(prefix));
    } catch (error) {
      failures.push(error);
    }
    if (releasing.length) await Promise.allSettled(releasing);
    this.hostFeedbackJournal.clearAuthentication(prefix);
    const owned = [...this.executions.entries()].filter(([, entry]) =>
      entry.client.startsWith(prefix),
    );
    const frames = [...this.aggregateFrames].filter(([, entry]) => entry.client.startsWith(prefix));
    const drained = await Promise.allSettled([
      this.closeWorkspaceDirectRecords(prefix),
      this.drainWorkspaceLists(prefix),
      Promise.resolve().then(() => this.drainWorkspaceAggregates(prefix)),
      this.drainOwners(
        owned.map(([, entry]) => entry.execution),
        frames.map(([key]) => key),
        '認証セッションが終了したため処理を中止しました。',
        { clientPrefix: prefix },
      ),
    ]);
    for (const result of drained) if (result.status === 'rejected') failures.push(result.reason);
    this.hostFeedbackJournal.clearAuthentication(prefix);
    for (const [id] of owned) this.executions.delete(id);
    for (const [key, session] of this.sessions) {
      if (!key.startsWith(prefix)) continue;
      this.sessions.delete(key);
      try {
        this.forceCloseLogin(key.slice(key.lastIndexOf(':') + 1), session);
        this.sessionWorkspaces.discard(session.id);
      } catch (error) {
        failures.push(error);
      }
    }
    for (const key of this.checkLists.keys())
      if (key.startsWith(prefix)) this.checkLists.delete(key);
    if (limitReached) failures.push(new Error('Revoked session limit reached.'));
    if (failures.length === 1) throw failures[0];
    if (failures.length)
      throw new AggregateError(failures, 'Authentication Session disposal failed.');
  }
  /** Graceful shutdown cancels live owners and awaits rollback/connection disposal. */
  async closeExecutions() {
    // Synchronous admission barrier precedes the first await and owner snapshot.
    // Already-admitted HTTP bodies may finish parsing while shutdown drains.
    this.shuttingDown = true;
    clearInterval(this.operationalSweep);
    clearImmediate(this.operationalSweepTurn);
    this.legacyBrowse.clear();
    const serviceTurns = Promise.allSettled(this.serviceTurns);
    for (const lease of this.tabPages.values()) clearTimeout(lease.timer);
    this.tabPages.clear();
    for (const timer of this.unlabelledLeases.values()) clearTimeout(timer);
    this.unlabelledLeases.clear();
    if (this.releasingTabs.size) await Promise.allSettled(this.releasingTabs.values());
    for (const project of new Set([...this.listingCache.values()].map((entry) => entry.project)))
      try {
        this.invalidateListingCache(project);
      } catch {
        /* drainOwners reports sticky proof after draining all owners */
      }
    const ownedLists = [...this.ownedListingCache.entries()];
    this.hostFeedbackJournal.clear();
    const consoles = [...this.consoleJobs.values()];
    for (const job of consoles) job.controller.abort();
    const results = await Promise.allSettled([
      Promise.allSettled(consoles.map((job) => job.work)), // console cancellation is reported by its job
      this.closeWorkspaceDirectRecords(),
      this.drainWorkspaceLists(),
      Promise.resolve().then(() => this.drainWorkspaceAggregates()),
      ...ownedLists.map(async ([coordinator, entry]) => {
        await entry.inFlight?.catch(() => {});
        this.ownedListingCache.delete(coordinator);
        entry.reader.close();
      }),
      this.drainOwners(
        [...this.executions.values()].map((entry) => entry.execution),
        [...this.aggregateFrames.keys()],
        'サーバーを終了するため処理を中止しました。',
        'shutdown',
      ),
      serviceTurns,
    ]);
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    // A separate drain may already have retired some sessions. Take each
    // remaining namespace out of the registry before running its close hook.
    for (const [key, session] of this.sessions) {
      this.sessions.delete(key);
      this.forceCloseLogin(key.slice(key.lastIndexOf(':') + 1), session);
    }
    try {
      for (const project of this.operationalProjects())
        this.sweepOperationalProject(project, false);
    } catch (error) {
      failures.push(error);
    }
    try {
      this.sessionWorkspaces.close();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Runtime connection disposal failed.');
  }
  executionOutput(
    id: string,
    executionId: string,
    outputId: string,
    client: string = this.localClient,
  ) {
    const execution = this.execution(id, executionId, client);
    const entry = this.executions.get(executionId)!;
    if (
      !entry.finishedAt ||
      Date.now() - entry.finishedAt > 600000 ||
      (entry.outputExpiresAt !== undefined &&
        Date.now() > entry.outputExpiresAt &&
        !(execution instanceof WorkspaceExecution && execution.hasDetachedTimer)) ||
      this.sessions.get(client + ':' + id)?.id !== entry.active.session.id
    ) {
      if (entry.finishedAt && Date.now() - entry.finishedAt > 600000)
        this.expireExecution(executionId);
      throw new StorageError('出力ファイルが見つかりません。', 404);
    }
    return execution.output(outputId);
  }
  executionRunForRequest(id: string, token: string, client: string) {
    this.assertRuntimeClient(client);
    return [...this.executions].find(
      ([, entry]) => entry.project === id && entry.client === client && entry.requestId === token,
    )?.[0];
  }
  executionProgress(id: string, run: string, client: string) {
    const execution = this.execution(id, run, client);
    return execution.activity?.presentation().progress ?? [];
  }
  executionState(id: string, executionId: string, client?: string) {
    return this.execution(id, executionId, client).state;
  }
  awaitExecutionState(id: string, executionId: string, client?: string) {
    return this.execution(id, executionId, client).nextState();
  }
  /** Owner GET can acknowledge a clean cancellation after workspace disposal.
   * Keep the regular execution selector Session-bound for every other consumer. */
  async awaitOwnerExecutionState(
    id: string,
    executionId: string,
    client: string,
  ): Promise<ExecutionState> {
    this.assertRuntimeClient(client);
    this.get(id);
    const entry = this.executions.get(executionId);
    if (
      entry?.project === id &&
      entry.client === client &&
      entry.execution instanceof WorkspaceExecution &&
      entry.execution.state.status === 'cancelled' &&
      !entry.execution.hasDetachedTimer &&
      !entry.execution.disposalFailure &&
      entry.finishedAt &&
      Date.now() - entry.finishedAt <= 600000 &&
      this.cancelledWorkspaceAcknowledgements.has(entry.execution) &&
      this.authenticatedContext(id, client).principalRole === 'owner' &&
      isDeepStrictEqual(entry.user, this.authenticatedUser(id, client))
    ) {
      const { functionId, commits } = entry.execution.state;
      return { id: executionId, functionId, status: 'cancelled', commits, logs: [] };
    }
    return this.awaitExecutionState(id, executionId, client);
  }
  outputExecutionExcel(
    id: string,
    executionId: string,
    input: import('@xtea/model').ExcelOutputInput,
    client?: string,
  ) {
    const execution = this.execution(id, executionId, client);
    if (!(execution instanceof WorkspaceExecution)) return execution.outputExcel(input);
    const readAssetsSnapshot = () => this.readProjectAssets(id).assets;
    let assets: ReturnType<typeof readAssetsSnapshot> | undefined;
    return execution.outputExcel(input, (reference, folder) => {
      assets ??= readAssetsSnapshot();
      return resolveOutputAssetFromAssets(assets, reference, folder);
    });
  }
  chooseExecutionHost(
    id: string,
    executionId: string,
    stepId: string,
    field: string,
    input: HostChooserInput,
    client: string = this.localClient,
  ) {
    const execution = this.execution(id, executionId, client);
    const config = execution.hostChooserField(stepId, field);
    const scope = JSON.stringify([client, executionId, stepId, field]);
    const actor = execution.hostActor;
    const snapshot = { ...config };
    const selection = { ...input };
    const result = this.hostChooser.run(id, actor, scope, snapshot, selection);
    if ('selected' in result) {
      config.currentFolder =
        config.kind === 'directory' ? result.selected : dirname(result.selected);
      execution.rememberHostChoice(stepId, field, result.selected, () => {
        this.hostChooser.run(id, actor, scope, snapshot, selection);
      });
    } else {
      // Chooser navigation belongs to the retained field, not its ALPHA value.
      // The same dialog object survives nested prompts and browser reload.
      config.currentFolder = result.directory;
      config.filter = result.filter;
    }
    return result;
  }
  /** Flat-key recovery of an already admitted direct run. Never call launch
   * or replay a guest rule; headerless legacy starts are a separate contract. */
  lookupRetainedDirectAggregate(
    id: string,
    client: string,
    fn: string,
    key: RecordValues,
    runId?: string,
  ) {
    for (const [candidateId, candidate] of this.executions) {
      if (
        candidate.project !== id ||
        candidate.client !== client ||
        candidate.finishedAt ||
        !candidate.aggregateOpen ||
        candidate.authorityRoot !== fn ||
        (runId !== undefined && candidateId !== runId) ||
        !(candidate.execution instanceof WorkspaceExecution)
      )
        continue;
      const execution = this.execution(id, candidateId, client);
      const dialog = execution.state.pending?.dialog;
      const offeredKey =
        dialog?.kind === 'aggregate' && dialog.functionId === fn
          ? dialog.snapshot.header.key
          : undefined;
      if (
        !isDeepStrictEqual(key, candidate.aggregateOpenKeys) &&
        !isDeepStrictEqual(key, offeredKey)
      )
        throw new StorageError('表示された一括編集画面を読み直してください。', 409);
      return candidateId;
    }
  }

  writeRetainedDirectAggregate(
    id: string,
    fn: string,
    runId: string,
    attemptId: string,
    input: Parameters<WorkspaceExecution['directAggregateAction']>[1],
    retry: Parameters<WorkspaceExecution['directAggregateAction']>[2],
    client: string,
    recoverOnly = false,
  ) {
    const execution = this.execution(id, runId, client);
    if (
      !(execution instanceof WorkspaceExecution) ||
      !this.executions.get(runId)?.aggregateOpen ||
      execution.state.functionId !== fn
    )
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    return execution.directAggregateAction(attemptId, input, retry, recoverOnly);
  }

  retryExecutionCheckpoint(
    id: string,
    executionId: string,
    input: { checkpointId: string; retryId: string },
    client?: string,
  ) {
    const execution = this.execution(id, executionId, client);
    if (!(execution instanceof WorkspaceExecution))
      throw new StorageError('確定要求が見つかりません。', 404);
    return execution.retryCheckpoint(input.checkpointId, input.retryId);
  }
  replyExecution(id: string, executionId: string, input: ExecutionReply, client?: string) {
    return this.execution(id, executionId, client).reply(input);
  }
  workspaceExecutionQuery(id: string, runId: string, stepId: string, client?: string) {
    const execution = this.execution(id, runId, client);
    if (!(execution instanceof WorkspaceExecution))
      throw new StorageError('この検索要求は終了しています。', 409);
    const functionId = execution.queryFunction(stepId);
    return {
      functionId,
      page: (query: Parameters<WorkspaceExecution['queryPage']>[1]) =>
        execution.queryPage(stepId, query),
    };
  }
  replyWorkspaceAggregate(
    id: string,
    runId: string,
    input: import('./application-workspace-execution').WorkspaceReply,
    client?: string,
  ) {
    const execution = this.execution(id, runId, client);
    if (!(execution instanceof WorkspaceExecution))
      throw new StorageError('この入力要求は終了しています。', 409);
    return execution.reply(input);
  }
  queryExecution(
    id: string,
    executionId: string,
    stepId: string,
    query: Parameters<typeof applicationList>[2],
    client?: string,
  ) {
    return this.execution(id, executionId, client).query(stepId, query);
  }
  cancelExecution(id: string, executionId: string, client: string = this.localClient) {
    const execution = this.execution(id, executionId, client);
    const parent = this.workspaceAggregates.get(client + ':' + id);
    if (!(execution instanceof WorkspaceExecution) || !parent?.owner.ownsAddition(execution))
      return execution.cancel();
    return execution.cancel().then(async (state) => {
      // A conflict retirement keeps the reservation until an explicit Finish (RV-21).
      if (state.status === 'cancelled' && !execution.retiredOnConflict)
        await parent.releaseCancelledChild(execution);
      return state;
    });
  }
  stopTimer(id: string, executionId: string, generation: number, client?: string) {
    return this.execution(id, executionId, client).stopTimer(generation);
  }
  renewTimer(id: string, executionId: string, generation: number, client?: string) {
    return this.execution(id, executionId, client).renewTimer(generation);
  }
  applicationList(
    id: string,
    functionId: string,
    query: Parameters<typeof applicationList>[2],
    client?: string,
  ) {
    const owner = client ?? this.localClient;
    return this.withRuntime(id, owner, (requestDb, session, preparation) => {
      const { document } = runtimeApplication(requestDb);
      const fn = document.functions.find((item) => item.id === functionId);
      if (
        !fn ||
        !['XF100', 'XF110'].includes(fn.type) ||
        Number(fn.attributes.InitialReadCount ?? 0) !== 0
      )
        return this.runDirectActivity(id, session, functionId, 'direct', () =>
          applicationList(requestDb, functionId, query),
        );
      const identity = this.authenticatedContext(id, owner);
      const key = JSON.stringify([
        id,
        owner,
        session.id,
        session.revision,
        identity,
        functionId,
        query.refresh ?? null,
        query.remember ?? false,
        query.search ?? '',
        query.filters ?? '',
        query.sort ?? '',
        query.direction ?? 'asc',
        query.reverseOrder ?? false,
        query.parameters ?? '',
      ]);
      let entry = this.listingCache.get(key);
      if (!entry) {
        // Without a nonce, an explicit condition change back to an earlier value
        // is a new search. Expiry alone (no current reader) still fails closed.
        const changedNonceFreeSearch =
          query.refresh === undefined &&
          !query.more &&
          Number(query.offset ?? 0) === 0 &&
          [...this.listingCache.values()].some(
            (old) =>
              old.project === id &&
              old.client === owner &&
              old.functionId === functionId &&
              old.nonceFree,
          );
        if (changedNonceFreeSearch) this.retiredListings.delete(key);
        if (query.more || this.retiredListings.has(key))
          throw new StorageError(
            '一覧の保持期間が終了しました。新しい検索で読み直してください。',
            409,
          );
        // A new search in this owner/function retires its previous VM. Other tabs,
        // clients and functions never borrow that VM or its row globals.
        for (const [oldKey, old] of this.listingCache)
          if (old.project === id && old.client === owner && old.functionId === functionId)
            this.retireListing(oldKey);
        if (this.listingCache.size >= 8 || this.retiredListings.size >= 1000)
          throw new StorageError(
            '保持中の一覧数の上限です。不要な実行セッションを終了してください。',
            409,
          );
        const db = this.openProjectDatabase(id);
        try {
          this.bindStandaloneHostFeedback(db, id, owner);
          bindTransactionGuard(db, this.executionAuthorization(id, owner, identity));
          const retainedSession = structuredClone(session);
          bindSession(db, retainedSession, document, preparation);
          entry = {
            project: id,
            client: owner,
            functionId,
            session: retainedSession,
            db,
            reader: new ListInvocation(db, document, functionId),
            nonceFree: query.refresh === undefined,
            timer: setTimeout(() => {
              try {
                this.retireListing(key);
              } catch {
                /* sticky disposal proof */
              }
            }, 300000).unref(),
          };
          this.listingCache.set(key, entry);
        } catch (error) {
          closeDatabase(db);
          throw error;
        }
      }
      Object.assign(entry.session, structuredClone(session));
      try {
        const page = entry.reader.query(query);
        Object.assign(session, structuredClone(entry.session));
        entry.timer.refresh();
        return page;
      } catch (error) {
        if (entry.reader.failed) this.retireListing(key);
        throw error;
      } finally {
        this.invalidatePersistedListings(id, entry.db, false, key);
      }
    });
  }
  private readonly workspaceLists = new Map<string, WorkspaceListEntry>();
  private readonly staleWorkspaceListImages = new WeakSet<CachedListOwner['coordinator']>();
  private readonly workspaceListSearches = new WeakMap<
    CachedListOwner['coordinator'],
    Set<string>
  >();

  /** Real HTTP listing admission uses the same registry as retained roots. */
  async applicationWorkspaceList(
    project: string,
    client: string,
    fn: string,
    query: Parameters<typeof applicationList>[2],
    operationId: string,
    retry: { id: string; checkpointId: string } | undefined,
    authorizeFunction: () => void,
  ) {
    if (!this.#workspaceEnabled) return;
    this.assertAcceptingWork();
    this.assertNotLoggingOut(client);
    this.assertSessionNotEnding(project, client);
    this.assertRuntimeClient(client);
    const key = client + ':' + project;
    const identity = this.authenticatedContext(project, client);
    if (!identity.principalRole) throw new StorageError('認証セッションを確認できません。', 401);
    authorizeFunction();
    const { refresh, remember, sort, ...rest } = query;
    const input = { ...rest, ...(sort ? { sort } : {}) };
    const rememberSearch = !!refresh && (remember === true || remember === 'true');
    const searchId = JSON.stringify([
      fn,
      refresh ?? null,
      refresh === undefined
        ? { ...input, offset: undefined, more: undefined, readAll: undefined }
        : null,
    ]);
    if (
      !operationId ||
      operationId.length > 256 ||
      (retry &&
        (!retry.id ||
          retry.id.length > 256 ||
          !retry.checkpointId ||
          retry.checkpointId.length > 256))
    )
      throw new StorageError('一覧の操作IDを確認してください。', 422);
    let entry = this.workspaceLists.get(key);
    if (entry) {
      const active = this.authorizationDefinition(project);
      const bound = entry.ownership.coordinator.session;
      if (
        active.document.id !== bound.definitionId ||
        active.revision !== bound.definitionRevision
      ) {
        this.evictWorkspaceList(project, client);
        entry = undefined;
        if (retry || query.more !== undefined || Number(query.offset ?? 0) !== 0)
          throw new StorageError('一覧の定義が変更されました。再検索してください。', 409);
      }
    }
    const matching =
      entry &&
      entry.sessionId === this.sessions.get(key)?.id &&
      entry.searchId === searchId &&
      entry.reader.functionId === fn
        ? entry
        : undefined;
    const stale = () => new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
    if (matching && retry) {
      const saved = matching.retryDeliveries.get(retry.id);
      if (saved) {
        if (
          saved.operationId !== operationId ||
          saved.remember !== rememberSearch ||
          saved.conflict.checkpoint.checkpointId !== retry.checkpointId ||
          !isDeepStrictEqual(saved.input, input)
        )
          throw stale();
        matching.ownership.authorize(fn);
        this.authorizeWorkspaceListRetry(project, client, fn, saved.conflict);
        return structuredClone(saved.reply);
      }
      if (matching.retryDeliveries.size >= 10_000)
        throw new StorageError('一覧の操作数が上限を超えました。', 409);
    }
    if (matching?.operations.has(operationId) && !matching.readerOperations.has(operationId))
      throw stale();
    const renew =
      matching &&
      this.staleWorkspaceListImages.has(matching.ownership.coordinator) &&
      !matching.operations.has(operationId) &&
      !matching.turn &&
      !matching.reader.workspacePending &&
      !retry &&
      query.more === undefined &&
      !query.readAll &&
      Number(query.offset ?? 0) === 0
        ? matching
        : undefined;
    if (!matching || renew) {
      if (
        retry ||
        query.more !== undefined ||
        Number(query.offset ?? 0) !== 0 ||
        entry?.reader.workspacePending
      )
        throw new StorageError('続きの読取位置が変わりました。再検索してください。', 409);
      const admission = this.withRuntime(project, client, (db, session, preparation) => ({
        document: runtimeApplication(db).document,
        session,
        preparation,
      }));
      const { document, session, preparation } = admission;
      const definition = document.functions.find(({ id }) => id === fn);
      if (!definition || !['XF100', 'XF110'].includes(definition.type)) return;
      const registration = this.sessionWorkspaces.lookup(session.id)!;
      const { coordinator } = registration;
      let seen = this.workspaceListSearches.get(coordinator);
      if (!entry && this.workspaceLists.size >= 8 && !seen?.has(searchId)) {
        // Reclaim only a finished reader under pressure. Do not evict a parked
        // continuation or release another root's reservation.
        for (const [oldKey, old] of this.workspaceLists) {
          if (
            old.turn ||
            old.reader.workspacePending ||
            old.reader.needsReturn ||
            this.workspaceTurns.has(oldKey)
          )
            continue;
          old.reader.close();
          clearTimeout(old.expiry);
          this.workspaceLists.delete(oldKey);
          break;
        }
      }
      if (
        (!renew && (seen?.has(searchId) || (seen?.size ?? 0) >= 1000)) ||
        (!entry && this.workspaceLists.size >= 8)
      )
        throw new StorageError(
          '一覧の保持期間が終了しました。新しい検索で読み直してください。',
          409,
        );
      const operations = renew?.operations ?? new Set<string>();
      const retryDeliveries =
        renew?.retryDeliveries ?? new Map<string, WorkspaceListRetryDelivery>();
      if (operations.size >= 10_000)
        throw new StorageError('一覧の操作数が上限を超えました。', 409);
      if (this.staleWorkspaceListImages.has(coordinator)) {
        this.refreshWorkspaceListImage(coordinator, project, client);
        this.staleWorkspaceListImages.delete(coordinator);
      } else if (entry) this.evictWorkspaceList(project, client);
      if (!seen) this.workspaceListSearches.set(coordinator, (seen = new Set()));
      seen.add(searchId);
      const authorize = () => {
        this.assertAcceptingWork();
        this.assertRuntimeClient(client);
        if (
          this.sessions.get(key)?.id !== session.id ||
          this.sessionWorkspaces.lookup(session.id) !== registration ||
          !isDeepStrictEqual(identity, this.authenticatedContext(project, client))
        )
          throw new StorageError('認証セッションが終了しました。', 401);
      };
      const workspaceNumbers = {
        getNextNumber: (numberId: unknown) => registration.getNextNumber(numberId, authorize),
        setNextNumber: (numberId: unknown, value: unknown) =>
          registration.setNextNumber(numberId, value, authorize),
      };
      // Retry admission is synchronous, before the reader yields its delivery.
      // Export only trusted conflict provenance and the reply, not the old VM.
      let admittedConflict: WorkspaceMergeConflict | undefined;
      const reader = new OwnedListInvocation(
        coordinator,
        fn,
        input,
        Number(definition.attributes.InitialReadCount ?? 0) > 0 ? {} : undefined,
        registration.independent,
        {
          bindView: (view) => {
            authorize();
            bindSession(view, this.sessions.get(key)!, document, preparation, workspaceNumbers);
            bindTransactionGuard(view, authorize);
            this.bindWorkspaceHostFeedback(view, project, client);
          },
          authorizeRetry: (conflict) => {
            this.authorizeWorkspaceListRetry(project, client, fn, conflict);
            admittedConflict = conflict;
          },
          onReceipt: (receipt) => {
            // This checkpoint has already replaced the originating SQL image.
            if (receipt.changedRows) this.invalidateListingCache(project, undefined, coordinator);
            else this.staleWorkspaceListImages.delete(coordinator);
          },
          onNativeClose: (returnCode) =>
            registration.login?.lifecycle.observeFunctionClose({ functionId: fn, returnCode }),
          onDiagnostic: (message) => {
            authorize();
            try {
              this.hostFeedbackJournal.add(project, client, { message });
            } catch (error) {
              if (!(error instanceof StorageError) || error.status !== 503) throw error;
            }
          },
          history: (owner, values) => {
            if (!document.attributes.UserFilterValueTable || definition.type !== 'XF100') return {};
            const result = coordinator.independentTurn(owner, (origin) =>
              registration.port.inspectIndependent(
                coordinator.session,
                origin,
                authorize,
                (db, active) => {
                  bindSession(db, this.sessions.get(key)!, active);
                  if (!values) return getFilterValueMap(db, active, fn);
                  const activeFn = active.functions.find(({ id }) => id === fn)!;
                  const table = active.tables.find(({ id }) => id === activeFn.table)!;
                  saveFilterValues(db, active, table, activeFn, values);
                  return {};
                },
              ),
            );
            if (result.kind !== 'inspected') {
              if (result.kind === 'terminal' && result.fault?.kind === 'failed')
                throw result.fault.cause;
              throw new StorageError('検索履歴を利用できません。', 409);
            }
            return result.value;
          },
        },
      );
      entry = {
        client,
        sessionId: session.id,
        searchId,
        reader,
        operations,
        readerOperations: new Set(),
        retryDeliveries,
        dispatch: (input, operationId, ownership, retry, remember) => {
          admittedConflict = undefined;
          const result = reader.workspaceQuery(input, operationId, ownership, retry, remember);
          const conflict = admittedConflict;
          admittedConflict = undefined;
          return { result, conflict };
        },
        ownership: { coordinator, authorize, currentView: () => registration.view },
      };
      this.workspaceLists.set(key, entry);
    } else entry = matching;
    const { reader, ownership } = entry;
    if (!entry.operations.has(operationId) && entry.operations.size >= 10_000)
      throw new StorageError('一覧の操作数が上限を超えました。', 409);
    if (!reader.workspacePending) {
      if (this.workspaceTurns.has(key) || this.runningProjects.has(project))
        throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
      clearTimeout(entry.expiry);
      entry.turn = {};
      this.workspaceTurns.set(key, project);
    }
    const turn = entry.turn;
    entry.operations.add(operationId);
    entry.readerOperations.add(operationId);
    try {
      const { result, conflict } = entry.dispatch(
        input,
        operationId,
        {
          ...ownership,
          authorize: () => {
            ownership.authorize(fn);
            authorizeFunction();
          },
        },
        retry,
        rememberSearch,
      );
      const reply = await result;
      if (retry && conflict && !entry.retryDeliveries.has(retry.id)) {
        entry.retryDeliveries.set(retry.id, {
          operationId,
          input: structuredClone(input),
          remember: rememberSearch,
          conflict,
          reply: structuredClone(reply),
        });
      }
      return reply;
    } finally {
      if (turn && entry.turn === turn && !reader.workspacePending) {
        entry.turn = undefined;
        this.workspaceTurns.delete(key);
        if (!reader.needsReturn && this.workspaceLists.get(key) === entry) {
          const completed = entry;
          completed.expiry = setTimeout(() => {
            if (
              this.workspaceLists.get(key) === completed &&
              !completed.turn &&
              !reader.workspacePending &&
              !reader.needsReturn
            ) {
              reader.close();
              this.workspaceLists.delete(key);
            }
          }, 300000).unref();
        }
      }
    }
  }

  private authorizeWorkspaceListRetry(
    project: string,
    client: string,
    functionId: string,
    conflict: WorkspaceMergeConflict,
  ) {
    if (this.#authorizeWorkspaceRetry?.({ project, client, functionId, conflict }) !== true)
      throw new StorageError('確定の再試行は許可されていません。', 401);
  }

  /** The workspace's business-write ledger is transactional and backs its
   * audit/version merge. It excludes writes undone by a statement savepoint
   * and independently mirrored numbering; total_changes() includes both. */
  private refreshWorkspaceListImage(
    coordinator: CachedListOwner['coordinator'],
    project: string,
    client: string,
  ) {
    const stale = () =>
      new StorageError('一覧を更新できません。保留中の変更を確定または取消してください。', 409);
    const loan = coordinator.borrow(randomUUID());
    if (loan.kind !== 'owned') throw stale();
    let returned: ReturnType<typeof coordinator.retire>;
    let count;
    try {
      count = coordinator.manual(loan.owner, workspaceAccounting);
    } finally {
      returned = coordinator.retire(loan.owner);
    }
    if (returned.kind !== 'returned' || count !== 0n) throw stale();
    this.evictWorkspaceList(project, client);
    const fresh = coordinator.borrow(randomUUID());
    if (fresh.kind !== 'owned') throw stale();
    const result = coordinator.rewind(fresh.owner);
    if (result.kind !== 'rewound')
      throw new Error('Workspace list snapshot refresh failed.', { cause: result });
    if (coordinator.retire(fresh.owner).kind !== 'returned') throw stale();
  }

  /** Host eviction returns the parked list borrow, not the Session workspace. */
  evictWorkspaceList(project: string, client: string) {
    const key = client + ':' + project;
    const entry = this.workspaceLists.get(key);
    if (!entry) return;
    if (entry.reader.workspacePending) throw new StorageError('一覧を読取中です。', 409);
    entry.reader.close();
    clearTimeout(entry.expiry);
    this.workspaceLists.delete(key);
  }

  private disposeWorkspaceList(key: string, entry: WorkspaceListEntry) {
    return (entry.disposal ??= (async () => {
      clearTimeout(entry.expiry);
      await entry.reader.disposeWorkspace();
      if (this.workspaceLists.get(key) === entry) {
        this.workspaceLists.delete(key);
        if (entry.turn) this.workspaceTurns.delete(key);
      }
    })());
  }

  private async drainWorkspaceLists(prefix?: string) {
    const results = await Promise.allSettled(
      [...this.workspaceLists].flatMap(([key, entry]) =>
        prefix === undefined || entry.client.startsWith(prefix)
          ? [this.disposeWorkspaceList(key, entry)]
          : [],
      ),
    );
    const failures = results.flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length) throw new AggregateError(failures, 'Workspace list disposal failed.');
  }

  /** Host-owned positive-block reader. It retains only the VM/position and the
   * last delivery; neither the public list cache nor the 7a cache is consulted. */
  openApplicationListBypassOnOwner(
    id: string,
    ownership: CachedListOwner,
    functionId: string,
    initialQuery: CachedListRequest['query'],
    controls: BypassListControls = {},
  ) {
    this.assertAcceptingWork();
    if (ownership.coordinator.session.projectId !== id)
      throw new StorageError('一覧のプロジェクトが一致しません。', 409);
    ownership.authorize(functionId);
    const reader = new OwnedListInvocation(
      ownership.coordinator,
      functionId,
      structuredClone(initialQuery),
      Object.freeze({ ...controls }),
    );
    let closed = false;
    let busy = false;
    return Object.freeze({
      functionId,
      query: async (
        query: CachedListRequest['query'],
        operationId: string,
        authorizeDelivery?: () => void,
      ) => {
        this.assertAcceptingWork();
        if (closed || busy) throw new StorageError('一覧の読取状態が変更されました。', 409);
        if (!operationId || operationId.length > 256)
          throw new StorageError('一覧の操作IDを確認してください。', 422);
        busy = true;
        try {
          authorizeDelivery?.();
          return await reader.query(
            structuredClone(query),
            operationId,
            ownership,
            authorizeDelivery,
          );
        } finally {
          busy = false;
        }
      },
      close: () => {
        if (busy) throw new StorageError('一覧を読取中です。', 409);
        reader.close();
        closed = true;
      },
    });
  }
  /** Trusted admission for a single cached search on an injected Session. A
   * different search ID explicitly replaces the previous cursor, not its SQL. */
  async applicationCachedListOnOwner(
    id: string,
    ownership: CachedListOwner,
    request: CachedListRequest,
  ) {
    this.assertAcceptingWork();
    const { coordinator, authorize } = ownership;
    if (coordinator.session.projectId !== id)
      throw new StorageError('一覧のプロジェクトが一致しません。', 409);
    const { functionId, searchId, operationId } = request;
    authorize(functionId);
    if (
      ![searchId, operationId].every(
        (value) => typeof value === 'string' && value.length && value.length <= 256,
      )
    )
      throw new StorageError('一覧の操作IDを確認してください。', 422);
    const query = structuredClone(request.query);
    let entry = this.ownedListingCache.get(coordinator);
    if (entry?.inFlight) throw new StorageError('一覧を読取中です。', 409);
    if (entry?.searchId !== searchId) {
      let used = this.ownedListingSearches.get(coordinator);
      if (used?.has(searchId) || query.more !== undefined || Number(query.offset ?? 0) !== 0)
        throw new StorageError(
          '一覧の保持期間が終了しました。新しい検索で読み直してください。',
          409,
        );
      if ((!entry && this.ownedListingCache.size >= 8) || (used && used.size >= 1000))
        throw new StorageError('保持中の一覧数の上限です。', 409);
      if (entry) {
        authorize(entry.reader.functionId);
        entry.reader.close();
      }
      if (!used) this.ownedListingSearches.set(coordinator, (used = new Set()));
      used.add(searchId);
      entry = { searchId, reader: new OwnedListInvocation(coordinator, functionId, query) };
      this.ownedListingCache.set(coordinator, entry);
    }
    if (entry.reader.functionId !== functionId)
      throw new StorageError('一覧の機能が一致しません。', 409);
    const flight = entry.reader.query(query, operationId, ownership);
    entry.inFlight = flight;
    try {
      return await flight;
    } finally {
      entry.inFlight = undefined;
      if (entry.reader.failed && !entry.reader.needsReturn)
        this.ownedListingCache.delete(coordinator);
    }
  }
  evictCachedListOnOwner(id: string, ownership: CachedListOwner, searchId: string) {
    const { coordinator, authorize } = ownership;
    if (coordinator.session.projectId !== id)
      throw new StorageError('一覧のプロジェクトが一致しません。', 409);
    const entry = this.ownedListingCache.get(coordinator);
    if (!entry || entry.searchId !== searchId) return;
    authorize(entry.reader.functionId);
    if (entry.inFlight) throw new StorageError('一覧を読取中です。', 409);
    entry.reader.close();
    this.ownedListingCache.delete(coordinator);
  }
  applicationPicker(
    id: string,
    functionId: string,
    query: Parameters<typeof applicationList>[2],
    client?: string,
  ) {
    return this.withRuntime(id, client, (db, session) =>
      this.runDirectActivity(id, session, functionId, 'direct', () =>
        applicationPicker(db, functionId, query),
      ),
    );
  }
  applicationRecord(id: string, functionId: string, key: RecordValues, client?: string) {
    return this.withRuntime(id, client, (db, session) =>
      this.runDirectActivity(id, session, functionId, 'direct', () =>
        applicationRecord(db, functionId, key),
      ),
    );
  }
  /** Host-only 7c admission. The caller supplies an already registered Session
   * workspace, never a connection opened by a public read/write wrapper. */
  applicationReadOnOwner<R extends ApplicationSyncRead>(
    id: string,
    ownership: SyncReadOwner,
    request: R,
  ) {
    this.assertAcceptingWork();
    if (ownership.coordinator.session.projectId !== id)
      throw new StorageError('同期読取のプロジェクトが一致しません。', 409);
    return applicationSyncRead(ownership, request);
  }
  private readonly workspaceAggregates = new Map<
    string,
    {
      client: string;
      functionId: string;
      sessionId: string;
      owner: Extract<ReturnType<typeof openSyncAggregateOwner>, { kind: 'read' }>['value'];
      project: string;
      frameId: string;
      release: () => void;
      reserved: () => boolean;
      perform: (action: () => SyncAggregateOutcome) => SyncAggregateOutcome;
      preview: (
        input: WorkspaceAggregateRowInput,
      ) => ReturnType<ProjectStore['previewAggregateRow']>;
      add: (
        input: AggregateAdditionInput,
        attempt: string,
      ) => ReturnType<
        Extract<ReturnType<typeof openSyncAggregateOwner>, { kind: 'read' }>['value']['add']
      >;
      child: () => WorkspaceExecution | undefined;
      releaseCancelledChild: (execution: WorkspaceExecution) => Promise<void>;
      expiry: ReturnType<typeof setTimeout>;
      document: ModelDocument;
      fn: ModelDocument['functions'][number];
    }
  >();

  workspaceAggregate(project: string, client: string, fn: string) {
    this.assertAcceptingWork();
    this.assertNotLoggingOut(client);
    this.assertSessionNotEnding(project, client);
    this.authenticatedContext(project, client);
    const key = client + ':' + project;
    const entry = this.workspaceAggregates.get(key);
    if (!entry || entry.functionId !== fn || this.sessions.get(key)?.id !== entry.sessionId) return;
    return entry;
  }

  openWorkspaceAggregate(
    project: string,
    client: string,
    functionId: string,
    input: RecordValues,
    authorizeFunction: () => void,
  ) {
    this.assertAcceptingWork();
    if (!this.#workspaceEnabled) throw new StorageError('一括編集の機能が見つかりません。', 404);
    authorizeFunction();
    const key = client + ':' + project;
    const previous = this.workspaceAggregate(project, client, functionId);
    if (previous && !previous.owner.ended) return previous;
    if (this.workspaceTurns.has(key) || this.runningProjects.has(project))
      throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
    if (!this.workspaceAggregates.has(key) && this.workspaceAggregates.size >= 100)
      throw new StorageError('一括編集の入力待ちは100件までです。', 409);
    const identity = this.authenticatedContext(project, client);
    const { session, document, preparation } = this.withRuntime(
      project,
      client,
      (db, session, preparation) => ({
        session,
        document: runtimeApplication(db).document,
        preparation,
      }),
    );
    const fn = document.functions.find((item) => item.id === functionId && item.type === 'XF310');
    if (!fn) throw new StorageError('一括編集の機能が見つかりません。', 404);
    const registration = this.sessionWorkspaces.lookup(session.id)!;
    const authorize = () => {
      this.assertAcceptingWork();
      this.assertRuntimeClient(client);
      this.assertNotLoggingOut(client);
      if (
        this.sessions.get(key)?.id !== session.id ||
        !isDeepStrictEqual(identity, this.authenticatedContext(project, client))
      )
        throw new StorageError('認証セッションが終了しました。', 401);
      authorizeFunction();
    };
    this.retireWorkspaceAggregate(key);
    this.workspaceTurns.set(key, project);
    try {
      const result = openSyncAggregateOwner(
        {
          coordinator: registration.coordinator,
          authorize,
          authorizeApproval: authorize,
          workspace: {
            independent: registration.independent,
            onNativeClose: (returnCode) =>
              registration.login?.lifecycle.observeFunctionClose({ functionId, returnCode }),
            bind: (view) => {
              bindSession(view, session, document, preparation, {
                getNextNumber: (numberId: unknown) =>
                  registration.getNextNumber(numberId, authorize),
                setNextNumber: (numberId: unknown, value: unknown) =>
                  registration.setNextNumber(numberId, value, authorize),
              });
              bindTransactionGuard(view, authorize);
              this.bindWorkspaceHostFeedback(view, project, client);
            },
            notice: (message) => {
              authorize();
              this.recordStatementNotice(project, client, message);
            },
            onReceipt: (receipt) => {
              if (receipt.changedRows) this.invalidateListingCache(project);
            },
            assertOffer: (rows) => {
              if (!registration.assertOffer(rows))
                throw new StorageError('明細の版が変更されています。', 409);
            },
          },
        },
        functionId,
        input,
        (attemptId) =>
          claimExecutionRequest(
            join(this.directory(project), '.execution-requests.sqlite3'),
            client,
            identity.user?.ID,
            'direct-aggregate:' + attemptId,
          ),
      );
      if (result.kind !== 'read') throw new StorageError('一括編集の読取を終了しました。', 409);
      // Merely displaying the offer parks a read borrow. Only an admitted
      // operation, a live approval or a checkpoint conflict reserves the turn.
      let reserved = false;
      let additionReserved = false;
      const delivered = new WeakSet<SyncAggregateOutcome>();
      const release = () => {
        if (!reserved && !additionReserved) return;
        reserved = additionReserved = false;
        this.workspaceTurns.delete(key);
      };
      const perform = (action: () => SyncAggregateOutcome) => {
        const wasReserved = reserved;
        if (!reserved && (this.workspaceTurns.has(key) || this.runningProjects.has(project)))
          throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
        reserved = true;
        this.workspaceTurns.set(key, project);
        let retain = wasReserved;
        try {
          const outcome = action();
          // An old approval response may be replayed after its wait has ended.
          if (!delivered.has(outcome)) {
            delivered.add(outcome);
            retain =
              outcome.kind === 'checkpoint-conflict' ||
              (outcome.kind === 'action' && outcome.value.kind === 'removal-approval');
          }
          return outcome;
        } finally {
          if (!retain || result.value.ended) release();
        }
      };
      const frameId = randomUUID();
      let child: WorkspaceExecution | undefined;
      let adding = 0;
      const startChild: WorkspaceAdditionChild = async (parent, call, attach, deliver) => {
        authorize();
        if (
          !document.functions.some(
            (fn) =>
              fn.id === call.functionId &&
              ['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'].includes(
                fn.type,
              ),
          )
        )
          throw new StorageError('行追加の子機能はワークスペース実行に未対応です。', 422);
        const design = this.application(project);
        const active = { document, revision: session.revision, session };
        let heldTimer = false;
        const authorizeChild = (detached = false) => {
          authorize();
          if (!detached && !heldTimer && this.workspaceAggregates.get(key)?.frameId !== frameId)
            throw new StorageError('一括編集の取引が終了しています。', 409);
        };
        const workspaceNumbers = {
          getNextNumber: (numberId: unknown) =>
            registration.getNextNumber(numberId, () => authorizeChild(true)),
          setNextNumber: (numberId: unknown, value: unknown) =>
            registration.setNextNumber(numberId, value, () => authorizeChild(true)),
        };
        const execution = new WorkspaceExecution(
          {
            independentOperators: registration.independent,
            document,
            coordinator: registration.coordinator,
            parent,
            reserveRecordNumbers: (functionId) =>
              registration.reserveRecordNumbers(functionId, () => authorizeChild()),
            getNextNumber: (numberId) => registration.getNextNumber(numberId, authorizeChild),
            hostActor: `${session.principalRole ?? 'local'}:${session.user?.ID ?? session.id}`,
            reports: true,
            consoleClock: {
              now: this.timerClock,
              timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            },
            classifyOperator: classifyTableOperatorConstruction,
            bindDetachedTimer: (view) => {
              authorizeChild(true);
              bindSession(view, session, document, preparation, workspaceNumbers);
              bindTransactionGuard(view, () => authorizeChild(true));
              this.bindWorkspaceHostFeedback(view, project, client);
            },
            authorize: (phase, fn, conflict) => {
              authorizeChild(phase === 'timer' || phase === 'replay');
              if (
                phase === 'retry' &&
                (!conflict ||
                  this.#authorizeWorkspaceRetry?.({
                    project,
                    client,
                    functionId: fn,
                    conflict,
                  }) !== true)
              )
                throw new StorageError('確定の再試行は許可されていません。', 401);
            },
          },
          call.functionId,
          call.parameters,
          (state) => this.finishExecution(state.id),
          (receipt) => {
            if (receipt.changedRows) this.invalidateListingCache(project);
          },
          () => {
            authorizeChild(true);
            if (this.workspaceTurns.has(key) || this.runningProjects.has(project)) return;
            heldTimer = true;
            this.workspaceTurns.set(key, project);
            return () => {
              heldTimer = false;
              this.workspaceTurns.delete(key);
            };
          },
        );
        execution.state.aggregateOwner = { functionId, key: structuredClone(input) };
        execution.observer = this.executionFrameObserver(
          {
            project,
            client,
            executionId: execution.state.id,
            rootFunctionId: call.functionId,
            aggregateOwner: { functionId, key: structuredClone(input) },
          },
          identity.runtime,
        );
        attach(execution);
        child = execution;
        this.executions.set(execution.state.id, {
          project,
          client,
          user: session.user,
          requestId: execution.state.id,
          execution,
          fingerprint: call.action,
          authorityRoot: functionId,
          aggregateOwned: true,
          active,
          design,
        });
        this.beginExecutionActivity(project, session, execution);
        await execution.start();
        deliver();
        await execution.completion();
        await execution.nextState();
      };
      const expiry = setTimeout(() => {
        const entry = this.workspaceAggregates.get(key);
        if (entry?.frameId !== frameId) return;
        void this.drainWorkspaceAggregate(key, entry).catch((error: unknown) => {
          this.recordDisposalFailure('workspace aggregate:' + frameId, error);
        });
      }, 600000).unref();
      const entry = {
        client,
        project,
        functionId,
        sessionId: session.id,
        owner: result.value,
        document,
        fn,
        frameId,
        release,
        reserved: () => reserved || additionReserved,
        perform,
        child: () => child,
        releaseCancelledChild: async (execution: WorkspaceExecution) => {
          // The child has returned its borrow, but the parent still needs to
          // restore/park its frame. Wait for that before acknowledging DELETE.
          await result.value.drainAddition();
          if (
            this.workspaceAggregates.get(key)?.frameId === frameId &&
            !result.value.additionActive() &&
            result.value.ownsAddition(execution) &&
            additionReserved
          )
            release();
        },
        add: async (input: AggregateAdditionInput, attempt: string) => {
          if (
            reserved ||
            (!additionReserved &&
              (this.workspaceTurns.has(key) || this.runningProjects.has(project)))
          )
            throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
          adding++;
          additionReserved = true;
          this.workspaceTurns.set(key, project);
          try {
            return await result.value.add(input, attempt, startChild);
          } finally {
            // A child conflict retains the physical parent/child stack even
            // after the first HTTP delivery. Do not release turn admission.
            void result.value.drainAddition().then(() => {
              if (
                --adding === 0 &&
                this.workspaceAggregates.get(key)?.frameId === frameId &&
                !result.value.additionPending()
              )
                release();
            });
          }
        },
        preview: (input: WorkspaceAggregateRowInput) => {
          if (reserved || this.workspaceTurns.has(key) || this.runningProjects.has(project))
            throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
          this.workspaceTurns.set(key, project);
          try {
            return result.value.preview(input);
          } finally {
            this.workspaceTurns.delete(key);
          }
        },
        expiry,
      };
      this.workspaceAggregates.set(key, entry);
      return entry;
    } finally {
      this.workspaceTurns.delete(key);
    }
  }

  closeWorkspaceAggregate(project: string, client: string, functionId: string, frameId: string) {
    const entry = this.workspaceAggregate(project, client, functionId);
    if (!entry || entry.frameId !== frameId)
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    if (entry.owner.additionActive())
      throw new StorageError('先に行追加の子処理を終了してください。', 409);
    this.retireWorkspaceAggregate(client + ':' + project);
  }

  private retireWorkspaceAggregate(key: string) {
    const entry = this.workspaceAggregates.get(key);
    if (!entry) return;
    clearTimeout(entry.expiry);
    try {
      entry.owner.dispose();
    } finally {
      entry.release();
      this.workspaceAggregates.delete(key);
    }
  }

  authorizeWorkspaceAggregateRetry(
    project: string,
    client: string,
    functionId: string,
    conflict: WorkspaceMergeConflict,
  ) {
    if (this.#authorizeWorkspaceRetry?.({ project, client, functionId, conflict }) !== true)
      throw new StorageError('確定の再試行は許可されていません。', 401);
  }

  private async drainWorkspaceAggregate(
    key: string,
    entry: NonNullable<ReturnType<ProjectStore['workspaceAggregate']>>,
  ) {
    await entry.child()?.cancel();
    await entry.owner.drainAddition();
    if (this.workspaceAggregates.get(key) === entry) this.retireWorkspaceAggregate(key);
  }

  private async drainWorkspaceAggregates(prefix?: string) {
    const failures: unknown[] = [];
    for (const [key, entry] of this.workspaceAggregates) {
      if (prefix !== undefined && !entry.client.startsWith(prefix)) continue;
      try {
        await this.drainWorkspaceAggregate(key, entry);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, 'Workspace aggregate disposal failed.');
  }

  /** Host-only 10c registration, independent of the retained /reply owner. */
  openApplicationAggregateOnOwner(
    id: string,
    ownership: SyncReadOwner,
    functionId: string,
    key: RecordValues,
  ) {
    this.assertAcceptingWork();
    if (ownership.coordinator.session.projectId !== id)
      throw new StorageError('一括編集のプロジェクトが一致しません。', 409);
    return openSyncAggregateOwner(ownership, functionId, key);
  }
  applicationFieldOptions(id: string, functionId: string, client?: string, parameters = '') {
    return this.withRuntime(id, client, (db) =>
      applicationFieldOptions(db, functionId, parameters),
    );
  }
  applicationAggregate(
    id: string,
    functionId: string,
    key: RecordValues,
    client?: string,
    restore = false,
  ) {
    this.assertAcceptingWork();
    const owner = client ?? this.localClient;
    this.assertRuntimeClient(owner);
    this.assertSessionNotEnding(id, owner);
    const frameKey = this.aggregateFrameKey(id, owner, functionId, key);
    // This selector is needed only by authenticated runtime prompt requests.
    // Owner/local aggregate DTOs retain their original business-only shape;
    // an explicit fresh load still replaces the internal frame as before.
    const selector = (frameId: string) =>
      this.authenticatedContext(id, owner).runtime ? { frameId } : {};
    for (const [cached, entry] of this.aggregateFrames)
      if (entry.expires < Date.now()) {
        try {
          this.retireAggregateFrame(cached);
        } catch {
          // Expired owners are already evicted and their failure recorded. A
          // request that happens to sweep them must not inherit their failure.
        }
      }
    const previous = this.aggregateFrames.get(frameKey);
    if (
      previous &&
      !isDeepStrictEqual(previous.sessionBaseline.user, this.authenticatedUser(id, owner))
    )
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    if (restore && previous) {
      const rowAddition = aggregateRowAddition(previous.frame).state();
      return {
        ...previous.frame.restore(),
        ...selector(previous.frameId),
        ...(Object.keys(rowAddition).length ? { rowAddition } : {}),
      };
    }
    const idle = [...this.executions.values()].some(
      (entry) => entry.project === id && !entry.finishedAt && entry.execution.runtimeIdleAggregate,
    );
    if (this.projectBusy(id) && !idle)
      throw new StorageError('行追加の子処理を終了してください。', 409);
    if (previous) {
      if (aggregateRowAddition(previous.frame).busy())
        throw new StorageError('行追加の子処理を終了してください。', 409);
      this.retireAggregateFrame(frameKey);
    }
    if (this.aggregateFrames.size >= 100)
      throw new StorageError('一括編集の入力待ちは100件までです。', 409);
    const { state: active, preparation } = this.runtimeState(id, owner);
    const sessionBaseline = structuredClone(this.sessions.get(owner + ':' + id)!);
    const db = this.openProjectDatabase(id);
    try {
      const authorize = this.executionAuthorization(id, owner);
      authorize?.();
      bindTransactionGuard(db, authorize);
      // A suspended editor must not mutate the published session before its save.
      bindSession(db, structuredClone(sessionBaseline), active.document, preparation);
      this.bindStandaloneHostFeedback(db, id, owner);
      const frame = this.runDirectActivity(
        id,
        sessionBaseline,
        functionId,
        'direct',
        () => new AggregateFrame(db, functionId, key),
      );
      this.aggregateFrames.set(frameKey, {
        project: id,
        client: owner,
        frameId: randomUUID(),
        frame,
        sessionBaseline,
        expires: Date.now() + 600000,
      });
      this.scheduleAggregateExpiry(frameKey);
      return { ...frame.restore(), ...selector(this.aggregateFrames.get(frameKey)!.frameId) };
    } catch (error) {
      if (this.aggregateFrames.get(frameKey)?.frame.db === db) this.retireAggregateFrame(frameKey);
      else closeDatabase(db);
      throw error;
    } finally {
      this.invalidatePersistedListings(id, db);
    }
  }
  previewAggregateRow(
    id: string,
    functionId: string,
    input: {
      key: RecordValues;
      revision: string;
      rowId: string;
      version: number;
      values: RecordValues;
      header?: RecordValues;
      offerRevision?: string;
      rows?: AggregateWrite['rows'];
    },
    client?: string,
  ) {
    const owner = client ?? this.localClient;
    this.assertSessionNotEnding(id, owner);
    const key = this.aggregateFrameKey(id, owner, functionId, input.key);
    const entry = this.aggregateFrames.get(key);
    if (!entry || entry.expires < Date.now() || entry.frame.snapshot.revision !== input.revision)
      throw new StorageError('表示された一括編集画面を読み直してください。', 409);
    if (!isDeepStrictEqual(entry.sessionBaseline.user, this.authenticatedUser(id, owner)))
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    if (this.projectBusy(id) || aggregateRowAddition(entry.frame).pendingReply())
      throw new StorageError('行追加の子処理・返信・共通処理が待機しています。', 409);
    this.hostFeedbackJournal.assertAvailable(id, owner);
    const previousVersion = entry.frame.rowPreviews.get(input.rowId)?.version ?? -1;
    const offer = entry.frame.previewRow(
      input.rowId,
      input.version,
      input.values,
      input.header,
      input.offerRevision,
      input.rows,
    );
    if (input.version > previousVersion)
      aggregateRowAddition(entry.frame).observePreview(input.rowId, offer);
    return { ...offer, headerOffer: structuredClone(entry.frame.offer.header) };
  }
  async aggregateAddition(
    id: string,
    functionId: string,
    input: AggregateAdditionInput,
    client?: string,
  ) {
    this.assertAcceptingWork();
    const owner = client ?? this.localClient;
    this.assertRuntimeClient(owner);
    this.assertSessionNotEnding(id, owner);
    const key = this.aggregateFrameKey(id, owner, functionId, input.key);
    const entry = this.aggregateFrames.get(key);
    if (!entry || entry.expires < Date.now() || entry.frame.snapshot.revision !== input.revision)
      throw new StorageError('表示された一括編集画面を読み直してください。', 409);
    if (!isDeepStrictEqual(entry.sessionBaseline.user, this.authenticatedUser(id, owner)))
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    const { state: active, preparation } = this.runtimeState(id, owner);
    if (active.revision !== entry.frame.snapshot.definitionRevision)
      throw new StorageError('実行中の定義が変更されています。', 409);
    const addition = aggregateRowAddition(entry.frame);
    if (input.action === 'prompt' && input.frameId !== entry.frameId)
      throw new StorageError('表示されたプロンプト画面を読み直してください。', 409);
    if (this.projectBusy(id) && !addition.busy())
      throw new StorageError('このプロジェクトは処理の入力待ちです。', 409);
    // runtimeState may use a live idle aggregate without opening a fresh DB.
    // List/select and terminal-child finish can all evaluate retained rules.
    if (input.action !== 'cancel') this.hostFeedbackJournal.assertAvailable(id, owner);
    if (input.action === 'list') return addition.list(input);
    if (input.action === 'select') return addition.select(input);
    if (input.action === 'cancel') return addition.cancel(input.offerId);
    if (input.action === 'finish') {
      const result = await addition.finish(input.executionId);
      if (result.returnTo) this.retireAggregateFrame(key);
      return result;
    }
    if (this.runningProjects.has(id))
      throw new StorageError('このプロジェクトは処理の入力待ちです。', 409);
    for (const [runId, run] of this.executions)
      if (run.finishedAt && Date.now() - run.finishedAt > 600000) this.expireExecution(runId);
    if (
      [...this.executions.values()].filter((run) => run.project === id && run.client === owner)
        .length >= 100
    )
      throw new StorageError('処理履歴の上限です。しばらく待ってから実行してください。', 409);
    if ([...this.executions.values()].filter((run) => !run.finishedAt).length >= 100)
      throw new StorageError('同時に実行できる処理の上限です。', 409);
    const design = this.application(id);
    const authorize = this.executionAuthorization(id, owner);
    const assertParent = () => {
      this.assertAcceptingWork();
      this.assertRuntimeClient(owner);
      authorize?.();
      if (
        this.aggregateFrames.get(key) !== entry ||
        entry.expires < Date.now() ||
        !isDeepStrictEqual(entry.sessionBaseline.user, this.authenticatedUser(id, owner))
      )
        throw new StorageError('表示された一括編集画面が見つかりません。', 404);
      entry.frame.assertDefinition();
    };
    // Keep one cleanup boundary from reservation through every constructor,
    // observer and asynchronous start. A revocation may dispose the parent
    // while preparation is returning, before any child has been registered.
    this.runningProjects.add(id);
    let reserved = true;
    const release = () => {
      if (!reserved) return;
      reserved = false;
      this.runningProjects.delete(id);
    };
    let execution!: ScriptExecution;
    let started = false;
    let prepared = false;
    try {
      const call =
        input.action === 'prompt'
          ? await addition.preparePrompt(input)
          : addition.prepareCall(input.button, input.draft);
      prepared = true;
      assertParent();
      const sessionKey = owner + ':' + id;
      if (this.checkLists.get(sessionKey)?.sessionId !== call.session.id)
        this.checkLists.set(sessionKey, { sessionId: call.session.id, dialog: new CheckList() });
      let observer: ExecutionFrameObserver | undefined;
      execution = new ScriptExecution(
        entry.frame.db,
        active.document,
        call.session,
        call.functionId,
        call.parameters,
        (session, reason) => {
          this.invalidatePersistedListings(id, entry.frame.db, reason === 'commit');
          // Explicit common-child commits publish the shared checkpoint, even if the parent is discarded.
          // Ordinary close/rollback leaves uncommitted attributes isolated until aggregate save.
          if (reason === 'commit') {
            this.sessions.set(sessionKey, structuredClone(session));
            entry.sessionBaseline = structuredClone(session);
          }
        },
        () => {
          release();
          this.finishExecution(execution.state.id);
        },
        this.checkLists.get(sessionKey)!.dialog,
        undefined,
        undefined,
        true,
        this.reportAdapters,
        preparation,
        undefined,
        undefined,
        undefined,
        authorize,
        authorize
          ? {
              enter: (frame) => observer?.enter(frame),
              leave: (frame) => observer?.leave(frame),
            }
          : undefined,
      );
      execution.state.aggregateOwner = { functionId, key: structuredClone(input.key) };
      observer = this.executionFrameObserver(
        {
          project: id,
          client: owner,
          executionId: execution.state.id,
          rootFunctionId: call.functionId,
          aggregateOwner: { functionId, key: structuredClone(input.key) },
        },
        !!authorize,
      );
      addition.attach(call.action, execution);
      entry.expires = Date.now() + 600000;
      this.scheduleAggregateExpiry(key);
      this.executions.set(execution.state.id, {
        project: id,
        client: owner,
        user: call.session.user ? { ...call.session.user } : undefined,
        requestId: execution.state.id,
        execution,
        fingerprint: call.action,
        authorityRoot: functionId,
        aggregateOwned: true,
        active,
        design,
      });
      this.beginExecutionActivity(id, call.session, execution);
      const first = execution.start();
      started = true;
      await first;
      assertParent();
      return addition.state();
    } catch (error) {
      try {
        if (execution) {
          if (started) await execution.cancel('子処理の起動を中止しました。');
          else addition.detachUnstarted(execution);
          this.executions.delete(execution.state.id);
        }
        if (prepared && this.aggregateFrames.get(key) === entry)
          await this.retireAggregateFrame(key);
      } finally {
        release();
      }
      throw error;
    }
  }
  writeApplicationAggregate(
    id: string,
    functionId: string,
    input: AggregateWrite,
    client?: string,
    checkOnly?: false,
  ): { key: RecordValues; updated: true };
  writeApplicationAggregate(
    id: string,
    functionId: string,
    input: AggregateWrite,
    client: string | undefined,
    checkOnly: true,
  ): { checked: true };
  writeApplicationAggregate(
    id: string,
    functionId: string,
    input: AggregateWrite,
    client?: string,
    checkOnly = false,
  ) {
    const owner = client ?? this.localClient;
    this.assertRuntimeClient(owner);
    this.assertSessionNotEnding(id, owner);
    const key = this.aggregateFrameKey(id, owner, functionId, input.key);
    const entry = this.aggregateFrames.get(key);
    if (entry && entry.expires < Date.now()) this.retireAggregateFrame(key);
    if (!entry || entry.expires < Date.now() || entry.frame.snapshot.revision !== input.revision)
      throw new StorageError('表示された一括編集画面を読み直してください。', 409);
    if (!isDeepStrictEqual(entry.sessionBaseline.user, this.authenticatedUser(id, owner)))
      throw new StorageError('表示された一括編集画面が見つかりません。', 404);
    // Reject a stale frame rather than replacing session changes committed by a
    // different invocation while this editor was open. The frame remains available
    // for the user to copy input into a freshly loaded editor.
    if (aggregateRowAddition(entry.frame).pendingReply())
      throw new StorageError('行追加の返信を完了してから保存してください。', 409);
    const currentSession = this.sessions.get(owner + ':' + id);
    if (
      this.projectBusy(id) ||
      !currentSession ||
      !isDeepStrictEqual(structuredClone(currentSession), entry.sessionBaseline)
    )
      throw new StorageError(
        'セッションが別の処理で変更されました。一括編集画面を読み直してください。',
        409,
      );
    // A retained connection may outlive its empty journal reservation. Reject
    // capacity exhaustion before rules (and any non-transactional effects) start.
    this.hostFeedbackJournal.assertAvailable(id, owner);
    // Validation failures retain the same guest fields and offer for correction/retry.
    const result = entry.frame.write(input, checkOnly, () => this.invalidateListingCache(id));
    if (checkOnly) return { checked: true as const };
    // Publish this isolated frame's attributes only after its DB commit.
    this.sessions.set(owner + ':' + id, structuredClone(runtimeSession(entry.frame.db)));
    this.retireAggregateFrame(key);
    this.invalidateListingCache(id);
    return result;
  }
  applicationDetail(
    id: string,
    functionId: string,
    detailId: string,
    key: RecordValues,
    query: Parameters<typeof applicationList>[2],
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) =>
      applicationDetail(db, functionId, detailId, key, query),
    );
  }
  private readonly workspaceDirectRecords = new Map<
    string,
    {
      client: string;
      project: string;
      sessionId: string;
      functions: Map<string, ReturnType<typeof openSyncRecordOwner>>;
    }
  >();

  private readonly completingRecordTurns = new Map<string, Promise<void>>();

  /** Read admission may wait for the exact finite record request already in
   * flight. A parked checkpoint is not finite work: wake readers so normal
   * busy admission rejects them, without joining a guest continuation. */
  runtimeReadAdmission(project: string, client: string) {
    const key = client + ':' + project;
    const completion = this.completingRecordTurns.get(key);
    if (!completion) return;
    const sessionId = this.sessions.get(key)?.id;
    return completion.then(() => {
      this.assertAcceptingWork();
      this.assertRuntimeClient(client);
      this.assertNotLoggingOut(client);
      this.assertSessionNotEnding(project, client);
      if (this.sessions.get(key)?.id !== sessionId)
        throw new StorageError('認証セッションが終了しました。', 401);
    });
  }

  /** Cancel only the authenticated, currently parked direct turn. Never open a
   * Session, bind an unrelated owner or re-dispatch the original operation. */
  async cancelWorkspaceDirectRecord(
    project: string,
    client: string,
    functionId: string,
    attemptId: string,
    checkpointId: string,
  ) {
    this.assertAcceptingWork();
    this.assertSessionNotEnding(project, client);
    this.assertNotLoggingOut(client);
    const key = client + ':' + project;
    const entry = this.workspaceDirectRecords.get(key);
    const owner = entry?.functions.get(functionId);
    if (!this.#workspaceEnabled || !owner || entry?.sessionId !== this.sessions.get(key)?.id)
      throw new StorageError('単票の確定要求が見つかりません。', 404);
    await owner.cancelCheckpoint(attemptId, checkpointId);
    return { cancelled: true as const };
  }

  /** Real direct records use the same lifetime and reservation as retained roots. */
  openWorkspaceDirectRecord(
    project: string,
    client: string,
    functionId: string,
    authorizeFunction: () => void,
    revision: number,
    retry: boolean,
    attemptId: string,
  ) {
    if (!this.#workspaceEnabled) return;
    const key = client + ':' + project;
    this.assertSessionNotEnding(project, client);
    const identity = this.authenticatedContext(project, client);
    if (!identity.principalRole) throw new StorageError('認証セッションを確認できません。', 401);
    authorizeFunction();
    let entry = this.workspaceDirectRecords.get(key);
    const runtime = this.sessions.get(key);
    const applied = this.authorizationDefinition(project);
    if (applied.revision !== revision)
      throw new StorageError('実行中の定義が変更されています。最新の画面を開いてください。', 409);
    const cached = entry?.sessionId === runtime?.id && entry?.functions.get(functionId);
    if (
      cached &&
      cached.definitionRevision === applied.revision &&
      cached.definitionId === applied.document.id
    )
      return { ...cached, client };
    if (
      retry ||
      executionRequestClaimed(
        join(this.directory(project), '.execution-requests.sqlite3'),
        client,
        identity.user?.ID,
        'direct-record:' + attemptId,
      )
    )
      throw new StorageError('同期単票の登録は終了しています。', 409);
    return this.withRuntime(project, client, (db, session, preparation) => {
      const { document } = runtimeApplication(db);
      const registration = this.sessionWorkspaces.lookup(session.id);
      // withRuntime publishes (and registers) a new Session only on return.
      const coordinator = (
        registration ??
        this.sessionWorkspaces.register(
          join(this.directory(project), 'data.sqlite3'),
          {
            projectId: project,
            sessionId: session.id,
            definitionId: session.document,
            definitionRevision: session.revision,
          },
          identity.runtime,
        )
      ).coordinator;
      if (entry?.sessionId !== session.id) {
        entry = { project, client, sessionId: session.id, functions: new Map() };
        this.workspaceDirectRecords.set(key, entry);
      }
      const authorize = () => {
        this.assertAcceptingWork();
        if (
          this.sessions.get(key)?.id !== session.id ||
          !isDeepStrictEqual(identity, this.authenticatedContext(project, client))
        )
          throw new StorageError('認証セッションが終了しました。', 401);
        authorizeFunction();
      };
      const workspaceNumbers = {
        getNextNumber: (numberId: unknown) =>
          this.sessionWorkspaces.lookup(session.id)!.getNextNumber(numberId, authorize),
        setNextNumber: (numberId: unknown, value: unknown) =>
          this.sessionWorkspaces.lookup(session.id)!.setNextNumber(numberId, value, authorize),
      };
      const owner = openSyncRecordOwner(
        {
          coordinator,
          authorize,
          independent: registration?.independent,
          onNativeClose: (returnCode) =>
            this.sessionWorkspaces
              .lookup(session.id)
              ?.login?.lifecycle.observeFunctionClose({ functionId, returnCode }),
          authorizeRetry: (id, conflict) => {
            if (
              !conflict ||
              this.#authorizeWorkspaceRetry?.({ project, client, functionId: id, conflict }) !==
                true
            )
              throw new StorageError('確定の再試行は許可されていません。', 401);
          },
          bindView: (view) => {
            authorize();
            bindSession(view, this.sessions.get(key)!, document, preparation, workspaceNumbers);
            bindTransactionGuard(view, authorize);
            this.bindWorkspaceHostFeedback(view, project, client);
            return () => bindTransactionGuard(view, undefined);
          },
          reserveNumbers: () => {
            const table = document.tables.find(
              ({ id }) => id === document.functions.find(({ id }) => id === functionId)?.table,
            );
            if (!table?.fields.some((field) => !field.virtual && autoNumberId(field))) return {};
            return this.sessionWorkspaces
              .lookup(session.id)!
              .reserveRecordNumbers(functionId, authorize);
          },
          reserveEvaluatorNumbers: (tableId) =>
            this.sessionWorkspaces.lookup(session.id)!.reserveEvaluatorNumbers(tableId, authorize),
          notice: (message) => {
            authorize();
            this.recordStatementNotice(project, client, message);
          },
          reserve: (attemptId) => {
            authorize();
            if (this.workspaceTurns.has(key) || this.runningProjects.has(project))
              throw new StorageError('このセッションは処理の実行・入力待ちです。', 409);
            claimExecutionRequest(
              join(this.directory(project), '.execution-requests.sqlite3'),
              client,
              identity.user?.ID,
              'direct-record:' + attemptId,
            );
            let complete!: () => void;
            const completion = new Promise<void>((resolve) => {
              complete = resolve;
            });
            this.workspaceTurns.set(key, project);
            this.completingRecordTurns.set(key, completion);
            const wakeReaders = () => {
              if (this.completingRecordTurns.get(key) === completion)
                this.completingRecordTurns.delete(key);
              complete();
            };
            return {
              park: wakeReaders,
              release: () => {
                this.workspaceTurns.delete(key);
                wakeReaders();
              },
            };
          },
        },
        functionId,
        () => this.invalidateListingCache(project),
      );
      entry.functions.set(functionId, owner);
      return { ...owner, client };
    });
  }

  private async closeWorkspaceDirectRecords(clientPrefix?: string) {
    const drains: Promise<void>[] = [];
    for (const [key, entry] of this.workspaceDirectRecords) {
      if (clientPrefix !== undefined && !entry.client.startsWith(clientPrefix)) continue;
      this.workspaceDirectRecords.delete(key);
      for (const owner of entry.functions.values())
        drains.push(Promise.resolve().then(() => owner.close()));
    }
    const failures = (await Promise.allSettled(drains)).flatMap((result) =>
      result.status === 'rejected' ? [result.reason] : [],
    );
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Direct record disposal failed.');
  }

  /** Private 5b registration. Refresh cached lists on a durable receipt, not
   * merely on a write attempt, diagnostic, merge conflict or native rewind. */
  private readonly recordOwnerClients = new WeakMap<
    Parameters<typeof openSyncRecordOwner>[0]['coordinator'],
    string
  >();
  private readonly recordOwnerViews = new WeakMap<DatabaseSync, string>();

  openApplicationRecordOnOwner(
    id: string,
    ownership: Omit<Parameters<typeof openSyncRecordOwner>[0], 'bindView'>,
    functionId: string,
    client: string,
  ) {
    this.assertAcceptingWork();
    const { coordinator } = ownership;
    if (
      coordinator.session.projectId !== id ||
      ownership.parent ||
      !/^xtea-auth:[0-9a-f]{64}:(?:xtea-tab:[0-9a-f-]{36}:)?[0-9a-f-]{36}$/i.test(client) ||
      (this.recordOwnerClients.has(coordinator) &&
        this.recordOwnerClients.get(coordinator) !== client)
    )
      throw new StorageError('単票の実行登録が一致しません。', 409);
    const identity = this.authenticatedContext(id, client);
    if (!identity.principalRole) throw new StorageError('認証セッションを確認できません。', 401);
    const authorizeSession = this.executionAuthorization(id, client, identity);
    const authorize = () => {
      this.assertAcceptingWork();
      const current = this.authenticatedContext(id, client);
      if (!isDeepStrictEqual(identity, current))
        throw new StorageError('認証セッションが終了しました。', 401);
      ownership.authorize(functionId);
    };
    authorize();
    this.recordOwnerClients.set(coordinator, client);
    return Object.freeze({
      client,
      ...openSyncRecordOwner(
        {
          ...ownership,
          authorize,
          bindView: (db) => {
            const binding = this.recordOwnerViews.get(db);
            if (binding !== undefined && binding !== client)
              throw new StorageError('単票の接続登録が一致しません。', 409);
            const active = activeApplication(db);
            if (
              active.document.id !== coordinator.session.definitionId ||
              active.revision !== coordinator.session.definitionRevision
            )
              throw new StorageError('実行中の定義が変更されています。', 409);
            bindCredentialSqlPolicy(db, active.document, identity.runtime);
            this.recordOwnerViews.set(db, client);
            const session = runtimeSession(db);
            session.user = identity.user;
            session.principalRole = identity.principalRole;
            return extendTransactionGuard(db, () => {
              authorizeSession?.();
              ownership.authorize(functionId);
            });
          },
        },
        functionId,
        () => this.invalidateListingCache(id),
      ),
    });
  }

  writeApplicationRecord(
    id: string,
    functionId: string,
    operation: 'create' | 'update' | 'delete',
    input: RecordWrite,
    client?: string,
  ) {
    const result = this.withRuntime(id, client, (db, session) =>
      this.runDirectActivity(id, session, functionId, 'direct', () =>
        writeApplicationRecord(db, functionId, operation, input),
      ),
    );
    this.invalidateListingCache(id);
    return result;
  }
  applicationReference(
    id: string,
    functionId: string,
    referenceId: string,
    search: string,
    offset: number,
    client?: string,
  ) {
    return this.withRuntime(id, client, (db) =>
      referenceOptions(db, functionId, referenceId, search, offset),
    );
  }

  legacySource(id: string, sourceId: string): { bytes: Buffer; filename: string } {
    const source = this.legacy(id).documents.find((document) => document.id === sourceId);
    if (!source) throw new StorageError('取り込み元ファイルが見つかりません。', 404);
    return {
      bytes: readFileSync(
        join(
          this.directory(id),
          'sources',
          source.id + (source.kind === 'design' ? '.xead' : '.xeaf'),
        ),
      ),
      filename: source.filename,
    };
  }

  legacyNode(id: string, sourceId: string, nodeId: string): XmlNode {
    const source = this.legacy(id).documents.find((document) => document.id === sourceId);
    if (!source || !/^n[1-9][0-9]*$/.test(nodeId))
      throw new StorageError('定義の要素が見つかりません。', 404);
    const tree = JSON.parse(
      readFileSync(join(this.directory(id), 'sources', source.id + '.json'), 'utf8'),
    ) as XmlNode;
    const pending = [tree];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.id === nodeId) return node;
      pending.push(...node.children);
    }
    throw new StorageError('定義の要素が見つかりません。', 404);
  }
}
