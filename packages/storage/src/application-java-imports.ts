import { javaListsEnvironment } from './application-java-lists';
import { javaDatesEnvironment } from './application-java-dates';
import { javaDecimalsEnvironment } from './application-java-decimals';

/** The static installer is compiled inside the guest only when Java is used.
 * QuickJS would otherwise parse the entire class table at every VM startup,
 * even though its initialization was already lazy. This eval never sees authored text. */
const javaInstaller = `(function(
      {Object, Function, Reflect, Proxy, String, Number, Math, Array, BigInt, WeakMap, Date, Error, Set, Symbol},
      __transportRefusal, __arrayMap, __fromEntries, __method, __apply, __stringIncludes,
      __weakMapGet, __weakMapSet, __isGuestProxy, __controlWire, ScriptMap, __isScriptMap,
      LongBox, __isLongBox, getSession, __javaMapViews, __javaMapIterators, __copyJavaMapView
    ){
      const create=Object.create, own=Object.hasOwn;
      const refuse=feature=>__transportRefusal('Web Java interop is not available for '+feature);
      const integer=Number.isInteger;
      class Throwable extends Error {
        constructor(message='') { super(String(message)); this.name=new.target.name; }
        getMessage() { return this.message; }
      }
      class Exception extends Throwable {}
      class RuntimeException extends Exception {}
      class IllegalArgumentException extends RuntimeException {}
      class IndexOutOfBoundsException extends RuntimeException {}
      class NumberFormatException extends IllegalArgumentException {}
      class ArithmeticException extends RuntimeException {}
      class NullPointerException extends RuntimeException {}
      class IOException extends Exception {}
      class UnsupportedEncodingException extends IOException {}
      class JSONException extends Exception {}
      ${javaListsEnvironment}
      ${javaDatesEnvironment}
      const nativeInteger=BigInt, integerText=Function.prototype.call.bind(BigInt.prototype.toString);
      ${javaDecimalsEnvironment}
      const exactValues=new WeakMap(), exactToken={};
      const exactNumber=value=>{
        const n=__weakMapGet(exactValues,value);
        return n===undefined?refuse('BigInteger argument or receiver'):n;
      };
      const parseExact=(value,radix)=>{
        if(typeof value!=='string' || !integer(radix)) return refuse('BigInteger constructor overload');
        if(value.length>4097) return refuse('BigInteger size limit');
        if(/[^\\x00-\\x7f]/.test(value)) return refuse('BigInteger non-ASCII digits');
        if(radix<2 || radix>36 || !/^[+-]?[0-9a-z]+$/i.test(value))
          throw new NumberFormatException('Invalid integer');
        const base=nativeInteger(radix);
        let n=0n;
        for(let i=value[0]==='+'||value[0]==='-'?1:0;i<value.length;i++) {
          const digit=Number.parseInt(value[i],36);
          if(digit>=radix) throw new NumberFormatException('Invalid integer');
          n=n*base+nativeInteger(digit);
        }
        return value[0]==='-'?-n:n;
      };
      class BigInteger {
        constructor(value,radix=10,...extra) {
          if(new.target!==BigInteger || extra.length) return refuse('BigInteger constructor overload');
          const n=radix===exactToken ? value : parseExact(value,radix);
          if(integerText(n<0n?-n:n,2).length>4096) return refuse('BigInteger size limit');
          __weakMapSet(exactValues,this,n);
        }
        static valueOf(value) {
          if(!Number.isSafeInteger(value)) return refuse('BigInteger.valueOf requires a safe integral number');
          return new BigInteger(nativeInteger(value),exactToken);
        }
        add(other) {return new BigInteger(exactNumber(this)+exactNumber(other),exactToken);}
        subtract(other) {return new BigInteger(exactNumber(this)-exactNumber(other),exactToken);}
        multiply(other) {return new BigInteger(exactNumber(this)*exactNumber(other),exactToken);}
        negate() {return new BigInteger(-exactNumber(this),exactToken);}
        abs() {const n=exactNumber(this);return n<0n?this.negate():this;}
        divide(other) {
          const divisor=exactNumber(other);
          if(divisor===0n) throw new ArithmeticException('Division by zero');
          return new BigInteger(exactNumber(this)/divisor,exactToken);
        }
        remainder(other) {
          const divisor=exactNumber(other);
          if(divisor===0n) throw new ArithmeticException('Division by zero');
          return new BigInteger(exactNumber(this)%divisor,exactToken);
        }
        signum() {const x=exactNumber(this);return x<0n?-1:x>0n?1:0;}
        compareTo(other) {const a=exactNumber(this),b=exactNumber(other);return a<b?-1:a>b?1:0;}
        equals(other) {return exactNumber(this)===__weakMapGet(exactValues,other);}
        toString(radix=10,...extra) {
          if(extra.length || !integer(radix)) return refuse('BigInteger.toString radix');
          return integerText(exactNumber(this),radix>=2 && radix<=36 ? radix : 10);
        }
        valueOf() {return refuse('BigInteger implicit numeric conversion');}
      }
      const builders=new WeakMap();
      const get=receiver=>{
        const value=__weakMapGet(builders,receiver);
        if(value===undefined) return refuse('StringBuilder receiver');
        return value;
      };
      const string=value=>{
        if(value===null || typeof value==='string' || typeof value==='boolean') return String(value);
        const builder=__weakMapGet(builders,value);
        if(builder!==undefined) return builder;
        return refuse('StringBuilder argument overload');
      };
      class StringBuilder {
        constructor(...args) {
          if(new.target!==StringBuilder || args.length>1) return refuse('StringBuilder constructor overload');
          const value=args[0];
          if(!args.length || (integer(value) && value>=0 && value<=2147483647))
            __weakMapSet(builders,this,''); // capacity is an allocation hint
          else if(integer(value) && value>=-2147483648 && value<0) throw new IllegalArgumentException('Negative capacity');
          else if(typeof value==='string' && value.length<=1024*1024) __weakMapSet(builders,this,value);
          else return refuse('StringBuilder constructor overload');
        }
        append(value,...extra) {
          if(extra.length) return refuse('StringBuilder.append overload');
          const text=get(this)+string(value);
          if(text.length>1024*1024) return refuse('StringBuilder size limit');
          __weakMapSet(builders,this,text);
          return this;
        }
        length() {return get(this).length;}
        charAt(index) {
          const value=get(this);
          if(!integer(index)) return refuse('StringBuilder.charAt overload');
          if(index<0 || index>=value.length) throw new IndexOutOfBoundsException(String(index));
          return value.charAt(index);
        }
        toString() {return get(this);}
      }
      const Integer=new Proxy({MIN_VALUE:-2147483648,MAX_VALUE:2147483647,parseInt(value,radix=10,...extra){
        if(extra.length || (value!==null && typeof value!=='string') || !integer(radix))
          return refuse('Integer.parseInt overload');
        if(value!==null && /[^\\x00-\\x7f]/.test(value)) return refuse('Integer.parseInt non-ASCII digits');
        if(value===null || radix<2 || radix>36 || !/^[+-]?[0-9a-z]+$/i.test(value))
          throw new NumberFormatException('Invalid integer');
        let result=0;
        const signed=value[0]==='-' || value[0]==='+';
        const limit=value[0]==='-'?2147483648:2147483647;
        for(let i=signed?1:0;i<value.length;i++) {
          const digit=Number.parseInt(value[i],36);
          if(digit>=radix || (result=result*radix+digit)>limit)
            throw new NumberFormatException('Invalid integer');
        }
        return value[0]==='-' && result!==0 ? -result : result;
      }},{get(target,key){return own(target,key)?target[key]:refuse('Integer.'+String(key));}});
      function HashMap(...args) {
        if(!new.target || new.target!==HashMap) return refuse('HashMap call/subclass');
        if(!args.length) return new ScriptMap();
        const value=args[0];
        if(args.length===1 && __isScriptMap(value)) return new ScriptMap(value);
        if(args.length>2 || typeof value!=='number' || !integer(value) || value>2147483647 ||
          (args.length===2 && typeof args[1]!=='number')) return refuse('HashMap constructor overload');
        if(value<0 || (args.length===2 && !(Math.fround(args[1])>0)))
          throw new IllegalArgumentException('HashMap capacity or load factor');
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
      class Runnable {
        #run;
        constructor(implementation,...extra) {
          if(new.target!==Runnable || extra.length) return refuse('Runnable constructor overload');
          if(typeof implementation==='function' && !__isGuestProxy(implementation)) this.#run=implementation;
          else {
            if(!implementation || typeof implementation!=='object' || __isGuestProxy(implementation))
              return refuse('Runnable implementation');
            const descriptor=Object.getOwnPropertyDescriptor(implementation,'run');
            if(Reflect.ownKeys(implementation).length!==1 || !descriptor ||
              typeof descriptor.value!=='function' || __isGuestProxy(descriptor.value))
              return refuse('Runnable requires one run implementation');
            this.#run=descriptor.value;
          }
        }
        run(...args) {
          if(args.length) return refuse('Runnable.run overload');
          __apply(this.#run,this,[]);
        }
      }
      const MapInterface=javaInterface('Map',__isScriptMap);
      const standards=new WeakMap();
      const StandardCharsets=Object.freeze(__fromEntries(__arrayMap(
        ['UTF-8','UTF-16','UTF-16BE','UTF-16LE','US-ASCII','ISO-8859-1'],name=>{
          const charset=Object.freeze({name:()=>name,toString:()=>name});
          __weakMapSet(standards,charset,name);return [name.replace(/-/g,'_'),charset];
        })));
      const Objects=Object.freeze({
        requireNonNull(value,...args) {
          if(args.length>1||(args.length && args[0]!==null && typeof args[0]!=='string'))
            return refuse('Objects.requireNonNull overload');
          if(value==null) throw new NullPointerException(args[0]);
          return value;
        },
        isNull(value) {return value===null;}, nonNull(value) {return value!==null;},
      });
      const errors={ConcurrentModificationException,NoSuchElementException,IllegalStateException,UnsupportedOperationException,
        NullPointerException,UnsupportedEncodingException,JSONException};
      const classes={'java.util.HashMap':HashMap,'java.util.ArrayList':ArrayList,'javax.swing.JOptionPane':JOptionPane,
        'java.util.HashSet':HashSet,'java.util.Set':SetInterface,'java.util.Map':MapInterface,
        'java.util.Objects':Objects,'java.nio.charset.StandardCharsets':StandardCharsets,
        'java.io.IOException':IOException,'java.io.UnsupportedEncodingException':UnsupportedEncodingException,
        'org.json.JSONException':JSONException,
        'java.util.List':List,'java.util.Collection':Collection,'java.util.Iterator':Iterator,
        'java.lang.Runnable':Runnable,'java.util.Date':JavaDate,'java.util.GregorianCalendar':GregorianCalendar,
        'xeadDriver.XFUtility':XFUtility,
        'java.util.ConcurrentModificationException':ConcurrentModificationException,
        'java.util.NoSuchElementException':NoSuchElementException,
        'java.lang.StringBuilder':StringBuilder,'java.lang.Integer':Integer,
        'java.lang.Throwable':Throwable,'java.lang.Exception':Exception,
        'java.lang.RuntimeException':RuntimeException,'java.lang.IllegalArgumentException':IllegalArgumentException,
        'java.lang.IndexOutOfBoundsException':IndexOutOfBoundsException,
        'java.lang.NumberFormatException':NumberFormatException,
        'java.lang.ArithmeticException':ArithmeticException,
        'java.lang.IllegalStateException':IllegalStateException,
        'java.lang.UnsupportedOperationException':UnsupportedOperationException,
        'java.lang.NullPointerException':NullPointerException,
        'java.math.BigInteger':BigInteger,'java.math.BigDecimal':BigDecimal,'java.math.RoundingMode':roundingModes};
      const className=new WeakMap();
      for(const name of Object.keys(classes)) __weakMapSet(className,classes[name],name.slice(name.lastIndexOf('.')+1));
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
      },from(value){
        if(arguments.length!==1) return refuse('Java.from overload');
        return collectionCopy(value,'Java.from requires a registered Collection');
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
      const chars=value=>{
        if(typeof value==='string') return value;
        if(value===null) throw new NullPointerException();
        const builder=__weakMapGet(builders,value);
        if(builder!==undefined) return builder;
        return refuse('String.contains CharSequence overload');
      };
      return {Java:api,JavaImporter,Packages:packageOf(''),chars,
        isCollection:value=>value instanceof Collection, collectionCopy,
        charset:value=>__weakMapGet(standards,value),
        exception:(type,message)=>new errors[type](message),
        ...__fromEntries(__arrayMap(roots,name=>[name,packageOf(name)]))};
    })`;

