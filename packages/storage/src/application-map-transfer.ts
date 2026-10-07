/** Internal reference graph: never persisted in business data or exposed in API results. */
export type MapTransfer = {
  nodes: Record<
    string,
    {
      array: boolean;
      length?: number;
      map?: boolean;
      long?: string;
      values: Record<string, unknown>;
    }
  >;
  parameters: Record<string, unknown>;
  returned: Record<string, unknown>;
};

export const mapTransferEnvironment = `
    const __objectIds=new WeakMap(), __objects=new Map();
    let __nextObject=0;
    const __reference=value=> {
      if(value===null || typeof value!=='object') return value;
      let id=__objectIds.get(value);
      if(!id) { id=__mapNonce+':'+(++__nextObject); __objectIds.set(value,id); __objects.set(id,value); }
      return {$ref:id};
    };
    const __restoreGraph=graph=> {
      if(!graph) return;
      for(const [id,node] of Object.entries(graph.nodes)) if(!__objects.has(id)) {
        const value=node.long!==undefined?new LongBox(node.long):node.map?new ScriptMap():node.array?[]:{}; __objects.set(id,value); __objectIds.set(value,id);
      }
      const deref=value=>value && typeof value==='object' && Object.hasOwn(value,'$ref') ? __objects.get(value.$ref) : value;
      for(const [id,node] of Object.entries(graph.nodes)) {
        const object=__objects.get(id), value=object instanceof ScriptMap?object.data:object;
        if(object instanceof LongBox) { object.text=node.long; continue; }
        if(object instanceof ScriptMap && (Object.keys(object.data).length!==Object.keys(node.values).length || Object.keys(object.data).some(key=>!Object.hasOwn(node.values,key)))) object.version++;
        for(const key of Object.keys(value)) delete value[key];
        if(Array.isArray(value)) value.length=0;
        for(const [key,item] of Object.entries(node.values)) Object.defineProperty(value,key,{value:deref(item),writable:true,enumerable:true,configurable:true});
        if(Array.isArray(value)) value.length=node.length ?? value.length;
      }
    };
    const __restoreMap=(raw,roots)=>Object.fromEntries(Object.entries(raw).map(([key,value])=>
      [key,value!==null && typeof value==='object' && roots?.[key]?.$ref ? __objects.get(roots[key].$ref) : value]));
    const __exportGraph=(parameters,returned)=> {
      const roots=map=>Object.fromEntries(Object.entries(map instanceof ScriptMap?map.data:map).map(([key,value])=>[key,__reference(value)]));
      const graph={nodes:Object.create(null),parameters:roots(parameters),returned:roots(returned)};
      // Map iteration sees newly discovered nested objects too. Keep removed input objects:
      // their mutations still affect references retained in the calling VM.
      for(const [id,value] of __objects) graph.nodes[id]={array:Array.isArray(value),length:Array.isArray(value)?value.length:undefined,map:value instanceof ScriptMap,long:value instanceof LongBox?value.text:undefined,values:Object.fromEntries(Object.entries(value instanceof LongBox?{}:value instanceof ScriptMap?value.data:value).map(([key,item])=>[key,__reference(item)]))};
      return graph;
    };
`;
