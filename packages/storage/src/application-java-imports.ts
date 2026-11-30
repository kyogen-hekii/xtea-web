/** Small Nashorn import facade over the existing, registered guest Map. No JVM,
 * reflection, filesystem or secondary VM; bindings are built only on first use. */
export const javaImportsEnvironment = `
  {
    let installed;
    const imports=()=>installed??=(function(){
      const create=Object.create, own=Object.hasOwn;
      const refuse=feature=>__transportRefusal('D16(a): Web Java interop is not available for '+feature);
      const integer=Number.isInteger;
      function HashMap(...args) {
        if(!new.target || new.target!==HashMap) return refuse('HashMap call/subclass');
        if(!args.length) return new ScriptMap();
        const value=args[0];
        if(args.length===1 && __isScriptMap(value)) return new ScriptMap(value);
        if(args.length>2 || typeof value!=='number' || !integer(value) || value>2147483647 ||
          (args.length===2 && typeof args[1]!=='number')) return refuse('HashMap constructor overload');
        if(value<0 || (args.length===2 && !(Math.fround(args[1])>0)))
          throw new RangeError('HashMap capacity or load factor');
        // Capacity is a Java allocation hint, not a request to reserve host memory.
        return new ScriptMap();
      }
      HashMap.prototype=ScriptMap.prototype;
      const option=(title,message,options)=>{
        const response=__controlWire('dialog',()=>[{kind:'option',title,message,options,fields:[]}]);
        return response.cancel?-1:response.choice;
      };
      const messageType=type=>type===-1 || type===0 || type===1 || type===2 || type===3;
      const JOptionPane=new Proxy({
        DEFAULT_OPTION:-1, YES_NO_OPTION:0, YES_NO_CANCEL_OPTION:1, OK_CANCEL_OPTION:2,
        YES_OPTION:0, NO_OPTION:1, CANCEL_OPTION:2, OK_OPTION:0, CLOSED_OPTION:-1,
        ERROR_MESSAGE:0, INFORMATION_MESSAGE:1, WARNING_MESSAGE:2, QUESTION_MESSAGE:3, PLAIN_MESSAGE:-1,
        showConfirmDialog(parent,message,title='確認',type=1,messageKind=3,...extra) {
          if(parent!==null || typeof message!=='string' || typeof title!=='string' || extra.length || !messageType(messageKind))
            return refuse('JOptionPane.showConfirmDialog overload');
          if(type===0) return option(title,message,['はい','いいえ']);
          if(type===1) return option(title,message,['はい','いいえ','キャンセル']);
          if(type===-1) return option(title,message,['OK']);
          if(type===2) {const choice=option(title,message,['OK','キャンセル']); return choice===1?2:choice;}
          return refuse('JOptionPane.showConfirmDialog option type');
        },
        showMessageDialog(parent,message,title='メッセージ',type=1,...extra) {
          if(parent!==null || typeof message!=='string' || typeof title!=='string' || extra.length || !messageType(type))
            return refuse('JOptionPane.showMessageDialog overload');
          option(title,message,['OK']);
        },
      },{get(target,key){return own(target,key)?target[key]:refuse('JOptionPane.'+String(key));}});
      const classes={'java.util.HashMap':HashMap,'javax.swing.JOptionPane':JOptionPane};
      const className=new WeakMap();
      __weakMapSet(className,HashMap,'HashMap');
      __weakMapSet(className,JOptionPane,'JOptionPane');
      const packages=new WeakMap();
      const namespaces=create(null);
      const roots=['java','javax','org','com','edu','net'];
      const packageOf=path=>{
        if(own(namespaces,path)) return namespaces[path];
        const value=new Proxy(create(null),{get(_target,key){
          if(typeof key!=='string') return undefined;
          const name=path?path+'.'+key:key;
          if(own(classes,name)) return classes[name];
          if(/^[a-z][a-zA-Z0-9_]*$/.test(key)) return packageOf(name);
          return refuse(name);
        }});
        __weakMapSet(packages,value,path); return namespaces[path]=value;
      };
      const api=new Proxy({type(name){
        if(typeof name!=='string') return refuse('Java.type argument');
        return own(classes,name)?classes[name]:refuse(name);
      }},{get(target,key){return own(target,key)?target[key]:refuse('Java.'+String(key));}});
      // Resolve class imports from right to left, without claiming unknown JS
      // variable names in the with scope. Known but unported imports refuse.
      const deferred={
        'java.lang':'|String|StringBuilder|Math|Integer|Long|Double|Float|Boolean|System|Exception|RuntimeException|',
        'java.util':'|ArrayList|List|Map|LinkedHashMap|HashSet|Set|Iterator|Date|Calendar|GregorianCalendar|Collections|Arrays|',
        'java.math':'|BigDecimal|BigInteger|RoundingMode|',
        'java.text':'|SimpleDateFormat|DecimalFormat|',
      };
      function JavaImporter(...values) {
        for(let i=0;i<values.length;i++)
          if(__weakMapGet(packages,values[i])===undefined && !__weakMapGet(className,values[i]))
            return refuse('JavaImporter argument');
        const resolve=key=>{
          if(typeof key!=='string') return undefined;
          for(let i=values.length-1;i>=0;i--) {
            const imported=values[i], path=__weakMapGet(packages,imported);
            if(path===undefined) {if(__weakMapGet(className,imported)===key) return imported; continue;}
            const name=path?path+'.'+key:key;
            if(own(classes,name)) return classes[name];
            if(own(deferred,path) && __stringIncludes(deferred[path],'|'+key+'|')) return name;
          }
        };
        return new Proxy(create(null),{
          has(_target,key){return resolve(key)!==undefined;},
          get(_target,key){const value=resolve(key); return typeof value==='string'?refuse(value):value;},
        });
      }
      return {Java:api,JavaImporter,Packages:packageOf(''),...__fromEntries(roots.map(name=>[name,packageOf(name)]))};
    })();
    const define=Object.defineProperty;
    for(const name of ['Java','JavaImporter','Packages','java','javax','org','com','edu','net'])
      define(globalThis,name,{configurable:true,get:()=>imports()[name],set:value=>define(globalThis,name,{value,writable:true,configurable:true})});
    // Nashorn load can read files/URLs and execute in another global. Do not
    // accept even bundled compatibility resources as a silent no-op.
    for(const name of ['load','loadWithNewGlobal']) define(globalThis,name,{
      configurable:true,writable:true,value:resource=>__transportRefusal('D16(a): '+name+' resource is unsupported'+(typeof resource==='string'?': '+resource.slice(0,160):'')),
    });
  }
`;
