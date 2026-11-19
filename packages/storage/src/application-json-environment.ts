import { randomUUID } from 'node:crypto';

/** Let QuickJS serialize normally; only the compatibility Long value needs a
 * token the engine cannot emit from Number. No second guest traversal.
 * The patch targets the real guest global `JSON`: host environments inline
 * captured-intrinsics snapshots whose lexical `JSON` binding must not
 * receive (or mask) the approved stringify. */
export function exactLongJsonEnvironment() {
  return `
    const __wrapJsonLong = (() => {
      const guestJSON=globalThis.JSON;
      const stringify=guestJSON.stringify, apply=Reflect.apply, get=Reflect.get;
      const Refusal=TypeError, ProxyClass=Proxy, isArray=Array.isArray, create=Object.create;
      const object=Object, setPrototype=Object.setPrototypeOf;
      const primitiveSlots=[Number.prototype.valueOf,String.prototype.valueOf,Boolean.prototype.valueOf,BigInt.prototype.valueOf];
      const mapGet=WeakMap.prototype.get,mapSet=WeakMap.prototype.set,MapClass=WeakMap;
      // Capture the trusted bridge before user ScriptFunctions can overwrite its global.
      const refuseHost=__jsonCompatibilityRefusal;
      const refuse=message=>{refuseHost(message);throw new Refusal(message);};
      const define=Object.defineProperty;
      const brands=new WeakSet(), add=WeakSet.prototype.add, has=WeakSet.prototype.has;
      const exec=RegExp.prototype.exec, bigint=BigInt, indexOf=String.prototype.indexOf;
      const slice=String.prototype.slice, integer=/^-?(?:0|[1-9][0-9]*)$/;
      const prefix=${JSON.stringify('"~xtea-long-' + randomUUID() + '-')};
      let serial=0;
      const checkedText=text => {
        if(typeof text!=='string' || text.length>20 || apply(exec,integer,[text])?.[0]!==text ||
          bigint(text)<-9223372036854775808n || bigint(text)>9223372036854775807n)
          refuse('Invalid exact Long');
        return text;
      };
      // Let the engine build and traverse its actual property list. The view
      // observes only native visits, after toJSON and before unboxing. It does
      // not enumerate the source, replay a getter or inspect skipped values.
      function stringifyPropertyList(value,replacer,space,tokenize) {
        const views=new MapClass();
        function entering(item) {
          const type=typeof item;
          if(item===null || (type!=='object' && type!=='function' && type!=='bigint')) return item;
          return {toJSON(key) {
            const hook=get(object(item),'toJSON',item);
            return presented(typeof hook==='function' ? apply(hook,item,[key]) : item);
          }};
        }
        function presented(item) {
          if(apply(has,brands,[item])) return tokenize(item);
          if(item===null || typeof item!=='object') return item;
          // Keep native primitive-box unboxing and its observable coercions.
          for(let i=0;i<4;i++) {try {apply(primitiveSlots[i],item,[]);return item;} catch (_) {}}
          let view=apply(mapGet,views,[item]);
          if(!view) {
            // Native JSON handles keys, ordering, array length, formatting and
            // cycle detection. A stable post-toJSON view preserves identities.
            const array=isArray(item);
            view=new ProxyClass(array?[]:create(null),{get(_target,key) {
              const child=get(item,key,item);
              return key==='length' && array ? child : entering(child);
            }});
            apply(mapSet,views,[item,view]);
          }
          return view;
        }
        return stringify(entering(value),replacer,space);
      }
      guestJSON.stringify = function stringifyWithExactLong(value, replacer, space) {
          if(typeof __encodeLong==='function' && replacer===__encodeLong) return stringify(value,replacer,space);
          const tokens=create(null), start=prefix+(++serial)+'-';
          let count=0;
          const tokenize=item=>{
            if(!apply(has,brands,[item])) return item;
            const text=checkedText(item.text);
            const marker=start+(++count)+'~"';
            tokens[marker]={text,seen:false};
            return apply(slice,marker,[1,-1]);
          };
          const result=isArray(replacer) ? stringifyPropertyList(value,replacer,space,tokenize)
            : stringify(value,function(key,item) {
                return tokenize(typeof replacer==='function' ? apply(replacer,this,[key,item]) : item);
              },space);
          if(!count) return result;
          // Each engine-emitted marker must appear exactly once. A guessed or
          // copied token in an ordinary string/key cannot silently replace it.
          let offset=0, output='', seen=0, hit;
          while((hit=apply(indexOf,result,[start,offset]))>=0) {
            const end=apply(indexOf,result,['"',hit+start.length]);
            if(end<0) break;
            const marker=apply(slice,result,[hit,end+1]), token=tokens[marker];
            output+=apply(slice,result,[offset,hit]);
            if(token) {
              if(token.seen) refuse('Ambiguous exact Long JSON token');
              token.seen=true; seen++; output+=token.text;
            } else output+=apply(slice,result,[hit,end+1]);
            offset=end+1;
          }
          if(seen!==count) refuse('Missing exact Long JSON token');
          return output+apply(slice,result,[offset]);
      };
      const brand=box=>apply(add,brands,[box]);
      const wrap=(prototype,text) => {
        // Retain the exact slot, LongBox prototype, and String/Number/Map
        // behaviour; the native-visit brand identifies only actual Longs.
        const box=object(bigint(checkedText(text)));
        setPrototype(box,prototype);
        define(box,'text',{value:text,enumerable:true,writable:true,configurable:true});
        brand(box);
        return box;
      };
      define(wrap,'brand',{value:brand});
      return wrap;
    })();
`;
}
