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
      const option=this.getTypeOptionList().find(token=>token.startsWith('AUTO_NUMBER(') && token.endsWith(')'));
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
    getWithKeyFieldIDList() { return this.definition.fields.map(id=>id.includes('.')?id:this.evaluator.table.id+'.'+id); }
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
  function __newEvaluatorRunner(__evaluatorScope,__bindingTypeof) {
    return function(__evaluatorSource){with(__evaluatorScope){return eval(__evaluatorSource);}};
  }
  function __newEvaluatorBinding(cells,deniedFields) {
    const bindings=Object.assign(Object.create(null),cells,{instance});
    let typeofIdentifier;
    function __bindingTypeof(key,read) {
      const saved=typeofIdentifier; typeofIdentifier=key;
      try { return read(); } finally { typeofIdentifier=saved; }
    }
    const proxy=new Proxy(bindings, {
      has:(target,key)=>{
        if(typeof key!=='string' || ['__evaluatorSource','eval','__bindingTypeof'].includes(key)) return false;
        if(key===typeofIdentifier) {
          // Only this operand may bypass the catch-all assignment scope. An
          // absent identifier then reaches native typeof, while lexical TDZ and
          // throwing getters still fail normally. Consume before any getter or
          // nested evaluation can run; no broad ReferenceError catch is needed.
          typeofIdentifier=undefined;
          return Object.hasOwn(target,key);
        }
        return true;
      },
      get:(target,key)=>{
        if(key===Symbol.unscopables) return undefined;
        if(Object.hasOwn(deniedFields,key)) __refuseAdapter(deniedFields[key]);
        if(Object.hasOwn(target,key)) return target[key];
        if(typeof key!=='string' || !/^[A-Za-z_$][\\w$]*$/.test(key)) return undefined;
        // Preserve access to shared host adapters and legacy caller objects.
        // Script declarations/assignments never write into that fallback scope.
        return (0,eval)(key);
      },
      set:(target,key,value)=>{target[key]=value;return true;}
    });
    return {bindings,run:__newEvaluatorRunner(proxy,__bindingTypeof).bind(bindings)};
  }
  const __isEvaluatorError = Error.isError;
  const __evaluatorInternalErrorPrototype = InternalError.prototype;
  const __evaluatorOwnDescriptor = Object.getOwnPropertyDescriptor;
  const __evaluatorPrototype = Object.getPrototypeOf;
  class TableEvaluator {
    constructor(table) {
      const result=__adapterBridge(__evaluator,()=>JSON.stringify({action:'create',args:[String(table)]}),JSON.parse);
      this.id=result.id; this.table=result.table; this.scriptFunctions=result.scriptFunctions; this.deniedFields=result.deniedFields;
      this.keys=[]; this.order=''; this.selected=false;
      this.cells=Object.create(null);
      const pk=this.table.keys.find(key=>key.type==='PK')?.fields || [];
      // Host selection also drives persistence/SQL, using the native INTEGER basic type.
      const detail=this.detailRowNoID=result.detailRowNoID;
      for (const field of this.table.fields) {
        const cell=new EvaluatorField(field,this.table.id,this.table.id);
        cell.evaluator=this; cell.primary=true; cell.key=pk.includes(field.id); cell.detailRowNumber=field.id===detail;
        cell.editable=false; this.cells[this.table.id+'_'+field.id]=cell;
      }
      for (const ref of this.table.references) for (const field of ref.fieldDefinitions) {
        const cell=new EvaluatorField(field,ref.target,ref.alias); cell.evaluator=this;
        this.cells[ref.alias+'_'+field.id]=cell;
      }
      this.referencesList=this.table.references.map((ref,index)=>new EvaluatorReference(this,ref,index));
      this.binding=__newEvaluatorBinding(this.cells,this.deniedFields); this.compiledScripts=new Map();
      this.exceptionText='';
    }
    request(action,...args) { return __adapterBridge(__evaluator,()=>JSON.stringify({id:this.id,action,args}),JSON.parse); }
    getTableID() { return this.table.id; } getTableName() { return this.table.name; }
    getDetailRowNoID() { return this.detailRowNoID; }
    getInstance() { return instance; }
    getSession() { return session; }
    getKeyFieldList() { return Array.from(this.table.keys.find(key=>key.type==='PK')?.fields || []); }
    getUniqueKeyList() { return this.table.keys.filter(key=>key.type==='SK').map(key=>key.fields.join(';')); }
    getFieldList() { return Object.values(this.cells); }
    getReferTableList() { return Array.from(this.referencesList); }
    getExceptionStream() {
      const self=this;
      return { print(text) { self.exceptionText+=String(text); self.request('log',String(text)); },
        println(text='') { self.exceptionText+=String(text)+'\\n'; self.request('log',String(text)); },
        write(text) { self.exceptionText+=String(text); self.request('log',String(text)); }, flush() {} };
    }
    setErrorAndCloseFunction() { this.request('close',this.exceptionText.trim()); }
    getSQLToSelect() { return this.request('diagnostic',{kind:'select',keys:this.keys,order:this.order}); }
    getSQLToGetLastDetailRowNumberValue() { return this.request('diagnostic',{kind:'detail',values:this.values()}); }
    getSQLToCheckSKDuplication(keys,isToUpdate) { return this.request('diagnostic',{kind:'unique',fields:Array.from(keys),isToUpdate:!!isToUpdate,values:this.values()}); }
    getFieldCount() { return Object.keys(this.cells).length; }
    getFieldAt(index) { return Object.values(this.cells)[index] || null; }
    getFieldOf(source) { if(Object.hasOwn(this.deniedFields,source)) __refuseAdapter(this.deniedFields[source]); return this.cells[source] || null; }
    setValueOf(source,value) { const field=this.getFieldOf(source); if (field) field.value=value; }
    addValue(source,value) { this.setValueOf(source,value); }
    getValueOf(source) { return this.getFieldOf(source)?.value ?? null; }
    addKeyValue(...args) {
      if (args.length===2) this.keys.push({field:String(args[0]),value:args[1],prefix:this.keys.length?'AND':'',postfix:''});
      else if (args.length===4) this.keys.push({prefix:String(args[0]),field:String(args[1]),value:args[2],postfix:String(args[3])});
      else __refuseAdapter('addKeyValueには2個または4個の引数を指定してください。');
      // Both original overloads discard the existing select operator.
      this.selected=false; this.request('clear');
    }
    setOrderBy(value) { this.order=String(value); }
    clear() {
      this.order=''; this.selected=false; this.request('clear');
      for (const field of Object.values(this.cells)) field.value=null;
      // The original clear() retains the predicates; a fresh evaluator starts a new query.
    }
    values(scoped=false) {
      const result=Object.create(null);
      for (const field of Object.values(this.cells)) if (scoped || field.alias===this.table.id) {
        const raw=field.isBytea() || field.isBlobType() || field.isClob() ? field.evaluatorTransfer() : field.raw;
        result[(scoped ? field.alias+'.' : '')+field.definition.id]=raw==null ? null : String(raw);
      }
      return result;
    }
    // Native :173–181 appends shared functions to each Evaluator evaluation.
    // XF390 keeps its caller declarations in separate header/block Bindings;
    // relying on those functions having been installed globally loses helpers.
    evaluate(text) {
      let compiled=this.compiledScripts.get(text);
      if(!compiled) {
        compiled=this.request('compile',String(text)+'\\n'+this.scriptFunctions);
        this.compiledScripts.set(text,compiled);
      }
      for(const name of compiled.names) if(!Object.hasOwn(this.binding.bindings,name)) this.binding.bindings[name]=undefined;
      return this.binding.run(compiled.text);
    }
    evalScript(name,text) {
      if (String(text)==='') return;
      return this.withFields(()=>{ try { return this.evaluate(String(text)); }
        catch(error) { throw new Error(String(name)+': '+error.message); } });
    }
    runScript(event,phase) { this.event(String(event),String(phase)); }
    withFields(action) {
      const saved=new Map();
      for (const [id,field] of Object.entries(this.cells)) { saved.set(id,Object.getOwnPropertyDescriptor(globalThis,id)); globalThis[id]=field; }
      try { return action(); } finally {
        for (const [id,descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis,id,descriptor); else delete globalThis[id]; }
      }
    }
    event(event,phase) { this.withFields(()=>{
      for (const script of this.table.scripts) if (script.text!=='' && script.attributes.Hold!=='T' && script.event.split(/[,;]/).map(value=>value.trim()).includes(event) && (!phase || script.phase===phase))
        this.evaluate(script.text);
    }); }
    references(event) {
      for (const ref of this.table.references) for (const field of ref.fieldDefinitions) this.cells[ref.alias+'_'+field.id].value=null;
      this.event(event,'BR()');
      for (let index=0;index<this.table.references.length;index++) {
        const ref=this.table.references[index];
        const keys=ref.fields.map(source=>{
          const qualified=source.includes('.')?source:this.table.id+'.'+source;
          const field=Object.values(this.cells).find(field=>field.alias+'.'+field.definition.id===qualified);
          if (!field) throw new Error('参照キーがありません: '+source); return field;
        });
        // Native isKeyNullable and isKeyNull are independent composite predicates.
        if (event!=='AR' && keys.some(field=>field.definition.nullable) && keys.some(field=>field.isNull())) continue;
        this.event(event,'BR('+ref.alias+')');
        // AR always queries (native :475–493); writes skip only the nullable/null
        // predicate above (:521–523). Numeric zero is an isNull sentinel, but is
        // still a valid SQL key for a nonnullable reference. BR(alias) may also
        // fill a key: build the lookup from its post-event values.
        const row=this.request('reference',{index,values:this.values(true)});
        if (row) for (const field of ref.fieldDefinitions) if (!field.virtual) this.cells[ref.alias+'_'+field.id].load(row[field.id]);
        if (!row && event!=='AR' && ref.attributes.Optional!=='T') for (const field of keys) field.setError('参照先の'+ref.targetName+'が見つかりません。');
        if (row || event!=='AR') this.event(event,'AR('+ref.alias+')');
      }
      this.event(event,'AR()');
    }
    select() {
      for (const field of Object.values(this.cells)) field.value=null;
      this.event('BR','');
      const count=this.request('select',{keys:this.keys,order:this.order}); this.selected=true; return count;
    }
    next() {
      if (!this.selected) this.select();
      const row=this.request('next'); if (!row) return false;
      for (const field of this.table.fields) if (!field.virtual) this.cells[this.table.id+'_'+field.id].load(row[field.id]);
      this.references('AR');
      for (const field of this.table.fields) this.cells[this.table.id+'_'+field.id].oldValue=this.cells[this.table.id+'_'+field.id].value;
      return true;
    }
    write(kind,checkOnly) {
      const event={insert:'C',update:'U',delete:'D'}[kind];
      const token=this.request('begin',!!checkOnly,kind);
      try {
        for (const field of Object.values(this.cells)) field.clearErrorState();
        this.references('B'+event);
        if (kind==='update') for (const field of this.table.fields) {
          const cell=this.cells[this.table.id+'_'+field.id];
          if (!cell.isVirtualField()) cell.checkError();
        }
        if (Object.values(this.cells).some(field=>field.isError())) { this.request('abort',token); return 0; }
        const result=this.request('persist',{kind,values:this.values()});
        if (result.error) {
          this.getFieldOf(this.table.id+'_'+result.field).setError(result.error);
          this.request('abort',token); return 0;
        }
        for (const [id,value] of Object.entries(result.generated ?? {})) this.getFieldOf(this.table.id+'_'+id).value=value;
        if (result.count===1) {
          try { this.event('A'+event,''); }
          catch (error) {
            if (kind==='insert' && __nativeEvaluatorInsertAC()) {
              // Test the engine brand before touching the object: never coerce
              // a thrown value or run arbitrary diagnostic getters/proxy traps.
              const isError=__isEvaluatorError(error);
              if (isError && __evaluatorPrototype(error)===__evaluatorInternalErrorPrototype) throw error;
              const message=isError ? __evaluatorOwnDescriptor(error,'message')?.value : undefined;
              // Count recovery is independent of the optional diagnostic.
              if (this.request('abort',token,true,typeof message==='string' ? message : null)===true) return result.count;
            }
            throw error;
          }
        }
        this.request('finish',token); return result.count;
      } catch (error) { this.request('abort',token); throw error; }
    }
    insert(checkOnly=false) { return this.write('insert',checkOnly); }
    update(checkOnly=false) { return this.write('update',checkOnly); }
    delete(checkOnly=false) { return this.write('delete',checkOnly); }
  }
`;
