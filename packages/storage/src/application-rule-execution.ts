import {
  getQuickJS,
  newAsyncContext,
  type QuickJSContext,
  type QuickJSAsyncContext,
  type QuickJSHandle,
} from 'quickjs-emscripten';
import { matchesRuleEvent } from './application-rule-events';
import type { DatabaseSync } from 'node:sqlite';
import {
  sourceField,
  batchColumnEditable,
  batchFields,
  batchFieldEditable,
  primaryKey,
  autoNumberId,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ModelScript,
  type ScriptParameters,
} from '@xtea/model';
import { StorageError } from './errors';
import { SCRIPT_STEP_BUDGET_MS } from './script-budget';
import { sessionApi } from './application-session';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';
import { scriptHostEnvironment } from './application-script-environment';
import { TableEvaluators, type EvaluatorRequest } from './application-table-evaluator';
import { scriptDialogEnvironment } from './application-script-dialogs';
import type { MapTransfer } from './application-map-transfer';

/** Distinguishes VM exceptions from actionable data/field validation failures. */
export class RuleScriptError extends StorageError {}

export type RuleControl = (input: { action: string; args: unknown[] }) => Promise<unknown>;

const quickJS = await getQuickJS();
type FieldState = {
  ruleAssigned?: boolean;
  replyValue?: string | number | boolean | null;
  columnOrigin?: 'read' | 'set' | 'initialize';
  value: string | number | boolean | null;
  oldValue: string | number | boolean | null;
  error: string;
  invalid: boolean;
  warning: string;
  editable: boolean;
  enabled: boolean;
  visible?: boolean;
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
  private nextCheckpoint = 0;
  private sharedLoaded = false;
  private closed = false;
  private asyncVm?: QuickJSAsyncContext;
  private control?: RuleControl;
  private onWrite?: () => void;
  private batchEditing = false;
  private batchFieldScopes = new WeakSet<RecordValues>();
  private batchScope?: RecordValues;

  /** Distinguish batch fields from detail columns even in self-referential definitions. */
  setBatchFieldScope(scope: RecordValues) {
    this.batchFieldScopes.add(scope);
    this.batchScope = scope;
    this.setBatchEditing(true);
  }

  /** XF110 main/sublist bindings are separate; retain their objects in the shared VM. */
  setBatchEditing(editing: boolean) {
    if (this.batchEditing === editing) return;
    this.batchEditing = editing;
    if (this.vm) {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      this.eval(`__setBatchEditing(${editing})`).dispose();
    }
  }

  constructor(
    private db: DatabaseSync,
    private document: ModelDocument,
    private functionId = '',
    private parameters: ScriptParameters = {},
    private transfer?: MapTransfer,
  ) {}

  async enableAsync(control: RuleControl, onWrite?: () => void) {
    if (this.vm || this.closed) throw new Error('ルール開始前に対話実行を設定してください。');
    this.asyncVm = await newAsyncContext();
    this.control = control;
    this.onWrite = onWrite;
  }

  get interactive() {
    return !!this.asyncVm;
  }

  private context() {
    if (this.closed) throw new Error('終了したルール実行は再利用できません。');
    if (this.vm) return this.vm;
    const vm = this.asyncVm ?? quickJS.newContext();
    this.vm = vm;
    vm.runtime.setMemoryLimit(16 * 1024 * 1024);
    vm.runtime.setMaxStackSize(256 * 1024);
    vm.runtime.setInterruptHandler(() => Date.now() > this.deadline);
    const methods = sessionApi(this.db, this.document, undefined, this.onWrite);
    const evaluators = new TableEvaluators(this.db, this.document, this.functionId, this.onWrite);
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
      evaluators.assertActive();
      if (!Object.hasOwn(methods, input.name))
        throw new Error('未対応のSession APIです: ' + input.name);
      return methods[input.name]!(...input.args);
    });
    bridge('__table', (input: OperatorRequest) => {
      evaluators.assertActive();
      const result = executeTableOperator(this.db, this.document, input, this.functionId);
      if (['insert', 'update', 'delete'].includes(input.operation.toLowerCase()) && result)
        evaluators.noteWrite();
      return result;
    });
    if (this.asyncVm && this.control) {
      const handle = this.asyncVm.newAsyncifiedFunction('__control', async (request) => {
        if (++this.operations > 1000)
          throw new Error('一連のルールのAPI呼出回数が上限を超えました。');
        const input = JSON.parse(vm.getString(request)) as { action: string; args: unknown[] };
        evaluators.assertActive();
        if (
          evaluators.inOperation &&
          ['commit', 'rollback', 'call', 'sessionCall', 'dialog', 'checklist'].includes(
            input.action,
          )
        )
          throw new Error(
            'TableEvaluatorの更新ルール内では取引の確定・取消・対話呼出はできません。',
          );
        try {
          return vm.newString(JSON.stringify(await this.control!(input)));
        } finally {
          this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
        }
      });
      vm.setProp(vm.global, '__control', handle);
      handle.dispose();
    } else
      bridge('__control', (input: { action: string; args: unknown[] }) => {
        evaluators.assertActive();
        if (input.action === 'cancel') throw new Error(String(input.args[0]));
        throw new Error('この実行場面で未対応のInstance APIです: ' + input.action);
      });
    this.eval(`
      let __cells=Object.create(null);
      const __stageCells={main:__cells,sublist:Object.create(null)};
      const __scopes=Object.create(null);
      const __headerCells=Object.create(null);
      const __batchCells=Object.create(null);
      ${scriptHostEnvironment(this.functionId, Object.keys(methods), this.parameters, this.document.functions.find((fn) => fn.id === this.functionId)?.type, this.transfer)}
      ${scriptDialogEnvironment}
      function __expose(cells,sublist) {
        // Remove the bindings actually exposed, including batch-only overlay names.
        for (const [key,cell] of Object.entries(__cells)) if (globalThis[key]===cell) delete globalThis[key];
        __cells=Object.assign(Object.create(null),cells,sublist ? __batchCells : {});
        for (const [key,cell] of Object.entries(__cells)) globalThis[key]=cell;
      }
      function __setBatchEditing(sublist) {
        __expose(__stageCells[sublist ? 'sublist' : 'main'],sublist);
      }
      function __activate(id,entries,sublist,batchScope) {
        if (${JSON.stringify(this.document.functions.find((fn) => fn.id === this.functionId)?.type)}==='XF300' && Object.values(entries).some(spec=>spec.headerOwner)) __dynamicTab=null;
        const cells=__scopes[id] ??= Object.create(null);
        for (const spec of Object.values(entries)) {
          const key=spec.alias+'_'+spec.definition.id;
          let cell=cells[key];
          const fresh=!cell;
          const inherited=spec.header && !spec.headerOwner && __headerCells[key] && __headerCells[key]!==cell;
          if (!cell) {
            cell=cells[key]=inherited ? __headerCells[key] : new ScriptField(spec.definition,spec.table,spec.alias,spec.kind,spec.locked,spec.permanent);
            if (!inherited) cell.oldValue=spec.kind==='detail310' && spec.previous==null && spec.value==null ? cell.getNullValue() : spec.previous;
          }
          // A detail row sees the same header object as the parent, including unsaved changes.
          if ((!spec.header || !__headerCells[key] || spec.headerOwner) &&
              (fresh || spec.read!==undefined || !Object.is(cell.raw,spec.value)))
            cell.load(spec.value,spec.read ?? fresh);
          if (spec.kind==='batch') __batchCells[key]=cell;
          if (spec.headerOwner || (spec.header && !__headerCells[key])) {
            __headerCells[key]=cell;
          }
        }
        // Batch phases must not replace the active detail row. SubList:531–543
        // exposes both binding sets for BC/reference/BU/AU/AC, with batch priority.
        if (!batchScope) __stageCells[sublist ? 'sublist' : 'main']=cells;
        // XF110:714–719 uses only its main columns, even when aliases coincide.
        __expose(__stageCells[sublist ? 'sublist' : 'main'],sublist);
      }
    `).dispose();
    return vm;
  }

  private eval(text: string, label = '') {
    const result = this.context().evalCode(text);
    return this.unwrap(result, label);
  }

  private unwrap(result: { error?: QuickJSHandle; value?: QuickJSHandle }, label: string) {
    if (result.error) {
      const error = this.vm!.dump(result.error) as { message?: string };
      result.error.dispose();
      throw new RuleScriptError(
        'ルールの実行を取り消しました: ' +
          (label ? label + ': ' : '') +
          (error.message ?? '実行エラー'),
        422,
      );
    }
    return result.value!;
  }

  private id(scope: RecordValues) {
    let id = this.ids.get(scope);
    if (id === undefined) {
      id = ++this.nextId;
      this.ids.set(scope, id);
    }
    return id;
  }

  /** Select the XF300 detail-tab compiled-script namespace without replacing its VM. */
  setDynamicTab(tab: string | null) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`__dynamicTab=${JSON.stringify(tab)}`).dispose();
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
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    // The API budget belongs to a row's rule evaluation, not the lifetime of a listing.
    this.operations = 0;
    this.bind(table, values, scope, previous, true);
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
    if (snapshot) this.setOld(scope, snapshot, true);
  }

  private bind(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    previous?: RecordValues,
    fromRead?: boolean,
  ) {
    const owner = this.document.functions.find((fn) => fn.id === this.functionId);
    const isBatchScope = owner?.type === 'XF110' && this.batchFieldScopes.has(scope);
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
              kind: isBatchScope
                ? 'batch'
                : owner?.type === 'XF100' || (owner?.type === 'XF110' && !this.batchEditing)
                  ? 'column'
                  : owner?.type === 'XF300'
                    ? table.id === owner.table || alias === owner.table
                      ? 'static-header'
                      : 'column'
                    : owner?.type === 'XF310' && alias !== owner.table
                      ? 'detail310'
                      : 'screen',
              header: (owner?.type === 'XF300' || owner?.type === 'XF310') && alias === owner.table,
              headerOwner:
                (owner?.type === 'XF300' || owner?.type === 'XF310') &&
                table.id === owner.table &&
                alias === owner.table,
              value,
              read: fromRead,
              locked: (() => {
                const fn = this.document.functions.find((fn) => fn.id === this.functionId);
                if (isBatchScope && fn) {
                  const field = batchFields(this.document, fn).find(
                    (field) => field.source === source,
                  );
                  return !field || !batchFieldEditable(this.document, fn, field);
                }
                if (fn?.type === 'XF110' && this.batchEditing) {
                  const column = fn.columns.find((column) => column.source === source);
                  return !column || !batchColumnEditable(this.document, table, fn, column);
                }
                if (fn?.type !== 'XF310') return false;
                if (table.id === fn.table) return definition.attributes.NoUpdate === 'T';
                const options =
                  fn.details
                    .find((detail) => detail.table === table.id)
                    ?.columns.find((item) => item.source === source)?.options ?? '';
                const prompt = /(?:^|,)PROMPT_LIST(?:,|$)|(?:^|,)PROMPT_CALL\(/.test(options);
                return (
                  (target.id === table.id &&
                    alias === table.id &&
                    (primaryKey(table).includes(fieldId) || !!autoNumberId(definition))) ||
                  ((target.id !== table.id || alias !== table.id || !!resolved?.reference) &&
                    !prompt)
                );
              })(),
              permanent: (() => {
                const fn = this.document.functions.find((fn) => fn.id === this.functionId);
                if (isBatchScope && fn) {
                  const field = batchFields(this.document, fn).find(
                    (field) => field.source === source,
                  );
                  return !field || !batchFieldEditable(this.document, fn, field);
                }
                if (fn?.type === 'XF110' && this.batchEditing) {
                  const column = fn.columns.find((column) => column.source === source);
                  return !column || !batchColumnEditable(this.document, table, fn, column);
                }
                if (fn?.type !== 'XF310') return false;
                if (table.id === fn.table) return definition.attributes.NoUpdate === 'T';
                const options =
                  fn.details
                    .find((detail) => detail.table === table.id)
                    ?.columns.find((item) => item.source === source)?.options ?? '';
                return (
                  (target.id === table.id &&
                    alias === table.id &&
                    (primaryKey(table).includes(fieldId) || !!autoNumberId(definition))) ||
                  ((target.id !== table.id || alias !== table.id || !!resolved?.reference) &&
                    !/(?:^|,)PROMPT_LIST(?:,|$)|(?:^|,)PROMPT_CALL\(/.test(options))
                );
              })(),
              previous: alias === table.id && previous ? (previous[fieldId] ?? null) : value,
            },
          ],
        ];
      }),
    );
    this.eval(
      `__activate(${this.id(scope)},${JSON.stringify(entries)},${this.batchEditing},${isBatchScope})`,
    ).dispose();
  }

  /** New rows start with the type's null sentinel, not a snapshot of input supplied for creation. */
  initializeOldForCreate(scope: RecordValues, table: ModelTable) {
    this.setOld(
      scope,
      Object.fromEntries(table.fields.map((field) => [table.id + '.' + field.id, null])),
    );
  }

  /** Capture DB values before AR scripts, never the latest phase's computed value. */
  captureOld(scope: RecordValues, sources: string[]) {
    this.setOld(
      scope,
      Object.fromEntries(sources.map((source) => [source, scope[source] ?? null])),
      true,
    );
  }

  /** An explicit input is a setter, even if its raw NULL equals the loaded DB NULL. */
  markDetailInputs(scope: RecordValues, sources: string[]) {
    if (!sources.length) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`for (const source of ${JSON.stringify(sources)}) {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if(cell?.kind==='detail310') cell.columnOrigin='set';
    }`).dispose();
  }

  /** Mark physical loads separately from rule assignments, without changing raw DB NULLs. */
  markColumnRead(scope: RecordValues, sources: string[]) {
    if (!this.vm) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`for (const source of ${JSON.stringify(sources)}) {
      const cell=__scopes[${this.id(scope)}]?.[source.replace('.','_')];
      if(cell?.kind==='column') cell.columnOrigin='read';
    }`).dispose();
  }

  /** XF100's physical SQL NULL sets a string sentinel, unlike an initialized numeric zero. */
  columnReadNulls(scope: RecordValues): string[] {
    const fields = this.states(scope);
    return Object.keys(scope).filter((source) => {
      const field = fields[source.replace('.', '_')];
      return field?.columnOrigin === 'read' && field.value === null;
    });
  }

  columnReplyValues(scope: RecordValues): RecordValues {
    const fields = this.states(scope);
    return Object.fromEntries(
      Object.entries(scope).map(([source, raw]) => {
        const field = fields[source.replace('.', '_')];
        const value = field && Object.hasOwn(field, 'replyValue') ? field.replyValue : raw;
        return [source, value == null ? null : String(value)];
      }),
    );
  }

  private setOld(scope: RecordValues, snapshot: RecordValues, fromRead = false) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const values = Object.fromEntries(
      Object.entries(snapshot).map(([source, value]) => [source.replace('.', '_'), value]),
    );
    this.eval(`for (const [key,value] of Object.entries(${JSON.stringify(values)})) {
      const cell=__scopes[${this.id(scope)}]?.[key]; if (cell) cell.oldValue=${fromRead} && cell.kind==='detail310' && value==null ? cell.getNullValue() : value;
    }`).dispose();
  }

  /** Virtual fields assigned by a rule are available to staged read predicates. */
  assignedSources(scope: RecordValues): string[] {
    if (!this.vm) return [];
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const result = this.eval(`JSON.stringify(Object.entries(__scopes[${this.id(scope)}] ?? {})
      .filter(([,cell]) => cell.columnOrigin === 'set').map(([key]) => key))`);
    try {
      return JSON.parse(this.vm.getString(result)) as string[];
    } finally {
      result.dispose();
    }
  }

  states(scope: RecordValues, includeValueOrigin = false): Record<string, FieldState> {
    if (!this.vm) return {};
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const result = this.eval(
      includeValueOrigin
        ? `JSON.stringify(Object.fromEntries(Object.entries(__scopes[${this.id(scope)}] ?? {}).map(([key,cell]) => [key,{...cell.toJSON(),ruleAssigned:cell.ruleAssigned}])))`
        : `JSON.stringify(__scopes[${this.id(scope)}] ?? {})`,
    );
    try {
      return JSON.parse(this.vm.getString(result));
    } finally {
      result.dispose();
    }
  }

  /** Restore all guest field properties in place, preserving retained identities.
   * Checkpoints can nest and survive a common dialog turn (delayed preview acknowledgement). */
  fieldCheckpoint() {
    const key = this.nextCheckpoint++;
    const slot = `globalThis.__fieldCheckpoints[${key}]`;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`globalThis.__fieldCheckpoints??={}; ${slot}={
      scopes:Object.fromEntries(Object.entries(__scopes).map(([id,cells])=>[id,{...cells}])),
      headers:{...__headerCells}, current:{...__cells},
      cells:new Map(Object.values(__scopes).flatMap(cells=>Object.values(cells)).map(cell=>[cell,{...cell,valueList:cell.valueList?.slice()??null}]))
    };`).dispose();
    return (restore: boolean) => {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      if (restore)
        this.eval(`{
        const saved=${slot};
        for(const [cell,properties] of saved.cells) {
          for(const key of Object.keys(cell)) if(!Object.hasOwn(properties,key)) delete cell[key];
          Object.assign(cell,properties);
        }
        for(const [key,cell] of Object.entries(__cells)) if(globalThis[key]===cell) delete globalThis[key];
        for(const id of Object.keys(__scopes)) delete __scopes[id];
        Object.assign(__scopes,saved.scopes);
        for(const key of Object.keys(__headerCells)) delete __headerCells[key];
        Object.assign(__headerCells,saved.headers);
        __cells=saved.current;
        for(const [key,cell] of Object.entries(__cells)) globalThis[key]=cell;
      }`).dispose();
      this.eval(`delete ${slot}`).dispose();
    };
  }
  withFieldCheckpoint<T>(operation: () => T): T {
    const end = this.fieldCheckpoint();
    try {
      const result = operation();
      end(false);
      return result;
    } catch (error) {
      end(true);
      throw error;
    }
  }
  async withFieldCheckpointAsync<T>(operation: () => Promise<T>): Promise<T> {
    const end = this.fieldCheckpoint();
    try {
      const result = await operation();
      end(false);
      return result;
    } catch (error) {
      end(true);
      throw error;
    }
  }

  resetEditable(scope: RecordValues, except: string[] = []) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(
      `for (const [binding,field] of Object.entries(__scopes[${this.id(scope)}] ?? {})) if (!${JSON.stringify(except.map((source) => source.replace('.', '_')))}.includes(binding)) field.setEditable(true);`,
    ).dispose();
  }

  clearErrors(scope: RecordValues, except: string[] = []) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(
      `for (const [binding,field] of Object.entries(__scopes[${this.id(scope)}] ?? {})) if (!${JSON.stringify(except.map((source) => source.replace('.', '_')))}.includes(binding)) field.setError(false)`,
    ).dispose();
  }

  setFieldError(scope: RecordValues, source: string, message: string) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`{
      const cell=__scopes[${this.id(scope)}]?.[${JSON.stringify(source.replace('.', '_'))}];
      if (cell && !cell.invalid) cell.setError(${JSON.stringify(message)});
    }`).dispose();
  }

  applyGraph(graph?: MapTransfer) {
    if (!graph) return;
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`__restoreGraph(__parse(${JSON.stringify(JSON.stringify(graph))}));`).dispose();
  }

  mapGraph(): MapTransfer {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const result = this.eval('__stringify(__exportGraph(instance.parmMap,instance.returnMap))');
    try {
      return JSON.parse(this.vm!.getString(result));
    } finally {
      result.dispose();
    }
  }

  parameterMap(): ScriptParameters {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const result = this.eval('__stringify(instance.parmMap)');
    try {
      return JSON.parse(this.vm!.getString(result));
    } finally {
      result.dispose();
    }
  }

  replaceParameters(parameters: ScriptParameters, graph?: MapTransfer) {
    this.replaceMap('parmMap', parameters, graph);
  }

  replaceReturnMap(values: ScriptParameters, graph?: MapTransfer) {
    this.replaceMap('returnMap', values, graph);
  }

  private replaceMap(name: 'parmMap' | 'returnMap', values: ScriptParameters, graph?: MapTransfer) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.eval(`{
      const map=instance.${name}, raw=__parse(${JSON.stringify(JSON.stringify(values))});
      const graph=__parse(${JSON.stringify(JSON.stringify(graph ?? null))});
      const current=__exportGraph(instance.parmMap,instance.returnMap);
      __restoreGraph(graph);
      const roots=graph ? {...current.${name === 'parmMap' ? 'parameters' : 'returned'},...graph.${name === 'parmMap' ? 'parameters' : 'returned'}} : null;
      const restored=graph ? __restoreMap(raw,roots) : raw;
      if(!graph) for(const [key,value] of Object.entries(raw)) {
        const old=map.get(key);
        if(value && typeof value==='object' && old && typeof old==='object' && __stringify(value)===__stringify(old)) restored[key]=old;
      }
      map.clear(); map.putAll(restored);
    }`).dispose();
  }

  returnMap(): ScriptParameters {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    const result = this.eval('__stringify(instance.returnMap)');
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

  /** Accept a validated aggregate header draft without replaying BU or changing oldValue. */
  applyInput(table: ModelTable, values: RecordValues, scope: RecordValues) {
    this.bind(table, values, scope);
    return this.collect(table, values, scope, undefined, false);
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
    readScope?: 'QUERY' | 'ROW',
  ): RecordValues {
    const scripts = this.scripts(table, fn, event, phase, readScope);
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.bind(table, values, scope, previous);
    this.run(scripts, event + '/' + phase);
    return this.collect(table, values, scope, scopeWrites, checkErrors);
  }

  async evaluateAsync(
    table: ModelTable,
    fn: ModelFunction,
    values: RecordValues,
    event: string,
    phase: string,
    previous?: RecordValues,
    scope: RecordValues = {},
    scopeWrites?: RecordValues,
    checkErrors = true,
    readScope?: 'QUERY' | 'ROW',
  ): Promise<RecordValues> {
    if (!this.asyncVm) throw new Error('対話実行が設定されていません。');
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.bind(table, values, scope, previous);
    for (const source of this.sources(
      this.scripts(table, fn, event, phase, readScope),
      event + '/' + phase,
    )) {
      this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
      this.unwrap(await this.asyncVm.evalCodeAsync(source.text), source.label).dispose();
      this.evaluators?.assertActive();
    }
    return this.collect(table, values, scope, scopeWrites, checkErrors);
  }

  private scripts(
    table: ModelTable,
    fn: ModelFunction,
    event: string,
    phase: string,
    readScope?: 'QUERY' | 'ROW',
  ) {
    return [...table.scripts, ...fn.scripts].filter(
      (script) =>
        matchesRuleEvent(script, event, phase) &&
        (!readScope || (script.attributes.ReadScope === 'QUERY' ? 'QUERY' : 'ROW') === readScope),
    );
  }

  private collect(
    table: ModelTable,
    values: RecordValues,
    scope: RecordValues,
    scopeWrites: RecordValues | undefined,
    checkErrors: boolean,
  ) {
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
    if (this.batchScope && this.batchScope !== scope) {
      const batch = this.states(this.batchScope);
      for (const source of Object.keys(this.batchScope)) {
        const cell = batch[source.replace('.', '_')];
        if (cell) this.batchScope[source] = cell.value === null ? null : String(cell.value);
      }
    }
    if (checkErrors) this.assertValid(scope, table);
    return changed;
  }

  run(scripts: ModelScript[], label: string) {
    this.deadline = Date.now() + SCRIPT_STEP_BUDGET_MS;
    this.context();
    for (const source of this.sources(scripts, label)) {
      this.eval(source.text, source.label).dispose();
      this.evaluators?.assertActive();
    }
  }

  private *sources(scripts: ModelScript[], label: string) {
    if (!this.sharedLoaded) {
      this.sharedLoaded = true;
      for (const shared of this.document.scripts.filter(
        (script) => script.event === 'ScriptFunctions' && script.attributes.Hold !== 'T',
      ))
        yield {
          text: '(0,eval)(' + JSON.stringify(shared.text) + ')',
          label: shared.name || shared.id,
        };
    }
    for (const script of scripts)
      yield {
        text: '(0,eval)(' + JSON.stringify(script.text) + ')',
        label: (script.name || script.id) + ' [' + label + ']',
      };
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.evaluators?.close();
    } finally {
      (this.vm ?? this.asyncVm)?.dispose();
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
