import type { OwnerClose, OwnerCloseSignal } from './application-owner-close';
import type {
  EvaluatorProgramRequest,
  EvaluatorRequest,
  TableEvaluators,
} from './application-table-evaluator';
import { isTerminalHostError, terminalHostError } from './errors';

/** Only owner-bound VM bridges call this adapter. The numeric Evaluator ID
 * cannot redirect a retained Evaluator to another receiver (e.g. SubList). */
export function ownerEvaluatorBoundary(
  registry: TableEvaluators,
  receiver: () => OwnerClose | undefined,
  close: (owner: OwnerClose, signal: OwnerCloseSignal) => void,
  beforeRewind: () => void,
  atomicWriteFaults = false,
) {
  const owners = new Map<number, OwnerClose>();
  const ownerOf = (id?: number) => {
    const owner = receiver();
    if (!owner?.transaction || (id !== undefined && owners.get(id) !== owner))
      throw terminalHostError(new Error('TableEvaluator: incorrect owner receiver.'));
    return owner;
  };
  return {
    program(input: EvaluatorProgramRequest) {
      ownerOf(input.id);
      try {
        return registry.program(input);
      } catch (error) {
        // The host parser runs before guest eval. Send only its ordinary
        // syntax failure back as script data, not a terminal bridge fault.
        // Policy refusals have already been marked by retainedOwnerProgram.
        if (isTerminalHostError(error)) throw error;
        if (error instanceof SyntaxError) return { syntaxError: error.message };
        throw error;
      }
    },
    request(input: EvaluatorRequest) {
      if (input.action === 'create') {
        const owner = ownerOf();
        const created = registry.request(input) as { id: number };
        owners.set(created.id, owner);
        return created;
      }
      if (input.id === undefined) throw new Error('TableEvaluator: missing evaluator ID.');
      const owner = ownerOf(input.id);
      if (input.action === 'close') {
        close(owner, { origin: 'setter' });
        return null;
      }
      if (input.action !== 'nativeCatch') return registry.request(input);
      const [token, vmFault, message] = input.args;
      if (
        (token !== null && typeof token !== 'string') ||
        typeof vmFault !== 'boolean' ||
        typeof message !== 'string'
      )
        throw new Error('TableEvaluator: invalid native catch.');
      if (vmFault) throw terminalHostError(new Error('TableEvaluator VM: ' + message));
      registry.assertActive();
      beforeRewind();
      if (atomicWriteFaults && token !== null) {
        registry.request({ id: input.id, action: 'abort', args: [token] });
        return true; // Rethrow the original guest exception (not a host error).
      }
      // Release, not abort: the native helper rewinds the whole Session,
      // including the generated row and any real before-rule writes. A failed
      // release is terminal and must not become a successful method return.
      if (token !== null) registry.request({ id: input.id, action: 'finish', args: [token] });
      const { coordinator, owner: bound } = owner.transaction!;
      const result = coordinator.rewind(bound);
      if (result.kind !== 'rewound')
        throw terminalHostError(
          result.kind === 'terminal' && result.fault.kind === 'failed'
            ? result.fault.cause
            : new Error('TableEvaluator: owner rewind refused.'),
        );
      close(owner, { origin: 'native-catch', error: new Error(message) });
      return null;
    },
  };
}

