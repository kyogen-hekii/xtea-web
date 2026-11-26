import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import type { SqliteSessionWorkspacePort } from './sqlite-session-workspace';
import type { WorkspaceOperator, WorkspaceOperatorResult } from './sqlite-workspace-image';
import type {
  ApplicationTransactionCoordinator,
  TransactionOwner,
} from './application-transaction-coordinator';
import type { WorkspaceIndependentReceipt } from './application-workspace-port';
import { StorageError, terminalHostError } from './errors';
import { PublicOperatorConstructionError } from './application-operator-sql';
import {
  bindRuntimeOperatorStatements,
  classifyTableOperatorConstruction,
  evaluatorReadReplay,
  executeTableOperator,
  operatorStatementTurn,
  type OperatorReplay,
  type OperatorRequest,
  type TableOperatorConstructionRequest,
} from './application-table-operator';
import { primitiveGuestString } from './application-offer-projection';
import type { ModelDocument } from '@xtea/model';
import type { DatabaseSync } from 'node:sqlite';

type Coordinator = Pick<
  ApplicationTransactionCoordinator<unknown, WorkspaceOperator, WorkspaceOperatorResult>,
  'session' | 'independent' | 'independentTurn'
>;
type Form = Extract<TableOperatorConstructionRequest['form'], { kind: 'named' | 'sql' }>;
export type IndependentOperators = ReturnType<typeof createIndependentOperators>;

export class IndependentReceiptDeliveryError extends Error {
  constructor(
    readonly receipt: WorkspaceIndependentReceipt,
    cause: unknown,
  ) {
    super('Independent Session statement committed; receipt delivery failed.', { cause });
  }
}

// Shared by every admission facade over the same project port. Claim before
// invoking the sink: it may re-enter or throw after applying invalidation.
const publications = new WeakMap<SqliteSessionWorkspacePort, Set<string>>();
const nativeExceptions = new WeakSet<Error>();

export const isIndependentOperatorNativeException = (error: unknown): error is Error =>
  error instanceof Error && nativeExceptions.has(error);

/** Inject the already registered port and coordinator; no Session registry or guest switch. */
export function createIndependentOperators(
  port: SqliteSessionWorkspacePort,
  coordinator: Coordinator,
  publish: (receipt: WorkspaceIndependentReceipt) => void,
  runtimeConstruction?: { logicalReadIds: true; logicalWriteIds: true; publicRaw: true },
) {
  const published = publications.get(port) ?? new Set<string>();
  publications.set(port, published);
  return (
    owner: () => TransactionOwner | 'startup',
    authorize: () => void,
    authorizePersistence = authorize,
    startupReadIds?: { logicalReadIds: true },
  ) => {
    const inspect = <T>(
      run: (db: DatabaseSync, document: ModelDocument) => T,
      admittedOwner = owner(),
    ) => {
      authorize();
      const result = coordinator.independentTurn(admittedOwner, (origin) =>
        port.inspectIndependent(coordinator.session, origin, authorize, run),
      );
      if (result.kind === 'inspected') return result.value;
      throw terminalHostError(
        new Error('Independent Session operator inspection refused.', { cause: result }),
      );
    };
    return {
      issue: () => {
        try {
          return port.issueIndependentStatement(coordinator.session);
        } catch (error) {
          throw terminalHostError(error);
        }
      },
      construct: (form: Form) => {
        const origin = owner();
        // A classifier refusal is an inspected outcome, not a failed port.
        const construction = inspect((db, document) => {
          try {
            return classifyTableOperatorConstruction(
              db,
              document,
              { receiver: 'session', form },
              origin === 'startup'
                ? startupReadIds
                : (runtimeConstruction ?? { logicalReadIds: true }),
            );
          } catch (error) {
            if (error instanceof PublicOperatorConstructionError) return error;
            throw error;
          }
        }, origin);
        if (construction instanceof PublicOperatorConstructionError) {
          nativeExceptions.add(construction);
          throw construction;
        }
        if (construction.outcome === 'refusal') {
          if (origin === 'startup') {
            const error = new StorageError(construction.error.message, 422);
            error.cause = construction.error;
            throw terminalHostError(error);
          }
          throw terminalHostError(construction.error);
        }
        return construction.outcome === 'constructed' ? construction : null;
      },
      mint: (input: OperatorRequest, functionId: string, display: string) =>
        inspect((db, document) => compileNamedReplay(db, document, input, functionId, display)),
      execute: (
        statementId: string,
        command: WorkspaceOperator,
        notice: (message: string) => void,
      ) => {
        authorize();
        const messages: string[] = [];
        const result = coordinator.independent(owner(), statementId, {
          ...command,
          authorize,
          authorizePersistence,
          statement: { ...command.statement, notice: (message) => messages.push(message) },
        });
        if (result.kind === 'native-exception') {
          nativeExceptions.add(result.error);
          throw result.error;
        }
        if (result.kind !== 'executed')
          throw terminalHostError(
            new Error('Independent Session operator execution refused.', {
              cause:
                result.kind === 'terminal' && 'cause' in result.fault ? result.fault.cause : result,
            }),
          );
        const { receipt } = result;
        if (receipt && !published.has(receipt.id)) {
          // Never repeat an effect after an ambiguous sink failure. The sink
          // owns any partial completion; delivery can still recover the receipt.
          published.add(receipt.id);
          try {
            publish(receipt);
          } catch (error) {
            throw terminalHostError(new IndependentReceiptDeliveryError(receipt, error));
          }
        }
        for (const message of messages) notice(message);
        return result.result;
      },
    };
  };
}

