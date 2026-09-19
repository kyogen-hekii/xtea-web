/** Evaluator scripts share the caller's instance and VM; host handles own DB snapshots. */
export const evaluatorEnvironment = `
  class EvaluatorField {
    constructor(definition, table, alias) {
      this.definition=definition; this.table=table; this.alias=alias;
      this.raw=null; this.previous=null; this.error=''; this.warning='';
      this.editable=true; this.enabled=true; this.color='black'; this.valueList=[];
    }
    get value() { return this.raw === null ? this.getNullValue() : this.raw; }
    set value(value) { this.raw=value === undefined ? null : value; }
    get oldValue() { return this.previous === null ? this.getNullValue() : this.previous; }
    set oldValue(value) { this.previous=value; }
    get valueChanged() { return this.value !== this.oldValue; }
    getValue() { return this.value; } setValue(value) { this.value=value; }
    getOldValue() { return this.oldValue; } setOldValue(value) { this.oldValue=value; }
    isValueChanged() { return this.valueChanged; }
    getNullValue() { return ['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE'].includes(this.definition.type) ? 0 : ''; }
    isNull() { return this.value === this.getNullValue(); }
    getFieldID() { return this.definition.id; } getTableID() { return this.table; }
    getDataSourceID() { return this.alias+'_'+this.definition.id; }
    getTableAlias() { return this.alias; } getName() { return this.definition.name; }
    getError() { return this.error; }
    setError(value) { this.error=value === false ? '' : value === true ? '入力を確認してください。' : String(value); }
    isError() { return !!this.error; }
    getWarning() { return this.warning; } setWarning(value) { this.warning=String(value); }
    isEditable() { return this.editable; } setEditable(value) { this.editable=!!value; }
    isEnabled() { return this.enabled; } setEnabled(value) { this.enabled=!!value; }
    getColor() { return this.color; } setColor(value) { this.color=String(value); }
    getValueList() { return this.valueList; } setValueList(value) { this.valueList=Array.from(value); }
    load(value) {
      if (value != null && this.definition.type==='CHAR') value=String(value).trimEnd();
      if (value != null && ['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type) && Number.isSafeInteger(Number(value))) value=Number(value);
      // Keep large decimal strings exact; arithmetic must opt into a numeric conversion.
      this.raw=value;
    }
  }
  class TableEvaluator {
    constructor(table) {
      const result=JSON.parse(__evaluator(JSON.stringify({action:'create',args:[String(table)]})));
      this.id=result.id; this.table=result.table; this.keys=[]; this.order=''; this.selected=false;
      this.cells=Object.create(null);
      for (const field of this.table.fields) this.cells[this.table.id+'_'+field.id]=new EvaluatorField(field,this.table.id,this.table.id);
      for (const ref of this.table.references) for (const field of ref.fieldDefinitions)
        this.cells[ref.alias+'_'+field.id]=new EvaluatorField(field,ref.target,ref.alias);
    }
    request(action,...args) { return JSON.parse(__evaluator(JSON.stringify({id:this.id,action,args}))); }
    getTableID() { return this.table.id; } getTableName() { return this.table.name; }
    getFieldCount() { return Object.keys(this.cells).length; }
    getFieldAt(index) { const field=Object.values(this.cells)[index]; if (!field) throw new Error('フィールドがありません: '+index); return field; }
    getFieldOf(source) { const field=this.cells[source]; if (!field) throw new Error('フィールドがありません: '+source); return field; }
    setValueOf(source,value) { this.getFieldOf(source).value=value; }
    addValue(source,value) { this.setValueOf(source,value); }
    getValueOf(source) { return this.getFieldOf(source).value; }
    addKeyValue(...args) {
      if (args.length===2) this.keys.push({field:String(args[0]),value:args[1],prefix:this.keys.length?'AND':'',postfix:''});
      else if (args.length===4) this.keys.push({prefix:String(args[0]),field:String(args[1]),value:args[2],postfix:String(args[3])});
      else throw new Error('addKeyValueには2個または4個の引数を指定してください。');
    }
    setOrderBy(value) { this.order=String(value); }
    clear() {
      this.order=''; this.selected=false; this.request('clear');
      for (const field of Object.values(this.cells)) field.value=null;
      // The original clear() retains the predicates; a fresh evaluator starts a new query.
    }
    values(scoped=false) {
      const result=Object.create(null);
      for (const field of Object.values(this.cells)) if (scoped || field.alias===this.table.id)
        result[(scoped ? field.alias+'.' : '')+field.definition.id]=field.raw==null ? null : String(field.raw);
      return result;
    }
    event(event,phase) {
      const saved=new Map();
      for (const [id,field] of Object.entries(this.cells)) { saved.set(id,Object.getOwnPropertyDescriptor(globalThis,id)); globalThis[id]=field; }
      try {
        for (const script of this.table.scripts) if (script.attributes.Hold!=='T' && script.event.split(';').map(value=>value.trim()).includes(event) && script.phase===phase)
          (0,eval)(script.text);
      } finally {
        for (const [id,descriptor] of saved) { if (descriptor) Object.defineProperty(globalThis,id,descriptor); else delete globalThis[id]; }
      }
    }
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
        const allNull=keys.every(field=>field.isNull());
        if (event!=='AR' && allNull && keys.every(field=>field.definition.nullable)) continue;
        this.event(event,'BR('+ref.alias+')');
        const row=allNull ? null : this.request('reference',{index,values:this.values(true)});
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
      const token=this.request('begin',!!checkOnly);
      try {
        for (const field of Object.values(this.cells)) { field.error=''; field.warning=''; }
        this.references('B'+event);
        if (Object.values(this.cells).some(field=>field.isError())) { this.request('abort',token); return 0; }
        const result=this.request('persist',{kind,values:this.values()});
        if (result.error) {
          this.getFieldOf(this.table.id+'_'+result.field).setError(result.error);
          this.request('abort',token); return 0;
        }
        for (const [id,value] of Object.entries(result.generated ?? {})) this.getFieldOf(this.table.id+'_'+id).value=value;
        if (result.count===1) this.event('A'+event,'');
        this.request('finish',token); return result.count;
      } catch (error) { this.request('abort',token); throw error; }
    }
    insert(checkOnly=false) { return this.write('insert',checkOnly); }
    update(checkOnly=false) { return this.write('update',checkOnly); }
    delete(checkOnly=false) { return this.write('delete',checkOnly); }
  }
`;