export const javaImportsEnvironment = `
  let __javaInstalled;
  const __javaImports=((compile, builtins)=>()=>__javaInstalled??=__apply(
    compile(${JSON.stringify(javaInstaller)}), undefined, [
      builtins, __transportRefusal, __arrayMap, __fromEntries, __method, __apply, __stringIncludes,
      __weakMapGet, __weakMapSet, __isGuestProxy, __controlWire, ScriptMap, __isScriptMap,
      LongBox, __isLongBox, ()=>session, __javaMapViews, __javaMapIterators, __copyJavaMapView
    ]
  ))(globalThis.eval, {Object, Function, Reflect, Proxy, String, Number, Math, Array, BigInt, WeakMap, Date, Error, Set, Symbol});
  {
    const define=Object.defineProperty;
    const unbox=Function.call.bind(String.prototype.valueOf);
    define(String.prototype,'equals',{configurable:true,writable:true,value:function(value){
      return typeof value==='string' && unbox(this)===value;
    }});
    define(String.prototype,'contains',{configurable:true,writable:true,value:function(value){
      const query=typeof value==='string'?value:__javaImports().chars(value);
      return __stringIncludes(unbox(this),query);
    }});
    if(typeof __encodeJavaString==='function') define(String.prototype,'getBytes',{
      configurable:true,writable:true,value:function(...args){
        if(args.length>1) return __transportRefusal('Web Java interop is not available for String.getBytes overload');
        const text=unbox(this), input=args.length?args[0]:'UTF-8';
        if(input===null) throw __javaImports().exception('NullPointerException','charset');
        const charset=typeof input==='string'?input:__javaImports().charset(input);
        if(charset===undefined) return __transportRefusal('String.getBytes requires a charset name or StandardCharsets value');
        return __encodeJavaString(text,charset);
      }
    });
    for(const name of ['Java','JavaImporter','Packages','java','javax','org','com','edu','net'])
      define(globalThis,name,{configurable:true,get:()=>__javaImports()[name],set:value=>define(globalThis,name,{value,writable:true,configurable:true})});
    // Nashorn load can read files/URLs and execute in another global. Do not
    // accept even bundled compatibility resources as a silent no-op.
    for(const name of ['load','loadWithNewGlobal']) define(globalThis,name,{
      configurable:true,writable:true,value:resource=>__transportRefusal('D16(a): '+name+' resource is unsupported'+(typeof resource==='string'?': '+resource.slice(0,160):'')),
    });
  }
`;