type Admission = ReturnType<IndependentOperators>;
type VmTurn = (run: () => QuickJSHandle) => QuickJSHandle;
type ReplaySizes = NonNullable<WorkspaceOperator['statement']>['replayInputs'];

function compileNamedReplay(
  db: DatabaseSync,
  document: ModelDocument,
  input: OperatorRequest,
  functionId: string,
  display: string,
) {
  let plan: OperatorReplay | undefined;
  const release = operatorStatementTurn(db)
    ? undefined
    : bindRuntimeOperatorStatements(db, () => {});
  try {
    const text = executeTableOperator(
      db,
      document,
      { ...input, sqlText: undefined, renderSql: true },
      functionId,
      {
        statementPolicy: operatorStatementTurn(db)!.policy,
        capture: (compiled) => {
          plan = compiled;
        },
      },
    );
    if (!plan) throw new Error('TableOperator SQL: 診断SQLを生成できません。');
    return { text: typeof text === 'string' ? text : display, plan };
  } finally {
    release?.();
  }
}

/** The plan lives only in the VM-host closure, never in its displayed SQL text. */
export function installWorkspaceSqlReplay(
  vm: QuickJSContext,
  turn: VmTurn,
  document: ModelDocument,
  functionId: string,
  withView: <T>(read: (db: DatabaseSync) => T) => T,
  execute: (input: OperatorRequest, plan: OperatorReplay, sizes: ReplaySizes) => unknown,
  independent: ReturnType<typeof installIndependentOperators> | undefined,
  diagnostic?: (
    input: import('./application-table-evaluator').EvaluatorRequest,
  ) => Parameters<typeof evaluatorReadReplay>[0] & { text: string },
) {
  const publish = (text: string, plan: OperatorReplay) => {
    const carrier = vm.newArray();
    try {
      for (const [index, value] of [text, plan.operation, plan.table].entries()) {
        using item = vm.newString(value);
        vm.setProp(carrier, index, item);
      }
      using replay = vm.newFunction(
        'replayWorkspaceSql',
        (operation, table, constructor, where, order, keys, values, session) =>
          turn(() => {
            const input = {
              operation: primitiveGuestString(vm, operation),
              table: primitiveGuestString(vm, table),
              sqlConstructor: vm.getNumber(constructor) === 1,
              keys: [],
              order: '',
              fields: '',
              distinct: false,
            } satisfies OperatorRequest;
            const sizes = {
              addWhere: vm.getNumber(where),
              order: vm.getNumber(order),
              keys: vm.getNumber(keys),
              values: vm.getNumber(values),
            };
            if (vm.getNumber(session) === 1) {
              if (!independent)
                throw terminalHostError(new Error('No independent replay admission.'));
              return independent(input, plan, sizes);
            }
            return vm.newString(JSON.stringify(execute(input, plan, sizes) ?? null));
          }),
      );
      vm.setProp(carrier, 3, replay);
      return carrier;
    } catch (error) {
      carrier.dispose();
      throw error;
    }
  };
  using named = vm.newFunction('__mintNamedSql', (request, shown) =>
    turn(() => {
      const input = JSON.parse(primitiveGuestString(vm, request)) as OperatorRequest;
      const display = primitiveGuestString(vm, shown);
      const { text, plan } = withView((db) =>
        compileNamedReplay(db, document, input, functionId, display),
      );
      return publish(text, plan);
    }),
  );
  vm.setProp(vm.global, '__mintNamedSql', named);
  if (diagnostic) {
    using evaluator = vm.newFunction('__mintEvaluatorSql', (request) =>
      turn(() => {
        const sql = diagnostic(JSON.parse(primitiveGuestString(vm, request)));
        return sql.text ? publish(sql.text, evaluatorReadReplay(sql)) : vm.newString('');
      }),
    );
    vm.setProp(vm.global, '__mintEvaluatorSql', evaluator);
  }
}

