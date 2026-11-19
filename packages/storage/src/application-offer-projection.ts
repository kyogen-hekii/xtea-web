import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten';
import { isTerminalHostError, terminalHostError } from './errors';

export function primitiveGuestString(vm: QuickJSContext, value: QuickJSHandle): string {
  if (vm.typeof(value) !== 'string')
    throw terminalHostError(new Error('Webのスクリプト転送にはプリミティブ文字列が必要です。'));
  return vm.getString(value);
}

export function readGuestError(
  vm: QuickJSContext,
  reader: QuickJSHandle,
  error: QuickJSHandle,
): { name?: string; message?: string } {
  const result = vm.callFunction(reader, vm.undefined, error);
  if (result.error) {
    result.error.dispose();
    return {};
  }
  try {
    return JSON.parse(primitiveGuestString(vm, result.value));
  } finally {
    result.value.dispose();
  }
}

// Captured before authored code. Proxy membership does not trap, even for
// revoked proxies. Error extraction reads own data descriptors only.
export const guestExtractionBootstrap = `
  const [__nativeStringify,__nativeParse,__isGuestProxy,__readGuestError,__jsonUnchanged] = (()=>{
    const global=globalThis, originalJSON=global.JSON, {stringify,parse}=originalJSON, own=Object.getOwnPropertyDescriptor;
    const proto=Object.getPrototypeOf, define=Object.defineProperty, hasOwn=Object.hasOwn;
    const data=(object,key)=>{const d=own(object,key);return d && hasOwn(d,'value') ? d.value : undefined;};
    const nativeProxy=Proxy, revocable=Proxy.revocable, tracked=new WeakSet();
    const add=WeakSet.prototype.add.bind(tracked), has=WeakSet.prototype.has.bind(tracked);
    const errorTypes=[Error.prototype,InternalError.prototype,SyntaxError.prototype,TypeError.prototype,RangeError.prototype,ReferenceError.prototype,EvalError.prototype,URIError.prototype];
    function trackedProxy(target,handler) {
      if (!new.target) throw new TypeError('Proxy requires new');
      const value=new nativeProxy(target,handler);add(value);return value;
    }
    // Match the native constructor: no exposed original constructor or prototype.
    const wrapped=trackedProxy.bind(undefined);
    define(wrapped,'name',{value:'Proxy',configurable:true});
    define(wrapped,'revocable',{value:(target,handler)=>{
      const pair=revocable(target,handler);add(pair.proxy);return pair;
    },writable:true,configurable:true});
    define(globalThis,'Proxy',{value:wrapped,writable:true,configurable:true});
    const readError=error=>{
      if(typeof error==='string') return stringify({__proto__:null,message:error});
      if(!error || typeof error!=='object' || has(error)) return '{}';
      const message=data(error,'message');
      let name=data(error,'name');
      const parent=proto(error);
      for(let i=0;i<errorTypes.length;i++) if(parent===errorTypes[i]) {name ??= data(parent,'name');break;}
      return stringify({__proto__:null,name:typeof name==='string'?name:undefined,message:typeof message==='string'?message:undefined});
    };
    const apply=Reflect.apply;
    return [(value,replacer)=>apply(stringify,undefined,[value,replacer]),(text,reviver)=>apply(parse,undefined,[text,reviver]),has,readError,
      (approved=stringify)=>data(global,'JSON')===originalJSON && data(originalJSON,'stringify')===approved];
  })();
`;

const projections = new WeakSet<DatabaseSync>();

export function isOfferProjection(db: DatabaseSync) {
  return projections.has(db);
}

/** Web-only serialization has no native rule-body counterpart. Its calculated
 * fields and VM state survive, but its SQL and audit/version writes do not. */
export function projectOffer<T>(db: DatabaseSync, project: () => T): T {
  if (isOfferProjection(db)) return project();
  const name = 'xtea_offer_' + randomUUID().replaceAll('-', '');
  db.exec('SAVEPOINT ' + name);
  projections.add(db);
  let refusal: Error | undefined;
  try {
    return project();
  } catch (error) {
    if (isTerminalHostError(error)) refusal = error;
    throw error;
  } finally {
    finishProjection(db, name, refusal);
  }
}

function finishProjection(db: DatabaseSync, name: string, refusal?: Error) {
  try {
    db.exec('ROLLBACK TO ' + name + '; RELEASE ' + name);
  } catch (error) {
    throw refusal ?? terminalHostError(error);
  } finally {
    projections.delete(db);
  }
}

/** Autonomous writes cannot be undone by rolling back the offer savepoint. */
export function assertOfferAllowsIndependentWrite(db: DatabaseSync, operation?: string) {
  if (isOfferProjection(db))
    throw terminalHostError(
      new Error(
        operation
          ? `Webの画面表示中は独立した入出力を実行できません: ${operation}`
          : 'Webの画面表示中は採番・システム変数などの独立した更新を実行できません。',
      ),
    );
}
