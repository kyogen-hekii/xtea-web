import { getQuickJS } from 'quickjs-emscripten';
import type { DatabaseSync, SQLInputValue } from 'node:sqlite';
import {
  primaryKey,
  type ModelDocument,
  type ModelFunction,
  type ModelTable,
  type RecordValues,
  type ModelScript,
} from '@xtea/model';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { StorageError } from './errors';
import { sessionApi } from './application-session';

const quickJS = await getQuickJS();
type OperatorRequest = {
  operation: string;
  table: string;
  keys: [string, string | number | null][];
  values: RecordValues;
  order: string;
};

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
    const target = document.tables.find((item) => item.id === input.table);
    if (!target) throw new Error('テーブルがありません: ' + input.table);
    const params: SQLInputValue[] = [];
    const conditions = input.keys.map(([key, value]) => {
      const field = target.fields.find((item) => item.id === key);
      if (!field || field.virtual) throw new Error('物理項目がありません: ' + key);
      if (value === null) return quote(field.id) + ' IS NULL';
      params.push(field.type === 'CHAR' ? String(value).padEnd(field.size) : String(value));
      return quote(field.id) + ' = ?';
    });
    const from = quote(physicalTable(db, document.id, target.id));
    const where = conditions.length ? ' WHERE ' + conditions.join(' AND ') : '';
    let result: unknown;
    if (input.operation.toLowerCase() === 'count')
      result = Number(db.prepare('SELECT COUNT(*) AS n FROM ' + from + where).get(...params)!.n);
    else if (input.operation.toLowerCase() === 'select') {
      const order = input.order
        ? input.order.split(';').map((id) => {
            if (!target.fields.some((field) => field.id === id))
              throw new Error('並べ替え項目がありません: ' + id);
            return quote(id);
          })
        : primaryKey(target).map(quote);
      const statement = db.prepare(
        'SELECT * FROM ' +
          from +
          where +
          (order.length ? ' ORDER BY ' + order.join(', ') : '') +
          ' LIMIT 1001',
      );
      statement.setReadBigInts(true);
      const rows = statement.all(...params);
      if (rows.length > 1000)
        throw new Error('TableOperatorの検索結果が1000件を超えています。条件を絞ってください。');
      result = rows.map((row) =>
        Object.fromEntries(
          Object.entries(row).map(([key, value]) => [
            key,
            value === null
              ? null
              : value instanceof Uint8Array
                ? Buffer.from(value).toString('base64')
                : target.fields.find((field) => field.id === key)?.type === 'CHAR'
                  ? String(value).trimEnd()
                  : String(value),
          ]),
        ),
      );
    } else throw new Error('TableOperatorの操作はまだ実装されていません: ' + input.operation);
    return vm.newString(JSON.stringify(result));
  });
  vm.setProp(vm.global, '__table', bridge);
  bridge.dispose();
  const cells: Record<
    string,
    { value: string | null; oldValue: string | null; error: string; editable: boolean }
  > = Object.create(null);
  for (const [source, value] of Object.entries(scope ?? {})) {
    const separator = source.indexOf('.');
    if (separator < 0) continue;
    cells[source.slice(0, separator) + '_' + source.slice(separator + 1)] = {
      value,
      oldValue: value,
      error: '',
      editable: true,
    };
  }
  for (const field of table?.fields ?? [])
    cells[table!.id + '_' + field.id] = {
      value: values[field.id] ?? null,
      oldValue: previous ? (previous[field.id] ?? null) : (values[field.id] ?? null),
      error: '',
      editable: true,
    };
  const boot = `
    const __cells = ${JSON.stringify(cells)};
    for (const [key, value] of Object.entries(__cells)) globalThis[key] = value;
    String.prototype.equals = function(value) { return String(this) === String(value); };
    String.prototype.equalsIgnoreCase = function(value) { return String(this).toLowerCase() === String(value).toLowerCase(); };
    class TableOperator {
      constructor(operation, table) { if (!table) throw new Error('SQL文字列のTableOperatorは未対応です。'); this.operation=operation; this.table=table; this.keys=[]; this.values={}; this.order=''; this.rows=null; this.index=-1; }
      addKeyValue(key,value) { this.keys.push([key,value]); }
      setValueOf(key,value) { this.values[key]=value; }
      setOrderBy(value) { this.order=value; }
      execute() { const result=JSON.parse(__table(JSON.stringify(this))); if (Array.isArray(result)) { this.rows=result; return result.length; } return result; }
      next() { if (!this.rows) this.execute(); return ++this.index < this.rows.length; }
      previous() { return --this.index >= 0; }
      resetCursor() { this.index=-1; }
      getValueOf(key) { return this.rows?.[this.index]?.[key] ?? null; }
      getRowCount() { if (!this.rows) this.execute(); return this.rows?.length ?? 0; }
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