/** Installed before bootstrap, which captures and removes the host capabilities. */
export function installIndependentOperators(
  vm: QuickJSContext,
  live: Admission,
  functionId: string,
  turn: VmTurn,
  notice: (message: string) => void,
) {
  const wire = (value: unknown) => vm.newString(JSON.stringify(value ?? null));
  const parse = <T>(value: QuickJSHandle) => JSON.parse(primitiveGuestString(vm, value)) as T;
  const install = (name: string, run: (...args: QuickJSHandle[]) => QuickJSHandle) => {
    using handle = vm.newFunction(name, (...args) => turn(() => run(...args)));
    vm.setProp(vm.global, name, handle);
  };
  const execute = (
    input: OperatorRequest,
    replay?: OperatorReplay,
    replayInputs?: NonNullable<WorkspaceOperator['statement']>['replayInputs'],
  ) =>
    wire(
      live.execute(
        live.issue(),
        { input, functionId, retainResult: false, statement: { replay, replayInputs, notice } },
        notice,
      ),
    );
  install('__guardIndependentOperator', () => vm.undefined);
  install('__constructIndependentOperator', (value) => wire(live.construct(parse<Form>(value))));
  install('__executeIndependentOperator', (value) => execute(parse<OperatorRequest>(value)));
  install('__mintIndependentOperator', (value, display) => {
    const { plan, text } = live.mint(
      parse<OperatorRequest>(value),
      functionId,
      primitiveGuestString(vm, display),
    );
    const carrier = vm.newArray();
    try {
      for (const [index, item] of [text, plan.operation, plan.table].entries()) {
        using handle = vm.newString(item);
        vm.setProp(carrier, index, handle);
      }
      using replay = vm.newFunction(
        'replayIndependentSql',
        (operation, table, constructor, where, order, keys, values, independent) =>
          turn(() => {
            if (vm.getNumber(independent) !== 1)
              throw terminalHostError(new Error('Expected the Session TableOperator factory.'));
            return execute(
              {
                operation: primitiveGuestString(vm, operation),
                table: primitiveGuestString(vm, table),
                sqlConstructor: vm.getNumber(constructor) === 1,
                keys: [],
                order: '',
                fields: '',
                distinct: false,
              },
              plan,
              {
                addWhere: vm.getNumber(where),
                order: vm.getNumber(order),
                keys: vm.getNumber(keys),
                values: vm.getNumber(values),
              },
            );
          }),
      );
      vm.setProp(carrier, 3, replay);
      return carrier;
    } catch (error) {
      carrier.dispose();
      throw error;
    }
  });
  return (
    input: OperatorRequest,
    replay: OperatorReplay,
    sizes: NonNullable<WorkspaceOperator['statement']>['replayInputs'],
  ) => execute(input, replay, sizes);
}
