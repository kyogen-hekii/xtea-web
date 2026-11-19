import type { ModelDocument } from '@xtea/model';
import type { DatabaseSync } from 'node:sqlite';
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import {
  evaluatorReadReplay,
  executeTableOperator,
  type OperatorReplay,
  type OperatorRequest,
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
) {
  // Attach the compiled plan to a GC-owned host function, not to a string-key
  // cache. Only the private VM WeakMap can find the function for a SQL value.
  const publishSql = (text: string, plan: OperatorReplay) => {
    const result = vm.newArray();
    const replay = vm.newFunction('replaySql', (operation, table, constructor) => {
      return turn(() => {
        evaluators.assertActive();
        const output = executeTableOperator(
          db,
          document,
          {
            operation: vm.getString(operation),
            table: vm.getString(table),
            sqlConstructor: vm.getNumber(constructor) === 1,
            keys: [],
            fields: '',
            order: '',
            distinct: false,
          },
          functionId,
          { replay: plan },
        );
        if ('write' in plan && typeof output === 'number' && output > 0) evaluators.noteWrite();
        return vm.newString(JSON.stringify(output ?? null));
      });
    });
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
        return run(JSON.parse(vm.getString(request)) as T, display ? vm.getString(display) : '');
      });
    });
    vm.setProp(vm.global, name, handle);
    handle.dispose();
  };
  sqlBridge('__mintEvaluatorSql', (input: EvaluatorRequest) => {
    const sql = evaluators.diagnostic(input);
    return sql.text ? publishSql(sql.text, evaluatorReadReplay(sql)) : vm.newString('');
  });
  sqlBridge('__mintNamedSql', (input: OperatorRequest, display) => {
    let plan: OperatorReplay | undefined;
    const text = executeTableOperator(
      db,
      document,
      { ...input, sqlText: undefined, renderSql: true },
      functionId,
      {
        capture: (compiled) => {
          plan = compiled;
        },
      },
    );
    if (!plan) throw new Error('TableOperator SQL: 診断SQLを生成できません。');
    return publishSql(typeof text === 'string' ? text : display, plan);
  });
}
