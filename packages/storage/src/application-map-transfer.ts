import type { ExecutionResultNumbers, ScriptParameters } from '@xtea/model';
import { terminalHostError } from './errors';

/** Internal VM packets are JSON, but their record keys are not HTTP input. */
export function readCallWireParameters(value: unknown): ScriptParameters {
  function invalid(): never {
    throw terminalHostError(new Error('Invalid internal call-wire parameters'));
  }
  function copy(value: unknown): unknown {
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'boolean' ||
      (typeof value === 'number' && Number.isFinite(value))
    )
      return value;
    if (Array.isArray(value)) return value.map(copy);
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype)
      return invalid();
    const result: ScriptParameters = Object.create(null);
    for (const [key, item] of Object.entries(value)) result[key] = copy(item);
    return result;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return invalid();
  return copy(value) as ScriptParameters;
}

type Tagged<T extends string, V> = { t: T; v: V };
type GraphNodeTag =
  | 'map'
  | 'date'
  | 'boxed'
  | 'decimal'
  | 'long'
  | 'bytes'
  | 'byteArray'
  | 'blob'
  | 'clob'
  | 'field'
  | 'array'
  | 'record';
export type MapTransferRoots = Record<string, unknown>;

/** Internal reference graph: never persisted in business data or exposed in API results. */
export type MapTransfer = {
  nodes: Record<
    string,
    Tagged<
      GraphNodeTag,
      {
        array: boolean;
        length?: number;
        map?: boolean;
        /** Monotonic structural mutation history for this shared Map identity. */
        mapEpoch?: number;
        diagnosticSlots?: Record<string, string>;
        long?: string;
        decimal?: string;
        date?: string | null;
        boxed?: number | string | boolean;
        bytes?: string;
        byteIdentity?: string;
        byteArray?: boolean;
        blob?: boolean;
        clob?: boolean;
        field?: boolean;
        values: Tagged<'props', MapTransferRoots>;
      }
    >
  >;
  parameters: Tagged<'props', MapTransferRoots>;
  returned: Tagged<'props', MapTransferRoots>;
  /** Whole-Map identity is distinct from the shallow copies of its entry roots. */
  parametersMapId?: string;
  returnedMapId?: string;
  callWire?: true;
};

function numberToken(value: number): ExecutionResultNumbers[number][1] | undefined {
  if (Object.is(value, -0)) return '-0';
  if (Number.isNaN(value)) return 'NaN';
  if (value === Infinity) return 'Infinity';
  if (value === -Infinity) return '-Infinity';
}

/** The VM JSON transport needs a root only for Numbers it cannot represent exactly. */
export function numberTransferRoot(value: number) {
  const token = numberToken(value);
  if (token) return { t: 'number', v: token };
}

/** Host scalar callers (e.g. filter PROMPT_CALL) consume the same types as guest
 * callers. Reconcile with the actual returned slots, not graph-only/routed-away keys.
 * Structured values keep their existing public projection; the VM uses the full graph. */
export function hostReturnMap(values: ScriptParameters, roots?: MapTransfer['returned']) {
  let typed: ScriptParameters | undefined;
  if (roots)
    for (const [key, root] of Object.entries(roots.v)) {
      if (!Object.hasOwn(values, key) || !root || typeof root !== 'object') continue;
      if (!('t' in root) || root.t !== 'number' || !('v' in root)) continue;
      const text = root.v;
      if (
        text === '-0'
          ? values[key] === 0
          : (text === 'NaN' || text === 'Infinity' || text === '-Infinity') && values[key] === null
      ) {
        // The spread has already created an own data property, including for __proto__.
        (typed ??= { ...values })[key] = Number(text);
      }
    }
  return typed ?? values;
}

/** Keep legacy result JSON and send only the exceptional scalar type information,
 * not VM nodes or parameter roots. Tuples allow any own Map key. */
export function publicExecutionResult(values: ScriptParameters) {
  let projected: ScriptParameters | undefined;
  const resultNumbers: ExecutionResultNumbers = [];
  for (const [key, value] of Object.entries(values)) {
    const token = typeof value === 'number' ? numberToken(value) : undefined;
    if (!token) continue;
    (projected ??= { ...values })[key] = token === '-0' ? 0 : null;
    resultNumbers.push([key, token]);
  }
  return projected ? { result: projected, resultNumbers } : { result: values };
}

