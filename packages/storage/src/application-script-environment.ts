/** Guest-side adapters shared by table rules and suspendable XF000 execution. */
import { evaluatorEnvironment } from './application-evaluator-environment';
import { fieldEnvironment } from './application-field-environment';
import { mapEnvironment } from './application-map-environment';
import { randomUUID } from 'node:crypto';
import { mapTransferEnvironment, type MapTransfer } from './application-map-transfer';
import { guestExtractionBootstrap } from './application-offer-projection';

/** Host-owned edits to the new return Map, relative to its shallow argument copy. */
export type InitialReturnEdits = { put: Record<string, unknown>; remove: string[] };

export function scriptHostEnvironment(
  functionId: string,
  methods: string[],
  parameters: Record<string, unknown> = {},
  functionType = 'XF000',
  transfer?: MapTransfer,
  initialReturn?: InitialReturnEdits,
): string {
  return `
    ${guestExtractionBootstrap}
    ${fieldEnvironment}
    ${evaluatorEnvironment}
    let __deniedFieldBindings=Object.create(null);
    const __deniedFieldGlobals=new Map();
    function __setDeniedFieldBindings(fields) {
      for(const [id,descriptor] of __deniedFieldGlobals) {
        if(descriptor) Object.defineProperty(globalThis,id,descriptor); else delete globalThis[id];
      }
      __deniedFieldGlobals.clear(); __deniedFieldBindings=fields;
      for(const [id,message] of Object.entries(fields)) {
        __deniedFieldGlobals.set(id,Object.getOwnPropertyDescriptor(globalThis,id));
        Object.defineProperty(globalThis,id,{configurable:true,get(){throw new Error(message);},set(){throw new Error(message);}});
      }
    }
    function __guardFieldBinding(id) {
      if(Object.hasOwn(__deniedFieldBindings,id)) throw new Error(__deniedFieldBindings[id]);
    }
    String.prototype.equals = function(value) { return String(this) === String(value); };
    String.prototype.equalsIgnoreCase = function(value) { return String(this).toLowerCase() === String(value).toLowerCase(); };
    const __operatorAtom=value=> {
      if(value instanceof LongBox || value instanceof DecimalBox) return value.toString();
      if(value instanceof NativeClob) { value.check();return value.text_; }
      if(value instanceof XFByteArray) value=value.getInternalValue();
      if(value instanceof NativeBlob) { value.check();value=value.bytes_; }
      return value instanceof NativeByteArray ? __bytesToWire(value) : value;
    };
    const __operatorPayload=op=>({...op,keys:op.keys.map(key=>({...key,value:__operatorAtom(key.value)})),values:Object.fromEntries(Object.entries(op.values).map(([key,value])=>[key,__operatorAtom(value)]))});
    const __operatorRows=rows=>rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>{
      if(value && typeof value==='object' && typeof value.$xteaDecimal==='string')return [key,new DecimalBox(value.$xteaDecimal)];
      if(value && typeof value==='object' && typeof value.$xteaNativeClob==='string')return [key,new NativeClob(value.$xteaNativeClob)];
      if(value && typeof value==='object' && typeof value.$xteaNativeBytes==='string' && ['blob','bytes'].includes(value.kind)) {
        const bytes=__bytesFromWire(value.$xteaNativeBytes);return [key,value.kind==='blob'?new NativeBlob(bytes):bytes];
      }
      return [key,value];
    })));
    class TableOperator {
      constructor(operation, table) { this.sqlConstructor=table===undefined; this.sqlText=''; if (table === undefined) { this.sqlText=String(operation); const kind=/^\\s*(SELECT|WITH|INSERT|UPDATE|DELETE)\\b/i.exec(this.sqlText)?.[1]?.toLowerCase(); if (!kind) throw new Error('TableOperator SQL: 操作種別が不正です。'); const parsed=/\\b(?:FROM|INTO|UPDATE)\\s+([\\w]+)/i.exec(this.sqlText); this.operation=kind==='select' && /^\\s*SELECT COUNT\\(\\*\\)/i.test(this.sqlText)?'Count':kind==='with'?'Select':kind; this.table=['insert','update','delete'].includes(kind) ? JSON.parse(__table(JSON.stringify({operation:kind,table:'',keys:[],order:'',fields:'',distinct:false,sqlText:this.sqlText,sqlConstructor:true,resolveTable:true}))) : parsed?.[1] ?? ''; } else { this.operation=operation; this.table=table; } this.keys=[]; this.additionalWhere=''; this.values=Object.create(null); this.order=''; this.fields=''; this.distinct=false; this.rows=null; this.index=-1; this.found=false; }
      addKeyValue(...args) {
        this.sqlText='';
        if (args.length === 2) this.keys.push({field:String(args[0]),value:args[1] instanceof LongBox?args[1].toString():args[1],prefix:this.keys.length ? 'AND' : '',postfix:''});
        else if (args.length === 4) this.keys.push({prefix:String(args[0]),field:String(args[1]),value:args[2] instanceof LongBox?args[2].toString():args[2],postfix:String(args[3])});
        else throw new Error('addKeyValueは2個または4個の引数で指定してください。');
      }
      setValueOf(key,value) { this.sqlText=''; this.values[key]=value instanceof LongBox?value.toString():value; }
      addValue(key,value) { this.setValueOf(key,value); }
      setOrderBy(value) { this.sqlText=''; this.order=String(value); }
      setSelectFields(value) { this.sqlText=''; this.fields=String(value); this.distinct=false; }
      setDistinctFields(value) { this.sqlText=''; this.fields=String(value); this.distinct=true; }
      addWhere(value) { this.additionalWhere=String(value); }
      setSqlText(value) { this.sqlText=String(value); }
      getSqlText() { if (this.sqlText) return this.sqlText; if (['insert','update','delete'].includes(String(this.operation).toLowerCase())) return JSON.parse(__table(JSON.stringify({...__operatorPayload(this),renderSql:true}))); const column=this.operation.toLowerCase()==='count'?'count(*)':this.fields?(this.distinct?'distinct ':'')+this.fields:'*'; const literal=v=>v===null?'NULL':"'"+String(v).replaceAll("'","''")+"'"; const keys=this.keys.map(k=>k.prefix+' '+k.field+(/(?:<=|>=|<>|!=|=|<|>|\\bLIKE)\\s*$/i.test(k.field)?'':' =')+' '+literal(k.value)+' '+k.postfix).join(' '); if (['insert','update','delete'].includes(String(this.operation).toLowerCase())) { const values=Object.entries(this.values).map(([k,v])=>k+' = '+literal(v)); const suffix=keys||this.additionalWhere?' where '+[keys,this.additionalWhere].filter(Boolean).join(' AND '):''; return String(this.operation).toLowerCase()==='insert'?'insert into '+this.table+' ('+Object.keys(this.values).join(', ')+') values ('+Object.values(this.values).map(literal).join(', ')+')':String(this.operation).toLowerCase()==='update'?'update '+this.table+' set '+values.join(', ')+suffix:'delete from '+this.table+suffix; } return 'select '+column+' from '+this.table+(keys||this.additionalWhere?' where '+[keys,this.additionalWhere].filter(Boolean).join(' AND '):'')+(this.order?' order by '+this.order:''); }
      execute() { const result=__adapterBridge(__table,()=>__nativeStringify(__operatorPayload(this)),__nativeParse); if (Array.isArray(result)) { this.rows=__adapterWire(()=>__operatorRows(result)); this.index=-1; return result.length; } return result; }
      next() { if (String(this.operation).toLowerCase() !== 'select') return false; if (!this.rows || !this.found) this.execute(); this.index=Math.min(this.index+1,this.rows.length); if (this.index<this.rows.length) this.found=true; return this.index < this.rows.length; }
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
    const __compiledDynamic = new Map();
    let __dynamicTab = null;
    let __reportFieldBindings = null;
    let __reportEvaluator = null;
    let __dynamicBatchEditing = false;
    let __dynamicCancel = false;
    let __dynamicDepth = 0;
    // XF100/XF110 main cache their first successful Internal Script. XF110 SubList
    // evaluates fresh text (XF110_SubList:2732–2745); XF300 caches one
    // per detail tab, but not for the header. All evaluations use the current VM/bindings.
    const __runDynamicScript = (text) => {
      if (__dynamicDepth===0) __dynamicCancel=false;
      __dynamicDepth++;
      try {
        if (String(text)==='') return;
        const cache = __functionType==='XF100' || (__functionType==='XF110' && !__dynamicBatchEditing) ? 'list' : ['XF300','XF390'].includes(__functionType) && __dynamicTab!==null ? 'detail:'+__dynamicTab : null;
        const source = cache!==null && __compiledDynamic.has(cache) ? __compiledDynamic.get(cache) : String(text);
        try {
          const value = __functionType==='XF390' && __reportEvaluator ? __reportEvaluator(source) : (0,eval)(source);
          if (cache!==null && !__compiledDynamic.has(cache)) __compiledDynamic.set(cache,source);
          return value;
        } catch (error) {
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
      constructor(text) { this.text=text; }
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
    const __transportRefusal = globalThis.__refuseGuestTransport;
    // Adapter-specific refusals (dialogs, field transfer and Evaluator wire)
    // latch before guest catch, without inspecting an arbitrary thrown value.
    const __markAdapterRefusal = globalThis.__adapterRefusal;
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
        if(__functionType==='XF310' && !__jsonUnchanged()) __transportRefusal('JSON.stringify');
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
      return __hostWireJSON({
        graph:__exportGraph(instance.parmMap,instance.returnMap),
        parameters:__hostMapValues(instance.parmMap),
        returnMap:__hostMapValues(instance.returnMap),
      });
    };
    const __mapNonce=${JSON.stringify(randomUUID())};
    ${mapTransferEnvironment}
    const __incomingGraph=__nativeParse(${JSON.stringify(JSON.stringify(transfer ?? null))});
    const __callWireOwner=__incomingGraph?.callWire===true;
    __restoreGraph(__incomingGraph);
    const __parameterMap=__restoreMapObject(__nativeParse(${JSON.stringify(JSON.stringify(parameters))}),__incomingGraph,'parameters');
    const __parameters=__mapBacking(__parameterMap);
    const __controlWire = (action, makeArgs) =>
      __adapterBridge(__control,()=>__stringify({action,args:makeArgs()}),__parse);
    const __xteaControl = (action,...args) => __controlWire(action,()=>args);
    const __callControl = (action,id,parameters,returned) => {
      if(!__isScriptMap(parameters) || returned!==undefined && !__isScriptMap(returned))
        __transportRefusal('Call wire: parameters and returnMap must be registered Maps');
      return __adapterBridge(__control,()=>{
        const graph=__exportGraph(parameters,returned??{},true);
        graph.callWire=true;
        return __hostWireJSON({action,args:[id,__hostMapValues(parameters),graph]});
      },__nativeParse);
    };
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
      createTableOperator: (operation,table) => new TableOperator(operation,table),
      createTableEvaluator: (table) => new TableEvaluator(table),
      cancelWithMessage: (message) => {
        try {
          __xteaControl('cancel',String(message));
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
      executeScript: (text) => { __runDynamicScript(text); },
      callFunction(id) {
        const {parameters,parameterId,returned,functionId}=__adapterWire(()=>{
          const parameters=this.parmMap;
          return {parameters,parameterId:__wireWeakGet(__objectIds,parameters),returned:this.returnMap,functionId:String(id)};
        });
        const child=__callControl('call',functionId,parameters,returned);
        __restoreGraph(child.graph);
        // A native owner may rebind its parameter reference (XF300 key input).
        // Restore shared objects, but never copy a different Map into our retained one.
        if(!child.graph?.parametersMapId || child.graph.parametersMapId===(parameterId??__wireWeakGet(__objectIds,parameters)))
          __replaceMapData(parameters,__restoreMap(child.parameters,__graphRoots(child.graph?.parameters)));
        this.returnMap=__restoreMapObject(child.returnMap,child.graph,'returned');
      },
      setProcessLog: (text) => typeof __processLog === 'function'
        ? __parse(__processLog(__stringify(String(text)))) : __xteaControl('log',String(text)),
      setStatusMessage: (text,replace=false) => __xteaControl('status',String(text),!!replace),
    };
    const session = new Proxy({ createTableOperator: instance.createTableOperator }, {
      get(target, name) {
        if (!Object.hasOwn(target, name)) throw new Error('未対応のSession APIです: ' + String(name));
        return target[name];
      }
    });
    instance.getSession = () => session;
    Object.defineProperty(instance,'session',{get:()=>session});
    for (const name of ${JSON.stringify(methods)}) {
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
    session.executeFunction = (id,parameters=null) => {
      const map=parameters===null?new ScriptMap():parameters;
      __assertTransportObject(map);
      if(!__isScriptMap(map)) __transportRefusal('Session.executeFunction requires a registered Map or null');
      const child=__callControl('sessionCall',String(id),map);
      __restoreGraph(child.graph);
      if(!child.graph?.parametersMapId || child.graph.parametersMapId===__wireWeakGet(__objectIds,map))
        __replaceMapData(map,__restoreMap(child.parameters,__graphRoots(child.graph?.parameters)));
      return __restoreMapObject(child.returnMap,child.graph,'returned');
    };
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
  `;
}
