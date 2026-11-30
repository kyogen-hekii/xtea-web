/** Guest-side adapters shared by table rules and suspendable XF000 execution. */
import { evaluatorEnvironment } from './application-evaluator-environment';
import { sessionMetadataProperties } from './application-session-metadata';
import { fieldEnvironment } from './application-field-environment';
import { mapEnvironment } from './application-map-environment';
import { randomUUID } from 'node:crypto';
import { scriptDialogEnvironment } from './application-script-dialogs';
import type { QuickJSAsyncContext, QuickJSHandle } from 'quickjs-emscripten';
import { mapTransferEnvironment, type MapTransfer } from './application-map-transfer';
import { exactLongJsonEnvironment } from './application-json-environment';
import { sessionDataEnvironment } from './application-session-data-environment';
import { guestExtractionBootstrap } from './application-offer-projection';
import { fileOperatorGuestMethods } from './application-file-operators';
import { javaImportsEnvironment } from './application-java-imports';

/** Host-owned edits to the new return Map, relative to its shallow argument copy. */
/** QuickJS Asyncify exposes async eval, but not async callFunction. Transfer
 * the host-held closure for this turn, removing the entry before calling it.
 * The trampoline has no calls to mutable guest globals or property getters. */
export function callGuestAsync(
  vm: QuickJSAsyncContext,
  fn: QuickJSHandle,
  args: readonly unknown[],
  label?: string,
) {
  const key = '__xtea_turn_' + randomUUID();
  const slot = `this[${JSON.stringify(key)}]`;
  const argumentsText = args.map((value) => JSON.stringify(value)).join(',');
  vm.defineProp(vm.global, key, { value: fn, configurable: true });
  return vm.evalCodeAsync(`((run)=>{delete ${slot};return run(${argumentsText})})(${slot})`, label);
}

/** Installed inside each VM before any user source runs. Adapters and trusted
 * commands see captured built-ins; global guest code still sees writable JS
 * globals/prototypes. Only the adapter closure can access these snapshots. */
export const guestIntrinsics = `
  const {Object, Array, Date, Map, Set, WeakMap, WeakSet, JSON, String, Number,
    BigInt, Boolean, Symbol, Math, Error, TypeError, SyntaxError, RangeError,
    RegExp, Proxy, Reflect, Int8Array, Int16Array, Int32Array, Uint8Array,
    ArrayBuffer, DataView, parseInt}=((g)=>{
    const {Object,Reflect}=g;
    const {apply,construct}=Reflect;
    const names=['Object','Array','Date','Map','Set','WeakMap','WeakSet','JSON','String','Number',
      'BigInt','Boolean','Symbol','Math','Error','TypeError','SyntaxError','RangeError',
      'RegExp','Proxy','Reflect','Int8Array','Int16Array','Int32Array','Uint8Array',
      'ArrayBuffer','DataView','parseInt'];
    const result=Object.create(null);
    for(const name of names) {
      const original=g[name];
      const snapshot=typeof original==='function' ? function(...args) {
        if(new.target) return construct(original,args,new.target===snapshot ? original : new.target);
        return apply(original,this,args);
      } : Object.create(null);
      for(const key of Reflect.ownKeys(original)) {
        if(key==='arguments' || key==='caller') continue;
        Object.defineProperty(snapshot,key,{value:original[key]});
      }
      // Typed-array constructors inherit static methods. No guest class may
      // extend a snapshot: that would make the private statics reachable.
      if(name.endsWith('Array') && name!=='Array' && typeof original.from==='function')
        Object.defineProperty(snapshot,'from',{value:original.from});
      result[name]=snapshot;
    }
    return result;
  })(globalThis);
  const __apply=Reflect.apply;
  const __method=fn=>(receiver,...args)=>__apply(fn,receiver,args);
  const __arrayIncludes=__method(Array.prototype.includes);
  const __arrayMap=__method(Array.prototype.map), __arrayFilter=__method(Array.prototype.filter);
  // Object.entries/values produce dense private arrays. Traverse by index, not
  // via a guest-replaceable iterator, when moving host/adapter data.
  const __fromEntries=entries=>{
    const object={};
    for(let i=0;i<entries.length;i++) Object.defineProperty(object,entries[i][0],{value:entries[i][1],writable:true,configurable:true,enumerable:true});
    return object;
  };
  const __arraySome=__method(Array.prototype.some), __arrayFind=__method(Array.prototype.find);
  const __arrayFindIndex=__method(Array.prototype.findIndex), __arrayPush=__method(Array.prototype.push);
  const __mapGet=__method(Map.prototype.get), __mapSet=__method(Map.prototype.set);
  const __mapHas=__method(Map.prototype.has);
  const __mapValues=__method(Map.prototype.values), __mapEntries=__method(Map.prototype.entries);
  const __weakMapGet=__method(WeakMap.prototype.get), __weakMapSet=__method(WeakMap.prototype.set);
  const __weakSetHas=__method(WeakSet.prototype.has), __weakSetAdd=__method(WeakSet.prototype.add), __weakSetDelete=__method(WeakSet.prototype.delete);
  const __setHas=__method(Set.prototype.has), __setAdd=__method(Set.prototype.add), __setDelete=__method(Set.prototype.delete);
  const __stringIncludes=__method(String.prototype.includes);
  const __startsWith=__method(String.prototype.startsWith);
  const __endsWith=__method(String.prototype.endsWith);
  // The retained proxy can receive an ordinary property lookup too. Only an
  // identifier may enter the native lexical-name lookup; never evaluate a key
  // as a general expression or depend on mutable RegExp methods to check it.
  const __identifier=key=>{
    if(typeof key!=='string' || !key.length) return false;
    for(let i=0;i<key.length;i++) {
      const ch=key[i];
      if(ch!=='_' && ch!=='$' && !(ch>='A' && ch<='Z') && !(ch>='a' && ch<='z') && !(i && ch>='0' && ch<='9')) return false;
    }
    return true;
  };
`;

/** Only guest-facing adapters become globals, never bridge or owner state. */
export const publishScriptGlobals = `
  for (const [name,value] of Object.entries({
    instance, session, TableOperator, TableEvaluator, ScriptMap, ScriptField, LongBox, DecimalBox,
    NativeByteArray, NativeBlob, NativeClob, XFByteArray, EvaluatorField, EvaluatorReference,
    OptionDialog, InputDialog, InputField, InputFieldList, inputNumericText, isLongTransfer,
  })) Object.defineProperty(globalThis,name,{value,writable:true,configurable:true});
`;

/** XF000 runs a global guest program. Publish writable/configurable properties,
 * not global lexical declarations. Adapter internals and the owner's actual
 * instance keep their own bindings even if a guest shadows these names. */