export const mapTransferEnvironment = `
    const __objectIds=new WeakMap(), __objects=new Map(), __transferObjects=new Map();
    // Index only arrays created by the adapter or captured Object intrinsics.
    const __wireEntries=Object.entries, __wireKeys=Object.keys, __wireValues=Object.values;
    const __wireDescriptors=Object.getOwnPropertyDescriptors, __wireDescriptor=Object.getOwnPropertyDescriptor;
    const __wireCreate=Object.create, __wireDefine=Object.defineProperty, __wireApply=Reflect.apply;
    const __wireOwnKeys=Reflect.ownKeys, __wireHasOwn=Object.hasOwn, __wireFinite=Number.isFinite;
    const __wireBind=fn=>Function.prototype.call.bind(fn);
    const __wireMapItems=__wireBind(Map.prototype.forEach), __wireGet=__wireBind(Map.prototype.get),
      __wireSet=__wireBind(Map.prototype.set), __wireHas=__wireBind(Map.prototype.has), __wireDelete=__wireBind(Map.prototype.delete),
      __wireMapSize=__wireBind(__wireDescriptor(Map.prototype,'size').get);
    const __wireWeakGet=__wireBind(WeakMap.prototype.get), __wireWeakSet=__wireBind(WeakMap.prototype.set);
    const __wireSetHas=__wireBind(Set.prototype.has), __wireSetAdd=__wireBind(Set.prototype.add), __wireSetDelete=__wireBind(Set.prototype.delete);
    const __WireMap=Map, __WireWeakMap=WeakMap, __WireSet=Set, __WireArray=Array, __wireIsArray=Array.isArray,
      __wireObject=Object, __wireIs=Object.is, __wireNumber=Number, __wireString=String,
      __wireSafeInteger=Number.isSafeInteger, __wireMax=Math.max, __wireExec=__wireBind(RegExp.prototype.exec),
      __wireCopyBytes=__wireBind(Int8Array.prototype.set);
    const __tag=(t,v)=>({__proto__:null,t,v});
    const __props=values=>__tag('props',values);
    const __untag=(node,t)=>{
      if(!node || !__wireHasOwn(node,'t') || node.t!==t || !__wireHasOwn(node,'v')) __transportRefusal('Invalid Map graph tag: '+t);
      return node.v;
    };
    const __wireTag=node=>node!==null && typeof node==='object' && __wireHasOwn(node,'t') ? node.t : undefined;
    const __wireRefId=ref=>__wireTag(ref)==='ref'?__untag(ref,'ref'):undefined;
    const __encodeGraphNode=(metadata,values)=>{
      const t=metadata.map?'map':metadata.date!==undefined?'date':metadata.boxed!==undefined?'boxed':
        metadata.decimal!==undefined?'decimal':metadata.long!==undefined?'long':metadata.bytes!==undefined?'bytes':
        metadata.byteArray?'byteArray':metadata.blob?'blob':metadata.clob?'clob':metadata.field?'field':metadata.array?'array':'record';
      return __tag(t,{__proto__:null,...metadata,values:__props(values)});
    };
    const __graphProps=node=>__untag(node.v.values,'props');
    const __graphRoots=table=>table==null?null:__untag(table,'props');
    const __wireEntryMap=(object,convert)=>{
      const pairs=__wireEntries(object), record=__wireCreate(null);
      for(let i=0;i<pairs.length;i++) record[pairs[i][0]]=convert(pairs[i][1],pairs[i][0]);
      return record;
    };
    const __arrayIndex=key=>typeof key==='string' && key!=='4294967295' && __wireString(__wireNumber(key)>>>0)===key;
    const __assertArrayList=value=>{
      const keys=__wireOwnKeys(value);
      for(let i=0;i<keys.length;i++) if(keys[i]!=='length' && !__arrayIndex(keys[i]))
        __transportRefusal('named array member (D16(a))');
    };
    const __mapWireKind=(()=>{
      const prototypes=[Number.prototype,String.prototype,Boolean.prototype];
      const readers=[Number.prototype.valueOf,String.prototype.valueOf,Boolean.prototype.valueOf];
      const prototypeOf=Object.getPrototypeOf, apply=Reflect.apply;
      return value=>{
        __assertTransportObject(value);
        if(__wireIsArray(value)) __assertArrayList(value);
        const date=__transportDate(value);
        if(date!==undefined) return {__proto__:null,date};
        if(__isScriptMap(value)) {__mapBacking(value);return __wireCreate(null);}
        if(__isLongBox(value) || __isNativeByteArray(value) || __isXFByteArray(value) || __isNativeBlob(value) || __isNativeClob(value) || __isScriptField(value)) return __wireCreate(null);
        const prototype=prototypeOf(value);
        for(let i=0;i<prototypes.length;i++) if(prototype===prototypes[i]) {
          try {return {__proto__:null,boxed:apply(readers[i],value,[])};} catch {__transportRefusal('boxed scalar');}
        }
        __assertOrdinaryStore(value);
        return __wireCreate(null);
      };
    })();
    const __mapWireBody=value=>__isScriptMap(value)?__mapTransferBacking(value):value;
    const __validateMapValue=(value,path,dateMember=false)=>{
      const type=typeof value;
      if(type==='undefined' || type==='function' || type==='symbol' || type==='bigint')
        __transportRefusal(dateMember ? path : 'Map value cannot be serialized: '+path);
      return value;
    };
    // Only the issuing VM has the plan; the internal graph carries a slot
    // marker, never the capability. Child writes (even equal strings) break it.
    const __sqlSlots=(()=>{
      const boxes=new __WireWeakMap(), imports=new __WireWeakMap();
      let serial=0;
      const imported=(data,key,d)=>{
        const slots=__wireWeakGet(imports,data), slot=slots && __wireGet(slots,key);
        return slot && d?.get===slot.get && d?.set===slot.set ? slot : undefined;
      };
      return {
        imported,
        capture:data=>{
          const keys=__wireKeys(data), result=__wireCreate(null);
          let any=false;
          for(let i=0;i<keys.length;i++) {
            const key=keys[i], d=__wireDescriptor(data,key), value=d.value;
            if(__sqlReplay.has(value)) {
              let token=__wireWeakGet(boxes,value);
              if(!token) {
                token=__mapNonce+':sql:'+(++serial);
                __wireWeakSet(boxes,value,token);
              }
              result[key]=token;any=true;
            } else {
              const slot=imported(data,key,d);
              if(slot) {result[key]=slot.token;any=true;}
            }
          }
          return any?result:undefined;
        },
        replay:(data,key,token)=>{
          const value=__wireDescriptor(data,key)?.value;
          return __sqlReplay.has(value) && __wireWeakGet(boxes,value)===token ? value : undefined;
        },
        define:(data,key,value,token,slots)=>{
          const plain=next=>__wireDefine(data,key,{__proto__:null,value:next,writable:true,enumerable:true,configurable:true});
          if(typeof value!=='string' || !token) return plain(value);
          const get=()=>value, set=next=>{__wireDelete(slots,key);plain(next);};
          __wireSet(slots,key,{get,set,token,value});
          __wireDefine(data,key,{__proto__:null,get,set,enumerable:true,configurable:true});
        },
        reset:data=>{const slots=new __WireMap();__wireWeakSet(imports,data,slots);return slots;},
      };
    })();
    // Read only the display of this registered slot; never dispatch a getter
    // or infer provenance from a matching string.
    const __readInitialMessageEntry=map=>{
      const key='INITIAL_MESSAGE', data=__mapBacking(map), entry=__wireDescriptor(data,key);
      if(!entry) return undefined;
      if(!__wireHasOwn(entry,'value')) {
        const slot=__sqlSlots.imported(data,key,entry);
        if(!slot) __transportRefusal('INITIAL_MESSAGE accessor');
        return {value:slot.value};
      }
      return __sqlReplay.has(entry.value)?{value:__sqlReplay.display(entry.value)}:entry;
    };
    const __wireReference=(value,key)=>__sqlReplay.has(value)?__sqlReplay.display(value):__reference(__validateMapValue(value,key));
    const __refuseMapCycle=path=>__transportRefusal('Map value cannot be serialized (cycle): '+path);
    // Date members are hidden by public ISO projection but still participate
    // in cycle detection. Special numbers use the same encoder at every depth.
    const __validateDatePropertyGraphs=(graph,dates)=>{
      if(!dates) return;
      const active=__wireCreate(null), checked=__wireCreate(null);
      const visit=id=>{
        if(active[id]) __refuseMapCycle('Date property graph');
        if(checked[id]) return;
        active[id]=true;
        const node=graph.nodes[id], values=__wireValues(__graphProps(node));
        for(let i=0;i<values.length;i++) {
          const item=values[i];
          const ref=__wireRefId(item);if(ref!==undefined) visit(ref);
        }
        delete active[id];
        checked[id]=true;
      };
      const ids=__wireKeys(dates);
      for(let i=0;i<ids.length;i++) visit(ids[i]);
    };
    // Date properties travel only in the graph. Refuse unsupported descriptors
    // before handing control to the child: a getter must never be read here.
    const __plainMembers=(value,label,array=false,map=false)=>{
      const descriptors=__wireDescriptors(value), keys=__wireOwnKeys(descriptors), members=__wireCreate(null);
      for(let i=0;i<keys.length;i++) {
        const key=keys[i], d=descriptors[key];
        if(array && key==='length') {
          if(!d.writable) __transportRefusal(label+': non-writable array length');
          continue;
        }
        if(array && !__arrayIndex(key)) __transportRefusal('named array member (D16(a))');
        if(typeof key!=='string') __transportRefusal(label+': symbol key');
        const slot=map && __sqlSlots.imported(value,key,d);
        if(slot && d.enumerable && d.configurable) {members[key]=slot.value;continue;}
        if(!__wireHasOwn(d,'value') || !d.enumerable || !d.configurable || !d.writable)
          __transportRefusal(label+': property '+key+' is not writable, configurable, enumerable data');
        members[key]=__validateMapValue(d.value,label+': property '+key+' has an unsupported value',true);
      }
      return members;
    };
    const __dateMembers=value=>__plainMembers(value,'Date');
    const __dateWireValues=value=>__wireEntryMap(__dateMembers(value),item=>__reference(item));
    // Used for arguments and for guest-visible child results. Host-only render
    // snapshots keep their own documented component/materialization behavior.
    const __validateCallWire=(()=>{
      const prototypeOf=Object.getPrototypeOf, extensible=Object.isExtensible, plain=Object.prototype, array=Array.prototype;
      const mapProto=ScriptMap.prototype, longProto=LongBox.prototype, decimalProto=DecimalBox.prototype,
        bytesProto=NativeByteArray.prototype, byteArrayProto=XFByteArray.prototype, blobProto=NativeBlob.prototype, clobProto=NativeClob.prototype, fieldProto=ScriptField.prototype;
      const brand=__wireBind(Object.prototype.toString), tag=Symbol.toStringTag;
      const mapSize=__wireMapSize, setSize=__wireBind(__wireDescriptor(Set.prototype,'size').get);
      // These built-ins can look like Object after prototype replacement.
      const nativeCollection=value=>{
        try {mapSize(value);return true;} catch {}
        try {setSize(value);return true;} catch {return false;}
      };
      return (parameters,returned)=>{
        const active=new __WireSet(), checked=new __WireSet();
        const visit=(value,path)=>{
          __validateMapValue(value,path);
          if(value===null || typeof value!=='object' || __sqlReplay.has(value)) return;
          if(__wireSetHas(active,value)) __refuseMapCycle(path);
          if(__wireSetHas(checked,value)) return;
          __assertTransportObject(value);
          __wireSetAdd(active,value);
          let members;
          const proto=prototypeOf(value);
          if(!extensible(value)) __transportRefusal('Call wire: non-extensible object');
          if(__isScriptMap(value)) {
            const shape=__wireDescriptors(value), names=__wireOwnKeys(shape);
            const epoch=shape.version;
            if(proto!==mapProto || names.length!==3 || !epoch || !__wireHasOwn(epoch,'value') || !__wireSafeInteger(epoch.value) || epoch.value<0 || !epoch.writable)
              __transportRefusal('Call wire: invalid Map structure');
            members=__plainMembers(__mapTransferBacking(value),'Call wire',false,true);
          }
          else if(__transportDate(value)!==undefined) members=__dateMembers(value);
          else if(__isNativeByteArray(value)) {
            if(proto!==bytesProto || !__wireWeakGet(__byteIdentities,value)) __transportRefusal('Call wire: binary identity');
            const names=__wireOwnKeys(value), length=__byteLength(value);
            if(names.length!==length+1 || !__wireDescriptor(value,'__identity')) __transportRefusal('Call wire: unsupported byte-array own property');
          } else if(__isLongBox(value)) {
            if(proto!==(__isDecimalBox(value)?decimalProto:longProto)) __transportRefusal('Call wire: Long prototype');
            const data=__plainMembers(value,'Long');
            if(typeof data.text!=='string' || __wireKeys(data).length!==1) __transportRefusal('Call wire: Long data');
          } else if(__isXFByteArray(value) || __isNativeBlob(value) || __isNativeClob(value)) {
            if(proto!==(__isXFByteArray(value)?byteArrayProto:__isNativeBlob(value)?blobProto:clobProto)) __transportRefusal('Call wire: binary carrier prototype');
            members=__plainMembers(value,'Binary carrier');
          } else if(__isScriptField(value)) {
            if(proto!==fieldProto) __transportRefusal('Call wire: field carrier prototype');
            members=__plainMembers(value,'Field carrier');
          } else {
            const isArray=__wireIsArray(value);
            if(isArray ? proto!==array : proto!==plain || __wireDescriptor(value,tag) || __wireDescriptor(plain,tag) || brand(value)!=='[object Object]' || nativeCollection(value))
              __transportRefusal('Call wire: unsupported object prototype or carrier');
            members=__plainMembers(value,'Call wire',isArray);
          }
          if(members) {
            const pairs=__wireEntries(members);
            for(let i=0;i<pairs.length;i++) visit(pairs[i][1],pairs[i][0]);
          }
          __wireSetDelete(active,value);__wireSetAdd(checked,value);
        };
        visit(parameters,'parameters');
        if(returned!==undefined) visit(returned,'returnMap');
        // A removed input object can still be held by the suspended caller.
        __wireMapItems(__transferObjects,value=>visit(value,'retained object'));
      };
    })();
    let __nextObject=0;
    // List row-model roots keep their actual native identities in this VM, but
    // are not a cross-VM graph merely because the host offered/paged a row.
    // Ordinary Map references publish them, including nested aliases discovered
    // while exporting. Published objects remain strong even if a Map removes them:
    // another VM may still retain those input aliases (the existing contract).
    const __reference=(value,listOnly=false)=> {
      // JSON is only the transport. Keep non-JSON numbers in the internal
      // reference graph; never decode a user-provided lookalike object as a tag.
      if(typeof value==='number' && (__wireIs(value,-0) || !__wireFinite(value)))
        return __tag('number',__wireIs(value,-0)?'-0':__wireString(value));
      __assertTransportObject(value);
      if(value===null || typeof value!=='object') return value;
      let id=__wireWeakGet(__objectIds,value);
      if(!id) { id=__mapNonce+':'+(++__nextObject); __wireWeakSet(__objectIds,value,id); }
      // A prior private list index may have retired while a script kept the
      // actual object in a global/variant/closure. Re-publish that same ID/object.
      __wireSet(__objects,id,value);
      if(!listOnly) __wireSet(__transferObjects,id,value);
      return __tag('ref',id);
    };
    const __replaceMapData=(map,values,epoch,diagnostics)=> {
      if(epoch!==undefined && (!__wireSafeInteger(epoch) || epoch<0)) throw Error('Transferred Map structural epoch is invalid');
      const data=__mapBacking(map);
      const keys=__wireKeys(data), pairs=__wireEntries(values);
      let changed=keys.length!==pairs.length;
      for(let i=0;!changed && i<keys.length;i++) changed=!__wireHasOwn(values,keys[i]);
      // Merge absolute epochs, never replay increments or rewind a local change.
      // Balanced edits invalidate old iterators; duplicate/value-only restores do not.
      map.version=__wireMax(map.version+(changed?1:0),epoch??0);
      // Match the issuing object in its original live slot, not a token lookup
      // or an equal primitive supplied by another owner.
      if(diagnostics) for(let i=0;i<pairs.length;i++) {
        const pair=pairs[i], key=pair[0];
        if(typeof pair[1]==='string' && __wireHasOwn(diagnostics,key)) {
          const original=__sqlSlots.replay(data,key,diagnostics[key]);
          if(original && __sqlReplay.display(original)===pair[1]) pair[1]=original;
        }
      }
      for(let i=0;i<keys.length;i++) delete data[keys[i]];
      const slots=__sqlSlots.reset(data);
      for(let i=0;i<pairs.length;i++) {
        const key=pairs[i][0];
        __sqlSlots.define(data,key,pairs[i][1],diagnostics && __wireHasOwn(diagnostics,key)?diagnostics[key]:undefined,slots);
      }
    };
    const __restoreGraph=graph=> {
      if(!graph) return;
      const nodes=__wireEntries(graph.nodes);
      for(let i=0;i<nodes.length;i++) {
        const id=nodes[i][0], {t,v:node}=nodes[i][1];
        if(!__wireHas(__objects,id)) {
          let value;
          switch(t) {
            case 'date':value=__newTransportDate(node.date);break;
            case 'boxed':value=__wireObject(node.boxed);break;
            case 'decimal':value=new DecimalBox(node.decimal);break;
            case 'long':value=new LongBox(node.long);break;
            case 'bytes':value=__bytesFromWire(node.bytes);break;
            case 'byteArray':value=new XFByteArray(null);break;
            case 'blob':value=new NativeBlob(null);break;
            case 'clob':value=new NativeClob('');break;
            case 'field':value=new ScriptField();break;
            case 'map':value=new ScriptMap();break;
            case 'array':value=[];break;
            case 'record':value={};break;
            default:__transportRefusal('Invalid Map graph node');
          }
          __wireSet(__objects,id,value);__wireWeakSet(__objectIds,value,id);
        }
        __wireSet(__transferObjects,id,__wireGet(__objects,id));
      }
      for(let i=0;i<nodes.length;i++) {
        const id=nodes[i][0], entry=nodes[i][1], {t,v:node}=entry, object=__wireGet(__objects,id), values=__graphProps(entry);
        // Merge the internal time before matching the ISO wire value to its alias.
        if(t==='date') {
          const old=__wireKeys(__dateMembers(object)), members=__wireEntries(values);
          __updateTransportDate(object,node.date);
          for(let k=0;k<old.length;k++) if(!__wireHasOwn(values,old[k])) delete object[old[k]];
          for(let k=0;k<members.length;k++) __wireDefine(object,members[k][0],{__proto__:null,value:__deref(members[k][1]),writable:true,enumerable:true,configurable:true});
          continue;
        }
        if(t==='boxed') continue;
        if(t==='map') { __replaceMapData(object,__wireEntryMap(values,__deref),node.mapEpoch,node.diagnosticSlots); continue; }
        __mapWireKind(object);
        const value=__mapWireBody(object);
        if(t==='bytes') {
          if(!__isNativeByteArray(object)) throw Error('Transferred byte-array identity is invalid');
          if(typeof node.byteIdentity!=='string' || !__wireExec(/^[0-9a-f]+$/,node.byteIdentity))throw Error('Transferred byte-array object text is invalid');
          __wireWeakSet(__byteIdentities,object,node.byteIdentity);
          const bytes=__bytesFromWire(node.bytes);
          if(__byteLength(object)!==__byteLength(bytes)) throw Error('Transferred byte-array length changed');
          __wireCopyBytes(object,bytes);continue;
        }
        if(t==='byteArray' && !__isXFByteArray(object) || t==='blob' && !__isNativeBlob(object) || t==='clob' && !__isNativeClob(object) || t==='field' && !__isScriptField(object)) throw Error('Transferred native field identity is invalid');
        if(__isDecimalBox(object)) { object.text=node.decimal; continue; }
        if(__isLongBox(object)) { object.text=node.long; continue; }
        const keys=__wireKeys(value), pairs=__wireEntries(values);
        for(let k=0;k<keys.length;k++) delete value[keys[k]];
        if(__wireIsArray(value)) value.length=0;
        for(let k=0;k<pairs.length;k++) {
          if(t==='array' && !__arrayIndex(pairs[k][0])) __transportRefusal('named array member (D16(a))');
          __wireDefine(value,pairs[k][0],{__proto__:null,value:__deref(pairs[k][1]),writable:true,enumerable:true,configurable:true});
        }
        if(__wireIsArray(value)) value.length=node.length ?? value.length;
      }
    };
    const __deref=value=>{
      if(!value || typeof value!=='object') return value;
      if(__wireTag(value)==='ref') return __wireGet(__objects,__wireRefId(value));
      return __wireNumber(__untag(value,'number'));
    };
    const __restoreMap=(raw,roots)=>__wireEntryMap(raw,(value,key)=>{
      const root=roots && __wireHasOwn(roots,key)?roots[key]:undefined;
      const sameNumber=__wireTag(root)==='number' && value===(root.v==='-0'?0:null);
      const id=__wireRefId(root), referent=id===undefined?undefined:__wireGet(__objects,id);
      // Accessor projections can still have the ordinary Number JSON form.
      const sameDecimal=__isDecimalBox(referent) && (value===referent.text || value===__wireNumber(referent.text));
      const scalar=referent && typeof referent==='object' ? __mapWireKind(referent) : {};
      const sameScalar=scalar.date!==undefined ? value===scalar.date : scalar.boxed!==undefined && value===scalar.boxed;
      return sameNumber || sameDecimal || sameScalar || (value!==null && typeof value==='object' && id!==undefined) ? __deref(root) : __decodePublicValue(key,value);
    });
    const __restoreMapObject=(raw,graph,kind)=> {
      const id=graph?.[kind+'MapId'], map=id===undefined ? new ScriptMap() : __wireGet(__objects,id);
      if(!__isScriptMap(map)) throw Error('Transferred '+kind+' Map identity is invalid');
      // Wire keys/codes may have been transformed by the owning frame after graph
      // capture. Reconcile on the existing Map so every alias sees those changes.
      const root=__graphRoots(graph?.[kind]);
      const node=id===undefined?undefined:graph.nodes[id]?.v;
      const diagnostics=__wireEntryMap(node?.diagnosticSlots??{},(token,key)=>
        root && __wireHasOwn(root,key) && raw[key]===root[key] ? token : undefined);
      __replaceMapData(map,__restoreMap(raw,root),undefined,diagnostics);
      return map;
    };
    // A terminal snapshot must not stringify live objects after it captured its
    // Map roots: a getter may delete/replace a return key during that stringify.
    // Materialize each accessor once, then reread data properties without guest
    // callbacks, apply any terminal normalization, then derive both wire values
    // and reference roots from that same state (including aliased Map nodes).
    const __snapshotMaps=(getMaps,finalize,strict=__callWireOwner)=> {
      if(strict) {
        const maps=getMaps();
        __validateCallWire(maps.parmMap,maps.returnMap);
      }
      const cached=new __WireWeakMap();
      const body=__mapWireBody;
      const checkedMaps=()=> {
        const maps=getMaps();
        const pairs=__wireEntries(maps);
        for(let i=0;i<pairs.length;i++) {
          const name=pairs[i][0], map=pairs[i][1];
          __assertTransportObject(map);
          if(!__isScriptMap(map)) throw Error(name+' must be a Map');
          __mapBacking(map);
        }
        return maps;
      };
      const read=(object,key,d,materialize)=> {
        if(__wireHasOwn(d,'value')) return d.value;
        let cache=__wireWeakGet(cached,object);if(!cache) __wireWeakSet(cached,object,cache=new __WireMap());
        let prior=__wireGet(cache,key);
        if(!prior || prior.get!==d.get || prior.set!==d.set) {
          if(!materialize) throw Error('Map changed during terminal snapshot');
          prior={get:d.get,set:d.set,value:d.get===undefined?undefined:__wireApply(d.get,object,[])};__wireSet(cache,key,prior);
          changed=true;
        }
        return prior.value;
      };
      const entries=(value,materialize)=> {
        const scalar=__mapWireKind(value);
        if(scalar.date!==undefined) return __dateWireValues(value);
        if(__isNativeByteArray(value) || scalar.boxed!==undefined) return __wireCreate(null);
        const object=body(value), pairs=__wireEntries(__wireDescriptors(object)), result=__wireCreate(null);
        for(let i=0;i<pairs.length;i++) {
          const key=pairs[i][0], d=pairs[i][1];
          if(!d.enumerable) continue;
          result[key]=__wireReference(read(object,key,d,materialize),key);
        }
        return result;
      };
      let changed=true, passes=0;
      while(changed) {
        if(++passes>1000) throw Error('Map terminal snapshot did not stabilize');
        changed=false;const count=__wireMapSize(__transferObjects);
        const maps=__wireValues(checkedMaps());
        for(let i=0;i<maps.length;i++) entries(maps[i],true);
        // The captured intrinsic visits subsequently appended nodes as well.
        __wireMapItems(__transferObjects,value=>entries(value,true));
        if(count!==__wireMapSize(__transferObjects)) changed=true;
      }
      const maps=checkedMaps();
      // The trusted finalizer reads only materialized descriptors, never reruns a
      // guest getter/Map method. Its writes precede every graph and wire read.
      finalize?.(maps,(value,key)=> {
        const object=body(value), d=__wireDescriptor(object,key);
        return d?.enumerable ? read(object,key,d,false) : undefined;
      });
      const graph={nodes:__wireCreate(null),parameters:__props(entries(maps.parmMap,false)),returned:__props(entries(maps.returnMap,false)),parametersMapId:__reference(maps.parmMap).v,returnedMapId:__reference(maps.returnMap).v};
      let dates;
      __wireMapItems(__transferObjects,(value,id)=>{
        const values=entries(value,false), scalar=__mapWireKind(value);
        if(scalar.date!==undefined) (dates??=__wireCreate(null))[id]=true;
        const long=__isLongBox(value), decimal=__isDecimalBox(value), map=__isScriptMap(value), bytes=__isNativeByteArray(value);
        const text=long?values.text:undefined;
        if(long && typeof text!=='string') throw Error('Map numeric object cannot be serialized');
        graph.nodes[id]=__encodeGraphNode({...scalar,array:__wireIsArray(value),length:__wireIsArray(value)?value.length:undefined,map,mapEpoch:map?value.version:undefined,diagnosticSlots:map?__sqlSlots.capture(body(value)):undefined,long:decimal?undefined:text,decimal:decimal?text:undefined,bytes:bytes?__bytesToWire(value):undefined,byteIdentity:bytes?__wireWeakGet(__byteIdentities,value):undefined,byteArray:__isXFByteArray(value),blob:__isNativeBlob(value),clob:__isNativeClob(value),field:__isScriptField(value)},long?{}:values);
      });
      __validateDatePropertyGraphs(graph,dates);
      const project=(value,path,seen)=> {
        if(value===null || typeof value!=='object') return value;
        if(__wireTag(value)==='number') return __deref(value);
        const id=__untag(value,'ref'), entry=graph.nodes[id], node=entry.v;
        if(node.date!==undefined) return node.date;
        if(node.boxed!==undefined) return node.boxed;
        if(node.decimal!==undefined) return node.decimal;
        if(node.long!==undefined) return {$xteaLong:node.long};
        if(node.bytes!==undefined) return {$xteaBytes:node.bytes};
        if(node.byteArray) return {$xteaByteArray:true};
        if(node.blob) return {$xteaBlob:true};
        if(node.clob) return {$xteaClob:true};
        if(node.field) return {$xteaField:true};
        if(__wireSetHas(seen,id)) __refuseMapCycle(path);
        __wireSetAdd(seen,id);
        const result=node.array?new __WireArray(node.length):__wireCreate(null), pairs=__wireEntries(__graphProps(entry));
        for(let i=0;i<pairs.length;i++) {
          const key=pairs[i][0];
          if(node.array && !__arrayIndex(key)) __transportRefusal('named array member (D16(a))');
          __wireDefine(result,key,{__proto__:null,value:project(pairs[i][1],path+'.'+key,seen),enumerable:true,writable:true,configurable:true});
        }
        __wireSetDelete(seen,id);return result;
      };
      const wire=roots=>__wireEntryMap(__graphRoots(roots),(value,key)=>project(value,key,new __WireSet()));
      return {parameters:wire(graph.parameters),returnMap:wire(graph.returned),graph};
    };
    const __exportGraph=(parameters,returned,strict=__callWireOwner)=> {
      if(strict) __validateCallWire(parameters,returned);
      const roots=map=>{
        __assertTransportObject(map);
        const body=__isScriptMap(map)?__mapTransferBacking(map):__assertOrdinaryStore(map);
        return __wireEntryMap(body,__wireReference);
      };
      const graph={nodes:__wireCreate(null),parameters:__props(roots(parameters)),returned:__props(roots(returned)),parametersMapId:__isScriptMap(parameters) ? __reference(parameters).v : undefined,returnedMapId:__isScriptMap(returned) ? __reference(returned).v : undefined};
      let dates;
      // Map iteration sees newly discovered nested objects too. Keep removed input objects:
      // their mutations still affect references retained in the calling VM.
      __wireMapItems(__transferObjects,(value,id)=>{
        // Repeated child calls revisit many retained Maps. The allocation brand
        // lets us validate their backing once and skip unrelated carrier checks.
        if(__isScriptMap(value)) {
          const data=__mapTransferBacking(value);
          graph.nodes[id]=__encodeGraphNode({array:false,map:true,diagnosticSlots:__sqlSlots.capture(data)},__wireEntryMap(data,__wireReference));
          return;
        }
        const scalar=__mapWireKind(value);
        const long=__isLongBox(value), decimal=__isDecimalBox(value), bytes=__isNativeByteArray(value);
        const values=scalar.date!==undefined?__dateWireValues(value):long || bytes || scalar.boxed!==undefined?{}:__wireEntryMap(value,__wireReference);
        if(scalar.date!==undefined) (dates??=__wireCreate(null))[id]=true;
        graph.nodes[id]=__encodeGraphNode({...scalar,array:__wireIsArray(value),length:__wireIsArray(value)?value.length:undefined,map:false,long:long && !decimal?value.text:undefined,decimal:decimal?value.text:undefined,bytes:bytes?__bytesToWire(value):undefined,byteIdentity:bytes?__wireWeakGet(__byteIdentities,value):undefined,byteArray:__isXFByteArray(value),blob:__isNativeBlob(value),clob:__isNativeClob(value),field:__isScriptField(value)},values);
      });
      __validateDatePropertyGraphs(graph,dates);
      // A later object's getter can mutate an already visited Map. Capture epochs
      // after all guest callbacks, not alongside each node's earlier entry scan.
      __wireMapItems(__transferObjects,(value,id)=>{if(__isScriptMap(value)) graph.nodes[id].v.mapEpoch=value.version;});
      return graph;
    };
`;
