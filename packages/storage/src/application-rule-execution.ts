import { getQuickJS, type QuickJSContext } from 'quickjs-emscripten';
import type { DatabaseSync } from 'node:sqlite';
import {
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ModelScript,
  type ScriptParameters,
} from '@xtea/model';
import { StorageError } from './errors';
import { sessionApi } from './application-session';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import { scriptHostEnvironment } from './application-script-environment';
import { TableEvaluators, type EvaluatorRequest } from './application-table-evaluator';

const quickJS = await getQuickJS();
type FieldState = {
  value: string | number | boolean | null;
  oldValue: string | number | boolean | null;
  error: string;
  invalid: boolean;
  warning: string;
  editable: boolean;
  enabled: boolean;
  color: string;
  valueList: string[] | null;
};

/** One VM per operation. Record scopes retain field state while sharing the instance. */
export class RuleExecution {
  private vm?: QuickJSContext;
  private evaluators?: TableEvaluators;
  private deadline = 0;
  private operations = 0;
  private ids = new WeakMap<RecordValues, number>();
  private nextId = 0;
  private sharedLoaded = false;
  private closed = false;

  constructor(
    private db: DatabaseSync,
    private document: ModelDocument,
    private functionId = '',
    private parameters: ScriptParameters = {},
  ) {}

  private context() {
    if (this.closed) throw new Error('終了したルール実行は再利用できません。');
    if (this.vm) return this.vm;
    const vm = quickJS.newContext();
    this.vm = vm;
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    vm.runtime.setInterruptHandler(() => Date.now() > this.deadline);
    const methods = sessionApi(this.db, this.document);
    const evaluators = new TableEvaluators(this.db, this.document, this.functionId);
    this.evaluators = evaluators;
    const bridge = <T>(name: string, run: (input: T) => unknown) => {
      const handle = vm.newFunction(name, (request) => {
        if (++this.operations > 1000)
          throw new Error('一連のルールのAPI呼出回数が上限を超えました。');
        return vm.newString(JSON.stringify(run(JSON.parse(vm.getString(request)) as T)));
      });
      vm.setProp(vm.global, name, handle);
      handle.dispose();
    };
    bridge('__evaluator', (input: EvaluatorRequest) => evaluators.request(input));
    bridge('__session', (input: { name: string; args: unknown[] }) => {
      if (!Object.hasOwn(methods, input.name))
        throw new Error('未対応のSession APIです: ' + input.name);
      return methods[input.name]!(...input.args);
    });
    bridge('__table', (input: OperatorRequest) =>
      executeTableOperator(this.db, this.document, input, this.functionId),
    );
    bridge('__control', (input: { action: string; args: unknown[] }) => {
      if (input.action === 'cancel') throw new Error(String(input.args[0]));
      throw new Error('この実行場面で未対応のInstance APIです: ' + input.action);
    });
    this.eval(`
      let __cells=Object.create(null);
      const __scopes=Object.create(null);
      ${scriptHostEnvironment(this.functionId, Object.keys(methods), this.parameters)}
      function __activate(id,entries) {
        for (const [key,cell] of Object.entries(__cells)) if (globalThis[key]===cell) delete globalThis[key];
        __cells=__scopes[id] ??= Object.create(null);
        for (const spec of Object.values(entries)) {
          const key=spec.alias+'_'+spec.definition.id;
          let cell=__cells[key];
          if (!cell) {
            cell=__cells[key]=new ScriptField(spec.definition,spec.table,spec.alias);
            cell.oldValue=spec.previous;
          }
          cell.load(spec.value);
        }
        for (const [key,cell] of Object.entries(__cells)) globalThis[key]=cell;
      }
    `).dispose();
    return vm;
  }

  private eval(text: string, label = '') {
    const result = this.context().evalCode(text);
    if (result.error) {
      const error = this.vm!.dump(result.error) as { message?: string };
      result.error.dispose();
      throw new StorageError(
        'ルールの実行を取り消しました: ' +
          (label ? label + ': ' : '') +
          (error.message ?? '実行エラー'),
        422,
      );
    }
    return result.value;
  }

  private id(scope: RecordValues) {
    let id = this.ids.get(scope);
    if (id === undefined) {
      id = ++this.nextId;
      this.ids.set(scope, id);
    }
    return id;
  }

  /** Retain a row's bindings when host code replaces its values object. */
  transferScope(before: RecordValues, after: RecordValues) {
    this.ids.set(after, this.id(before));
  }

  initialize(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    previous?: RecordValues,
    previousScope?: RecordValues,
  ) {
    this.deadline = Date.now() + 750;
    this.bind(table, values, scope, previous);
    // BR may have bound empty fields before the DB read. Only the DB load resets their old value.
    const snapshot =
      previousScope ??
      (previous
        ? Object.fromEntries(
            table.fields
              .filter((field) => !field.virtual)
              .map((field) => [table.id + '.' + field.id, previous[field.id] ?? null]),
          )
        : undefined);
    if (snapshot) this.setOld(scope, snapshot);
  }

