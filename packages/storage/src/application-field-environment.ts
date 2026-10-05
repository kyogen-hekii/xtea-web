/** Guest objects keep raw NULL/exact decimals separate from the script-facing value. */
export const fieldEnvironment = `
  class ScriptField {
    constructor(definition, table, alias, kind='screen') {
      this.definition=definition; this.table=table; this.alias=alias; this.kind=kind;
      this.raw=null; this.previous=null; this.message=''; this.invalid=false; this.warning='';
      this.editable=true; this.enabled=true; this.color='black'; this.valueList=null;
      this.columnOrigin='initialize';
      this.floatRead=false; this.floatValue=0;
    }
    get value() { return this.kind==='column' ? this.columnValue() : this.floatRead ? this.floatValue : this.raw === null ? this.getNullValue() : this.raw; }
    set value(value) { this.raw=value === undefined ? null : value; this.floatRead=false; this.columnOrigin='set'; }
    columnValue() {
      const type=this.definition.type;
      const integer=['INTEGER','SMALLINT','BIGINT'].includes(type);
      const float=['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'].includes(type);
      if(integer || float) {
        if(this.raw!==null && this.raw!=='') return this.raw;
        if(this.columnOrigin==='read') return integer?'0':'0.0';
        return this.columnOrigin==='initialize'?0:'';
      }
      if(this.raw===null) {
        if(this.columnOrigin==='set' && type!=='DATE') return null;
        return '';
      }
      // Java trims control/ASCII whitespace; preserve Unicode spaces and exact numbers.
      const value=String(this.raw);let start=0,end=value.length;
      while(start<end && value.charCodeAt(start)<=32)start++;
      while(end>start && value.charCodeAt(end-1)<=32)end--;
      return value.slice(start,end);
    }
    get oldValue() { return this.previous === null ? this.getNullValue() : this.previous; }
    set oldValue(value) { this.previous=value === undefined ? null : value; }
    get valueChanged() { return this.value !== this.oldValue; }
    get error() { return this.message; } set error(value) { this.setError(value); }
    getValue() { return this.value; } setValue(value) { this.value=value; }
    getOldValue() { return this.oldValue; } setOldValue(value) { this.oldValue=value; }
    isValueChanged() { return this.valueChanged; }
    getNullValue() {
      if (['CHAR','VARCHAR','LONGVARCHAR','CLOB','DATE','TIME','TIMESTAMP'].includes(this.definition.type)) return '';
      return this.kind==='evaluator' ? (['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE'].includes(this.definition.type) ? 0 : '') : null;
    }
    isNull() { return this.value === this.getNullValue(); }
    getFieldID() { return this.definition.id; } getTableID() { return this.table; }
    getBasicType() {
      const type=this.definition.type;
      if (['SMALLINT','BIGINT'].includes(type)) return 'INTEGER';
      if (['DECIMAL','NUMERIC','REAL','DOUBLE','DOUBLE PRECISION'].includes(type)) return 'FLOAT';
      if (type==='TIMESTAMP') return 'DATETIME';
      if (['VARCHAR','LONGVARCHAR','LONG VARCHAR','TEXT','CLOB'].includes(type)) return 'STRING';
      if (type==='BLOB') return 'BYTEA';
      return type==='CHAR'?'STRING':type;
    }
    getTypeOptionList() {
      const options=this.definition.attributes?.TypeOptions || ''; const result=[];
      let start=0, depth=0;
      for (let at=0;at<options.length;at++) {
        if(options[at]==='(') depth++;
        else if(options[at]===')') depth--;
        else if(options[at]===',' && depth===0) { result.push(options.slice(start,at).trim()); start=at+1; }
      }
      result.push(options.slice(start).trim()); return result.filter(Boolean);
    }
    isNullable() { return this.definition.nullable; }
    isVirtualField() { return !!this.definition.virtual; }
    isFieldOnPrimaryTable() { return this.kind==='evaluator' && !!this.primary; }
    isKey() { return !!this.key; }
    isNoUpdate() { return this.definition.attributes?.NoUpdate==='T'; }
    isAutoDetailRowNumber() { return !!this.detailRowNumber; }
    isAutoNumberField() { return this.isFieldOnPrimaryTable() && (this.definition.attributes?.TypeOptions || '').includes('AUTO_NUMBER('); }
    isTooLong() { return this.definition.type==='CHAR' && String(this.value).length>this.definition.size; }
    getDataSourceID() { return this.alias+'_'+this.definition.id; }
    getTableAlias() { return this.alias; } getName() { return this.definition.name; }
    getError() { return this.message; }
    appendMessage(current,value) {
      if (!value || (this.kind==='screen' && current.includes(value))) return current;
      return current ? current+' '+value : value;
    }
    setError(value) {
      if (typeof value==='boolean') {
        this.invalid=value;
        if (!value) { this.message=''; this.warning=''; }
      } else if (String(value)) {
        this.invalid=true; this.message=this.appendMessage(this.message,String(value));
      }
    }
    isError() { return this.invalid; }
    getWarning() { return this.warning; }
    setWarning(value) { this.warning=this.appendMessage(this.warning,String(value)); }
    isEditable() { return this.editable; } setEditable(value) { this.editable=!!value; }
    isEnabled() { return this.kind==='evaluator' ? true : this.enabled; }
    setEnabled(value) { if (this.kind!=='evaluator') this.enabled=!!value; }
    getColor() { return this.color; } setColor(value) { this.color=String(value); }
    getValueList() { return this.kind==='evaluator' ? [] : this.valueList; }
    setValueList(value) {
      if (this.kind==='evaluator') return;
      if (value===null) { this.valueList=null; return; }
      if (!Array.isArray(value) || value.length>1000 || value.some(item=>typeof item!=='string'))
        throw new Error('動的候補は1000件以内の文字列配列で指定してください。');
      this.valueList=Array.from(value);
    }
    load(value) {
      if (value != null && this.definition.type==='CHAR') value=String(value).trimEnd();
      this.floatRead=false;
      if (this.kind==='evaluator' && value != null) {
        if (['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type) && Number.isSafeInteger(Number(value))) value=Number(value);
        if (['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'].includes(this.definition.type)) {
          // The source loads every FLOAT via Float.parseFloat, including large decimals.
          // Keep the exact DB value for persistence; only a deliberate setValue replaces it.
          this.floatValue=Math.fround(Number(value)); this.floatRead=true;
        }
      }
      this.raw=value===undefined ? null : value;
    }
    toJSON() {
      return {value:this.raw,oldValue:this.previous,error:this.message,invalid:this.invalid,
        ...(this.kind==='column'?{replyValue:this.columnValue()}:{}),
        warning:this.warning,editable:this.editable,enabled:this.isEnabled(),color:this.color,
        valueList:this.getValueList()};
    }
  }
`;
