import type { ModelDocument } from '@xtea/model';
import type { DatabaseSync } from 'node:sqlite';
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import {
  assertOperatorStatementTurn,
  dispatchTableOperator,
  evaluatorReadReplay,
  executeTableOperator,
  type OperatorReplay,
  type OperatorRequest,
  type OperatorStatementTurn,
  type PrivateOperatorStatementPolicy,
} from './application-table-operator';
import type { TableEvaluators, EvaluatorRequest } from './application-table-evaluator';

/** Install before guest code runs. The environment captures and removes both factories. */
export function installSqlReplay(
  vm: QuickJSContext,
  db: DatabaseSync,
  document: ModelDocument,
  functionId: string,
  evaluators: TableEvaluators,
  turn: (run: () => QuickJSHandle) => QuickJSHandle,
  statementTurn?: OperatorStatementTurn,
  namedPolicy?: PrivateOperatorStatementPolicy,
  independent?: (
    input: OperatorRequest,
    plan: OperatorReplay,
    sizes: { addWhere: number; order: number; keys: number; values: number },
  ) => QuickJSHandle,
) {
  // The old layout-only harness never overrides the admitted statement turn.
  const layoutHarness = statementTurn ? undefined : namedPolicy;
  // Attach the compiled plan to a GC-owned host function, not to a string-key
  // cache. Only the private VM WeakMap can find the function for a SQL value.
  const publishSql = (
    text: string,
    plan: OperatorReplay,
    statementPolicy?: PrivateOperatorStatementPolicy,
  ) => {
    const result = vm.newArray();
    const replay = vm.newFunction(
      'replaySql',
      (operation, table, constructor, where, order, keys, values, session) => {
        const run = () => {
          evaluators.assertActive();
          const input: OperatorRequest = {
            operation: vm.getString(operation),
            table: vm.getString(table),
            sqlConstructor: vm.getNumber(constructor) === 1,
            keys: [],
            fields: '',
            order: '',
            distinct: false,
          };
          const sizes = {
            addWhere: vm.getNumber(where),
            order: vm.getNumber(order),
            keys: vm.getNumber(keys),
            values: vm.getNumber(values),
          };
          if (independent && vm.getNumber(session) === 1) return independent(input, plan, sizes);
          const output = statementPolicy
            ? executeTableOperator(db, document, input, functionId, {
                replay: plan,
                statementPolicy,
              })
            : dispatchTableOperator(
                db,
                document,
                input,
                functionId,
                () => evaluators.noteWrite(),
                statementTurn,
                plan,
                sizes,
              );
          return vm.newString(JSON.stringify(output ?? null));
        };
        return turn(run);
      },
    );
    try {
      for (const [index, value] of [text, plan.operation, plan.table].entries()) {
        const handle = vm.newString(value);
        try {
          vm.setProp(result, index, handle);
        } finally {
          handle.dispose();
        }
      }
      vm.setProp(result, 3, replay);
      return result;
    } catch (error) {
      result.dispose();
      throw error;
    } finally {
      replay.dispose();
    }
  };
  const sqlBridge = <T>(name: string, run: (input: T, display: string) => QuickJSHandle) => {
    const handle = vm.newFunction(name, (request, display) => {
      return turn(() => {
        evaluators.assertActive();
        if (statementTurn) assertOperatorStatementTurn(db, statementTurn);
        return run(JSON.parse(vm.getString(request)) as T, display ? vm.getString(display) : '');
      });
    });
    vm.setProp(vm.global, name, handle);
    handle.dispose();
  };
  sqlBridge('__mintEvaluatorSql', (input: EvaluatorRequest) => {
    const sql = evaluators.diagnostic(input);
    return sql.text
      ? publishSql(sql.text, evaluatorReadReplay(sql, statementTurn))
      : vm.newString('');
  });
  sqlBridge('__mintNamedSql', (input: OperatorRequest, display) => {
    let plan: OperatorReplay | undefined;
    const text = executeTableOperator(
      db,
      document,
      { ...input, sqlText: undefined, renderSql: true },
      functionId,
      {
        statementPolicy: statementTurn?.policy ?? layoutHarness,
        capture: (compiled) => {
          plan = compiled;
        },
      },
    );
    if (!plan) throw new Error('TableOperator SQL: 診断SQLを生成できません。');
    return publishSql(typeof text === 'string' ? text : display, plan, layoutHarness);
  });
}