  private bind(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    previous?: RecordValues,
  ) {
    const entries = Object.fromEntries(
      Object.entries({
        ...scope,
        ...Object.fromEntries(
          table.fields.map((field) => [table.id + '.' + field.id, values[field.id] ?? null]),
        ),
      }).flatMap(([source, value]) => {
        const separator = source.indexOf('.');
        if (separator < 0) return [];
        const alias = source.slice(0, separator),
          fieldId = source.slice(separator + 1);
        const resolved = sourceField(this.document, table, source);
        const target = resolved?.table ?? this.document.tables.find((item) => item.id === alias);
        const definition = resolved?.field ?? target?.fields.find((field) => field.id === fieldId);
        if (!definition || !target) return [];
        return [
          [
            source,
            {
              definition,
              table: target.id,
              alias,
              value,
              previous: alias === table.id && previous ? (previous[fieldId] ?? null) : value,
            },
          ],
        ];
      }),
    );
    this.eval(`__activate(${this.id(scope)},${JSON.stringify(entries)})`).dispose();
  }

  /** Capture DB values before AR scripts, never the latest phase's computed value. */
  captureOld(scope: RecordValues, sources: string[]) {
    this.setOld(
      scope,
      Object.fromEntries(sources.map((source) => [source, scope[source] ?? null])),
    );
  }

  private setOld(scope: RecordValues, snapshot: RecordValues) {
    this.deadline = Date.now() + 750;
    const values = Object.fromEntries(
      Object.entries(snapshot).map(([source, value]) => [source.replace('.', '_'), value]),
    );
    this.eval(`for (const [key,value] of Object.entries(${JSON.stringify(values)})) {
      const cell=__scopes[${this.id(scope)}]?.[key]; if (cell) cell.oldValue=value;
    }`).dispose();
  }

  states(scope: RecordValues): Record<string, FieldState> {
    if (!this.vm) return {};
    this.deadline = Date.now() + 750;
    const result = this.eval(`JSON.stringify(__scopes[${this.id(scope)}] ?? {})`);
    try {
      return JSON.parse(this.vm.getString(result));
    } finally {
      result.dispose();
    }
  }

  resetEditable(scope: RecordValues) {
    this.deadline = Date.now() + 750;
    this.eval(
      `for (const field of Object.values(__scopes[${this.id(scope)}] ?? {})) field.setEditable(true);`,
    ).dispose();
  }

  clearErrors(scope: RecordValues) {
    this.deadline = Date.now() + 750;
    this.eval(
      `for (const field of Object.values(__scopes[${this.id(scope)}] ?? {})) field.setError(false)`,
    ).dispose();
  }

  returnMap(): ScriptParameters {
    this.deadline = Date.now() + 750;
    const result = this.eval('JSON.stringify(instance.returnMap)');
    try {
      return JSON.parse(this.vm!.getString(result));
    } finally {
      result.dispose();
    }
  }

  assertValid(scope: RecordValues, table?: ModelTable) {
    for (const [binding, field] of Object.entries(this.states(scope))) {
      const source =
        table?.fields.find((field) => table.id + '_' + field.id === binding)?.id ??
        Object.keys(scope).find((source) => source.replace('.', '_') === binding) ??
        binding;
      if (field.invalid)
        throw new StorageError(field.error || '入力を確認してください。', 422, source);
    }
  }

  evaluate(
    table: ModelTable,
    fn: ModelFunction,
    values: RecordValues,
    event: string,
    phase: string,
    previous?: RecordValues,
    scope: RecordValues = {},
    scopeWrites?: RecordValues,
    checkErrors = true,
  ): RecordValues {
    const scripts = [...table.scripts, ...fn.scripts].filter(
      (script) =>
        script.attributes.Hold !== 'T' &&
        script.event
          .split(';')
          .map((value) => value.trim())
          .includes(event) &&
        (script.phase || '') === phase,
    );
    this.deadline = Date.now() + 750;
    this.bind(table, values, scope, previous);
    this.run(scripts, event + '/' + phase);
    const final = this.states(scope);
    const changed = { ...values };
    for (const [source] of Object.entries(scope)) {
      const cell = final[source.replace('.', '_')];
      if (!cell) continue;
      const value = cell.value === null ? null : String(cell.value);
      if (scopeWrites && value !== scope[source]) scopeWrites[source] = value;
      scope[source] = value;
    }
    for (const field of table.fields) {
      const cell = final[table.id + '_' + field.id];
      if (cell) changed[field.id] = cell.value === null ? null : String(cell.value);
    }
    if (checkErrors) this.assertValid(scope, table);
    return changed;
  }

  run(scripts: ModelScript[], label: string) {
    this.deadline = Date.now() + 750;
    this.context();
    if (!this.sharedLoaded) {
      this.sharedLoaded = true;
      for (const shared of this.document.scripts.filter(
        (script) => script.event === 'ScriptFunctions' && script.attributes.Hold !== 'T',
      ))
        this.eval(
          '(0,eval)(' + JSON.stringify(shared.text) + ')',
          shared.name || shared.id,
        ).dispose();
    }
    for (const script of scripts)
      this.eval(
        '(0,eval)(' + JSON.stringify(script.text) + ')',
        (script.name || script.id) + ' [' + label + ']',
      ).dispose();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.evaluators?.close();
    } finally {
      this.vm?.dispose();
    }
  }
}

export function withRules<T>(
  db: DatabaseSync,
  document: ModelDocument,
  fn: ModelFunction,
  run: (rules: RuleExecution) => T,
): T {
  const rules = new RuleExecution(db, document, fn.id);
  try {
    return run(rules);
  } finally {
    rules.close();
  }
}
