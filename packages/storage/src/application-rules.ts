import { getQuickJS } from 'quickjs-emscripten';
import type { DatabaseSync } from 'node:sqlite';
import {
  sourceField,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ModelScript,
} from '@xtea/model';
import { StorageError } from './errors';
import { sessionApi } from './application-session';
import { executeTableOperator, type OperatorRequest } from './application-table-operator';

const quickJS = await getQuickJS();

/** Rules run in a separate JS heap with explicitly provided APIs, never in the Node global scope. */
export function evaluateRules(
  db: DatabaseSync,
  document: ModelDocument,
  table: ModelTable,
  fn: ModelFunction,
  values: RecordValues,
  event: string,
  phase: string,
  previous?: RecordValues,
  scope?: RecordValues,
  scopeWrites?: RecordValues,
): RecordValues {
  const scripts = [...table.scripts, ...fn.scripts].filter(
    (script) =>
      script.event
        .split(';')
        .map((value) => value.trim())
        .includes(event) && (script.phase || '') === phase,
  );
  return executeScripts(
    db,
    document,
    scripts,
    event + '/' + phase,
    values,
    table,
    fn,
    previous,
    scope,
    scopeWrites,
  );
}

export function evaluateLoginScript(db: DatabaseSync, document: ModelDocument) {
  executeScripts(
    db,
    document,
    document.scripts.filter((script) => script.event === 'LoginScript'),
    'LoginScript',
    {},
  );
}

