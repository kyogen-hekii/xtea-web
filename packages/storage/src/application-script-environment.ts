/** Guest-side adapters shared by table rules and suspendable XF000 execution. */
import { evaluatorEnvironment } from './application-evaluator-environment';
import { fieldEnvironment } from './application-field-environment';
import { mapEnvironment } from './application-map-environment';
import { randomUUID } from 'node:crypto';
import { mapTransferEnvironment, type MapTransfer } from './application-map-transfer';

export function scriptHostEnvironment(
  functionId: string,
  methods: string[],
  parameters: Record<string, unknown> = {},
  functionType = 'XF000',
  transfer?: MapTransfer,
): string {
  return `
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
      if(value instanceof LongBox) return value.toString();
      if(value instanceof NativeClob) { value.check();return value.text_; }
      if(value instanceof XFByteArray) value=value.getInternalValue();
      if(value instanceof NativeBlob) { value.check();value=value.bytes_; }
      return value instanceof NativeByteArray ? __bytesToWire(value) : value;
    };
    const __operatorPayload=op=>({...op,keys:op.keys.map(key=>({...key,value:__operatorAtom(key.value)})),values:Object.fromEntries(Object.entries(op.values).map(([key,value])=>[key,__operatorAtom(value)]))});
    const __operatorRows=rows=>rows.map(row=>Object.fromEntries(Object.entries(row).map(([key,value])=>{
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
      execute() { const result=JSON.parse(__table(JSON.stringify(__operatorPayload(this)))); if (Array.isArray(result)) { this.rows=__operatorRows(result); this.index=-1; return result.length; } return result; }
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
      constructor(text) { this.text=text; }
      toString() { return this.text; }
      valueOf() { return Number(this.text); }
      [Symbol.toPrimitive](hint) { return hint==='string' ? this.text : Number(this.text); }
    }
    const __decodeLong = (key,value) => value && typeof value==='object' &&
      !Array.isArray(value) && Object.keys(value).length===1 &&
      typeof value.$xteaLong==='string' && /^-?(?:0|[1-9]\\d*)$/.test(value.$xteaLong) &&
      BigInt(value.$xteaLong)>=-9223372036854775808n &&
      BigInt(value.$xteaLong)<=9223372036854775807n ? new LongBox(value.$xteaLong) : value;
    const __encodeLong = (key,value) => value instanceof LongBox ?
      {$xteaLong:value.text} : value instanceof NativeByteArray ? {$xteaBytes:__bytesToWire(value)} :
      value instanceof XFByteArray ? {$xteaByteArray:true} : value instanceof NativeBlob ? {$xteaBlob:true} : value instanceof NativeClob ? {$xteaClob:true} : value;
    const __parse = text => JSON.parse(text,__decodeLong);
    const __stringify = value => JSON.stringify(value,__encodeLong);
    const __mapNonce=${JSON.stringify(randomUUID())};
    ${mapTransferEnvironment}
    const __incomingGraph=__parse(${JSON.stringify(JSON.stringify(transfer ?? null))});
    __restoreGraph(__incomingGraph);
    const __parameters = __restoreMap(__parse(${JSON.stringify(JSON.stringify(parameters))}),__incomingGraph?.parameters);
    const __xteaControl = (action,...args) => __parse(__control(__stringify({action,args})));
    const instance = {
      functionID: ${JSON.stringify(functionId)},
      parmMap: __restoreMapObject(__parameters,__incomingGraph,'parameters'),
      returnMap: new ScriptMap({...__parameters,RETURN_CODE:'00'}),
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
        const functionId=String(id), values=this.parmMap.toJSON(), graph=__exportGraph(this.parmMap,this.returnMap);
        const child=__xteaControl('call',functionId,values,graph);
        __restoreGraph(child.graph);
        // A native owner may rebind its parameter reference (XF300 key input).
        // Restore shared objects, but never copy a different Map into our retained one.
        if(!child.graph?.parametersMapId || child.graph.parametersMapId===graph.parametersMapId)
          __replaceMapData(this.parmMap,__restoreMap(child.parameters,child.graph?.parameters));
        this.returnMap=__restoreMapObject(child.returnMap,child.graph,'returned');
      },
      setProcessLog: (text) => __xteaControl('log',String(text)),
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
        const value = __parse(__session(__stringify({name,args})));
        return name==='getFilterValueMap' ? new ScriptMap(value) : value;
      };
    }
    session.executeFunction = (id,parameters=null) => {
      const map=parameters===null?new ScriptMap():parameters;
      if(!(map instanceof ScriptMap)) throw new Error('Session.executeFunction requires a Map or null');
      const functionId=String(id), values=map.toJSON(), graph=__exportGraph(map,{});
      const child=__xteaControl('sessionCall',functionId,values,graph);
      __restoreGraph(child.graph);
      if(!child.graph?.parametersMapId || child.graph.parametersMapId===graph.parametersMapId)
        __replaceMapData(map,__restoreMap(child.parameters,child.graph?.parameters));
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