export function xf000Environment(
  functionId: string,
  methods: string[],
  parameters: Record<string, unknown>,
  transfer: MapTransfer | undefined,
  privateOwnerClose = false,
  borrowedXf000 = false,
  ownerEvaluator = false,
  independentSessionOperators = false,
  workspaceReplay = false,
  publicRaw = false,
) {
  return `
    (function(__session, __table, __evaluator, __evaluatorCompile, __dynamicProgram, __control, __refuseGuestTransport, __adapterRefusal, __nativeEvaluatorInsertAC${privateOwnerClose ? ', __ownerClose, __refuseSessionTableOperator' : ''}${borrowedXf000 ? ', __borrowedXf000' : ''}) {
      const host=this, __cells={}, globalThis=host;
      ${guestIntrinsics}
      ${scriptHostEnvironment(functionId, methods, parameters, 'XF000', transfer, undefined, privateOwnerClose, borrowedXf000, false, ownerEvaluator, false, false, independentSessionOperators, workspaceReplay, publicRaw)}
      ${scriptDialogEnvironment}
      ${publishScriptGlobals}
      const intrinsicEval=host.eval;
      const call=host.Reflect.apply, remove=host.Reflect.deleteProperty, has=host.Reflect.has;
      const hasOwn=Object.hasOwn, unscopables=Symbol.unscopables;
      const bindings=Object.create(null);
      let entering=false;
      const scope=new Proxy(bindings,{
        has:(target,key)=>{
          if(key==='eval') {
            return entering || has(host,key);
          }
          return key!=='__timerSource' && key!=='__timerScope' && hasOwn(target,key);
        },
        get:(target,key)=>{
          if(key===unscopables) return undefined;
          if(key!=='eval') return target[key];
          if(entering){entering=false;return intrinsicEval;}
          return host.eval;
        },
        set:(target,key,value)=>{if(key==='eval') host.eval=value; else target[key]=value;return true;},
        deleteProperty:(target,key)=>!hasOwn(target,key) && remove(host,key)
      });
      // Construct outside the bootstrap's lexical scope. Only retained guest
      // bindings (and the real guest global object) are visible to this eval.
      const runTimer=intrinsicEval('(function(__timerScope,__timerSource){with(__timerScope){return eval(__timerSource)}})');
      const deniedReads=new WeakMap();
      const protectedRead=(error,message)=>message===undefined ? __weakMapGet(deniedReads,error) : __weakMapSet(deniedReads,error,message) && undefined;
      const owner = {
        protectedRead:()=>protectedRead,
        ${privateOwnerClose ? 'ownerCloseMapWriter:()=>__writeOwnerCloseCode,' : ''}
        ${
          borrowedXf000
            ? `timerBindings() {
          const refuse=()=>__transportRefusal('D16(a): XF000 timer requires an extensible global and rebindable instance/session slots.');
          // Asyncify needs a temporary turn entry on the global. Check now,
          // before applying either descriptor or entering authored code.
          if(!Object.isExtensible(host)) return refuse();
          const plan=(key,value)=>{
            const slot=__wireDescriptor(host,key);
            if(!slot) return {__proto__:null,value,writable:true,configurable:true};
            if(hasOwn(slot,'value')) {
              if(!slot.writable && !slot.configurable && slot.value!==value) return refuse();
              return {__proto__:null,value}; // leave every existing data attribute intact
            }
            if(!slot.configurable) return refuse();
            return {__proto__:null,value,writable:true}; // preserve enumerable/configurable, never call setter
          };
          const receiver=plan('instance',instance), sessionSlot=plan('session',session);
          __wireDefine(host,'instance',receiver);
          __wireDefine(host,'session',sessionSlot);
        },`
            : ''
        }
        timer(text,names) {
          for(let i=0;i<names.length;i++) {
            const name=names[i]; if(!hasOwn(bindings,name)) bindings[name]=host[name];
          }
          ${borrowedXf000 ? '' : 'host.instance=instance; host.session=session;'}
          if(hasOwn(bindings,'instance')) bindings.instance=instance;
          if(hasOwn(bindings,'session')) bindings.session=session;
          entering=true;
          try {return call(runTimer,host,[scope,text]);}
          finally {entering=false;}
        },
        result:()=>__hostRuntimeSnapshot(),
        returnCode:${borrowedXf000 ? '__writeOwnerCloseCode' : "()=>__putHostMapKey(instance.returnMap,'RETURN_CODE','99')"},
        removeMessage:()=>__deleteHostMapKey(${borrowedXf000 ? '__borrowedMaps().returnMap' : 'instance.returnMap'},'RETURN_MESSAGE'),
        returnToMenu:()=>__putHostMapKey(${borrowedXf000 ? '__borrowedMaps().returnMap' : 'instance.returnMap'},'RETURN_TO','MENU'),
        ${borrowedXf000 ? "consoleBeforeStartExit:()=>__putHostMapKey(__borrowedMaps().returnMap,'RETURN_CODE','01')," : ''}
        errorReader:()=>__readGuestError,
      };
      return (method,...args)=>call(owner[method],owner,args);
    })
  `;
}

export type InitialReturnEdits = { put: Record<string, unknown>; remove: string[] };

// Pin the construction receiver and binding; changing guest properties cannot
// turn a Session operator, or a forged object, into a manual operator.
const borrowedOperatorBinding = (workspaceReplay: boolean, publicRaw: boolean) => `
    const __operatorToken={}, __operatorBindings=new WeakMap();
    const __borrowedRequest=value=>__adapterBridge(__borrowedXf000,()=>__hostWireJSON(value),__nativeParse);
    const __makeBorrowedOperator=(receiver,operation,table)=>{
      ${
        workspaceReplay
          ? `if(receiver==='owner' && table===undefined && __sqlReplay.has(operation))
        return new TableOperator(__operatorToken,{receiver,operation:__sqlReplay.operation(operation),tableId:__sqlReplay.table(operation),form:{kind:'sql',text:operation}});`
          : ''
      }
      const form=table===undefined ? {kind:'sql',text:String(operation)} : {kind:'named',operation:String(operation),tableId:String(table)};
      const binding=__borrowedRequest({action:'construct',request:{receiver,form}});
      return binding===null ? null : new TableOperator(__operatorToken,{...binding,form});
    };
    const __executeBorrowedOperator=op=>{
      const binding=__weakMapGet(__operatorBindings,op);
      if(!binding) __transportRefusal('Unregistered TableOperator');
      const receiver=binding.receiver;
      ${
        workspaceReplay
          ? `if(receiver==='owner' && __sqlReplay.has(op.sqlText))
        return __sqlReplay.execute(op,false,{operation:binding.operation,table:binding.tableId,sqlConstructor:binding.form.kind==='sql'});`
          : ''
      }
      const request=__adapterWire(()=>{
        const {keys,order,fields,distinct,additionalWhere,values}=__operatorPayload(op);
        const sqlText=op.sqlText;
        ${
          publicRaw
            ? ''
            : `if(sqlText!=='' && (binding.form.kind!=='sql' || binding.form.text!==sqlText))
          __transportRefusal('Unported borrowed TableOperator SQL replacement');`
        }
        return {operation:binding.operation,table:binding.tableId,sqlConstructor:binding.form.kind==='sql',keys,order,fields,distinct,additionalWhere,values,sqlText};
      });
      return __borrowedRequest({action:'execute',receiver,request});
    };`;

// Inspect owned data slots only. In particular, preflight and final close must
// not call a guest Map getter, a method override or an authored toString.
const borrowedXf000Routing = `
    const __borrowedMaps=(adopting=false)=>{
      const own=__wireDescriptor, parm=own(instance,'parmMap'), ret=own(instance,'returnMap');
      if(!parm || !__wireHasOwn(parm,'value') || !__isScriptMap(parm.value))
        __transportRefusal('Expected registered parameter and return Map slots: parmMap must be a Map in an owned data slot');
      if(!ret || !__wireHasOwn(ret,'value') || !__isScriptMap(ret.value))
        __transportRefusal('Expected registered parameter and return Map slots: returnMap must be a Map in an owned data slot');
      if(adopting && !ret.writable) __transportRefusal('returnMap slot is not writable');
      return {parmMap:parm.value,returnMap:ret.value};
    };
    const __routeBorrowedReturn=()=>{
      const {returnMap}=__borrowedMaps();
      const data=__mapBacking(returnMap);
      const route=__wireDescriptor(data,'RETURN_TO')?.value;
      if(route!=null) {
        const target=__transportText(route), functionId=__borrowedFunctionId;
        if(target===functionId) __deleteHostMapKey(returnMap,'RETURN_TO');
        else if(target!=='') {
          if(target==='MENU') __putHostMapKey(returnMap,'RETURN_TO','MENU');
          __borrowedRequest({action:'routeClose'});
        }
      }
      // Read the adopted Map after routing (which can have written 99).
      if(__wireDescriptor(data,'RETURN_CODE')?.value==='99') __borrowedRequest({action:'latch'});
    };`;