function executeScripts(
  db: DatabaseSync,
  document: ModelDocument,
  scripts: ModelScript[],
  label: string,
  values: RecordValues,
  table?: ModelTable,
  fn?: ModelFunction,
  previous?: RecordValues,
  scope?: RecordValues,
  scopeWrites?: RecordValues,
): RecordValues {
  if (!scripts.length) return values;
  const vm = quickJS.newContext();
  vm.runtime.setMemoryLimit(16 * 1024 * 1024);
  vm.runtime.setMaxStackSize(256 * 1024);
  const deadline = Date.now() + 750;
  vm.runtime.setInterruptHandler(() => Date.now() > deadline);
  let operations = 0;
  const methods = sessionApi(db, document);
  const sessionBridge = vm.newFunction('__session', (request) => {
    if (++operations > 1000) throw new Error('スクリプトのAPI呼出回数が上限を超えました。');
    const input = JSON.parse(vm.getString(request)) as { name: string; args: unknown[] };
    if (!Object.hasOwn(methods, input.name))
      throw new Error('未対応のSession APIです: ' + input.name);
    return vm.newString(JSON.stringify(methods[input.name]!(...input.args)));
  });
  vm.setProp(vm.global, '__session', sessionBridge);
  sessionBridge.dispose();
  const bridge = vm.newFunction('__table', (request) => {
    if (++operations > 1000) throw new Error('スクリプトのDB操作回数が上限を超えました。');
    const input = JSON.parse(vm.getString(request)) as OperatorRequest;
    return vm.newString(JSON.stringify(executeTableOperator(db, document, input, fn?.id)));
  });
  vm.setProp(vm.global, '__table', bridge);
  bridge.dispose();
  const cells: Record<
    string,
    {
      value: string | null;
      oldValue: string | null;
      error: string;
      editable: boolean;
      blankNull: boolean;
    }
  > = Object.create(null);
  const blankNull = (type?: string) =>
    ['CHAR', 'VARCHAR', 'LONGVARCHAR', 'CLOB', 'DATE', 'TIME', 'TIMESTAMP'].includes(type ?? '');
  for (const [source, value] of Object.entries(scope ?? {})) {
    const separator = source.indexOf('.');
    if (separator < 0) continue;
    cells[source.slice(0, separator) + '_' + source.slice(separator + 1)] = {
      value,
      oldValue: value,
      error: '',
      editable: true,
      blankNull: blankNull(
        (table ? sourceField(document, table, source)?.field : undefined)?.type ??
          document.tables
            .find((item) => item.id === source.slice(0, separator))
            ?.fields.find((field) => field.id === source.slice(separator + 1))?.type,
      ),
    };
  }
  for (const field of table?.fields ?? [])
    cells[table!.id + '_' + field.id] = {
      value: values[field.id] ?? null,
      oldValue: previous ? (previous[field.id] ?? null) : (values[field.id] ?? null),
      error: '',
      editable: true,
      blankNull: blankNull(field.type),
    };
  const boot = `
    const __cells = ${JSON.stringify(cells)};
    for (const [key, raw] of Object.entries(__cells)) {
      // The script view of an empty text/date field is ''. Reading it must not rewrite DB NULL.
      const cell = {
        get value() { return raw.blankNull && raw.value === null ? '' : raw.value; },
        set value(value) { raw.value = value; },
        get oldValue() { return raw.blankNull && raw.oldValue === null ? '' : raw.oldValue; },
        set oldValue(value) { raw.oldValue = value; },
        get error() { return raw.error; }, set error(value) { raw.error = value; },
        get editable() { return raw.editable; }, set editable(value) { raw.editable = value; },
        getValue() { return this.value; }, setValue(value) { this.value = value; },
        toJSON() { return raw; },
      };
      __cells[key] = cell;
      globalThis[key] = cell;
    }
    String.prototype.equals = function(value) { return String(this) === String(value); };
    String.prototype.equalsIgnoreCase = function(value) { return String(this).toLowerCase() === String(value).toLowerCase(); };
    class TableOperator {
      constructor(operation, table) { if (!table) throw new Error('SQL文字列のTableOperatorは未対応です。'); this.operation=operation; this.table=table; this.keys=[]; this.values={}; this.order=''; this.fields=''; this.distinct=false; this.rows=null; this.index=-1; }
      addKeyValue(...args) {
        if (args.length === 2) this.keys.push({field:String(args[0]),value:args[1],prefix:this.keys.length ? 'AND' : '',postfix:''});
        else if (args.length === 4) this.keys.push({prefix:String(args[0]),field:String(args[1]),value:args[2],postfix:String(args[3])});
        else throw new Error('addKeyValueは2個または4個の引数で指定してください。');
      }
      setValueOf(key,value) { this.values[key]=value; }
      addValue(key,value) { this.setValueOf(key,value); }
      setOrderBy(value) { this.order=value; }
      setSelectFields(value) { this.fields=String(value); this.distinct=false; }
      setDistinctFields(value) { this.fields=String(value); this.distinct=true; }
      addWhere() { throw new Error('TableOperator.addWhereのSQL条件は未対応です。'); }
      setSqlText() { throw new Error('TableOperator.setSqlTextのSQL文字列は未対応です。'); }
      execute() { const result=JSON.parse(__table(JSON.stringify(this))); if (Array.isArray(result)) { this.rows=result; this.index=-1; return result.length; } return result; }
      next() { if (String(this.operation).toLowerCase() !== 'select') return false; if (!this.rows) this.execute(); this.index=Math.min(this.index+1,this.rows.length); return this.index < this.rows.length; }
      previous() { if (!this.rows) return false; this.index=Math.max(-1,this.index-1); return this.index >= 0 && this.index < this.rows.length; }
      resetCursor() { this.index=-1; }
      getValueOf(key) { const row=this.rows?.[this.index]; if (!row) return null; if (!Object.hasOwn(row,key)) throw new Error('取得結果に項目がありません: '+key); return row[key]; }
      getRowCount() { return this.rows?.length ?? 0; }
    }
    const instance = { functionID: ${JSON.stringify(fn?.id ?? '')}, parmMap: {},
      createTableOperator: (operation,table) => new TableOperator(operation,table),
      cancelWithMessage: (message) => { throw new Error(message); },
      getFieldObjectByID: (table,field) => __cells[table+'_'+field],
      setVariant: (key,value) => { instance.parmMap[key]=value; }, getVariant: (key) => instance.parmMap[key],
    };
    const session = new Proxy({ createTableOperator: instance.createTableOperator }, {
      get(target, name) {
        if (!Object.hasOwn(target, name)) throw new Error('未対応のSession APIです: ' + String(name));
        return target[name];
      }
    });
    for (const name of ${JSON.stringify(Object.keys(methods))}) {
      session[name] = (...args) => JSON.parse(__session(JSON.stringify({name,args})));
    }
    Object.defineProperties(session, {
      today: { get: () => session.getToday() },
      thisMonth: { get: () => session.getThisMonth() },
      timeStamp: { get: () => session.getTimeStamp() },
      sessionID: { get: () => session.getSessionID() },
    });
  `;
  try {
    const evaluate = (source: string, label = '') => {
      const result = vm.evalCode(source);
      if (result.error) {
        const error = vm.dump(result.error) as { message?: string };
        result.error.dispose();
        throw new StorageError(
          'ルールの実行を取り消しました: ' +
            (label ? label + ': ' : '') +
            (error.message ?? '実行エラー'),
          422,
        );
      }
      return result.value;
    };
    evaluate(boot).dispose();
    for (const shared of document.scripts.filter((script) => script.event === 'ScriptFunctions'))
      evaluate(shared.text, shared.name || shared.id).dispose();
    for (const script of scripts)
      evaluate(script.text, (script.name || script.id) + ' [' + label + ']').dispose();
    const output = evaluate('JSON.stringify(__cells)');
    const final = JSON.parse(vm.getString(output)) as typeof cells;
    output.dispose();
    const changed = { ...values };
    for (const [source] of Object.entries(scope ?? {})) {
      const separator = source.indexOf('.');
      const cell = final[source.slice(0, separator) + '_' + source.slice(separator + 1)];
      if (!cell) continue;
      if (cell.error) throw new StorageError(cell.error, 422, source);
      const value = cell.value === null ? null : String(cell.value);
      if (scopeWrites && value !== scope![source]) scopeWrites[source] = value;
      scope![source] = value;
    }
    for (const field of table?.fields ?? []) {
      const cell = final[table!.id + '_' + field.id]!;
      if (cell.error) throw new StorageError(cell.error, 422, field.id);
      changed[field.id] = cell.value === null ? null : String(cell.value);
    }
    return changed;
  } finally {
    vm.dispose();
  }
}