/** Evaluator scripts share the caller's instance and VM; host handles own DB snapshots. */
export const evaluatorEnvironment = `
  class EvaluatorField extends ScriptField {
    constructor(definition, table, alias) {
      super(definition,table,alias,'evaluator');
    }
    checkError() {
      if (!this.definition.nullable && this.isNull()) this.setError(this.definition.name+'を入力してください。');
      if (this.isNoUpdate() && this.isValueChanged()) this.setError('更新できない項目です。');
      if (this.isTooLong()) this.setError(this.definition.name+': 入力桁数を超えています。');
      if (!this.isError()) {
        const raw=this.isBytea() || this.isBlobType() || this.isClob() ? this.evaluatorTransfer() : this.raw;
        const result=this.evaluator.request('checkField',{
          alias:this.alias,field:this.definition.id,value:raw==null?null:String(raw)
        });
        if (result.error) this.setError(result.error);
      }
    }
    setValueOfResultSet(operator) {
      if (this.isVirtualField()) return;
      if (!(operator instanceof TableOperator) || !operator.rows || operator.index<0 || operator.index>=operator.rows.length)
        throw new Error('TableOperatorの現在行を先に取得してください。');
      const value=operator.getValueOf(this.getFieldID());
      // This public boundary receives JDBC-like guest objects, not wire Base64.
      // BYTEA follows the source's toString branch; BINARY/Clob retain objects.
      // No public result-set assignment advances the independent old value.
      if(this.isBytea() || this.isBlobType()) {
        this.raw=this.binaryTransfer(value);this.binaryValue=this.isBytea()?String(value):value;
        this.binaryPending=null;this.binaryReadNull=false;this.ruleAssigned=false;this.columnOrigin='read';
      } else if(this.isClob()) {
        this.clobCurrent=value;this.raw=this.clobTransfer();this.ruleAssigned=false;this.columnOrigin='read';
      } else this.load(value);
    }
    getAutoNumber() {
      if (!this.isAutoNumberField()) return '';
      const option=__arrayFind(this.getTypeOptionList(),token=>__startsWith(token,'AUTO_NUMBER(') && __endsWith(token,')'));
      return option ? session.getNextNumber(option.slice(12,-1)) : '';
    }
  }
  class EvaluatorReference {
    constructor(evaluator,definition,index) { this.evaluator=evaluator;this.definition=definition;this.index=index; }
    getTableID() { return this.definition.target; }
    getTableAlias() { return this.definition.alias; }
    isOptional() { return this.definition.attributes.Optional==='T'; }
    getKeyFieldIDList() { return Array.from(this.definition.targetFields); }
    getFieldIDList() { return Array.from(this.definition.displayFields); }
    getWithKeyFieldIDList() { return __arrayMap(this.definition.fields,id=>__stringIncludes(id,'.')?id:this.evaluator.table.id+'.'+id); }
    getFieldList() { return this.definition.fieldDefinitions.map(field=>this.evaluator.getFieldOf(this.definition.alias+'_'+field.id)); }
    keyFields() { return this.getWithKeyFieldIDList().map(id=>{
      const cell=Object.values(this.evaluator.cells).find(field=>field.alias+'.'+field.definition.id===id);
      if(!cell) throw new Error('参照キーがありません: '+id);
      return cell;
    }); }
    isKeyNullable() { return this.keyFields().some(field=>field.isNullable()); }
    isKeyNull() { return this.keyFields().some(field=>field.isNull()); }
    setErrorOnRelatedFields() { for(const field of this.keyFields()) if(!field.isError())
      field.setError('参照先の'+this.definition.targetName+'が見つかりません。'); }
    getSelectSQL() { return this.evaluator.request('diagnostic',{kind:'reference',index:this.index,values:this.evaluator.values(true)}); }
  }
  // A non-strict runner is required for the retained Bindings proxy. Class
  // methods are strict and cannot contain a with statement. Only declaration
  // lowering runs on the host; all objects/closures stay in this guest VM.
  // Keep only reserved adapter parameters in the runner's enclosing scope, so
  // native typeof fallback cannot accidentally resolve constructor locals.
  const __evaluatorIntrinsic=eval, __evaluatorApply=Reflect.apply, __evaluatorDelete=Reflect.deleteProperty;
  const __evaluatorHasOwn=Object.hasOwn, __evaluatorCreate=Object.create, __evaluatorAssign=Object.assign;
  const __evaluatorProxy=Proxy, __evaluatorUnscopables=Symbol.unscopables;
  const __evaluatorParse=JSON.parse, __evaluatorQuote=JSON.stringify, __evaluatorString=String;
  const __evaluatorGlobal=globalThis, __evaluatorHas=Reflect.has;
  const __evaluatorTransfer=__method(ScriptField.prototype.evaluatorTransfer);
  const __evaluatorCheck=__method(EvaluatorField.prototype.checkError);
  const __evaluatorFloat=type=>__arrayIncludes(['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],type);
  const __ownCellData=(cell,key)=>{
    const descriptor=Object.getOwnPropertyDescriptor(cell,key);
    if(!descriptor || !Object.hasOwn(descriptor,'value')) throw new Error('TableEvaluatorの項目状態が不正です。');
    return descriptor.value;
  };
  const __newEvaluatorRunner=__evaluatorIntrinsic('(function(__evaluatorScope,__bindingTypeof){return function(__evaluatorSource){with(__evaluatorScope){return eval(__evaluatorSource);}}})');
  function __newEvaluatorBinding(cells,deniedFields,deny) {
    const bindings=__evaluatorAssign(__evaluatorCreate(null),cells,{instance});
    const declared=__evaluatorCreate(null), forwarded=__evaluatorCreate(null);
    let typeofIdentifier, entering=false;
    function __bindingTypeof(key,read) {
      const saved=typeofIdentifier; typeofIdentifier=key;
      try { return read(); } finally { typeofIdentifier=saved; }
    }
    const proxy=new __evaluatorProxy(bindings, {
      has:(target,key)=>{
        if(key==='eval') return entering || __evaluatorHas(__evaluatorGlobal,key);
        if(typeof key!=='string' || key==='__evaluatorSource' || key==='__evaluatorScope' || key==='__bindingTypeof') return false;
        if(key===typeofIdentifier) {
          // Only this operand may bypass the catch-all assignment scope. An
          // absent identifier then reaches native typeof, while lexical TDZ and
          // throwing getters still fail normally. Consume before any getter or
          // nested evaluation can run; no broad ReferenceError catch is needed.
          typeofIdentifier=undefined;
          return __evaluatorHasOwn(target,key) || __evaluatorHasOwn(deniedFields,key) || __evaluatorHas(__evaluatorGlobal,key);
        }
        if(__evaluatorHasOwn(target,key) || __evaluatorHasOwn(deniedFields,key)) return true;
        if(__evaluatorHas(__evaluatorGlobal,key)) {forwarded[key]=true;return true;}
        return !forwarded[key]; // retain previously unbound assignment targets
      },
      get:(target,key)=>{
        if(key===__evaluatorUnscopables) return undefined;
        if(key==='eval') {
          if(entering){entering=false;return __evaluatorIntrinsic;}
          return __evaluatorGlobal.eval;
        }
        if(__evaluatorHasOwn(deniedFields,key)) return deny(key);
        if(__evaluatorHasOwn(target,key)) return target[key];
        if(__evaluatorHas(__evaluatorGlobal,key)) return __evaluatorGlobal[key];
        if(!__identifier(key)) return undefined;
        // Preserve access to shared host adapters and legacy caller objects.
        // Script declarations/assignments never write into that fallback scope.
        return __evaluatorIntrinsic(key);
      },
      set:(target,key,value)=>{if(key==='eval') __evaluatorGlobal.eval=value; else target[key]=value;return true;},
      deleteProperty:(target,key)=>{
        if(declared[key] || __evaluatorHasOwn(deniedFields,key)) return false;
        return __evaluatorDelete(key==='eval' || !__evaluatorHasOwn(target,key) ? __evaluatorGlobal : target,key);
      }
    });
    const run=__newEvaluatorRunner(proxy,__bindingTypeof);
    return (text,names)=>{
      for(let i=0;i<names.length;i++) {
        const name=names[i]; declared[name]=true;
        if(!__evaluatorHasOwn(bindings,name)) bindings[name]=undefined;
      }
      entering=true; try{return __evaluatorApply(run,bindings,[text]);} finally {entering=false;}
    };
  }
  const __isEvaluatorError = Error.isError;
  const __evaluatorInternalErrorPrototype = InternalError.prototype;
  const __evaluatorOwnDescriptor = Object.getOwnPropertyDescriptor;
  const __evaluatorPrototype = Object.getPrototypeOf;
  class TableEvaluator {
    #run;
    #id;
    #fields;
    #references;
    #deniedFields;
    #fieldData=Object.create(null);
    #fieldCount=0;
    #runtimeCells=Object.create(null);
    #tableId;
    #pendingSelect;
    constructor(table) {
      const response=__evaluator(__adapterWire(()=>'{"action":"create","args":['+__evaluatorQuote(__evaluatorString(table))+']}'));
      const [result,metadata]=__adapterWire(()=>[__evaluatorParse(response),__evaluatorParse(response)]);
      this.id=this.#id=result.id; this.table=result.table; this.#tableId=metadata.table.id;
      // Private descriptor copies keep storage and phase traversal independent
      // of mutations to the public compatibility view.
      this.#fields=metadata.table.fields;
      this.#references=metadata.table.references;
      this.deniedFields=result.deniedFields; this.#deniedFields=metadata.deniedFields;
      this.keys=[]; this.order=''; this.selected=false;
      this.cells=Object.create(null);
      const pk=__arrayFind(this.table.keys,key=>key.type==='PK')?.fields || [];
      // Host selection also drives persistence/SQL, using the native INTEGER basic type.
      const detail=this.detailRowNoID=result.detailRowNoID;
      for(let i=0;i<this.#fields.length;i++) {
        const field=this.table.fields[i];
        const cell=new EvaluatorField(field,this.table.id,this.table.id);
        cell.evaluator=this; cell.primary=true; cell.key=__arrayIncludes(pk,field.id); cell.detailRowNumber=field.id===detail;
        cell.editable=false; this.#addCell(cell,this.#tableId,this.#fields[i]);
      }
      for(let i=0;i<this.#references.length;i++) {
        const ref=this.table.references[i];
        for(let j=0;j<ref.fieldDefinitions.length;j++) {
          const field=ref.fieldDefinitions[j];
          const cell=new EvaluatorField(this.table.references[i].fieldDefinitions[j],ref.target,ref.alias); cell.evaluator=this;
          this.#addCell(cell,ref.alias,field);
        }
      }
      this.referencesList=__arrayMap(this.table.references,(ref,index)=>new EvaluatorReference(this,ref,index));
      this.#run=__newEvaluatorBinding(this.cells,this.#deniedFields,key=>this.#request('deniedField',[key]));
      this.exceptionText='';
    }
    #addCell(cell,alias,metadata) {
      const name=alias+'_'+metadata.id;
      this.cells[name]=this.#runtimeCells[name]=cell;
      this.#fieldData[this.#fieldCount++]={cell,alias,id:metadata.id,type:metadata.type};
    }
    #request(action,args=[]) {
      if(action==='diagnostic') return __sqlReplay.evaluator({id:this.#id,action,args});
      return __adapterBridge(__evaluator,()=>'{"id":'+this.#id+',"action":'+__evaluatorQuote(action)+',"args":'+__wireJSON(args)+'}',__evaluatorParse);
    }
    request(action,...args) {
      if(!__arrayIncludes(['reference','diagnostic','checkField','log','close','clear'],action))
        throw new Error('未対応のTableEvaluator操作です: '+String(action));
      return this.#request(action,args);
    }
    getTableID() { return this.table.id; } getTableName() { return this.table.name; }
    getDetailRowNoID() { return this.detailRowNoID; }
    getInstance() { return instance; }
    getSession() { return session; }
    getKeyFieldList() { return Array.from(__arrayFind(this.table.keys,key=>key.type==='PK')?.fields || []); }
    getUniqueKeyList() { return this.table.keys.filter(key=>key.type==='SK').map(key=>key.fields.join(';')); }
    getFieldList() { return Object.values(this.cells); }
    getReferTableList() { return Array.from(this.referencesList); }
    getExceptionStream() {
      const self=this;
      return { print(text) { self.exceptionText+=String(text); self.request('log',String(text)); },
        println(text='') { self.exceptionText+=String(text)+'\\n'; self.request('log',String(text)); },
        write(text) { self.exceptionText+=String(text); self.request('log',String(text)); }, flush() {} };
    }
    setErrorAndCloseFunction() { this.#request('close',__evaluatorHasOwner ? [] : [this.exceptionText.trim()]); }
    getSQLToSelect() { return this.request('diagnostic',{kind:'select',keys:this.keys,order:this.order}); }
    getSQLToGetLastDetailRowNumberValue() { return this.request('diagnostic',{kind:'detail',values:this.values()}); }
    getSQLToCheckSKDuplication(keys,isToUpdate) { return this.request('diagnostic',{kind:'unique',fields:Array.from(keys),isToUpdate:!!isToUpdate,values:this.values()}); }
    getFieldCount() { return Object.keys(this.cells).length; }
    getFieldAt(index) { return Object.values(this.cells)[index] || null; }
    getFieldOf(source) { source=String(source); if(Object.hasOwn(this.#deniedFields,source)) return this.#request('deniedField',[source]); return this.cells[source] || null; }
    setValueOf(source,value) { const field=this.getFieldOf(source); if (field) field.value=value; }
    addValue(source,value) { this.setValueOf(source,value); }
    getValueOf(source) { return this.getFieldOf(source)?.value ?? null; }
    addKeyValue(...args) {
      if (args.length===2) this.keys.push({field:String(args[0]),value:args[1],prefix:this.keys.length?'AND':'',postfix:''});
      else if (args.length===4) this.keys.push({prefix:String(args[0]),field:String(args[1]),value:args[2],postfix:String(args[3])});
      else __refuseAdapter('addKeyValueには2個または4個の引数を指定してください。');
      // Both original overloads discard the existing select operator.
      this.selected=false; this.#pendingSelect=undefined; this.#request('clear');
    }
    setOrderBy(value) { this.order=String(value); }
    clear() {
      this.order=''; this.selected=false; this.#pendingSelect=undefined; this.#request('clear');
      for (const field of Object.values(this.cells)) field.value=null;
      // The original clear() retains the predicates; a fresh evaluator starts a new query.
    }
    #values(scoped=false,component=false) {
      const result=Object.create(null);
      for(let i=0;i<this.#fieldCount;i++) {
        const item=this.#fieldData[i], field=item.cell;
        if(!scoped && item.alias!==this.#tableId) continue;
        // Native BYTEA NULL tests the component object, not its SQL bytes.
        // A physical ResultSet read retains string text; an explicit byte[]
        // assignment retains the array. Do not materialize or coerce either.
        if(component && item.type==='BYTEA') {
          result[item.alias+'.'+item.id]=__weakMapGet(__byteIdentities,__ownCellData(field,'binaryValue'))===undefined ? 'text' : 'bytes';
          continue;
        }
        // The current value is script data. Read the actual cell storage,
        // never an overridable API predicate or caller-supplied definition.
        const raw=__arrayIncludes(['BYTEA','BINARY','VARBINARY','BLOB','CLOB'],item.type)
          ? __evaluatorTransfer(field) : __ownCellData(field,'raw');
        const value=component && __evaluatorFloat(item.type) && __ownCellData(field,'floatRead')
          ? __ownCellData(field,'floatValue') : raw;
        result[(scoped ? item.alias+'.' : '')+item.id]=value==null ? null :
          component && __evaluatorFloat(item.type) && Object.is(value,-0) ? '-0.0' : String(value);
      }
      return result;
    }
    values(scoped=false) { return this.#values(!!scoped); }
    #program(request) {
      const program=__evaluatorParse(__evaluatorCompile(request));
      if(__evaluatorHasOwner && program && __evaluatorHasOwn(program,'syntaxError'))
        throw new SyntaxError(program.syntaxError);
      return program;
    }
    evalScript(name,text) {
      // An object is not a diagnostic label. Extract primitive text before
      // entry, without invoking valueOf, toString or Symbol.toPrimitive.
      const label=name===null || __arrayIncludes(['string','number','boolean','bigint','undefined','symbol'],typeof name) ? __evaluatorString(name) : 'evalScript';
      return this.#withFields(()=>{ try {
        const program=this.#program('{"id":'+this.#id+',"text":'+__evaluatorQuote(__evaluatorString(text))+'}');
        if(program!==null) return this.#run(program.text,program.names);
      } catch(error) {
        // Decorate in place: the host tracks protected-read provenance by
        // identity, and the same thrown object must reach the owner boundary.
        try {
          if(error instanceof Error) {
            const message=Object.getOwnPropertyDescriptor(error,'message');
            if(message?.writable && Object.hasOwn(message,'value') && typeof message.value==='string')
              Object.defineProperty(error,'message',{__proto__:null,value:label+': '+message.value});
          }
        } catch { /* A decoration failure never replaces the thrown value. */ }
        throw error;
      } });
    }
    runScript(event,phase) { this.#event(__evaluatorString(event),__evaluatorString(phase)); }
    #withFields(action) {
      const ids=Object.keys(this.cells), saved=[];
      try {
        for (let i=0;i<ids.length;i++) {
          const id=ids[i]; Object.defineProperty(saved,i,{__proto__:null,value:Object.getOwnPropertyDescriptor(globalThis,id)}); globalThis[id]=this.cells[id];
        }
        return action();
      } finally {
        for (let i=saved.length-1;i>=0;i--) {
          const id=ids[i], descriptor=saved[i];
          if (descriptor) Object.defineProperty(globalThis,id,descriptor); else delete globalThis[id];
        }
      }
    }
    #event(event,phase) { this.#withFields(()=>{
      const prefix='{"id":'+this.#id+',"event":'+__evaluatorQuote(event)+',"phase":'+__evaluatorQuote(phase)+',"index":';
      for(let i=0;;i++) {
        const program=this.#program(prefix+i+'}');
        if(program===null) break;
        this.#run(program.text,program.names);
      }
    }); }
    #phase(selected) { if(selected!==null) this.#event(selected.event,selected.phase); }
    #runReferences(token) {
      for(let i=0;i<this.#references.length;i++) {
        const ref=this.#references[i];
        for(let j=0;j<ref.fieldDefinitions.length;j++) this.#runtimeCells[ref.alias+'_'+ref.fieldDefinitions[j].id].value=null;
      }
      this.#phase(this.#request('referencePhase',['start',token]));
      for(let index=0;index<this.#references.length;index++) {
        const ref=this.#references[index];
        const before=this.#request('referencePhase',['before',token,index,token===null ? null : this.#values(true,true)]);
        if(before===null) continue;
        this.#phase(before);
        // BR(alias) can fill a missing key. Submit the post-event values for
        // the lookup; the host returns the actual AR phase and required error.
        const {row,after,missing}=this.#request('referencePhase',['lookup',token,index,this.#values(true)]);
        if(row) for(let i=0;i<ref.fieldDefinitions.length;i++) {
          const field=ref.fieldDefinitions[i];
          if(!field.virtual) this.#runtimeCells[ref.alias+'_'+field.id].load(row[field.id]);
        }
        if(missing) for(let i=0;i<missing.fields.length;i++) this.#runtimeCells[missing.fields[i]].setError(missing.message);
        this.#phase(after);
      }
      this.#phase(this.#request('referencePhase',['end',token]));
    }
    #executeSelect(query) {
      this.#pendingSelect=undefined;
      const count=this.#request('select',[query]); this.selected=true; return count;
    }
    #select(phase) {
      try {
        // Native select() constructs the selection before BR. If BR throws,
        // next() can still execute that selection without rerunning BR.
        const query=__evaluatorHasOwner
          ? __adapterWire(()=>__evaluatorParse(__wireJSON({keys:this.keys,order:this.order})))
          : undefined;
        this.#pendingSelect=query;
        const fields=Object.values(this.#runtimeCells);
        for(let i=0;i<fields.length;i++) fields[i].value=null;
        this.#phase(phase);
        return this.#executeSelect(query ?? {keys:this.keys,order:this.order});
      } catch(error) { this.#ownerCatch(error); return 0; }
    }
    #ownerCatch(error,token=null) {
      if(!__evaluatorHasOwner) throw error;
      // Use captured brands/descriptors; neither an Error name nor a guest
      // accessor can turn an ordinary body throw into a host/VM refusal.
      const vmFault=__isEvaluatorError(error) && __evaluatorPrototype(error)===__evaluatorInternalErrorPrototype;
      const detail=__nativeParse(__readGuestError(error));
      const message=__evaluatorOwnDescriptor(detail,'message')?.value;
      if(this.#request('nativeCatch',[token,vmFault,message ?? 'TableEvaluator: スクリプト例外'])===true) throw error;
    }
    select() { return this.#select(this.#request('readPhase',['select'])); }
    next() {
      let found=false;
      try {
        if(!this.#pendingSelect) {
          const phase=this.#request('readPhase',['next']);
          if(phase!==null) this.#select(phase);
        }
        if(this.#pendingSelect) this.#executeSelect(this.#pendingSelect);
        const row=this.#request('next'); if (!row) return false;
        // Java assigns hasFound before loading fields or running AR/refs.
        found=true;
        for(let i=0;i<this.#fields.length;i++) {
          const field=this.#fields[i];
          if(!field.virtual) this.#runtimeCells[this.#tableId+'_'+field.id].load(row[field.id]);
        }
        this.#runReferences(null);
        for(let i=0;i<this.#fields.length;i++) {
          const cell=this.#runtimeCells[this.#tableId+'_'+this.#fields[i].id]; cell.oldValue=cell.value;
        }
      } catch(error) { this.#ownerCatch(error); }
      return found;
    }
    #write(kind,checkOnly) {
      // Keep the host's opaque operation token in this activation across
      // reference rules/child calls; no physical SQL handle is needed here.
      const token=this.#request('beginWrite',[!!checkOnly,kind]);
      let count=0;
      try {
        const fields=Object.values(this.#runtimeCells);
        for(let i=0;i<fields.length;i++) fields[i].clearErrorState();
        this.#runReferences(token);
        if (kind==='update') for(let i=0;i<this.#fields.length;i++) {
          const cell=this.#runtimeCells[this.#tableId+'_'+this.#fields[i].id];
          if (!this.#fields[i].virtual) __evaluatorCheck(cell);
        }
        const invalid=__arraySome(fields,field=>!!__ownCellData(field,'invalid'));
        const result=this.#request('persistWrite',[token,invalid ? null : this.#values(),invalid]);
        count=result.count;
        // Only an own field in the host reply can select private settlement.
        const validationEnd=__evaluatorHasOwn(result,'keepRuleWrites') && result.keepRuleWrites===true ? 'finish' : 'abort';
        if (result.abort===true) { this.#request(validationEnd,[token]); return result.count; }
        if (result.error) {
          this.getFieldOf(this.table.id+'_'+result.field).setError(result.error);
          this.#request(validationEnd,[token]); return 0;
        }
        const generated=Object.entries(result.generated ?? {});
        for(let i=0;i<generated.length;i++) this.getFieldOf(this.table.id+'_'+generated[i][0]).value=generated[i][1];
        try { this.#phase(result.after); }
        catch (error) {
          // Keep the shipped SubList-only fallback until the owner switch.
          if (!__evaluatorHasOwner && kind==='insert' && result.after && __nativeEvaluatorInsertAC?.()) {
            // Inspect only engine-branded errors, never guest diagnostic getters.
            const isError=__isEvaluatorError(error);
            if (isError && __evaluatorPrototype(error)===__evaluatorInternalErrorPrototype) throw error;
            const message=isError ? __evaluatorOwnDescriptor(error,'message')?.value : undefined;
            if (this.#request('abort',[token,true,typeof message==='string' ? message : null])===true) return result.count;
          }
          throw error;
        }
        this.#request('finish',[token]); return result.count;
      } catch (error) {
        if(__evaluatorHasOwner) { this.#ownerCatch(error,token); return count; }
        this.#request('abort',[token]); throw error;
      }
    }
    insert(checkOnly=false) { return this.#write('insert',checkOnly); }
    update(checkOnly=false) { return this.#write('update',checkOnly); }
    delete(checkOnly=false) { return this.#write('delete',checkOnly); }
  }
`;
