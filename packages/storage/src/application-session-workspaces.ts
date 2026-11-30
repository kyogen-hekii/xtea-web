import { resolve } from 'node:path';
import { bindWorkspaceSidecars } from './workspace-files';
import { inheritQueryFunctions } from './application-sql';
import { inheritSubDbImage } from './subdb';
import type { DatabaseSync } from 'node:sqlite';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import type {
  SessionWorkspacePort,
  WorkspaceAdmission,
  WorkspaceBorrow,
  WorkspaceMergeConflict,
  WorkspaceSession,
} from './application-workspace-port';
import { SqliteSessionWorkspacePort } from './sqlite-session-workspace';
import type {
  SqliteWorkspaceView,
  WorkspaceOperator,
  WorkspaceOperatorResult,
} from './sqlite-workspace-image';
import { createIndependentOperators } from './application-independent-operators';
import type { SessionLoginScriptLifecycle } from './application-session-login-script';
import { bindWorkspaceVariantWrite, type RuntimeSession } from './application-session';
import { authorizeConnection } from './connection-authorization';
import { assertTransactionCheckpointAllowed } from './application-transaction-preview';
import { assertOfferAllowsIndependentWrite } from './application-offer-projection';
import { terminalHostError } from './errors';
import { bindWorkspaceAccounting, workspaceAccounting } from './sqlite-workspace-view';

type Registration = {
  port: SqliteSessionWorkspacePort;
  coordinator: ApplicationTransactionCoordinator<
    DatabaseSync,
    WorkspaceOperator,
    WorkspaceOperatorResult
  >;
  independent: ReturnType<typeof createIndependentOperators>;
  view: DatabaseSync;
  assertOffer: (rows: Parameters<SqliteSessionWorkspacePort['assertCurrentOffer']>[1]) => boolean;
  reserveRecordNumbers: (
    functionId: string,
    authorize: () => void,
  ) => ReturnType<SqliteSessionWorkspacePort['reserveRecordNumbers']>;
  reserveEvaluatorNumbers: (
    tableId: string,
    authorize: () => void,
  ) => ReturnType<SqliteSessionWorkspacePort['reserveEvaluatorNumbers']>;
  reserveBatchNumbers: (
    functionId: string,
    authorize: () => void,
  ) => ReturnType<SqliteSessionWorkspacePort['reserveBatchNumbers']>;
  getNextNumber: (
    numberId: unknown,
    authorize: () => void,
  ) => ReturnType<SqliteSessionWorkspacePort['getNextNumber']>;
  setNextNumber: (
    numberId: unknown,
    value: unknown,
    authorize: () => void,
  ) => ReturnType<SqliteSessionWorkspacePort['setNextNumber']>;
  runtime: boolean;
  login?: {
    lifecycle: SessionLoginScriptLifecycle;
    prepareEnd: (
      session: RuntimeSession,
      owner: import('./application-transaction-coordinator').TransactionOwner,
    ) => void;
    prepareForcedClose: (session: RuntimeSession) => void;
    close: () => void;
  };
  endConflict?: {
    owner: import('./application-transaction-coordinator').TransactionOwner;
    conflict: WorkspaceMergeConflict;
  };
  discard: () => ReturnType<Registration['coordinator']['forceDiscard']>;
};

/** Host-only registry. Keep the actual independent lane available to W4; the
 * coordinator-facing view is a stable SQL facade, not a stable use-right. */
export class ApplicationSessionWorkspaces {
  readonly #projects = new Map<string, { path: string; port: SqliteSessionWorkspacePort }>();
  readonly #sessions = new Map<string, Registration>();

