/** HashMap<String,Object> exposed by XFScriptable; views stay attached to their map.
 * Iteration order is deliberately unspecified (as in Java HashMap). */
export const mapEnvironment = `
    // Java Map values/keys use Map.equals, but opaque guest objects stay reference-only.
    const __mapEqual=(a,b)=>Object.is(a,b) || (a instanceof DecimalBox && b instanceof DecimalBox && a.text===b.text) || (a instanceof LongBox && b instanceof LongBox && !(a instanceof DecimalBox) && !(b instanceof DecimalBox) && BigInt(a.text)===BigInt(b.text)) || (a instanceof ScriptMap && b instanceof ScriptMap && a.equals(b));
    const __mapHash=value=> {
      if(value===null) return 0;
      if(typeof value==='boolean') return value?1231:1237;
      if(typeof value==='string') { let hash=0;for(let i=0;i<value.length;i++) hash=(Math.imul(31,hash)+value.charCodeAt(i))|0;return hash; }
      if(value instanceof DecimalBox) return __mapHash(value.text);
      if(value instanceof LongBox) { const n=BigInt.asUintN(64,BigInt(value.text));return Number(BigInt.asIntN(32,n^(n>>32n))); }
      if(typeof value==='number') { const view=new DataView(new ArrayBuffer(8));view.setFloat64(0,value);return (view.getInt32(0)^view.getInt32(4))|0; }
      if(value instanceof ScriptMap) return value.hashCode();
      if(value && typeof value==='object') return __mapHash(__reference(value).v);
      throw new Error('Map hashCode requires a supported value');
    };
    const __javaMapViews=new WeakMap(), __javaMapIterators=new WeakMap(), __javaViewProxy=Proxy;
    class ScriptMapView {
      constructor(map,kind) {
        this.map=map; this.kind=kind;
        // A JS property loop must not expose the backing map/kind as Java elements.
        const view=new __javaViewProxy(this,{ownKeys(){return __transportRefusal('Map view property enumeration; use iterator() or Java.from');}});
        __weakMapSet(__javaMapViews,view,kind);return view;
      }
      keys() { return [...Object.keys(this.map.data),...this.map.extra.keys()]; }
      item(key) {
        if(this.kind==='keys') return key;
        if(this.kind==='values') return this.map.get(key);
        const map=this.map;
        return { getKey:()=>key, getValue:()=>map.get(key), setValue:value=>map.put(key,value),
          equals:entry=>__mapEqual(entry?.getKey?.(),key) && __mapEqual(entry?.getValue?.(),map.get(key)),
          hashCode:()=>__mapHash(key)^__mapHash(map.get(key)) }; 
      }
      size() { return this.map.size(); }
      isEmpty() { return this.map.isEmpty(); }
      clear() { this.map.clear(); }
      contains(value) { return this.keys().some(key=>this.kind==='entries' ?
        __mapEqual(value?.getKey?.(),key) && __mapEqual(value?.getValue?.(),this.map.get(key)) : __mapEqual(this.item(key),value)); }
      remove(value) {
        const keys=this.keys(), index=keys.findIndex(key=>this.kind==='entries' ?
          __mapEqual(value?.getKey?.(),key) && __mapEqual(value?.getValue?.(),this.map.get(key)) : __mapEqual(this.item(key),value));
        if(index<0) return false;
        this.map.remove(keys[index]); return true;
      }
      equals(other) { if(this.kind==='values') return this===other;return other instanceof ScriptMapView && other.kind===this.kind && other.size()===this.size() && this.toArray().every(value=>other.contains(value)); }
      hashCode() { if(this.kind==='values') return __mapHash(__mapNonce+':values-view');return this.toArray().reduce((hash,value)=>(hash+(this.kind==='entries'?value.hashCode():__mapHash(value)))|0,0); }
      toString() { return '['+this.toArray().map(value=>this.kind==='entries'?String(value.getKey())+'='+String(value.getValue()):String(value)).join(', ')+']'; }
      add() { throw __javaImports().exception('UnsupportedOperationException','Map view: add is unsupported'); }
      addAll() { throw __javaImports().exception('UnsupportedOperationException','Map view: addAll is unsupported'); }
      containsAll(values) { return Array.from(values).every(value=>this.contains(value)); }
      removeAll(values) { const items=Array.from(values); let changed=false; for(const key of this.keys()) if(items.some(value=>this.kind==='entries' ? __mapEqual(value?.getKey?.(),key) && __mapEqual(value?.getValue?.(),this.map.get(key)) : __mapEqual(this.item(key),value))) { this.map.remove(key); changed=true; } return changed; }
      retainAll(values) { const items=Array.from(values); let changed=false; for(const key of this.keys()) if(!items.some(value=>this.kind==='entries' ? __mapEqual(value?.getKey?.(),key) && __mapEqual(value?.getValue?.(),this.map.get(key)) : __mapEqual(this.item(key),value))) { this.map.remove(key); changed=true; } return changed; }
      toArray() { return this.keys().map(key=>this.item(key)); }
      iterator() {
        const view=this, keys=this.keys(), version=this.map.version;
        let index=0,last,hasLast=false,expected=version;
        const check=()=>{ if(expected!==view.map.version) throw __javaImports().exception('ConcurrentModificationException','ConcurrentModificationException: Map view'); };
        const iterator={ hasNext() { check(); return index<keys.length; },
          next() { check(); if(index>=keys.length) throw __javaImports().exception('NoSuchElementException','NoSuchElementException: Map view'); last=keys[index++]; hasLast=true; return view.item(last); },
          remove() { check(); if(!hasLast) throw __javaImports().exception('IllegalStateException','IllegalStateException: Map iterator'); view.map.remove(last); expected=view.map.version; hasLast=false; } };
        __weakMapSet(__javaMapIterators,iterator,true);return iterator;
      }
      *[Symbol.iterator]() { const iterator=this.iterator(); while(iterator.hasNext()) yield iterator.next(); }
      forEach(callback) { for(const value of this) callback(value); }
    }
    const __copyJavaMapView=__method(ScriptMapView.prototype.toArray);
    // JavaScript Map uses reference identity for boxes (and conflates signed zero).
    // Keep the original key on overwrite and use the same equality as all views.
    class ScriptMapKeys {
      constructor() { this.entries=[]; }
      index(key) { return this.entries.findIndex(entry=>__mapEqual(entry[0],key)); }
      has(key) { return this.index(key)>=0; }
      get(key) { const index=this.index(key); return index<0?null:this.entries[index][1]; }
      set(key,value) { const index=this.index(key); if(index<0) this.entries.push([key,value]); else this.entries[index][1]=value; }
      delete(key) { const index=this.index(key); if(index<0) return false;this.entries.splice(index,1);return true; }
      clear() { this.entries.length=0; }
      get size() { return this.entries.length; }
      *keys() { for(const entry of this.entries) yield entry[0]; }
      *values() { for(const entry of this.entries) yield entry[1]; }
    }
    const [ScriptMap,__allocatedMapBacking,__isScriptMap]=(()=>{
      const create=Object.create, freeze=Object.freeze, allocated=new WeakMap();
      const set=WeakMap.prototype.set.bind(allocated), get=WeakMap.prototype.get.bind(allocated), has=WeakMap.prototype.has.bind(allocated);
    class ScriptMap {
      constructor(values={}) {
        const data=create(null), extra=new ScriptMapKeys();
        set(this,freeze({__proto__:null,data,extra,entries:extra.entries}));
        this.data=data;this.extra=extra;this.version=0;this.putAll(values);
      }
      get(key) { return typeof key!=='string' ? (this.extra.has(key)?this.extra.get(key):null) : Object.hasOwn(this.data,key) ? this.data[key] : null; }
      getOrDefault(key,fallback) { return this.containsKey(key) ? this.get(key) : fallback; }
      put(key,value) { const old=this.get(key); if(!this.containsKey(key)) this.version++; if(typeof key==='string') this.data[key]=value; else this.extra.set(key,value); return old; }
      putAll(values) { if(values===null || typeof values!=='object' || Array.isArray(values)) throw new Error('Map.putAll requires a Map'); if(__isScriptMap(values)) { for(const entry of values.entrySet()) this.put(entry.getKey(),entry.getValue()); } else {const pairs=Object.entries(values);for(let i=0;i<pairs.length;i++) this.put(pairs[i][0],pairs[i][1]);} }
      remove(key,...value) { const old=this.get(key); if(value.length && (!this.containsKey(key) || !__mapEqual(old,value[0]))) return false; if(this.containsKey(key)) { if(typeof key==='string') delete this.data[key]; else this.extra.delete(key); this.version++; } return value.length ? true : old; }
      // HashMap.clear increments modCount even when empty (jdk8u402-b06:859–867).
      clear() { this.version++; for(const key of Object.keys(this.data)) delete this.data[key]; this.extra.clear(); }
      containsKey(key) { return typeof key==='string' ? Object.hasOwn(this.data,key) : this.extra.has(key); }
      containsValue(value) { return [...Object.values(this.data),...this.extra.values()].some(item=>__mapEqual(item,value)); }
      size() { return Object.keys(this.data).length+this.extra.size; }
      isEmpty() { return this.size()===0; }
      keySet() { return new ScriptMapView(this,'keys'); }
      values() { return new ScriptMapView(this,'values'); }
      entrySet() { return new ScriptMapView(this,'entries'); }
      forEach(callback) { for(const entry of this.entrySet()) callback(entry.getKey(),entry.getValue()); }
      putIfAbsent(key,value) { const old=this.get(key); if(old===null) this.put(key,value); return old; }
      replace(key,...values) { if(values.length===1) return this.containsKey(key) ? this.put(key,values[0]) : null; if(values.length===2 && this.containsKey(key) && __mapEqual(this.get(key),values[0])) { this.put(key,values[1]); return true; } return false; }
      replaceAll(callback) { for(const key of this.keySet()) this.put(key,callback(key,this.get(key))); }
      computeIfAbsent(key,callback) { const old=this.get(key); if(old!==null) return old; const value=callback(key); if(value!==null) this.put(key,value); return value; }
      computeIfPresent(key,callback) { const old=this.get(key); if(old===null) return null; const value=callback(key,old); if(value===null) this.remove(key); else this.put(key,value); return value; }
      compute(key,callback) { const value=callback(key,this.get(key)); if(value===null) this.remove(key); else this.put(key,value); return value; }
      merge(key,value,callback) { if(value===null) throw new Error('Map.merge requires a non-null value'); const old=this.get(key), next=old===null?value:callback(old,value); if(next===null) this.remove(key); else this.put(key,next); return next; }
      equals(other) { return other instanceof ScriptMap && other.size()===this.size() && this.keySet().toArray().every(key=>other.containsKey(key) && __mapEqual(other.get(key),this.get(key))); }
      clone() { return new ScriptMap(this); }
      hashCode() { let hash=0;for(const entry of this.entrySet()) hash=(hash+entry.hashCode())|0;return hash; }
      toString() { return '{'+this.entrySet().toArray().map(e=>(e.getKey()===this?'(this Map)':String(e.getKey()))+'='+(e.getValue()===this?'(this Map)':String(e.getValue()))).join(', ')+'}'; }
      toJSON() {
        if(__mapExtraSize(this)) throw new Error('Map key cannot be serialized: runtime arguments/returns require string keys');
        const seen=new WeakSet();
        const check=(value,path)=> {
          if(value===undefined || ['function','symbol','bigint'].includes(typeof value)) throw new Error('Map value cannot be serialized: '+path);
          if(value===null || typeof value!=='object') return;
          __assertTransportObject(value);
          if(__isLongBox(value) || __transportDate(value)!==undefined) return;
          if(seen.has(value)) throw new Error('Map value cannot be serialized (cycle): '+path);
          seen.add(value);
          const pairs=Object.entries(__isScriptMap(value)?__mapBacking(value):value);
          for(let i=0;i<pairs.length;i++) check(pairs[i][1],path+'.'+pairs[i][0]);
          seen.delete(value);
        };
        const data=__mapBacking(this), pairs=Object.entries(data);
        for(let i=0;i<pairs.length;i++) check(pairs[i][1],pairs[i][0]);
        return data;
      }
    }
    return [ScriptMap,get,has];
    })();
`;
