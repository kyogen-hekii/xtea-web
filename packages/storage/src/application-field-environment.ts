/** Guest objects keep raw NULL/exact decimals separate from the script-facing value. */
export const fieldEnvironment = `
  class ScriptField {
    constructor(definition, table, alias, kind='screen', locked=false, permanent=false, controls=kind) {
      this.definition=definition; this.table=table; this.alias=alias; this.kind=kind; this.controls=controls;
      this.raw=null; this.previous=null; this.message=''; this.invalid=false; this.warning='';
      this.permanent=permanent; this.editable=!locked; this.enabled=true; this.visible=true; this.color='black'; this.valueList=null;
      this.columnOrigin='initialize'; this.previousOrigin='initialize'; this.ruleAssigned=false;
      this.floatRead=false; this.floatValue=0;
    }
    get value() { return this.kind==='column' ? this.columnValue() : this.isDetail() ? this.detailValue(this.raw) : this.kind==='evaluator' ? (this.floatRead ? this.floatValue : this.raw === null ? this.getNullValue() : this.raw) : this.scriptValue(this.raw, false); }
    // A source numeric NULL setter exposes "", but keep raw NULL for nullable DB
    // persistence rather than accidentally rejecting it as a submitted empty number.
    set value(value) {
      this.raw=value==null ? null : this.isDetail() || this.kind==='column' ? this.detailAssignment(value) : ['screen','batch','static-header'].includes(this.kind) && this.detailNumeric() ? this.editableAssignment(value) : value;
      this.floatRead=false; this.columnOrigin='set'; this.ruleAssigned=true;
    }
    // XFUtility.setValueToEditableField shares numeric conversion with detail columns,
    // but permits the current INTEGER auto-number marker. Physical loads never call it.
    editableAssignment(value) { return value==='*AUTO' && ['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type) ? value : this.detailAssignment(value); }
    // XFUtility.getValueAccordingToBasicType trims literal fields with Java String.trim
    // (ASCII/control <= 32), except BYTEA. A setter's NULL is not a DB read's NULL.
    detailTrim(value) {
      const text=String(value); let start=0,end=text.length;
      while(start<end && text.charCodeAt(start)<=32) start++;
      while(end>start && text.charCodeAt(end-1)<=32) end--;
      return text.slice(start,end);
    }
    isDetail() { return ['detail110','detail310'].includes(this.kind); }
    detailNumeric() { return ['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'].includes(this.definition.type); }
    detailLiteral() { return ['CHAR','VARCHAR','LONGVARCHAR','LONG VARCHAR','TEXT','CLOB','DATE','TIME','TIMESTAMP'].includes(this.definition.type); }
    detailAssignment(value) {
      if(value==null || value==='') return this.detailNumeric() || this.definition.type==='DATE' ? '' : value==null ? null : '';
      if(this.detailNumeric()) {
        // Java numeric arguments stringify scientific notation with upper-case E.
        // Preserve that distinction from literal strings: XFUtility.getStringNumber
        // filters lower-case e in string inputs rather than parsing an exponent.
        const text=typeof value==='number' ? Object.is(value,-0) ? '-0.0' : String(value).replace('e','E') : String(value);
        const number=text.includes('E') ? this.detailExponent(text) : text.replace(/[^-0-9.]/g,'');
        if(!number || number==='NaN') return '';
        if(['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type)) {
          const integer=number.replaceAll('.0','');
          if(!/^-?\\d+$/.test(integer)) throw Error('数値形式を確認してください: '+text);
          const exact=BigInt(integer);
          if(exact<-9223372036854775808n || exact>9223372036854775807n) throw Error('数値範囲を確認してください: '+text);
          return exact.toString();
        }
        if(!/^-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)$/.test(number)) throw Error('数値形式を確認してください: '+text);
        return number;
      }
      return this.detailLiteral() ? this.detailTrim(value) : value;
    }
    detailExponent(text) {
      // XFUtility:190 formats the parsed Double with 30 fractional places and
      // DecimalFormat's default HALF_EVEN before any INTEGER .0 removal. A
      // shortest-decimal expansion alone changes tiny INTEGER assignments to 1.
      // Malformed upper-case input still follows the source's return-0 branch.
      const parsed=Number(text);
      if(Number.isNaN(parsed)) return '0';
      if(!Number.isFinite(parsed)) throw Error('数値範囲を確認してください: '+text);
      const negative=parsed<0 || Object.is(parsed,-0);
      const short=String(Math.abs(parsed));
      const match=/^(\\d+)(?:\\.(\\d+))?e([+-]?\\d+)$/.exec(short);
      let expanded=short;
      if(match) {
        const digits=match[1]+(match[2]||'');
        const point=match[1].length+Number(match[3]);
        expanded=point<=0 ? '0.'+'0'.repeat(-point)+digits : point>=digits.length ? digits+'0'.repeat(point-digits.length) : digits.slice(0,point)+'.'+digits.slice(point);
      }
      if((expanded.split('.')[1]||'').length>30) {
        // Round the actual IEEE754 value, not the shortest decimal's apparent
        // tie (e.g. Double 5e-31 is just above halfway). BigInt keeps the scale
        // multiplication exact and avoids a second binary floating-point round.
        const bits=new DataView(new ArrayBuffer(8));bits.setFloat64(0,Math.abs(parsed));
        const high=bits.getUint32(0),low=bits.getUint32(4),biased=(high>>>20)&2047;
        const significand=(BigInt(high&1048575)<<32n)|BigInt(low)|(biased?1n<<52n:0n);
        const exponent=biased?biased-1023-52:-1074;
        let numerator=significand*10n**30n,denominator=1n;
        if(exponent<0) denominator<<=BigInt(-exponent);else numerator<<=BigInt(exponent);
        let scaled=numerator/denominator;
        const twiceRemainder=(numerator%denominator)*2n;
        if(twiceRemainder>denominator || twiceRemainder===denominator && scaled%2n===1n) scaled++;
        const decimal=scaled.toString().padStart(31,'0');
        const fraction=decimal.slice(-30).replace(/0+$/,'');
        // The formatter's mandatory .0 is immaterial to Long/Double parsing;
        // omit it for exact DB transfer into a scale-zero DECIMAL definition.
        expanded=decimal.slice(0,-30)+(fraction?'.'+fraction:'');
      }
      return (negative?'-':'')+expanded;
    }
    detailValue(raw,origin=this.columnOrigin) {
      if ((raw==null || raw==='') && origin==='read') return this.detailNumeric() ? ['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type) ? '0' : '0.0' : '';
      if (raw==null) return this.detailNumeric() || this.definition.type==='DATE' ? '' : null;
      if (raw==='') return '';
      return this.detailLiteral() ? this.detailTrim(raw) : this.scriptValue(raw,false);
    }
    // Java Long/Double getters expose numbers even when JS cannot represent the raw decimal
    // exactly. Keep the raw text for persistence; conversion here is only for script reads.
    scriptValue(raw, old) {
      const type=this.definition.type;
      if (['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'].includes(type)) {
        if (raw==null || raw==='') {
          if(old && raw==='' && this.previousOrigin==='set') throw new Error('旧値の数値形式を確認してください: '+String(raw));
          return 0;
        }
        const text=String(raw).trim();
        const integer=['INTEGER','SMALLINT','BIGINT'].includes(type);
        const valid=integer ? /^[-+]?\\d+$/.test(text) : /^[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?$/.test(text);
        const number=Number(text);
        if (!valid || Number.isNaN(number) || (integer && (BigInt(text)<-9223372036854775808n || BigInt(text)>9223372036854775807n))) {
          if (old) throw new Error('旧値の数値形式を確認してください: '+String(raw));
          return 0;
        }
        return number;
      }
      return raw === null ? this.getNullValue() : raw;
    }
    columnValue() {
      const type=this.definition.type;
      const integer=['INTEGER','SMALLINT','BIGINT'].includes(type);
      const float=['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'].includes(type);
      if(integer || float) {
        if(this.raw!==null && this.raw!=='') return this.scriptValue(this.raw,false);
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
    // DB/display transfer stays exact; the script-facing column getter is Long/Double.
    columnReplyValue() { return this.detailNumeric() && this.raw!=null && this.raw!=='' ? this.raw : this.columnValue(); }
    get oldValue() { return this.report || this.kind==='batch' ? this.value : this.kind==='static-header' ? (this.raw==null?'':String(this.raw)) : this.kind==='column' ? this.value : this.isDetail() ? this.previousOrigin==='read' ? this.detailValue(this.previous,'read') : this.kind==='detail310' && this.previous===null ? this.getNullValue() : this.detailValue(this.previous,'set') : this.kind==='evaluator' ? (this.previous === null ? this.getNullValue() : this.previous) : this.scriptValue(this.previous, true); }
    set oldValue(value) {
      if (!['column','static-header','batch'].includes(this.kind)) {
        this.previous=this.isDetail() || this.kind==='screen' && this.detailNumeric() ? this.detailAssignment(value) : value === undefined ? null : value;
        this.previousOrigin='set';
      }
    }
    capturePrevious(value,fromRead) {
      if (['column','static-header','batch'].includes(this.kind)) return;
      if(fromRead) { this.previous=value===undefined ? null : value; this.previousOrigin='read'; }
      else this.oldValue=value;
    }
    // JS Number is the script-facing Long approximation. Compare valid Long *identities*
    // before rounding, so adjacent DB integers above 2^53 do not collapse together.
    integerIdentity(raw, exposed) {
      if(typeof exposed!=='number') return exposed;
      if(typeof raw==='string' && /^[-+]?\\d+$/.test(raw.trim())) {
        const exact=BigInt(raw.trim());
        if(exact>=-9223372036854775808n && exact<=9223372036854775807n) return exact;
      }
      return BigInt(exposed);
    }
    get valueChanged() {
      if(this.report || ['column','batch'].includes(this.kind)) return false;
      const current=this.value, old=this.oldValue;
      if(['screen','detail110','detail310'].includes(this.kind) && ['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type))
        return this.integerIdentity(this.raw,current)!==this.integerIdentity(this.previous,old);
      // Java Double.equals distinguishes -0.0 from +0.0, including a negative
      // tiny exponent rounded to zero. Preserve numeric and read-string origins.
      if(['screen','detail110','detail310'].includes(this.kind) && this.detailNumeric() && typeof current==='number' && typeof old==='number') return !Object.is(current,old);
      return current!==old;
    }
    get error() { return this.getError(); } set error(value) { this.setError(value); }
    getValue() { return this.value; } setValue(value) { this.value=value; }
    getOldValue() { return this.oldValue; } setOldValue(value) { this.oldValue=value; }
    isValueChanged() { return this.valueChanged; }
    getNullValue() {
      if (['CHAR','VARCHAR','LONGVARCHAR','LONG VARCHAR','TEXT','CLOB','DATE','TIME','TIMESTAMP'].includes(this.definition.type)) return '';
      return ['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'].includes(this.definition.type) ? 0 : null;
    }
    isNull() {
      const value=this.value;
      // XFUtility.isNullValue tests numeric sentinels by toString(), including
      // physical-read "0"/"0.0" and the explicit-set empty value. Do not coerce
      // arbitrary strings to zero or change the getter/old snapshot's type.
      // Java Double.toString(-0.0) is "-0.0", not a numeric NULL sentinel;
      // Long has no signed zero. JS String(-0) alone would lose this distinction.
      const numericText=Object.is(value,-0) && !['INTEGER','SMALLINT','BIGINT'].includes(this.definition.type) ? '-0.0' : String(value);
      return this.detailNumeric() ? ['','0','0.0'].includes(numericText) : value===this.getNullValue();
    }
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
    isFieldOnPrimaryTable() { return (this.report || this.kind==='evaluator') && !!this.primary; }
    isKey() { return !!this.key; }
    isNoUpdate() { return this.definition.attributes?.NoUpdate==='T'; }
    isAutoDetailRowNumber() { return !!this.detailRowNumber; }
    isAutoNumberField() { return this.isFieldOnPrimaryTable() && (this.definition.attributes?.TypeOptions || '').includes('AUTO_NUMBER('); }
    isTooLong() { return this.definition.type==='CHAR' && String(this.value).length>this.definition.size; }
    getDataSourceID() { return this.alias+'_'+this.definition.id; }
    getTableAlias() { return this.alias; } getName() { return this.definition.name; }
    getError() { return ['column','static-header'].includes(this.kind) ? '' : this.message; }
    appendMessage(current,value) {
      if (!value || (this.kind!=='evaluator' && current.includes(value))) return current;
      return current ? current+' '+value : value;
    }
    setError(value) {
      if (['column','static-header'].includes(this.kind)) return;
      if (typeof value==='boolean') {
        this.invalid=value;
        if (!value) { this.message=''; this.warning=''; }
      } else if (String(value)) {
        // XF110_SubListDetailColumn's String overload does not set the error flag.
        // The Web save validator still rejects a nonempty error message (toJSON).
        if(this.controls!=='detail110') this.invalid=true;
        if(this.kind!=='batch' || !this.message) this.message=this.appendMessage(this.message,String(value));
      }
    }
    isError() { return this.invalid; }
    getWarning() { return ['column','static-header'].includes(this.kind) ? '' : this.kind==='batch' ? '(警告)'+this.warning : this.warning; }
    setWarning(value) {
      if (['column','static-header'].includes(this.kind)) return;
      const text=String(value);
      if(text && (this.kind!=='batch' || !this.warning)) {
        // Both XF110 sublist classes flag warnings as errors, unlike XF200/310.
        if(this.kind==='batch' || this.controls==='detail110') this.invalid=true;
        this.warning=this.appendMessage(this.warning,text);
      }
    }
    isEditable() { return ['column','static-header'].includes(this.kind) ? false : this.editable; }
    setEditable(value) { if (!['column','static-header'].includes(this.kind)) this.editable=!!value && !this.permanent; }
    // XF200_Field extends JPanel: visible/isVisible/setVisible are inherited component APIs.
    isVisible() { return this.visible; }
    setVisible(value) { if(!['screen','detail110','batch'].includes(this.kind)) throw new Error('この項目の表示切替は未対応です。'); this.visible=!!value; }
    isEnabled() { return this.report || this.kind==='evaluator' ? true : this.enabled; }
    setEnabled(value) { if (!this.report && this.kind!=='evaluator') this.enabled=!!value; }
    getColor() { return this.color; }
    setColor(value) {
      // XFUtility.convertStringToColor: unknown/case-mismatched names become black.
      const color=String(value);
      this.color=['black','red','blue','green','orange','magenta'].includes(color)?color:'black';
    }
    getValueList() { return ['evaluator','column','static-header'].includes(this.kind) ? [] : this.valueList; }
    setValueList(value) {
      if (['evaluator','column','static-header'].includes(this.kind)) return;
      if (value===null) { this.valueList=null; return; }
      if (!Array.isArray(value) || value.length>1000 || value.some(item=>typeof item!=='string'))
        throw new Error('動的候補は1000件以内の文字列配列で指定してください。');
      this.valueList=Array.from(value);
    }
    load(value,fromRead=true) {
      // Scope binding also loads unread reference placeholders. Column colors
      // reset only at RuleExecution.markColumnRead's physical result-set boundary.
      this.ruleAssigned=false;
      if (value != null && this.definition.type==='CHAR') value=String(value).trimEnd();
      this.floatRead=false;
      if (this.isDetail()) this.columnOrigin=fromRead?'read':'set';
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
      return {value:this.raw,oldValue:['column','static-header','batch'].includes(this.kind)?this.raw:this.previous,error:this.message,invalid:this.invalid || !!this.message,
        ...(this.kind==='column'?{replyValue:this.columnReplyValue(),columnOrigin:this.columnOrigin}:{}),
        ...(['screen','detail110'].includes(this.kind)?{visible:this.isVisible()}:{}),
        // Script getWarning() has a batch resource prefix even when empty; UI state is raw.
        warning:['column','static-header'].includes(this.kind)?'':this.warning,editable:this.isEditable(),enabled:this.isEnabled(),color:this.color,
        valueList:this.getValueList()};
    }
  }
`;