  register(
    path: string,
    lifetime: WorkspaceSession,
    runtime: boolean,
    publish: Parameters<typeof createIndependentOperators>[2] = () => {},
  ): Registration {
    path = resolve(path);
    let project = this.#projects.get(lifetime.projectId);
    if (!project) {
      if ([...this.#projects.values()].some((entry) => entry.path === path))
        throw new Error('Workspace path already belongs to another project.');
      project = { path, port: new SqliteSessionWorkspacePort(path, lifetime.projectId) };
      this.#projects.set(lifetime.projectId, project);
    }
    if (project.path !== path) throw new Error('Workspace project path changed.');
    const { port } = project;
    const existing = this.#sessions.get(lifetime.sessionId);
    if (existing) {
      const identity = existing.coordinator.session;
      if (
        identity.projectId !== lifetime.projectId ||
        identity.definitionId !== lifetime.definitionId ||
        identity.definitionRevision !== lifetime.definitionRevision ||
        existing.runtime !== runtime
      )
        throw new Error('Workspace lifetime binding changed.');
      return existing;
    }
    port.register(lifetime, runtime);
    let current: WorkspaceBorrow<SqliteWorkspaceView> | undefined;
    // No prepared statement is rebound. Statements still belong to their
    // original revocable raw view, and parked turns have no usable facade.
    const facade = new Proxy(Object.create(null) as DatabaseSync, {
      get(_target, member) {
        if (!current) throw new Error('Workspace has no active SQL use-right.');
        const value = Reflect.get(current.view, member);
        return typeof value === 'function' ? value.bind(current.view) : value;
      },
    });
    bindWorkspaceSidecars(facade, path);
    bindWorkspaceVariantWrite(facade, (id, value) => {
      assertOfferAllowsIndependentWrite(facade, 'setSystemVariant');
      const borrow = current;
      const authorize = () => {
        if (!borrow || current !== borrow)
          throw terminalHostError(new Error('System variant write lost its Session use-right.'));
        authorizeConnection(facade);
        assertTransactionCheckpointAllowed(facade);
      };
      authorize();
      return port.setSystemVariant(borrow!, id, value, authorize);
    });
    bindWorkspaceAccounting(facade, () => (current ? workspaceAccounting(current.view) : 0n));
    const bindBorrow = (borrow: WorkspaceBorrow<SqliteWorkspaceView> | undefined) => {
      current = borrow;
      if (!borrow) return;
      inheritQueryFunctions(facade, borrow.view);
      inheritSubDbImage(facade, borrow.view, () => {
        if (current !== borrow) throw new Error('Workspace has no active SQL use-right.');
      });
    };
    const admitted = (
      result: Extract<WorkspaceAdmission<SqliteWorkspaceView>, { kind: 'borrowed' }>,
    ) => {
      bindBorrow(result.borrow);
      return { kind: 'borrowed', borrow: { ...result.borrow, view: facade } } as const;
    };
    const admit = (result: WorkspaceAdmission<SqliteWorkspaceView>) =>
      result.kind === 'borrowed' ? admitted(result) : result;
    const replace = (result: ReturnType<SqliteSessionWorkspacePort['rewind']>) =>
      result.kind === 'borrowed' ? admitted(result) : result;
    const manual: SessionWorkspacePort<DatabaseSync, WorkspaceOperator, WorkspaceOperatorResult> = {
      borrow: (owner, parent) => admit(port.borrow(owner, parent)),
      resume: (request) => admit(port.resume(request)),
      rewind: (use) => replace(port.rewind(use)),
      isClean: (use) => port.isClean(use),
      rebase: (request) => replace(port.rebase(request)),
      beginEnd: (owner) => admit(port.beginEnd(owner)),
      wait(use, step) {
        const result = port.wait(use, step);
        if (result.kind === 'waiting') current = undefined;
        return result;
      },
      returnBorrow(use) {
        const result = port.returnBorrow(use);
        if (result.kind !== 'returned' || 'wait' in use) return result;
        bindBorrow(result.parent);
        return result.parent
          ? { kind: 'returned', parent: { ...result.parent, view: facade } }
          : result;
      },
      commit: (request) => port.commit(request),
      trial: (use, probe) => port.trial(use, probe),
      executeIndependent: (request) => port.executeIndependent(request),
      finishEnd: (use) => {
        current = undefined;
        return port.finishEnd(use);
      },
      forceDiscard(session, request) {
        const result = port.forceDiscard(session, request);
        if (result.kind === 'discarded') current = undefined;
        return result;
      },
    };
    const coordinator = new ApplicationTransactionCoordinator(manual, lifetime);
    const entry = {
      port,
      coordinator,
      independent: createIndependentOperators(port, coordinator, publish, {
        logicalReadIds: true,
        logicalWriteIds: true,
        publicRaw: true,
      }),
      view: facade,
      assertOffer: (rows: Parameters<SqliteSessionWorkspacePort['assertCurrentOffer']>[1]) =>
        !!current && port.assertCurrentOffer(current, rows),
      reserveRecordNumbers: (functionId: string, authorize: () => void) => {
        if (!current) throw new Error('Numbering requires a current workspace use-right.');
        return port.reserveRecordNumbers(current, functionId, authorize);
      },
      reserveEvaluatorNumbers: (tableId: string, authorize: () => void) => {
        if (!current) throw new Error('Numbering requires a current workspace use-right.');
        return port.reserveEvaluatorNumbers(current, tableId, authorize);
      },
      reserveBatchNumbers: (functionId: string, authorize: () => void) => {
        if (!current) throw new Error('Numbering requires a current workspace use-right.');
        return port.reserveBatchNumbers(current, functionId, authorize);
      },
      getNextNumber: (numberId: unknown, authorize: () => void) => {
        if (!current) throw new Error('Numbering requires a current workspace use-right.');
        return port.getNextNumber(current, numberId, authorize);
      },
      setNextNumber: (numberId: unknown, value: unknown, authorize: () => void) => {
        if (!current) throw new Error('Numbering requires a current workspace use-right.');
        return port.setNextNumber(current, numberId, value, authorize);
      },
      runtime,
      discard: () => coordinator.forceDiscard('revocation'),
    };
    this.#sessions.set(lifetime.sessionId, entry);
    return entry;
  }

  lookup(sessionId: string) {
    return this.#sessions.get(sessionId);
  }

  discard(sessionId: string) {
    const entry = this.#sessions.get(sessionId);
    if (!entry) return;
    this.#sessions.delete(sessionId);
    this.#dispose([
      () => {
        const result = entry.discard();
        if (result.kind !== 'discarded')
          throw new Error('Could not discard Session workspace.', { cause: result });
      },
      () => entry.login?.close(),
    ]);
  }

  close() {
    const projects = [...this.#projects.values()];
    this.#projects.clear();
    this.#dispose([
      ...[...this.#sessions.keys()].map((session) => () => this.discard(session)),
      ...projects.map(
        ({ port }) =>
          () =>
            port.close(),
      ),
    ]);
  }

  #dispose(actions: (() => void)[]) {
    const failures: unknown[] = [];
    for (const action of actions) {
      try {
        action();
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length) throw new AggregateError(failures, 'Session workspace disposal failed.');
  }
}
