/** Lazy, VM-local Java collection adapters. Lists are not cross-owner Map carriers. */
export const javaListsEnvironment = String.raw`
      class ConcurrentModificationException extends RuntimeException {}
      class NoSuchElementException extends RuntimeException {}
      class IllegalStateException extends RuntimeException {}
      class UnsupportedOperationException extends RuntimeException {}
      const lists=new WeakMap(), iterators=new WeakMap();
      const arrayPush=Function.call.bind(Array.prototype.push);
      const arraySplice=Function.call.bind(Array.prototype.splice);
      const arraySlice=Function.call.bind(Array.prototype.slice);
      const indexPattern=/^(?:0|[1-9][0-9]*)$/;
      const listState=value=>__weakMapGet(lists,value)??refuse('ArrayList receiver');
      function listIndex(value,size,allowEnd=false) {
        if(!integer(value)) return refuse('ArrayList index overload');
        if(value<0 || value>size || (!allowEnd && value===size))
          throw new IndexOutOfBoundsException(String(value));
        return value;
      }
      function removeAt(state,index) {
        state.version++;
        return arraySplice(state.items,index,1)[0];
      }
      class ArrayList {
        constructor(...args) {
          if(new.target!==ArrayList || args.length>1) return refuse('ArrayList constructor overload');
          let items=[];
          if(args.length) {
            if(isCollection(args[0])) {
              items=collectionCopy(args[0],'ArrayList Collection');
              if(items.length>100000) return refuse('ArrayList size limit');
            } else if(args[0]===null) throw new NullPointerException();
            else if(!integer(args[0]) || args[0]>2147483647 || args[0]<-2147483648)
              return refuse('ArrayList constructor overload');
            else if(args[0]<0) throw new IllegalArgumentException('Negative capacity');
          }
          const state={items,version:0};
          const ownKeys=Reflect.ownKeys, ownDescriptor=Object.getOwnPropertyDescriptor;
          const isIndex=key=>typeof key==='string' && indexPattern.test(key);
          const list=new Proxy(this,{
            ownKeys(target) {
              const keys=ownKeys(target);
              for(let i=0;i<items.length;i++) arrayPush(keys,String(i));
              return keys;
            },
            getOwnPropertyDescriptor(target,key) {
              if(!isIndex(key)) return ownDescriptor(target,key);
              return +key<items.length ? {configurable:true,enumerable:true,writable:true,value:items[+key]} : undefined;
            },
            get(target,key,receiver) {
              if(isIndex(key)) return items[listIndex(+key,items.length)];
              return Reflect.get(target,key,receiver);
            },
            set(target,key,value) {
              if(!isIndex(key)) return refuse('ArrayList named assignment');
              items[listIndex(+key,items.length)]=value;
              return true;
            },
            defineProperty(){return refuse('ArrayList property descriptor');},
            deleteProperty(){return refuse('ArrayList property deletion');},
            preventExtensions(){return refuse('ArrayList preventExtensions');},
          });
          __weakMapSet(lists,list,state);
          return list;
        }
        add(...args) {
          if(args.length!==1 && args.length!==2) return refuse('ArrayList.add overload');
          const state=listState(this), size=state.items.length;
          const index=args.length===1 ? size : listIndex(args[0],size,true);
          if(size>=100000) return refuse('ArrayList size limit');
          if(index===size) arrayPush(state.items,args.at(-1));
          else arraySplice(state.items,index,0,args[1]);
          state.version++;
          return args.length===1 ? true : undefined;
        }
        size() {return listState(this).items.length;}
        isEmpty() {return this.size()===0;}
        get(index) {const {items}=listState(this);return items[listIndex(index,items.length)];}
        set(index,value) {
          const {items}=listState(this); index=listIndex(index,items.length);
          const old=items[index]; items[index]=value; return old;
        }
        clear() {const state=listState(this);state.version++;state.items.length=0;}
        iterator() {
          const state=listState(this);
          let cursor=0, last=-1, version=state.version;
          const check=()=>{if(version!==state.version) throw new ConcurrentModificationException();};
          const iterator=Object.create(null,{
            hasNext:{value:()=>cursor!==state.items.length},
            next:{value:()=>{
              check();
              if(cursor>=state.items.length) throw new NoSuchElementException();
              last=cursor; return state.items[cursor++];
            }},
            remove:{value:()=>{
              if(last<0) throw new IllegalStateException();
              check(); removeAt(state,last); cursor=last; last=-1; version=state.version;
            }},
          });
          __weakMapSet(iterators,iterator,true);
          return iterator;
        }
      }

      // Restrict equality to types whose Java equality we can reproduce. In
      // particular a JS number does not carry Java's Integer/Double provenance.
      const sets=new WeakMap(), NativeSet=Set;
      const setAdd=__method(Set.prototype.add), setHas=__method(Set.prototype.has);
      const setDelete=__method(Set.prototype.delete), setClear=__method(Set.prototype.clear);
      const setValues=__method(Set.prototype.values);
      const setSize=__method(Object.getOwnPropertyDescriptor(Set.prototype,'size').get);
      const setState=value=>__weakMapGet(sets,value)??refuse('HashSet receiver');
      const setKey=value=>value===null || typeof value==='string' || typeof value==='boolean'
        ? value : refuse('HashSet supports String, Boolean and null members');
      const collectionCopy=(value,feature)=>{
        const list=__weakMapGet(lists,value);
        if(list) return arraySlice(list.items);
        const set=__weakMapGet(sets,value);
        if(set) return Array.from(setValues(set.items));
        if(__weakMapGet(__javaMapViews,value)) return __copyJavaMapView(value);
        return refuse(feature);
      };
      class HashSet {
        constructor(...args) {
          if(new.target!==HashSet || args.length>2) return refuse('HashSet constructor overload');
          const state={items:new NativeSet(),version:0};
          const capacity=args[0];
          if(args.length===1 && capacity===null) throw new NullPointerException();
          if(args.length===1 && isCollection(capacity)) {
            const entries=collectionCopy(capacity,'HashSet Collection');
            if(entries.length>100000) return refuse('HashSet size limit');
            for(let i=0;i<entries.length;i++) setAdd(state.items,setKey(entries[i]));
          } else if(args.length) {
            if(!integer(capacity) || capacity<-2147483648 || capacity>2147483647 ||
              (args.length===2 && typeof args[1]!=='number')) return refuse('HashSet constructor overload');
            if(capacity<0 || (args.length===2 && !(Math.fround(args[1])>0)))
              throw new IllegalArgumentException('HashSet capacity or load factor');
          }
          // G3's ordinary for-each lowering uses JS property enumeration.
          // Reject it here instead of silently reporting an empty Java set.
          const value=new Proxy(this,{ownKeys(){return refuse('HashSet property enumeration; use iterator() or Java.from');}});
          __weakMapSet(sets,value,state);
          return value;
        }
        size() {
          if(arguments.length) return refuse('HashSet.size overload');
          return setSize(setState(this).items);
        }
        isEmpty() {
          if(arguments.length) return refuse('HashSet.isEmpty overload');
          return setSize(setState(this).items)===0;
        }
        contains(value) {
          if(arguments.length!==1) return refuse('HashSet.contains overload');
          return setHas(setState(this).items,setKey(value));
        }
        add(value) {
          if(arguments.length!==1) return refuse('HashSet.add overload');
          const key=setKey(value), state=setState(this);
          if(setHas(state.items,key)) return false;
          if(setSize(state.items)>=100000) return refuse('HashSet size limit');
          setAdd(state.items,key);state.version++;return true;
        }
        remove(value) {
          if(arguments.length!==1) return refuse('HashSet.remove overload');
          const state=setState(this);
          if(!setDelete(state.items,setKey(value))) return false;
          state.version++;return true;
        }
        clear() {
          if(arguments.length) return refuse('HashSet.clear overload');
          const state=setState(this);setClear(state.items);state.version++;
        }
        iterator() {
          if(arguments.length) return refuse('HashSet.iterator overload');
          const state=setState(this), items=collectionCopy(this,'HashSet iterator');
          let cursor=0,last=-1,version=state.version;
          const check=()=>{if(version!==state.version) throw new ConcurrentModificationException();};
          const iterator=Object.create(null,{
            hasNext:{value:()=>cursor<items.length},
            next:{value:()=>{check();if(cursor>=items.length) throw new NoSuchElementException();last=cursor++;return items[last];}},
            remove:{value:()=>{
              if(last<0) throw new IllegalStateException();check();setDelete(state.items,items[last]);last=-1;version=++state.version;
            }},
          });
          __weakMapSet(iterators,iterator,true);
          return iterator;
        }
      }
      const javaInterface=(name,has)=>Object.defineProperty(function(){return refuse(name+' construction');},Symbol.hasInstance,{value:has});
      const mapViewKind=value=>__weakMapGet(__javaMapViews,value);
      const isCollection=value=>!!(__weakMapGet(lists,value) || __weakMapGet(sets,value) || mapViewKind(value));
      const List=javaInterface('List',value=>!!__weakMapGet(lists,value));
      const SetInterface=javaInterface('Set',value=>!!__weakMapGet(sets,value) || ['keys','entries'].includes(mapViewKind(value)));
      const Collection=javaInterface('Collection',isCollection);
      const Iterator=javaInterface('Iterator',value=>!!(__weakMapGet(iterators,value) || __weakMapGet(__javaMapIterators,value)));
`;
