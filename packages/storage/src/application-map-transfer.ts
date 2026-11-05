/** Internal reference graph: never persisted in business data or exposed in API results. */
export type MapTransfer = {
  nodes: Record<
    string,
    {
      array: boolean;
      length?: number;
      map?: boolean;
      /** Monotonic structural mutation history for this shared Map identity. */
      mapEpoch?: number;
      long?: string;
      bytes?: string;
      byteIdentity?: string;
      byteArray?: boolean;
      blob?: boolean;
      clob?: boolean;
      field?: boolean;
      values: Record<string, unknown>;
    }
  >;
  parameters: Record<string, unknown>;
  returned: Record<string, unknown>;
  /** Whole-Map identity is distinct from the shallow copies of its entry roots. */
  parametersMapId?: string;
  returnedMapId?: string;
};

export const mapTransferEnvironment = `
    const __objectIds=new WeakMap(), __objects=new Map(), __transferObjects=new Map();
    let __nextObject=0;
    // List row-model roots keep their actual native identities in this VM, but
    // are not a cross-VM graph merely because the host offered/paged a row.
    // Ordinary Map references publish them, including nested aliases discovered
    // while exporting. Published objects remain strong even if a Map removes them:
    // another VM may still retain those input aliases (the existing contract).
    const __reference=(value,listOnly=false)=> {
      if(value===null || typeof value!=='object') return value;
      let id=__objectIds.get(value);
      if(!id) { id=__mapNonce+':'+(++__nextObject); __objectIds.set(value,id); }
      // A prior private list index may have retired while a script kept the
      // actual object in a global/variant/closure. Re-publish that same ID/object.
      __objects.set(id,value);
      if(!listOnly) __transferObjects.set(id,value);
      return {$ref:id};
    };
    const __replaceMapData=(map,values,epoch)=> {
      if(epoch!==undefined && (!Number.isSafeInteger(epoch) || epoch<0)) throw Error('Transferred Map structural epoch is invalid');
      const changed=Object.keys(map.data).length!==Object.keys(values).length || Object.keys(map.data).some(key=>!Object.hasOwn(values,key));
      // Merge absolute epochs, never replay increments or rewind a local change.
      // Balanced edits invalidate old iterators; duplicate/value-only restores do not.
      map.version=Math.max(map.version+(changed?1:0),epoch??0);
      for(const key of Object.keys(map.data)) delete map.data[key];
      for(const [key,value] of Object.entries(values)) Object.defineProperty(map.data,key,{value,writable:true,enumerable:true,configurable:true});
    };
    const __restoreGraph=graph=> {
      if(!graph) return;
      for(const [id,node] of Object.entries(graph.nodes)) if(!__objects.has(id)) {
        const value=node.long!==undefined?new LongBox(node.long):node.bytes!==undefined?__bytesFromWire(node.bytes):node.byteArray?new XFByteArray(null):node.blob?Object.create(NativeBlob.prototype):node.clob?Object.create(NativeClob.prototype):node.field?Object.create(ScriptField.prototype):node.map?new ScriptMap():node.array?[]:{};
        __objects.set(id,value); __objectIds.set(value,id);
      }
      for(const id of Object.keys(graph.nodes)) __transferObjects.set(id,__objects.get(id));
      const deref=value=>value && typeof value==='object' && Object.hasOwn(value,'$ref') ? __objects.get(value.$ref) : value;
      for(const [id,node] of Object.entries(graph.nodes)) {
        const object=__objects.get(id), value=object instanceof ScriptMap?object.data:object;
        if(node.bytes!==undefined) {
          if(!(object instanceof NativeByteArray)) throw Error('Transferred byte-array identity is invalid');
          if(typeof node.byteIdentity!=='string' || !/^[0-9a-f]+$/.test(node.byteIdentity))throw Error('Transferred byte-array object text is invalid');
          __byteIdentities.set(object,node.byteIdentity);
          const bytes=__bytesFromWire(node.bytes);
          if(object.length!==bytes.length) throw Error('Transferred byte-array length changed');
          object.set(bytes);continue;
        }
        if(node.byteArray && !(object instanceof XFByteArray) || node.blob && !(object instanceof NativeBlob) || node.clob && !(object instanceof NativeClob) || node.field && !(object instanceof ScriptField)) throw Error('Transferred native field identity is invalid');
        if(object instanceof LongBox) { object.text=node.long; continue; }
        if(object instanceof ScriptMap) { __replaceMapData(object,Object.fromEntries(Object.entries(node.values).map(([key,item])=>[key,deref(item)])),node.mapEpoch); continue; }
        for(const key of Object.keys(value)) delete value[key];
        if(Array.isArray(value)) value.length=0;
        for(const [key,item] of Object.entries(node.values)) Object.defineProperty(value,key,{value:deref(item),writable:true,enumerable:true,configurable:true});
        if(Array.isArray(value)) value.length=node.length ?? value.length;
      }
    };
    const __restoreMap=(raw,roots)=>Object.fromEntries(Object.entries(raw).map(([key,value])=>
      [key,value!==null && typeof value==='object' && roots?.[key]?.$ref ? __objects.get(roots[key].$ref) : value]));
    const __restoreMapObject=(raw,graph,kind)=> {
      const id=graph?.[kind+'MapId'], map=id===undefined ? new ScriptMap() : __objects.get(id);
      if(!(map instanceof ScriptMap)) throw Error('Transferred '+kind+' Map identity is invalid');
      // Wire keys/codes may have been transformed by the owning frame after graph
      // capture. Reconcile on the existing Map so every alias sees those changes.
      __replaceMapData(map,__restoreMap(raw,graph?.[kind]));
      return map;
    };
    // A terminal snapshot must not stringify live objects after it captured its
    // Map roots: a getter may delete/replace a return key during that stringify.
    // Materialize each accessor once, then reread data properties without guest
    // callbacks, apply any terminal normalization, then derive both wire values
    // and reference roots from that same state (including aliased Map nodes).
    const __snapshotMaps=(getMaps,finalize)=> {
      const cached=new WeakMap();
      const body=value=>value instanceof ScriptMap?value.data:value;
      const checkedMaps=()=> {
        const maps=getMaps();
        for(const [name,map] of Object.entries(maps))
          if(!(map instanceof ScriptMap)) throw Error(name+' must be a Map');
        return maps;
      };
      const read=(object,key,d,materialize)=> {
        if(Object.hasOwn(d,'value')) return d.value;
        let cache=cached.get(object);if(!cache) cached.set(object,cache=new Map());
        let prior=cache.get(key);
        if(!prior || prior.get!==d.get || prior.set!==d.set) {
          if(!materialize) throw Error('Map changed during terminal snapshot');
          prior={get:d.get,set:d.set,value:d.get?.call(object)};cache.set(key,prior);
          changed=true;
        }
        return prior.value;
      };
      const entries=(value,materialize)=> {
        if(value instanceof NativeByteArray) return [];
        if(value instanceof ScriptMap && value.extra.size) throw Error('Map key cannot be serialized: runtime arguments/returns require string keys');
        const object=body(value), descriptors=Object.getOwnPropertyDescriptors(object);
        return Object.entries(descriptors).filter(([,d])=>d.enumerable).map(([key,d])=> {
          const item=read(object,key,d,materialize);
          if(item===undefined || ['function','symbol','bigint'].includes(typeof item) || (typeof item==='number' && !Number.isFinite(item))) throw Error('Map value cannot be serialized: '+key);
          return [key,__reference(item)];
        });
      };
      let changed=true, passes=0;
      while(changed) {
        if(++passes>1000) throw Error('Map terminal snapshot did not stabilize');
        changed=false;const count=__transferObjects.size;
        for(const map of Object.values(checkedMaps())) entries(map,true);
        // Include removed values still held by the caller, just like exportGraph.
        for(const value of __transferObjects.values()) entries(value,true);
        if(count!==__transferObjects.size) changed=true;
      }
      const maps=checkedMaps();
      // The trusted finalizer reads only materialized descriptors, never reruns a
      // guest getter/Map method. Its writes precede every graph and wire read.
      finalize?.(maps,(value,key)=> {
        const object=body(value), d=Object.getOwnPropertyDescriptor(object,key);
        return d?.enumerable ? read(object,key,d,false) : undefined;
      });
      const graph={nodes:Object.create(null),parameters:Object.fromEntries(entries(maps.parmMap,false)),returned:Object.fromEntries(entries(maps.returnMap,false)),parametersMapId:__reference(maps.parmMap).$ref,returnedMapId:__reference(maps.returnMap).$ref};
      for(const [id,value] of __transferObjects) {
        const values=Object.fromEntries(entries(value,false));
        const long=value instanceof LongBox?values.text:undefined;
        if(value instanceof LongBox && typeof long!=='string') throw Error('Map Long value cannot be serialized');
        graph.nodes[id]={array:Array.isArray(value),length:Array.isArray(value)?value.length:undefined,map:value instanceof ScriptMap,mapEpoch:value instanceof ScriptMap?value.version:undefined,long,bytes:value instanceof NativeByteArray?__bytesToWire(value):undefined,byteIdentity:value instanceof NativeByteArray?value.__identity:undefined,byteArray:value instanceof XFByteArray,blob:value instanceof NativeBlob,clob:value instanceof NativeClob,field:value instanceof ScriptField,values:value instanceof LongBox?{}:values};
      }
      const project=(value,path,seen)=> {
        if(value===null || typeof value!=='object') return value;
        const id=value.$ref, node=graph.nodes[id];
        if(node.long!==undefined) return {$xteaLong:node.long};
        if(node.bytes!==undefined) return {$xteaBytes:node.bytes};
        if(node.byteArray) return {$xteaByteArray:true};
        if(node.blob) return {$xteaBlob:true};
        if(node.clob) return {$xteaClob:true};
        if(node.field) return {$xteaField:true};
        if(seen.has(id)) throw Error('Map value cannot be serialized (cycle): '+path);
        seen.add(id);
        const result=node.array?new Array(node.length):Object.create(null);
        for(const [key,item] of Object.entries(node.values)) Object.defineProperty(result,key,{value:project(item,path+'.'+key,seen),enumerable:true,writable:true,configurable:true});
        seen.delete(id);return result;
      };
      const wire=roots=>Object.fromEntries(Object.entries(roots).map(([key,value])=>[key,project(value,key,new Set())]));
      return {parameters:wire(graph.parameters),returnMap:wire(graph.returned),graph};
    };
    const __exportGraph=(parameters,returned)=> {
      const roots=map=>Object.fromEntries(Object.entries(map instanceof ScriptMap?map.data:map).map(([key,value])=>[key,__reference(value)]));
      const graph={nodes:Object.create(null),parameters:roots(parameters),returned:roots(returned),parametersMapId:parameters instanceof ScriptMap ? __reference(parameters).$ref : undefined,returnedMapId:returned instanceof ScriptMap ? __reference(returned).$ref : undefined};
      // Map iteration sees newly discovered nested objects too. Keep removed input objects:
      // their mutations still affect references retained in the calling VM.
      for(const [id,value] of __transferObjects) graph.nodes[id]={array:Array.isArray(value),length:Array.isArray(value)?value.length:undefined,map:value instanceof ScriptMap,long:value instanceof LongBox?value.text:undefined,bytes:value instanceof NativeByteArray?__bytesToWire(value):undefined,byteIdentity:value instanceof NativeByteArray?value.__identity:undefined,byteArray:value instanceof XFByteArray,blob:value instanceof NativeBlob,clob:value instanceof NativeClob,field:value instanceof ScriptField,values:Object.fromEntries(Object.entries(value instanceof LongBox || value instanceof NativeByteArray?{}:value instanceof ScriptMap?value.data:value).map(([key,item])=>[key,__reference(item)]))};
      // A later object's getter can mutate an already visited Map. Capture epochs
      // after all guest callbacks, not alongside each node's earlier entry scan.
      for(const [id,value] of __transferObjects) if(value instanceof ScriptMap) graph.nodes[id].mapEpoch=value.version;
      return graph;
    };
`;