export function scriptHostEnvironment(
  functionId: string,
  methods: string[],
  parameters: Record<string, unknown> = {},
  functionType = 'XF000',
  transfer?: MapTransfer,
  initialReturn?: InitialReturnEdits,
  privateOwnerClose = false,
  borrowedXf000 = false,
  aggregateLoadCancel = false,
  ownerEvaluator = false,
  strictSessionApi = false,
  ownerlessLogin = false,
  independentSessionOperators = false,
  workspaceReplay = false,
  publicRaw = false,
  sessionTableCopy = false,
): string {
  return `
    ${guestExtractionBootstrap}
    ${fieldEnvironment}
    // The display value behaves like a boxed Java string; only identity in this
    // private map can replay its host plan. Coercion, copying or edits lose trust.
    const __sqlReplay=(()=>{
      const evaluator=globalThis.__mintEvaluatorSql, named=globalThis.__mintNamedSql;
      ${
        independentSessionOperators
          ? `const independent=globalThis.__mintIndependentOperator;
      delete globalThis.__mintIndependentOperator;`
          : ''
      }
      delete globalThis.__mintEvaluatorSql; delete globalThis.__mintNamedSql;
      const plans=new WeakMap(), get=plans.get.bind(plans), set=plans.set.bind(plans);
      const Box=String, freeze=Object.freeze, parse=JSON.parse, stringify=JSON.stringify, keys=Object.keys;
      const unbox=Function.call.bind(String.prototype.valueOf);
      const wrap=info=>{
        if(info==='') return '';
        const value=freeze(new Box(info[0]));
        set(value,info);
        return value;
      };
      return freeze({
        evaluator:request=>wrap(evaluator(stringify(request),'')),
        named:(request,display)=>wrap(named(stringify(request),display)),
        has:value=>!!get(value),
        display:value=>get(value)?.[0],
        transfer:value=>get(value)?unbox(value):value,
        operation:value=>get(value)?.[1],
        table:value=>get(value)?.[2],
        ${independentSessionOperators ? "independent:request=>wrap(independent(__hostWireJSON(request),''))," : ''}
        execute:(op,independent=false,binding=op)=>{
          const info=get(op.sqlText);
          if(!info) throw Error('TableOperator SQL: 診断SQLがありません。');
          return parse(info[3](Box(binding.operation),Box(binding.table),binding.sqlConstructor?1:0,
            typeof op.additionalWhere==='string'?op.additionalWhere.length:0,
            typeof op.order==='string'?op.order.length:0,op.keys.length,keys(op.values).length,independent?1:0));
        },
      });
    })();
    const __evaluatorHasOwner = ${ownerEvaluator};
    ${evaluatorEnvironment}
    let __deniedFieldBindings=Object.create(null);
    const __deniedFieldGlobals=new Map();
    ${
      borrowedXf000
        ? `const [__deniedFieldError,__deniedFieldMessage]=(()=>{
      const errors=new WeakMap(), NativeError=Error;
      const set=WeakMap.prototype.set.bind(errors), get=WeakMap.prototype.get.bind(errors);
      return [message=>{const error=new NativeError(message);set(error,message);return error;},get];
    })();`
        : 'const __deniedFieldError=message=>new Error(message);'
    }
    function __setDeniedFieldBindings(fields) {
      __wireMapItems(__deniedFieldGlobals,(descriptor,id)=>{
        if(descriptor) Object.defineProperty(globalThis,id,descriptor); else delete globalThis[id];
      });
      __deniedFieldGlobals.clear(); __deniedFieldBindings=fields;
      const pairs=Object.entries(fields);
      for(let i=0;i<pairs.length;i++) {
        const id=pairs[i][0], message=pairs[i][1];
        __mapSet(__deniedFieldGlobals,id,Object.getOwnPropertyDescriptor(globalThis,id));
        Object.defineProperty(globalThis,id,{configurable:true,get(){throw __deniedFieldError(message);},set(){throw __deniedFieldError(message);}});
      }
    }
    function __guardFieldBinding(id) {
      if(Object.hasOwn(__deniedFieldBindings,id)) throw __deniedFieldError(__deniedFieldBindings[id]);
    }
    String.prototype.equalsIgnoreCase = function(value) { return String(this).toLowerCase() === String(value).toLowerCase(); };
    // SQL keeps invalid Dates as text, unlike public JSON. Never invoke guest Date hooks.
    const __operatorDate=(()=>{
      const getTime=__method(Date.prototype.getTime), iso=__method(Date.prototype.toISOString);
      return value=>{
        if(value===null || typeof value!=='object') return undefined;
        let time;
        try { time=getTime(value); } catch { return undefined; }
        return Number.isFinite(time)?iso(value):'Invalid Date';
      };
    })();
    const __operatorAtom=value=> {
      const date=__operatorDate(value);
      if(date!==undefined) return date;
      if(value instanceof LongBox || value instanceof DecimalBox) return value.toString();
      if(value instanceof NativeClob) { value.check();return value.text_; }
      if(value instanceof XFByteArray) value=value.getInternalValue();
      if(value instanceof NativeBlob) { value.check();value=value.bytes_; }
      return value instanceof NativeByteArray ? __bytesToWire(value) : value;
    };
    const __operatorPayload=op=>({...op,keys:__arrayMap(op.keys,key=>({...key,value:__operatorAtom(key.value)})),values:__wireEntryMap(op.values,value=>__operatorAtom(value))});
    const __operatorRows=rows=>__arrayMap(rows,row=>__wireEntryMap(row,(value,key)=>{
      if(value && typeof value==='object' && typeof value.$xteaDecimal==='string')return new DecimalBox(value.$xteaDecimal);
      if(value && typeof value==='object' && typeof value.$xteaNativeClob==='string')return new NativeClob(value.$xteaNativeClob);
      if(value && typeof value==='object' && typeof value.$xteaNativeBytes==='string' && __arrayIncludes(['blob','bytes'],value.kind)) {
        const bytes=__bytesFromWire(value.$xteaNativeBytes);return value.kind==='blob'?new NativeBlob(bytes):bytes;
      }
      return value;
    }));
    ${borrowedXf000 ? borrowedOperatorBinding(workspaceReplay, publicRaw) : ''}
    ${ownerlessLogin ? 'const __loginOperatorToken={};' : ''}
    ${
      independentSessionOperators
        ? `
    const __sessionOperators=(()=>{
      const token={}, bindings=new WeakMap();
      const [guard,construct,execute]=['__guardIndependentOperator','__constructIndependentOperator','__executeIndependentOperator'].map(name=>{
        const bridge=globalThis[name]; delete globalThis[name]; return bridge;
      });
      const bindingOf=op=>__weakMapGet(bindings,op);
      const payload=(op,binding)=>{
        const {keys,order,fields,distinct,additionalWhere,values,sqlText}=__operatorPayload(op);
        return {...binding,keys,order,fields,distinct,additionalWhere,values,sqlText};
      };
      return Object.freeze({
        make(operation,table) {
          guard();
          const sqlConstructor=table===undefined;
          if(sqlConstructor && __sqlReplay.has(operation))
            return new TableOperator(token,{operation:__sqlReplay.operation(operation),table:__sqlReplay.table(operation),sqlConstructor,sqlText:operation});
          const form=sqlConstructor ? {kind:'sql',text:__wireString(operation)} : {kind:'named',operation:__wireString(operation),tableId:__wireString(table)};
          const binding=__adapterBridge(construct,()=>__hostWireJSON(form),__nativeParse);
          return binding===null ? null : new TableOperator(token,{operation:binding.operation,table:binding.tableId,sqlConstructor,sqlText:sqlConstructor?form.text:''});
        },
        has:op=>!!bindingOf(op),
        init(op,key,value) {
          if(key!==token) return false;
          const {sqlText,...binding}=value;
          __weakMapSet(bindings,op,binding);
          op.operation=binding.operation; op.table=binding.table;
          op.sqlConstructor=binding.sqlConstructor; op.sqlText=sqlText;
          return true;
        },
        execute(op) {
          guard(); const binding=bindingOf(op);
          if(!binding) __transportRefusal('Unregistered Session TableOperator');
          return __sqlReplay.has(op.sqlText) ? __sqlReplay.execute(op,true,binding) :
            __adapterBridge(execute,()=>__hostWireJSON(payload(op,binding)),__nativeParse);
        },
        mint(op) {
          guard(); const binding=bindingOf(op);
          if(!binding) __transportRefusal('Unregistered Session TableOperator');
          return __sqlReplay.independent(__adapterWire(()=>payload(op,binding)));
        },
      });
    })();`
        : ''
    }
    class TableOperator {
      constructor(operation, table) {
        ${independentSessionOperators ? 'if(!__sessionOperators.init(this,operation,table)) {' : ''}
        ${
          borrowedXf000
            ? `if(operation!==__operatorToken) __transportRefusal('Use the registered TableOperator factory');
        __weakMapSet(__operatorBindings,this,table);
        this.operation=table.operation; this.table=table.tableId;
        this.sqlConstructor=table.form.kind==='sql'; this.sqlText=this.sqlConstructor?table.form.text:'';`
            : ownerlessLogin
              ? `if(operation!==__loginOperatorToken) __transportRefusal('Use the Session TableOperator factory');
        this.operation=table.operation; this.table=table.tableId;
        this.sqlConstructor=table.form.kind==='sql'; this.sqlText=this.sqlConstructor?table.form.text:'';`
              : `this.sqlConstructor=table===undefined; this.sqlText=''; if (table === undefined) { this.sqlText=__sqlReplay.has(operation)?operation:String(operation); if(__sqlReplay.has(operation)){this.operation=__sqlReplay.operation(operation);this.table=__sqlReplay.table(operation);}else{ const kind=/^\\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\\b/i.exec(this.sqlText)?.[1]?.toLowerCase(); if (!kind) throw new Error('TableOperator SQL: 操作種別が不正です。'); const parsed=/\\b(?:FROM|INTO|UPDATE)\\s+([\\w]+)/i.exec(this.sqlText); this.operation=kind==='select' && /^\\s*SELECT COUNT\\(\\*\\)/i.test(this.sqlText)?'Count':kind==='with'?'Select':kind; this.table=['insert','update','delete'].includes(kind) ? JSON.parse(__table(JSON.stringify({operation:kind,table:'',keys:[],order:'',fields:'',distinct:false,sqlText:this.sqlText,sqlConstructor:true,resolveTable:true}))) : parsed?.[1] ?? ''; }} else { this.operation=operation; this.table=table; }`
        }
        ${independentSessionOperators ? '}' : ''}
        this.keys=[]; this.additionalWhere=''; this.values=Object.create(null); this.order=''; this.fields=''; this.distinct=false; this.rows=null; this.index=-1; this.found=false;
      }
      addKeyValue(...args) {
        this.sqlText='';
        if (args.length === 2) this.keys.push({field:String(args[0]),value:args[1] instanceof LongBox?args[1].toString():args[1],prefix:this.keys.length ? 'AND' : '',postfix:''});
        else if (args.length === 4) this.keys.push({prefix:String(args[0]),field:String(args[1]),value:args[2] instanceof LongBox?args[2].toString():args[2],postfix:String(args[3])});
        else throw new Error('addKeyValueは2個または4個の引数で指定してください。');
      }
      setValueOf(key,value) { this.sqlText=''; this.values[key]=value instanceof LongBox?value.toString():value; }
      addValue(key,value) { this.setValueOf(key,value); }
      setOrderBy(value) { ${borrowedXf000 ? "const order=String(value); __borrowedRequest({action:'order',length:order.length});this.sqlText='';this.order=order;" : "this.sqlText=''; this.order=String(value);"} }
      setSelectFields(value) { this.sqlText=''; this.fields=String(value); this.distinct=false; }
      setDistinctFields(value) { this.sqlText=''; this.fields=String(value); this.distinct=true; }
      addWhere(value) { this.additionalWhere=String(value); }
      setSqlText(value) { ${borrowedXf000 && !publicRaw ? `if(${independentSessionOperators ? '!__sessionOperators.has(this) && ' : ''}${workspaceReplay ? '!__sqlReplay.has(value)' : 'true'}) __transportRefusal('Unported borrowed TableOperator SQL replacement');` : ''} this.sqlText=__sqlReplay.has(value)?value:String(value); }
      getSqlText() {
        if (this.sqlText) return this.sqlText;
        ${independentSessionOperators ? 'if(__sessionOperators.has(this)) return __sessionOperators.mint(this);' : ''}
        ${
          borrowedXf000
            ? workspaceReplay
              ? `
        const binding=__weakMapGet(__operatorBindings,this);
        if(!binding || binding.receiver!=='owner') __transportRefusal('Unregistered TableOperator');
        return __sqlReplay.named(__adapterWire(()=>({...__operatorPayload(this),operation:binding.operation,table:binding.tableId,sqlConstructor:binding.form.kind==='sql'})), '');`
              : "__transportRefusal('Unported borrowed TableOperator SQL replay');"
            : ''
        }
        if (__arrayIncludes(['insert','update','delete'],String(this.operation).toLowerCase()))
          return __sqlReplay.named(__adapterWire(()=>__operatorPayload(this)),'');
        const column=this.operation.toLowerCase()==='count'?'count(*)':this.fields?(this.distinct?'distinct ':'')+this.fields:'*';
        const keys=__arrayMap(this.keys,k=>{
          const value=__operatorAtom(k.value);
          const comparison=/(?:<=|>=|<>|!=|=|<|>|\\bLIKE)\\s*$/i.exec(k.field);
          const operator=comparison?.[0].trim() ?? '=';
          const condition=value===null && (operator==='=' || operator==='<>' || operator==='!=')
            ? k.field.slice(0,comparison?.index ?? k.field.length).trimEnd()+(operator==='='?' IS NULL':' IS NOT NULL')
            : k.field+(comparison?'':' =')+' '+(value===null?'NULL':"'"+String(value).replaceAll("'","''")+"'");
          return k.prefix+' '+condition+' '+k.postfix;
        }).join(' ');
        const display='select '+column+' from '+this.table+(keys||this.additionalWhere?' where '+[keys,this.additionalWhere].filter(Boolean).join(' AND '):'')+(this.order?' order by '+this.order:'');
        return __sqlReplay.named(__adapterWire(()=>__operatorPayload(this)),display);
      }
      execute() { const result=${independentSessionOperators ? '__sessionOperators.has(this)?__sessionOperators.execute(this):' : ''}${borrowedXf000 ? '__executeBorrowedOperator(this)' : '__sqlReplay.has(this.sqlText)?__sqlReplay.execute(this):__adapterBridge(__table,()=>__hostWireJSON(__operatorPayload(this)),__nativeParse)'}; if (Array.isArray(result)) { this.rows=__adapterWire(()=>__operatorRows(result)); this.index=-1; return result.length; } return result; }
      next() { if (String(this.operation).toLowerCase() !== 'select') return false; if (!this.rows || !this.found) this.execute(); if (!this.rows) return false; this.index=Math.min(this.index+1,this.rows.length); if (this.index<this.rows.length) this.found=true; return this.index < this.rows.length; }
      previous() { if (!this.rows) return false; this.index=Math.max(-1,this.index-1); return this.index >= 0 && this.index < this.rows.length; }
      resetCursor() { this.index=-1; }
      setCursorAt(index) { if (this.rows) this.index=Number.isInteger(index)?index:-1; }
      hasValueOf(table,key) { return String(table)===String(this.table) && !!this.rows && this.rows.length>0 && Object.hasOwn(this.rows[0],key); }
      getValueOf(key) { if (!this.rows) return ''; const row=this.rows?.[this.index]; if (!row) return null; if (!Object.hasOwn(row,key)) throw new Error('取得結果に項目がありません: '+key); return row[key]; }
      getRowCount() { return this.rows?.length ?? 0; }
    }

    ${mapEnvironment}
    const __variants = new ScriptMap();
    const __functionType = ${JSON.stringify(functionType)};
    ${borrowedXf000 ? `const __borrowedFunctionId=${JSON.stringify(functionId)};` : ''}
    // XF100/XF110 main cache their first successful Internal Script. XF110 SubList
    // evaluates fresh text (XF110_SubList:2732–2745); XF300 caches one
    // per detail tab, but not for the header. All evaluations use the current VM/bindings.
    const __dynamicEval=eval;
    let __reportFieldBindings = null;
    let __reportEvaluator = null;
    let __dynamicBatchEditing = false;
    let __dynamicCancel = false;
    let __dynamicDepth = 0;
    // The host selects/assembles the program and owns the first-success cache.
    // This relay only runs the returned payload and reports successful evaluation.
    const __runDynamicScript = (text) => {
      if (__dynamicDepth===0) __dynamicCancel=false;
      __dynamicDepth++;
      try {
        let token;
        try {
          const program=JSON.parse(__dynamicProgram(JSON.stringify(String(text))));
          if(program===null) return;
          token=Object.hasOwn(program,'token') ? program.token : undefined;
          const value=Object.hasOwn(program,'binding') ? __reportEvaluator(program.binding,program.text,program.names) : __dynamicEval(program.text);
          if(token!==undefined) __dynamicProgram(String(token));
          return value;
        } catch (error) {
          if(token!==undefined) __dynamicProgram(String(-token));
          // Ordinary ScriptException is swallowed by the Driver. A Web cancellation must
          // propagate through *all* nested dynamic calls to unwind the owning invocation.
          if (__dynamicCancel) throw error;
          if (__functionType==='XF000') __xteaControl('status',String(error));
        }
      } finally {
        if (--__dynamicDepth===0) __dynamicCancel=false;
      }
    };
    // JSON's numeric channel cannot represent Java Long beyond 2^53. Keep the
    // envelope on the wire and restore a native exact integer inside QuickJS.
    // Nashorn's boxed java.lang.Long retains its exact toString()/Map identity, but
    // arithmetic with JS Number operands uses numeric coercion (Double precision).
    // A native bigint changes +, / and typeof across the safe-integer boundary.
    class LongBox {
      #brand;
      static branded(value) { return !!value && typeof value==='object' && #brand in value; }
      constructor(text) { this.text=text; if(new.target===LongBox) __wrapJsonLong.brand(this); }
      toString() { return this.text; }
      valueOf() { return Number(this.text); }
      [Symbol.toPrimitive](hint) { return hint==='string' ? this.text : Number(this.text); }
    }
    // DECIMAL keeps its JDBC text for exact writes/String(), while script
    // arithmetic and JSON use the one ECMAScript Number representation.
    class DecimalBox extends LongBox {
      #brand;
      static branded(value) { return !!value && typeof value==='object' && #brand in value; }
      toJSON() { return Number(this.text); }
    }
    const __decodeLong = (()=>{
      const isArray=Array.isArray, keys=Object.keys, own=Object.getOwnPropertyDescriptor,
        exec=Function.prototype.call.bind(RegExp.prototype.exec), integer=BigInt;
      return (_key,value)=>{
        if(!value || typeof value!=='object' || isArray(value) || keys(value).length!==1) return value;
        const text=own(value,'$xteaLong')?.value;
        if(typeof text!=='string' || !exec(/^-?(?:0|[1-9]\\d*)$/,text)) return value;
        const n=integer(text);
        return n>=-9223372036854775808n && n<=9223372036854775807n?new LongBox(text):value;
      };
    })();
    const __encodeLong = function(key,value) {
      // JSON.stringify calls toJSON before the replacer. The trusted transport
      // needs the exact DECIMAL text; guest JSON.stringify still emits a number.
      // Read the data descriptor, not the property (do not replay accessors).
      const original=Object.getOwnPropertyDescriptor(this,key)?.value;
      if(__isDecimalBox(original)) return original.text;
      return __isLongBox(value) ? {$xteaLong:value.text} :
        __isNativeByteArray(value) ? {$xteaBytes:__bytesToWire(value)} :
        __isXFByteArray(value) ? {$xteaByteArray:true} : __isNativeBlob(value) ? {$xteaBlob:true} : __isNativeClob(value) ? {$xteaClob:true} : value;
    };
    const __parse = text => __nativeParse(text,__decodeLong);
    // Decode public envelopes only when there is no matching graph alias.
    const __decodePublicValue=(key,value)=>{
      if(value===null || typeof value!=='object') return value;
      const decoded=__decodeLong(key,value);
      if(decoded!==value) return decoded;
      const pairs=__wireEntries(value);
      for(let i=0;i<pairs.length;i++) __wireDefine(value,pairs[i][0],{__proto__:null,value:__decodePublicValue(pairs[i][0],pairs[i][1]),enumerable:true,writable:true,configurable:true});
      return value;
    };
    const __stringify = value => __nativeStringify(value,__encodeLong);
    const __transportRefusal = __refuseGuestTransport;
    const __encodeJavaString=${
      methods.includes('__encodeJavaString')
        ? `(text,charset)=>{
      const reply=__adapterBridge(__session,()=>__hostWireJSON({name:'__encodeJavaString',args:[text,charset]}),__nativeParse);
      if(reply.unsupported) throw __javaImports().exception('UnsupportedEncodingException','Unknown charset: '+charset);
      return __bytesFromWire(reply.bytes);
    }`
        : 'undefined'
    };
    ${javaImportsEnvironment}
    const __jsonCompatibilityRefusal = __transportRefusal;
    ${exactLongJsonEnvironment()}
    const __approvedStringify=globalThis.JSON.stringify;
    // Adapter-specific refusals (dialogs, field transfer and Evaluator wire)
    // latch before guest catch, without inspecting an arbitrary thrown value.
    const __markAdapterRefusal = __adapterRefusal;
    const __adapterWire = materialize => {
      try { return materialize(); }
      catch(error) {
        const {message}=__nativeParse(__readGuestError(error));
        __markAdapterRefusal?.(message);
        throw error;
      }
    };
    const __refuseAdapter = message => {
      __markAdapterRefusal?.(message);
      throw Error(message);
    };
    const __adapterBridge = (host, encode, decode) => {
      const response=host(__adapterWire(encode));
      return __adapterWire(()=>decode(response));
    };
    const __assertTransportObject = (()=>{
      const prototypeOf=Object.getPrototypeOf;
      return value=>{
        if(value===null || (typeof value!=='object' && typeof value!=='function')) return;
        for(let object=value;object!==null;object=prototypeOf(object))
          if(__isGuestProxy(object)) __transportRefusal('Proxy');
      };
    })();
    const __isLongBox=LongBox.branded, __isDecimalBox=DecimalBox.branded;
    const __isNativeByteArray=NativeByteArray.branded, __isXFByteArray=XFByteArray.branded,
      __isNativeBlob=NativeBlob.branded, __isNativeClob=NativeClob.branded, __isScriptField=ScriptField.branded;
    const [__assertOrdinaryStore,__mapBacking,__mapTransferBacking,__mapExtraSize,__deleteHostMapKey,__putHostMapKey,__transportDate,__newTransportDate,__updateTransportDate] = (()=>{
      const prototypeOf=Object.getPrototypeOf, own=Object.getOwnPropertyDescriptor,
        hasOwn=Object.hasOwn, isArray=Array.isArray, define=Object.defineProperty,
        remove=Reflect.deleteProperty, apply=Reflect.apply;
      const objectPrototype=Object.prototype, arrayPrototype=Array.prototype;
      const NativeDate=Date, datePrototype=Date.prototype, getTime=Date.prototype.getTime, setTime=Date.prototype.setTime, iso=Date.prototype.toISOString, parseDate=Date.parse;
      const finite=Number.isFinite, safeInteger=Number.isSafeInteger;
      const ordinary=value=>{
        if(value===null || typeof value!=='object') __transportRefusal('Map storage');
        __assertTransportObject(value);
        const prototype=prototypeOf(value);
        if(isArray(value) ? prototype!==arrayPrototype && prototype!==null : prototype!==objectPrototype && prototype!==null)
          __transportRefusal('Map storage / unsupported object');
        return value;
      };
      const storage=(owner,key)=>{
        const descriptor=own(owner,key);
        if(!descriptor || !hasOwn(descriptor,'value')) __transportRefusal('Map storage accessor');
        __assertTransportObject(descriptor.value);
        return descriptor.value;
      };
      const backing=map=>{
        __assertTransportObject(map);
        const data=storage(map,'data'), extra=storage(map,'extra'), allocated=__allocatedMapBacking(map);
        if(!allocated || data!==allocated.data || extra!==allocated.extra)
          __transportRefusal('Map storage replacement');
        const entries=storage(extra,'entries');
        if(entries!==allocated.entries) __transportRefusal('Map storage replacement');
        ordinary(data);
        ordinary(entries);
        return allocated;
      };
      const advance=map=>{
        const epoch=own(map,'version');
        if(!epoch || !hasOwn(epoch,'value') || !safeInteger(epoch.value) || epoch.value<0 || !epoch.writable)
          __transportRefusal('Map structural epoch');
        define(map,'version',{__proto__:null,value:epoch.value+1});
      };
      const deleteKey=(map,key)=>{
        const object=backing(map).data;
        if(!own(object,key)) return;
        if(!remove(object,key)) __transportRefusal('Map key cannot be removed');
        advance(map);
      };
      const putKey=(map,key,value)=>{
        const object=backing(map).data;
        if(!own(object,key)) advance(map);
        define(object,key,{__proto__:null,value,writable:true,configurable:true,enumerable:true});
      };
      const date=value=>{
        __assertTransportObject(value);
        if(prototypeOf(value)!==datePrototype) return undefined;
        let time;
        try {time=apply(getTime,value,[]);} catch {__transportRefusal('Date');}
        return finite(time)?apply(iso,value,[]):null;
      };
      const milliseconds=text=>text===null?NaN:parseDate(text);
      const updateDate=(value,text)=>{
        __assertTransportObject(value);
        try { apply(setTime,value,[milliseconds(text)]); }
        catch { __transportRefusal('Transferred Date identity'); }
      };
      const transferBacking=map=>{
        const store=backing(map);
        if(own(store.entries,'length').value) __transportRefusal('Map key cannot be serialized: runtime arguments/returns require string keys');
        return store.data;
      };
      return [ordinary,map=>backing(map).data,transferBacking,map=>own(backing(map).entries,'length').value,
        deleteKey,putKey,date,text=>new NativeDate(milliseconds(text)),updateDate];
    })();
    const __transportText = value => {
      const type=typeof value;
      if(type!=='string' && type!=='number' && type!=='boolean' && type!=='bigint') __transportRefusal('文字列');
      return __wireString(value);
    };
    const __snapshotField = (()=>{
      const snapshot=Function.prototype.call.bind(ScriptField.prototype.toJSON);
      return (field,origin)=>{
        if(__functionType==='XF310' && !__jsonUnchanged(__approvedStringify)) __transportRefusal('JSON.stringify');
        __assertTransportObject(field);
        const value=snapshot(field);
        const texts=[value.warning,value.error,value.color];
        for (let i=0;i<texts.length;i++) {
          const text=texts[i];
          __assertTransportObject(text);
          if(text!=null && typeof text!=='string') __transportRefusal('文字列');
        }
        if(origin) value.ruleAssigned=field.ruleAssigned;
        return value;
      };
    })();
    // Native stringify only sees arrays/records created here, without inherited
    // toJSON or accessors. Never reflect on a script-created Proxy.
    const __hostWireJSON = (()=>{
      const own=Object.getOwnPropertyDescriptors, keys=Object.keys, create=Object.create,
        define=Object.defineProperty, setPrototypeOf=Object.setPrototypeOf, array=Array.isArray;
      const hasOwn=Object.hasOwn, descriptor=Object.getOwnPropertyDescriptor, arrayPrototype=Array.prototype;
      const NativeSet=Set, {has,add,delete:remove}=Set.prototype, apply=Reflect.apply;
      // QuickJS's native stringifier maintains an internal array of ancestors.
      // Its first indexed write can call a guest setter even on a clean input.
      const encode=(value)=>{
        if(value===null || typeof value!=='object') return __nativeStringify(value);
        if(array(value)) {
          let text='[';
          for(let i=0;i<value.length;i++) text+=(i===0?'':',')+(encode(value[i])??'null');
          return text+']';
        }
        let text='{', separator='';
        const names=keys(value);
        for(let i=0;i<names.length;i++) {
          const key=names[i], encoded=encode(value[key]);
          if(encoded===undefined) continue;
          text+=separator+__nativeStringify(key)+':'+encoded;
          separator=',';
        }
        return text+'}';
      };
      return value=>{
        const seen=new NativeSet();
        const clone=(value)=>{
          if(value===null || typeof value!=='object') {
            const type=typeof value;
            if(type==='function' || type==='symbol' || type==='bigint') __transportRefusal('JSON');
            return value;
          }
          __assertTransportObject(value);
          if(apply(has,seen,[value])) __refuseMapCycle('JSON');
          apply(add,seen,[value]);
          const descriptors=own(value), result=array(value)?setPrototypeOf([],null):create(null);
          if(array(value)) result.length=descriptors.length.value;
          const names=keys(descriptors);
          for(let i=0;i<names.length;i++) {
            const key=names[i], descriptor=descriptors[key];
            if(!descriptor.enumerable) continue;
            if(!hasOwn(descriptor,'value')) __transportRefusal('アクセサー');
            define(result,key,{__proto__:null,value:clone(descriptor.value),enumerable:true});
          }
          apply(remove,seen,[value]);
          return result;
        };
        const wire=clone(value);
        return descriptor(arrayPrototype,'0') ? encode(wire) : __nativeStringify(wire);
      };
    })();
    const __wireJSON=__hostWireJSON;
    const __hostMapValues = (()=>{
      const entries=Object.entries, isArray=Array.isArray, own=Object.getOwnPropertyDescriptor;
      const apply=Reflect.apply, define=Object.defineProperty, make=Object.create, setPrototypeOf=Object.setPrototypeOf;
      const NativeSet=Set, {has,add,delete:remove}=Set.prototype;
      const boxed=[Number.prototype.valueOf,String.prototype.valueOf,Boolean.prototype.valueOf];
      const boxedPrototypes=[Number.prototype,String.prototype,Boolean.prototype], prototypeOf=Object.getPrototypeOf;
      return map=>{
        const seen=new NativeSet();
        const convert=(value,path)=>{
          __assertTransportObject(value);
          __validateMapValue(value,path);
          if(value===null || typeof value!=='object') return value;
          if(__isDecimalBox(value)) return __transportText(value.text);
          if(__isLongBox(value)) return {$xteaLong:__transportText(value.text)};
          if(__isNativeByteArray(value)) return {$xteaBytes:__bytesToWire(value)};
          if(__isXFByteArray(value)) return {$xteaByteArray:true};
          if(__isNativeBlob(value)) return {$xteaBlob:true};
          if(__isNativeClob(value)) return {$xteaClob:true};
          if(__isScriptField(value)) return convert(__snapshotField(value,false),path);
          const date=__transportDate(value);
          if(date!==undefined) return date;
          const prototype=prototypeOf(value);
          for(let i=0;i<boxed.length;i++) if(prototype===boxedPrototypes[i]) {
            try {return apply(boxed[i],value,[]);} catch {__transportRefusal('boxed scalar');}
          }
          if(apply(has,seen,[value])) __refuseMapCycle(path);
          apply(add,seen,[value]);
          const source=__isScriptMap(value)?__mapTransferBacking(value):__assertOrdinaryStore(value);
          const pairs=entries(source), result=isArray(source)?setPrototypeOf([],null):make(null);
          if(isArray(source)) result.length=own(source,'length').value;
          for(let i=0;i<pairs.length;i++) {
            const key=pairs[i][0];
            define(result,key,{__proto__:null,value:convert(pairs[i][1],path+'.'+key),enumerable:true});
          }
          apply(remove,seen,[value]);
          return result;
        };
        // Keep the existing Map validation pass before materializing its wire
        // values. Neither pass dispatches arbitrary toJSON methods.
        __assertTransportObject(map);
        if (__isScriptMap(map)) convert(map,'');
        return convert(map,'');
      };
    })();
    const __hostMapJSON=map=>__hostWireJSON(__hostMapValues(map));
    const __hostRuntimeSnapshot = () => {
      ${borrowedXf000 ? 'const maps=__borrowedMaps();' : 'const maps=instance;'}
      return __hostWireJSON({
        graph:__exportGraph(maps.parmMap,maps.returnMap${borrowedXf000 ? ',true' : ''}),
        parameters:__hostMapValues(maps.parmMap),
        returnMap:__hostMapValues(maps.returnMap),
      });
    };
    const __mapNonce=${JSON.stringify(randomUUID())};
    ${mapTransferEnvironment}
    const __incomingGraph=__nativeParse(${JSON.stringify(JSON.stringify(transfer ?? null))});
    const __callWireOwner=__incomingGraph?.callWire===true;
    __restoreGraph(__incomingGraph);
    ${
      ownerlessLogin
        ? ''
        : `const __parameterMap=__restoreMapObject(__nativeParse(${JSON.stringify(JSON.stringify(parameters))}),__incomingGraph,'parameters');
    const __parameters=__mapBacking(__parameterMap);`
    }
    // The borrowed adapter supplies its control kind separately from the
    // argument payload; guest JSON hooks cannot choose an owner operation.
    // Asyncify must drain before the VM can be disposed. A private null
    // response means the host has armed an uncatchable QuickJS interrupt.
    // Hit its loop poll here, before any guest catch/finally can run. All
    // normal control responses (including business null) are JSON strings.
    const __resumeControl = response => {
      if(response===null) for(;;) {}
      return response;
    };
    const __sendControl = ${
      borrowedXf000
        ? '(action,makeArgs,parse)=>__adapterBridge(wire=>__resumeControl(__control(action,wire)),()=>__hostWireJSON(makeArgs()),parse)'
        : `(action,makeArgs,parse,strict)=>__adapterBridge(wire=>__resumeControl(__control(wire)),()=>{
        const envelope={action,args:makeArgs()};
        // Checkpoints and call wire must not call guest JSON hooks.
        return strict || action==='commit' || action==='rollback' ? __hostWireJSON(envelope) : __stringify(envelope);
      },parse)`
    };
    const __controlWire = (action, makeArgs) => __sendControl(action,makeArgs,__parse);
    const __xteaControl = (action,...args) => __controlWire(action,()=>args);
    const __callControl = (action,id,parameters,returned) => {
      if(!__isScriptMap(parameters) || returned!==undefined && !__isScriptMap(returned))
        __transportRefusal('Call wire: parameters and returnMap must be registered Maps');
      return __sendControl(action,()=>{
        const graph=__exportGraph(parameters,returned??{},true);
        graph.callWire=true;
        return [id,__hostMapValues(parameters),graph];
      },__nativeParse,true);
    };
    ${
      ownerlessLogin
        ? ''
        : `
    const __initialReturn = new ScriptMap({...__parameters,RETURN_CODE:'00'});
    ${
      initialReturn
        ? `
    {
      const remove=__nativeParse(${JSON.stringify(JSON.stringify(initialReturn.remove))});
      const pairs=__wireEntries(__decodePublicValue('',__nativeParse(${JSON.stringify(JSON.stringify(initialReturn.put))})));
      for(let i=0;i<remove.length;i++) __deleteHostMapKey(__initialReturn,remove[i]);
      for(let i=0;i<pairs.length;i++) __putHostMapKey(__initialReturn,pairs[i][0],pairs[i][1]);
    }`
        : ''
    }
    const instance = {
      functionID: ${JSON.stringify(functionId)},
      parmMap: __parameterMap,
      returnMap: __initialReturn,
      getFunctionID() { return this.functionID; },
      getUserValueOf: (source) => session.getFilterValue(${JSON.stringify(functionId)},String(source)),
      setUserValueOf: (source,value) => session.setFilterValue(${JSON.stringify(functionId)},String(source),value == null ? null : String(value)),
      getParmMap() { return this.parmMap; }, getReturnMap() { return this.returnMap; },
      createTableOperator: (operation,table) => ${borrowedXf000 ? "__makeBorrowedOperator('owner',operation,table)" : 'new TableOperator(operation,table)'},
      createTableEvaluator: (table) => new TableEvaluator(table),
      cancelWithMessage: (message) => {
        try {
          ${
            aggregateLoadCancel
              ? `const text=String(message);
          if(text==='') __cancelAggregateLoad();
          else __xteaControl('cancel',text);`
              : "__xteaControl('cancel',String(message));"
          }
          // Mutate the live guest Map before returning to the script, not when
          // the frame later closes: subsequent writes/callFunction may replace it.
          // XF110 main:779–784; SubList:973–982 does not change the Map.
          if (__functionType==='XF100' || __functionType==='XF300' || (__functionType==='XF110' && !__dynamicBatchEditing) || __functionType==='XF290' || __functionType==='XF390') instance.returnMap.put('RETURN_CODE','01');
          else if (__functionType==='XF310') instance.returnMap.put('RETURN_CODE','21');
        } catch (error) { __dynamicCancel=true; throw error; }
      },
      getFieldObjectByID: (table,field) => { const id=String(table)+'_'+String(field); __guardFieldBinding(id); return __functionType==='XF000' ? null : (__reportFieldBindings && Object.hasOwn(__reportFieldBindings,id) ? __reportFieldBindings[id] : (__cells[id] ?? null)); },
      setVariant: (key,value) => { __variants.put(key,value); },
      getVariant: (key) => __variants.containsKey(key) ? __variants.get(key) : '',
      commit: () => __xteaControl('commit'), rollback: () => __xteaControl('rollback'),
      executeScript: (text,...extra) => {
        if (__functionType==='XF000' && (typeof text!=='string' || extra.length))
          __transportRefusal('XF000 executeScript requires one primitive string');
        __runDynamicScript(text);
      },
      callFunction(id) {
        const {parameters,parameterId,returned,functionId}=__adapterWire(()=>{
          ${
            borrowedXf000
              ? `if(this!==instance) __transportRefusal('Incorrect XF000 call receiver');
          const functionId=String(id), {parmMap:parameters,returnMap:returned}=__borrowedMaps(true);
          return {parameters,parameterId:__wireWeakGet(__objectIds,parameters),returned,functionId};`
              : 'const parameters=this.parmMap; return {parameters,parameterId:__wireWeakGet(__objectIds,parameters),returned:this.returnMap,functionId:String(id)};'
          }
        });
        const child=__callControl('call',functionId,parameters,returned);
        ${borrowedXf000 ? `if(child===null) __borrowedRequest({action:'dispatchCatch'}); else __adapterWire(()=>{` : ''}
        __restoreGraph(child.graph);
        // A native owner may rebind its parameter reference (XF300 key input).
        // Restore shared objects, but never copy a different Map into our retained one.
        if(!child.graph?.parametersMapId || child.graph.parametersMapId===(parameterId??__wireWeakGet(__objectIds,parameters)))
          child.graph?.parametersMapId ? __restoreMapObject(child.parameters,child.graph,'parameters') :
            __replaceMapData(parameters,__restoreMap(child.parameters,null));
        ${borrowedXf000 ? "__wireDefine(instance,'returnMap',{__proto__:null,value:__restoreMapObject(child.returnMap,child.graph,'returned')}); }); __routeBorrowedReturn();" : "this.returnMap=__restoreMapObject(child.returnMap,child.graph,'returned');"}
      },
      setProcessLog: (text) => ${
        borrowedXf000
          ? "__xteaControl('log',String(text))"
          : `typeof __processLog === 'function'
        ? __parse(__processLog(__stringify(String(text)))) : __xteaControl('log',String(text))`
      },
      setStatusMessage: (text,replace=false) => __xteaControl('status',String(text),!!replace),
    };`
    }
    ${borrowedXf000 ? borrowedXf000Routing : ''}
    ${
      privateOwnerClose
        ? `
    // Reflect only on ordinary objects allocated and registered by the adapter.
    // Rejection is a primitive result, not a guest Error, accessor or proxy trap.
    const __writeOwnerCloseCode=(()=>{
      const own=Object.getOwnPropertyDescriptor, has=Object.hasOwn, extensible=Object.isExtensible;
      const define=Object.defineProperty, proto=Object.getPrototypeOf, integer=Number.isSafeInteger;
      const plain=Object.prototype, mapProto=ScriptMap.prototype, arrayProto=Array.prototype;
      const sameSlot=(object,key,value)=>{
        const slot=own(object,key);
        return slot && has(slot,'value') && slot.value===value;
      };
      return ()=>{
        const slot=own(instance,'returnMap');
        if(!slot || !has(slot,'value')) return false;
        const map=slot.value, backing=__allocatedMapBacking(map);
        if(!backing || proto(map)!==mapProto || proto(mapProto)!==plain) return false;
        const {data,extra,entries}=backing;
        if(!sameSlot(map,'data',data) || !sameSlot(map,'extra',extra) || !sameSlot(extra,'entries',entries)) return false;
        if((proto(data)!==null && proto(data)!==plain) || (proto(entries)!==null && proto(entries)!==arrayProto)) return false;
        const code=own(data,'RETURN_CODE');
        // Never normalize an illegal descriptor into a valid one on owner close.
        if(code && (!has(code,'value') || !code.writable || !code.configurable || !code.enumerable)) return false;
        ${borrowedXf000 ? 'const {parmMap,returnMap}=__borrowedMaps(); __validateCallWire(parmMap,returnMap);' : ''}
        if(code) define(data,'RETURN_CODE',{__proto__:null,value:'99'});
        else {
          const epoch=own(map,'version');
          if(!extensible(data) || !epoch || !has(epoch,'value') || !epoch.writable || !integer(epoch.value) || epoch.value<0) return false;
          define(map,'version',{__proto__:null,value:epoch.value+1});
          define(data,'RETURN_CODE',{__proto__:null,value:'99',writable:true,configurable:true,enumerable:true});
        }
        return true;
      };
    })();
    const __installOwnerCloseSetter=(receiver,signal)=>{
      receiver.setErrorAndCloseFunction=function setErrorAndCloseFunction() {
        'use strict';
        signal(this===receiver);
      };
    };
    __installOwnerCloseSetter(instance,__ownerClose);`
        : ''
    }
    ${strictSessionApi ? 'const __sessionOwn=Object.hasOwn;' : ''}
    const session = new Proxy({
      startProgress: (text,max) => __xteaControl('progressStart',String(text),max),
      incrementProgress: () => __xteaControl('progressIncrement'),
      endProgress: () => __xteaControl('progressEnd'),
      yieldProgress: () => { __xteaControl('progressTick'); },
      createTableOperator: ${
        independentSessionOperators
          ? '__sessionOperators.make'
          : ownerlessLogin
            ? `(operation,table)=>{
          // Only a value in this VM's replay WeakMap can retain a plan. Keep
          // the carrier itself so execute() uses the existing host replay.
          if(table===undefined && __sqlReplay.has(operation))
            return new TableOperator(__loginOperatorToken,{
              operation:__sqlReplay.operation(operation),tableId:__sqlReplay.table(operation),form:{kind:'sql',text:operation},
            });
          const form=table===undefined ? {kind:'sql',text:__wireString(operation)} : {kind:'named',operation:__wireString(operation),tableId:__wireString(table)};
          const binding=__adapterBridge(__constructLoginOperator,()=>__hostWireJSON(form),__nativeParse);
          return binding===null ? null : new TableOperator(__loginOperatorToken,{...binding,form});
        }`
            : borrowedXf000
              ? "(operation,table)=>{ __refuseSessionTableOperator(); return __makeBorrowedOperator('session',operation,table); }"
              : privateOwnerClose
                ? '() => __refuseSessionTableOperator()'
                : 'instance.createTableOperator'
      } }, {
      get(target, name) {
        if (!${strictSessionApi ? '__sessionOwn' : 'Object.hasOwn'}(target, name)) {
          ${strictSessionApi ? "__transportRefusal('Unported synchronous read Session API: ' + (typeof name==='string' ? name : '(symbol)'));" : "throw new Error('未対応のSession APIです: ' + String(name));"}
        }
        return target[name];
      }
    });
    ${
      ownerlessLogin
        ? ''
        : `instance.getSession = () => session;
    Object.defineProperty(instance,'session',{get:()=>session});`
    }
    ${functionType === 'XF000' ? "session.commit=()=>__xteaControl('commit'); session.rollback=()=>__xteaControl('rollback');" : ''}
    const __fileMethods=${JSON.stringify(fileOperatorGuestMethods)};
    const __finiteFileArg=Number.isFinite;
    const __fileRequest=(name,args)=>__adapterBridge(__session,()=>{
      for(let i=0;i<args.length;i++) {
        const value=args[i];
        if (value!==null && typeof value!=='string' && typeof value!=='boolean' && !__finiteFileArg(value))
          __transportRefusal('ファイル操作の引数は有限なスカラー値です。');
      }
      return __hostWireJSON({name,args});
    },__nativeParse);
    if (${methods.includes('decodeBase64StringToByteArray')}) {
      session.encodeByteArrayToBase64String = value => {
        if (!__isNativeByteArray(value)) return '';
        if (__byteLength(value)>256*1024) __transportRefusal('Session Base64 size limit');
        return __bytesToWire(value);
      };
    }
    for (const name of ${JSON.stringify(methods)}) {
      if (name==='decodeBase64StringToByteArray') {
        session[name]=value=>typeof value==='string'
          ? __bytesFromWire(__adapterBridge(__session,()=>__stringify({name,args:[value]}),__parse))
          : null;
        continue;
      }
      if (name==='__fileOperatorCall' || name==='__encodeJavaString') continue;
      if (name==='createTextFileOperator' || name==='createExcelFileOperator') {
        session[name]=(...args)=>{
          const id=__fileRequest(name,args);
          const operator={__proto__:null};
          for (const method of __fileMethods[name]) {
            __wireDefine(operator,method,{__proto__:null,value:(...values)=>
              __fileRequest('__fileOperatorCall',[id,method,...values])});
          }
          return operator;
        };
        continue;
      }
      // Request state stays in this VM, not in a process-global handle registry.
      // The host receives only validated values when execute performs the effect.
      if (name==='createWebServiceRequest') {
        session[name]=(uri,encoding='UTF-8')=>{
          const parameters=[], headers=[];
          return {
            setParameter(name,value) { parameters.push([String(name),String(value)]); },
            setHeader(name,value) {
              const key=String(name), index=headers.findIndex(pair=>pair[0].toLowerCase()===key.toLowerCase());
              const pair=[key,String(value)]; if(index<0) headers.push(pair); else headers[index]=pair;
            },
            execute() { return __parse(__session(__stringify({name,args:[String(uri),String(encoding),parameters,headers]}))); }
          };
        };
        continue;
      }
      session[name] = (...args) => {
        // ADR 0009: preserve an absent date as empty before JSON would turn
        // undefined array entries into null (a distinct, throwing native input).
        if (name==='formatDate' && args[0]===undefined) args[0]='';
        if (name==='setFilterValue') args=[String(args[0]),String(args[1]),args[2]==null ? null : String(args[2])];
        const value = __adapterBridge(__session,()=>__stringify({name,args}),__parse);
        return name==='getFilterValueMap' ? new ScriptMap(value) : value;
      };
    }
    ${
      (functionType === 'XF000' || sessionTableCopy) && methods.includes('copyTableRecords')
        ? `
    session.copyTableRecords=(...args)=>__sendControl('copyTableRecords',()=>{
      const [from,into,mode,count=0,each=true]=args;
      if (args.length<3 || args.length>5 || ![from,into,mode].every(value=>typeof value==='string') || !Number.isInteger(count) || typeof each!=='boolean')
        __transportRefusal('copyTableRecords: invalid Session arguments');
      return [from,into,mode,count,each];
    },__nativeParse,true);`
        : ''
    }
    if (${methods.includes('parseStringToGetXmlDocument')}) {
      ${sessionDataEnvironment}
      __installSessionData(session,session.parseStringToGetXmlDocument);
    }
    session.executeFunction = (id,parameters=null,...extra) => {
      if (typeof id!=='string' || extra.length) __transportRefusal('Session.executeFunction requires a string ID and an optional registered Map');
      const map=parameters===null?new ScriptMap():parameters;
      __assertTransportObject(map);
      if(!__isScriptMap(map)) __transportRefusal('Session.executeFunction requires a registered Map or null');
      const child=__callControl('sessionCall',id,map);
      if (typeof child?.dispatchFailure==='string') throw new Error(child.dispatchFailure);
      ${borrowedXf000 ? 'return __adapterWire(()=>{' : ''}
      __restoreGraph(child.graph);
      if(!child.graph?.parametersMapId || child.graph.parametersMapId===__wireWeakGet(__objectIds,map))
        child.graph?.parametersMapId ? __restoreMapObject(child.parameters,child.graph,'parameters') :
          __replaceMapData(map,__restoreMap(child.parameters,null));
      return __restoreMapObject(child.returnMap,child.graph,'returned');
      ${borrowedXf000 ? '});' : ''}
    };
    for (const [property, method] of Object.entries(${JSON.stringify(sessionMetadataProperties)})) {
      Object.defineProperty(session, property, { get: () => session[method]() });
    }
    Object.defineProperties(session, {
      today: { get: () => session.getToday() },
      thisMonth: { get: () => session.getThisMonth() },
      timeStamp: { get: () => session.getTimeStamp() },
      sessionID: { get: () => session.getSessionID() },
      userID: { get: () => session.getUserID() },
      userName: { get: () => session.getUserName() },
      userEmployeeNo: { get: () => session.getUserEmployeeNo() },
      userEmailAddress: { get: () => session.getUserEmailAddress() },
    });
    ${
      privateOwnerClose && functionType === 'XF110'
        ? `
    // XF110_SubList.java:534–541,937–938,969–970: its own receiver,
    // sharing the main dialog's live parameter and return Maps.
    let __installSublistCall;
    const __showOwnerReceiver=((host,define)=>{
      const sublist=Object.create(Object.getPrototypeOf(instance),Object.getOwnPropertyDescriptors(instance));
      for(const slot of ['parmMap','returnMap']) define(sublist,slot,{
        __proto__:null,get:()=>instance[slot],set:value=>{instance[slot]=value;},enumerable:true,configurable:true,
      });
      __installOwnerCloseSetter(sublist,__ownerCloseSublist);
      __installSublistCall=call=>define(sublist,'callFunction',{
        ...__wireDescriptor(instance,'callFunction'),
        value:function(...args) {
          if(this!==sublist || !__dynamicBatchEditing) __transportRefusal('Incorrect SubList call receiver');
          return __apply(call,instance,args);
        },
      });
      return editing=>define(host,'instance',{
        __proto__:null,value:editing?sublist:instance,writable:true,configurable:true,enumerable:false,
      });
    })(globalThis,Object.defineProperty);`
        : ''
    }
  `;
}
