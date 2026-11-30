/** Lazy, VM-local Java collection adapters. Lists are not cross-owner Map carriers. */
export const javaListsEnvironment = String.raw`
      class ConcurrentModificationException extends RuntimeException {}
      class NoSuchElementException extends RuntimeException {}
      class IllegalStateException extends RuntimeException {}
      const lists=new WeakMap();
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
            const other=__weakMapGet(lists,args[0]);
            if(other) items=arraySlice(other.items);
            else if(args[0]===null) throw new NullPointerException();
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
          return Object.create(null,{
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
        }
      }
`;
