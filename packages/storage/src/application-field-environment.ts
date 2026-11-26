import {
  createJavaNumericInput,
  javaDoubleString,
  createInputNumericText,
  sqlTemporalDigits,
  unpadChar,
} from '@xtea/model';

/** Guest objects keep raw NULL/exact decimals separate from the script-facing value. */
export const fieldEnvironment = `
  const __unpadChar=(${unpadChar.toString()});
  const __javaDigits=(${sqlTemporalDigits.toString()});
  const __javaNumeric=(${createJavaNumericInput.toString()})((value)=>(${javaDoubleString.toString()})(value,__stringIncludes),__stringIncludes);
  const __reportNumericText=(${createInputNumericText.toString()})(__javaNumeric);
  const __base64Alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let __byteIdentity=0;
  // Child VMs have independent counters. A host nonce keeps newly allocated LOB
  // text distinct from transferred objects; restored objects keep their own ID.
  const __lobIdentity=()=>(typeof __mapNonce==='string'?__mapNonce.replaceAll('-',''):'')+(++__byteIdentity).toString(16);
  // A guest Java byte[] carrier, not the scalar transport or a project file.
  // Signed indexing, object identity and in-place mutation are retained in the VM.
  const __byteIdentities=new WeakMap();
  // Private fields register real allocations without guest prototype checks.
  const __typedArrayPrototype=Object.getPrototypeOf(Int8Array.prototype);
  const __byteLength=Function.prototype.call.bind(Object.getOwnPropertyDescriptor(__typedArrayPrototype,'length').get);
  const __byteBuffer=Function.prototype.call.bind(Object.getOwnPropertyDescriptor(__typedArrayPrototype,'buffer').get);
  const __byteOffset=Function.prototype.call.bind(Object.getOwnPropertyDescriptor(__typedArrayPrototype,'byteOffset').get);
  const __WireUint8=Uint8Array, __byteCeil=Math.ceil, __byteMin=Math.min, __byteApply=Reflect.apply;
  const __byteFromCharCode=String.fromCharCode;
  class NativeByteArray extends Int8Array {
    #brand;
    static branded(value) { return !!value && typeof value==='object' && #brand in value; }
    constructor(...args) { super(...args);__byteIdentities.set(this,__lobIdentity());Object.defineProperty(this,'__identity',{get:()=>__byteIdentities.get(this)}); }
    toString() { return '[B@'+this.__identity; }
  }
  const __base64Lookup=new Int16Array(128).fill(-1);
  const __base64Codes=new Uint8Array(64);
  for(let i=0;i<64;i++) { const code=__base64Alphabet.charCodeAt(i);__base64Lookup[code]=i;__base64Codes[i]=code; }
  function __bytesFromWire(value) {
    if(value===null || value===undefined) return null;
    if(typeof value!=='string' || value.length%4!==0) __refuseAdapter('バイナリの転送形式が不正です。');
    const size=value.length, padding=__endsWith(value,'==')?2:__endsWith(value,'=')?1:0;
    // A flat invalid-character scan runs in the engine, not a repeated-group
    // regex or four guest validation branches for every quartet. Padding may
    // occur only at the end; unused low bits must still be exactly zero.
    if(/[^A-Za-z0-9+/]/.test(value.slice(0,size-padding)) ||
        (padding===2 && (__base64Lookup[value.charCodeAt(size-3)]&15)!==0) ||
        (padding===1 && (__base64Lookup[value.charCodeAt(size-2)]&3)!==0))
      __refuseAdapter('バイナリの転送形式が不正です。');
    const length=size/4*3-padding, result=new NativeByteArray(length);let out=0;
    const end=padding?size-4:size;
    for(let i=0;i<end;i+=4) {
      const a=__base64Lookup[value.charCodeAt(i)], b=__base64Lookup[value.charCodeAt(i+1)];
      const c=__base64Lookup[value.charCodeAt(i+2)], d=__base64Lookup[value.charCodeAt(i+3)];
      result[out++]=(a<<2)|(b>>4);result[out++]=((b&15)<<4)|(c>>2);result[out++]=((c&3)<<6)|d;
    }
    if(padding) {
      const a=__base64Lookup[value.charCodeAt(end)], b=__base64Lookup[value.charCodeAt(end+1)];
      result[out++]=(a<<2)|(b>>4);
      if(padding===1)result[out]=((b&15)<<4)|(__base64Lookup[value.charCodeAt(end+2)]>>2);
    }
    return result;
  }
  function __bytesToWire(bytes) {
    // Build bounded byte chunks and join once: per-triplet string concatenation
    // otherwise dominates maximum-size files inside the production VM budget.
    const length=__byteLength(bytes), output=new __WireUint8(__byteCeil(length/3)*4);let out=0;
    for(let i=0;i<length;i+=3) {
      const a=bytes[i]&255, b=i+1<length?bytes[i+1]&255:0, c=i+2<length?bytes[i+2]&255:0;
      output[out++]=__base64Codes[a>>2];output[out++]=__base64Codes[((a&3)<<4)|(b>>4)];
      output[out++]=i+1<length?__base64Codes[((b&15)<<2)|(c>>6)]:61;
      output[out++]=i+2<length?__base64Codes[c&63]:61;
    }
    let text='';
    const size=__byteLength(output), buffer=__byteBuffer(output), offset=__byteOffset(output);
    for(let i=0;i<size;i+=4096)
      text+=__byteApply(__byteFromCharCode,undefined,new __WireUint8(buffer,offset+i,__byteMin(4096,size-i)));
    return text;
  }
  // Mutable java.sql.Blob-like carrier. Positions are JDBC's one-based offsets;
  // replacing/growing its bytes keeps the Blob identity held by old snapshots.
  class NativeBlob {
    #brand;
    static branded(value) { return !!value && typeof value==='object' && #brand in value; }
    constructor(bytes) { this.bytes_=bytes;this.freed_=false;this.identity_=__lobIdentity(); }
    // Relation buffers JDBC objects, not their byte contents. Keep stable object
    // text without pretending that SQLite uses a particular vendor JDBC class.
    toString() { return 'xtea.NativeBlob@'+this.identity_; }
    check() { if(this.freed_) throw Error('解放されたBLOBは使用できません。'); }
    length() { this.check();return this.bytes_.length; }
    getBytes(position,length) {
      this.check();position=Number(position);length=Number(length);
      if(!Number.isSafeInteger(position) || position<1 || !Number.isSafeInteger(length) || length<0 || position>this.bytes_.length+1) throw Error('BLOBの位置が不正です。');
      const out=new NativeByteArray(Math.min(length,this.bytes_.length-position+1));
      out.set(this.bytes_.subarray(position-1,position-1+out.length));return out;
    }
    setBytes(position,bytes,offset=0,length=bytes?.length-offset) {
      this.check();position=Number(position);offset=Number(offset);length=Number(length);
      if(!__isNativeByteArray(bytes) || !Number.isSafeInteger(position) || position<1 || position>this.bytes_.length+1 || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset<0 || length<0 || offset+length>bytes.length) throw Error('BLOBの書込範囲が不正です。');
      const size=Math.max(this.bytes_.length,position-1+length), next=new NativeByteArray(size);
      next.set(this.bytes_);next.set(bytes.subarray(offset,offset+length),position-1);this.bytes_=next;return length;
    }
    position(pattern,start) {
      this.check();start=Number(start);
      if(__isNativeBlob(pattern)) { pattern.check();pattern=pattern.bytes_; }
      if(!__isNativeByteArray(pattern) || !Number.isSafeInteger(start) || start<1)throw Error('BLOBの検索条件が不正です。');
      if(start>this.bytes_.length+1)return -1;if(pattern.length===0)return start;
      // Linear-time search also bounds the effect of adversarial byte patterns.
      const prefix=new Int32Array(pattern.length);
      for(let i=1,j=0;i<pattern.length;i++) { while(j>0 && pattern[i]!==pattern[j])j=prefix[j-1];if(pattern[i]===pattern[j])j++;prefix[i]=j; }
      for(let i=start-1,j=0;i<this.bytes_.length;i++) {
        while(j>0 && this.bytes_[i]!==pattern[j])j=prefix[j-1];
        if(this.bytes_[i]===pattern[j])j++;if(j===pattern.length)return i-j+2;
      }
      return -1;
    }
    truncate(length) {
      this.check();length=Number(length);
      if(!Number.isSafeInteger(length) || length<0 || length>this.bytes_.length)throw Error('BLOBの長さが不正です。');
      const next=new NativeByteArray(length);next.set(this.bytes_.subarray(0,length));this.bytes_=next;
    }
    free() { this.freed_=true; }
    getBinaryStream(position,length) {
      this.check();const owner=this;let cursor=0,closed=false,end=this.bytes_.length;
      if(position!==undefined || length!==undefined) {
        position=Number(position);length=Number(length);
        if(!Number.isSafeInteger(position) || position<1 || !Number.isSafeInteger(length) || length<0 || position-1+length>this.bytes_.length)throw Error('BLOBの読取範囲が不正です。');
        cursor=position-1;end=cursor+length;
      }
      const available=()=>Math.max(0,Math.min(end,owner.bytes_.length)-cursor);
      const verify=()=>{if(closed)throw Error('BLOBストリームは閉じています。');owner.check();};
      return {read(buffer,offset=0,length=buffer?.length-offset) {
        verify();
        if(buffer===undefined) return available()===0?-1:owner.bytes_[cursor++]&255;
        offset=Number(offset);length=Number(length);
        if(!__isNativeByteArray(buffer) || !Number.isSafeInteger(offset) || !Number.isSafeInteger(length) || offset<0 || length<0 || offset+length>buffer.length)throw Error('BLOBの読取範囲が不正です。');
        if(length===0)return 0;if(available()===0)return -1;
        const count=Math.min(length,available());buffer.set(owner.bytes_.subarray(cursor,cursor+count),offset);cursor+=count;return count;
      },available(){verify();return available();},skip(count){verify();count=Number(count);if(!Number.isSafeInteger(count))throw Error('BLOBの読取範囲が不正です。');const skipped=Math.min(Math.max(0,count),available());cursor+=skipped;return skipped;},close(){closed=true;}};
    }
    setBinaryStream(position) {
      this.check();const owner=this;let cursor=Number(position),closed=false;
      if(!Number.isSafeInteger(cursor) || cursor<1 || cursor>this.bytes_.length+1)throw Error('BLOBの位置が不正です。');
      return {write(value,offset=0,length=value?.length-offset) {
        if(closed)throw Error('BLOBストリームは閉じています。');
        if(typeof value==='number') { const bytes=new NativeByteArray(1);bytes[0]=value;owner.setBytes(cursor,bytes);cursor++;return; }
        const written=owner.setBytes(cursor,value,offset,length);cursor+=written;
      },flush(){if(closed)throw Error('BLOBストリームは閉じています。');owner.check();},close(){closed=true;}};
    }
  }
  // JDBC CLOB is a mutable character object, not the STRING basic type. SQLite
  // stores its text; only script boundaries materialize this portable carrier.
  class NativeClob {
    #brand;
    static branded(value) { return !!value && typeof value==='object' && #brand in value; }
    constructor(text) { this.text_=String(text);this.freed_=false;this.identity_=__lobIdentity(); }
    toString() { return 'xtea.NativeClob@'+this.identity_; }
    check() { if(this.freed_)throw Error('解放されたCLOBは使用できません。'); }
    length() { this.check();return this.text_.length; }
    range(position,length,write=false) {
      this.check();position=Number(position);length=Number(length);
      if(!Number.isSafeInteger(position) || position<1 || position>this.text_.length+1 || !Number.isSafeInteger(length) || length<0 || (!write && position-1+length>this.text_.length))throw Error('CLOBの範囲が不正です。');
      return position-1;
    }
    getSubString(position,length) { const start=this.range(position,length,true);return this.text_.slice(start,start+Number(length)); }
    setString(position,text,offset=0,length=String(text).length-offset) {
      if(text==null)throw Error('CLOBの文字列がNULLです。');
      text=String(text);offset=Number(offset);length=Number(length);
      const start=this.range(position,length,true);
      if(!Number.isSafeInteger(offset) || offset<0 || offset+length>text.length)throw Error('CLOBの書込範囲が不正です。');
      this.text_=this.text_.slice(0,start)+text.slice(offset,offset+length)+this.text_.slice(start+length);return length;
    }
    position(pattern,start) {
      this.check();if(__isNativeClob(pattern)) { pattern.check();pattern=pattern.text_; }
      start=Number(start);if(!Number.isSafeInteger(start) || start<1)throw Error('CLOBの検索条件が不正です。');
      if(start>this.text_.length+1)return -1;
      const found=this.text_.indexOf(String(pattern),start-1);return found<0?-1:found+1;
    }
    truncate(length) { this.range(1,length);this.text_=this.text_.slice(0,Number(length)); }
    free() { this.freed_=true; }
    getCharacterStream(position=1,length=this.text_.length-Number(position)+1) {
      let cursor=this.range(position,length), end=cursor+Number(length), closed=false;const owner=this;
      const verify=()=>{owner.check();if(closed)throw Error('CLOBストリームは閉じています。');};
      return {read(buffer,offset=0,length=buffer?.length-offset) {
        verify();if(buffer===undefined)return cursor>=Math.min(end,owner.text_.length)?-1:owner.text_.charCodeAt(cursor++);
        offset=Number(offset);length=Number(length);
        if(!Array.isArray(buffer) || !Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(length) || length<0 || offset+length>buffer.length)throw Error('CLOBの読取範囲が不正です。');
        if(length===0)return 0;if(cursor>=Math.min(end,owner.text_.length))return -1;
        const count=Math.min(length,end-cursor,owner.text_.length-cursor);
        for(let i=0;i<count;i++)buffer[offset+i]=owner.text_.charAt(cursor++);return count;
      },skip(count){verify();count=Number(count);if(!Number.isSafeInteger(count) || count<0)throw Error('CLOBの読取範囲が不正です。');const n=Math.min(count,Math.max(0,Math.min(end,owner.text_.length)-cursor));cursor+=n;return n;},ready(){verify();return true;},close(){closed=true;}};
    }
    getAsciiStream() {
      const reader=this.getCharacterStream();
      const read=()=>{const value=reader.read();return value>255?63:value;};
      return {read(buffer,offset=0,length=buffer?.length-offset) {
        reader.ready();
        if(buffer===undefined)return read();
        offset=Number(offset);length=Number(length);
        if(!__isNativeByteArray(buffer) || !Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(length) || length<0 || offset+length>buffer.length)throw Error('CLOBの読取範囲が不正です。');
        let count=0;while(count<length){const value=read();if(value<0)break;buffer[offset+count++]=value;}return count===0&&length>0?-1:count;
      },skip:count=>reader.skip(count),close:()=>reader.close()};
    }
    setCharacterStream(position) {
      this.range(position,0,true);let cursor=Number(position),closed=false;const owner=this;
      const verify=()=>{owner.check();if(closed)throw Error('CLOBストリームは閉じています。');};
      return {write(value,offset=0,length) {
        verify();let text;
        if(typeof value==='number')text=String.fromCharCode(value);
        else if(Array.isArray(value))text=value.map(ch=>typeof ch==='number'?String.fromCharCode(ch):String(ch)).join('');
        else text=String(value);
        length=length===undefined?text.length-Number(offset):Number(length);
        const n=owner.setString(cursor,text,offset,length);cursor+=n;
      },flush(){verify();},close(){closed=true;}};
    }
    setAsciiStream(position) {
      const writer=this.setCharacterStream(position);
      return {write(value,offset=0,length=value?.length-offset) {
        if(typeof value==='number'){writer.write(value&255);return;}
        if(!__isNativeByteArray(value))throw Error('CLOBのASCII書込形式が不正です。');
        offset=Number(offset);length=Number(length);
        if(!Number.isSafeInteger(offset) || offset<0 || !Number.isSafeInteger(length) || length<0 || offset+length>value.length)throw Error('CLOBの書込範囲が不正です。');
        let text='';for(let i=offset;i<offset+length;i++)text+=String.fromCharCode(value[i]&255);writer.write(text);
      },flush:()=>writer.flush(),close:()=>writer.close()};
    }
  }
  // XFUtility.java:3585–3640. setType writes through the actual companion;
  // reading the companion again does not silently change the saved type.
  class XFByteArray {
    #brand;
    static branded(value) { return !!value && typeof value==='object' && #brand in value; }
    constructor(value) { this.value_=value;this.type_='null';this.typeColumn_=null;this.typeField_=null;this.identity_=(++__byteIdentity).toString(16); }
    toString() { return 'xeadDriver.XFByteArray@'+this.identity_; }
    setValue(value) { this.value_=value; }
    setType(type) { this.type_=type===null?null:String(type);if(this.typeColumn_)this.typeColumn_.setValue(this.type_);if(this.typeField_)this.typeField_.setValue(this.type_); }
    getType() { return this.type_; }
    getInternalValue() { return this.value_; }
    setInternalValue(value) { this.value_=value; }
    getExternalValue() { return '<'+this.type_+'>'; }
    setTypeColumn(column) { this.typeColumn_=column;this.type_=String(column.getValue()); }
    getTypeColumn() { return this.typeColumn_; }
    setTypeField(field) { this.typeField_=field;this.type_=String(field.getValue()); }
    getTypeField() { return this.typeField_; }
  }
  // XF200 component selection lives here, not in a SQL/draft string. This
  // applies in DISPLAY and EDIT as well as ADD/COPY (notably before BR).
  const __insertKeyCombos=new WeakMap();
  let __insertKeyChoices=Object.create(null), __recordKeyTextSources=Object.create(null);
  const __recordKeyText=new WeakSet(), __recordKeyTextInUse=new WeakSet();
  const __activeRecordKeyText=cell=>__weakSetHas(__recordKeyTextInUse,cell);
  const __setInsertKeyItem=(cell,combo,item)=> {
    combo.selected=item;
    if(item) { cell.raw=item.value; if(combo.kind==='mseq')combo.mseqDeselected=false; }
  };
  const __resetInsertKeyCombo=(cell,combo)=>__setInsertKeyItem(cell,combo,combo.items[0]);
  const __initInsertKeyCombo=(cell,spec)=> {
    const {items,kind}=spec;
    // Legacy replies may carry only a wire value. Do not infer an item from
    // it when several native codes have that carrier.
    const byValue=new Map();
    for(let i=0;i<items.length;i++) {
      const item=items[i], prior=__mapGet(byValue,item.value);
      if(prior===undefined) __mapSet(byValue,item.value,item);
      else if(prior && prior.code!==item.code) __mapSet(byValue,item.value,null);
    }
    const combo={__proto__:null,kind,items,byValue,selected:undefined,mseqDeselected:false};
    __weakMapSet(__insertKeyCombos,cell,combo);
    __resetInsertKeyCombo(cell,combo);
  };
  // XF200_ComboBox.setValue finds the first exact item after Java trim;
  // a failed search does not deselect the previous item (XF200:3499–3516).
  const __matchInsertKeyCombo=(combo,text)=>__arrayFind(combo.items,item=>item.code===text) ?? combo.selected;
  const __insertKeySetterText=(cell,value)=> {
    if(value==null || value==='')return value==null && cell.definition.type==='DATE' ? undefined : '';
    if(!__arrayIncludes(['string','number','boolean'],typeof value) && !__isLongBox(value))return undefined;
    if(!cell.detailNumeric())return String(value);
    // The field setter first applies XFUtility's numeric adapter. The combo
    // sees Long/Double.toString(), not the SQL-normalized draft.
    const integer=__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],cell.definition.type);
    if(integer && value==='*AUTO')return value;
    const digits=__javaNumeric.getStringNumber(value);
    if(!integer)return digits ? __javaNumeric.numberText(__javaNumeric.parseDouble(digits)) : '';
    const text=digits.replaceAll('.0','');
    if(!text)return '';
    if(!/^[-+]?\\d+$/.test(text))throw Error('数値形式を確認してください: '+String(value));
    const exact=BigInt(text);
    if(exact<-9223372036854775808n || exact>9223372036854775807n)throw Error('数値範囲を確認してください: '+String(value));
    return String(exact);
  };
  const __comboCode= (value)=>({__proto__:null,value,code:value});
  const __validYearMonth=text=>/^\\d{4}(?:0[1-9]|1[0-2])$/.test(text);
  const __assignInsertKeyCombo=(cell,combo,value,resultSet=false,fromSetter=false)=> {
    // XF200:2868–2912 passes primary row text to the component, not through
    // XFUtility's numeric adapter; only literal (nonnumeric) DB text is trimmed.
    const input=resultSet ? cell.detailNumeric() ? String(value ?? '') : cell.detailTrim(value ?? '')
      : __insertKeySetterText(cell,value);
    if(input===undefined) { combo.selected=undefined; return false; }
    let item;
    if(combo.kind==='checkbox') {
      // XFUtility:6380–6389 stores even a literal that matches neither button code.
      item=__arrayFind(combo.items,c=>c.code===input) ?? __comboCode(input);
    } else if(combo.kind==='mseq') {
      // Integer.parseInt (no trim of its own) selects month index or 0 on a parse error.
      const digits=__javaDigits(input), number=/^[-+]?\\d+$/.test(digits) ? Number(digits) : 0;
      const index=number>=-2147483648 && number<=2147483647 ? number : 0;
      if(index===-1 && fromSetter) {
        combo.selected=undefined;
        combo.mseqDeselected=true;
        cell.raw=null;
        throw Error('MSEQ component selection index is out of range.');
      }
      if(index<0 || index>=combo.items.length) {
        if(fromSetter) throw Error('MSEQ component selection index is out of range.');
        item=undefined;
      } else item=combo.items[index];
    } else {
      const text=cell.detailTrim(input);
      if(combo.kind==='fyear')
        item=text.length===4 ? __mapGet(combo.byValue,text) ?? combo.items[0] : text ? combo.selected : combo.items[0];
      else if(combo.kind==='ymonth') {
        const digits=__javaDigits(text.slice(0,4))+text.slice(4);
        item=__validYearMonth(digits) ? __comboCode(digits) : combo.items[0];
      } else item=__matchInsertKeyCombo(combo,text);
    }
    __setInsertKeyItem(cell,combo,item);
    return item!==undefined;
  };
  const __recordChoiceOffset=combo=>combo.kind==='choice' && combo.items[0]?.value===null ? 1 : 0;
  const __selectInsertKeyCombo=(cell,combo,value,index)=> {
    const item=index>=0 ? combo.items[index+__recordChoiceOffset(combo)]
      : combo.kind==='mseq' && value===null ? combo.items[0]
      : combo.kind==='ymonth'
        ? typeof value==='string' && __validYearMonth(value) ? __comboCode(value) : combo.items[0]
        : combo.kind==='fyear' ? __mapGet(combo.byValue,value) ?? combo.items[0]
        : __mapGet(combo.byValue,value);
    combo.selected=item ?? undefined;
    if(combo.kind==='mseq' && item) combo.mseqDeselected=false;
    cell.raw=item ? item.value : value;
  };
  const __insertKeyPublicValue=(cell,text)=> {
    if(!cell.detailNumeric())return text;
    if(!__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],cell.definition.type)) {
      try { return __javaNumeric.parseDouble(text); } catch(error) { if(!(error instanceof SyntaxError))throw error;return 0; }
    }
    const digits=__javaDigits(text), exact=/^[-+]?\\d+$/.test(digits) ? BigInt(digits) : 0n;
    if(exact<-9223372036854775808n || exact>9223372036854775807n)return 0;
    const number=Number(exact);
    return Number.isSafeInteger(number) ? number : new LongBox(String(exact));
  };
  class ScriptField {
    #brand;
    static branded(value) { return !!value && typeof value==='object' && #brand in value; }
    constructor(definition, table, alias, kind='screen', locked=false, permanent=false, controls=kind) {
      this.definition=definition; this.table=table; this.alias=alias; this.kind=kind; this.controls=controls;
      this.raw=null; this.previous=null; this.promptCode=false; this.successorKey=false; this.recordList=false; this.suppressRecordList=false; this.recordListCandidates=null; this.scopeId=null; this.message=''; this.invalid=false; this.warning='';
      this.permanent=permanent; this.editable=!locked; this.enabled=true; this.visible=true; this.color='black'; this.valueList=null; this.valueListBackingText=null;
      this.columnOrigin='initialize'; this.previousOrigin='initialize'; this.ruleAssigned=false;
      this.floatRead=false; this.floatValue=0;
      this.binaryValue=null; this.binaryPrevious=null; this.binaryTypeField=null; this.binaryType='null'; this.binaryVisible=false;
      this.binaryPending=null;this.binaryPreviousPending=null;
      this.clobCurrent=null;this.clobPrevious=null;this.blobComponent=false;
    }
    isClob() { return this.definition.type==='CLOB' && !this.report; }
    clobTransfer(value=this.clobCurrent) { if(__isNativeClob(value)) { value.check();return value.text_; }return value==null?null:String(value); }
    isBytea() { return this.definition.type==='BYTEA' && !this.report; }
    byteaTextComponent() { return this.isBytea() && this.kind==='screen' && this.implicitTextComponent; }
    byteaTextWritePending() { return this.byteaTextComponent() && this.ruleAssigned && !__isNativeByteArray(this.binaryValue) && this.value!==''; }
    isBlobType() { return __arrayIncludes(['BINARY','VARBINARY','BLOB'],this.definition.type) && !this.report; }
    binaryTextComponent() { return __arrayIncludes(['BINARY','VARBINARY','BLOB'],this.definition.type) && (this.report || __arrayIncludes(['screen','batch','static-header'],this.kind) && !this.blobComponent); }
    evaluatorTransfer() {
      if(this.isClob()) return __isNativeClob(this.clobCurrent) || this.ruleAssigned ? this.clobTransfer() : this.raw;
      if(this.isBlobType() && (__isNativeBlob(this.binaryValue) || __isNativeByteArray(this.binaryValue))) return this.binaryTransfer(this.binaryValue);
      if(!this.ruleAssigned) return this.raw;
      return this.binaryTransfer(this.binaryValue);
    }
    binaryTransfer(value) {
      if(__isXFByteArray(value)) value=value.getInternalValue();
      if(__isNativeBlob(value)) { value.check();value=value.bytes_; }
      if(value==null) return null;
      if(__isNativeByteArray(value)) return __bytesToWire(value);
      if(value==='') return '';
      __refuseAdapter('BYTEAの保存にはネイティブbyte[]が必要です。');
    }
    componentRejectsBinaryRead(pending) {
      // JDBC BINARY/VARBINARY reads are byte[], but XFBlobField accepts only
      // Blob (XFUtility:6649–6655). Manual file replacements use the R14 Blob
      // workflow; neither path rewrites the untouched raw DB byte value.
      return this.isBlobType() && this.definition.type!=='BLOB' && pending?.read;
    }
    materializeBinary() {
      const pending=this.binaryPending;if(!pending)return;
      const bytes=this.isBytea() && pending.wire===null && pending.read ? '' : __bytesFromWire(pending.wire);
      this.binaryValue=this.isBlobType() ? bytes===null || this.componentRejectsBinaryRead(pending) ? null : new NativeBlob(bytes) : bytes;
      this.binaryPending=null;
      if(this.binaryPreviousPending && this.binaryPreviousPending.wire===pending.wire && this.binaryPreviousPending.read===pending.read) {
        this.binaryPrevious=this.binaryValue;this.binaryPreviousPending=null;
      }
    }
    get value() {
      const combo=__weakMapGet(__insertKeyCombos,this);
      if(combo?.kind==='mseq' && combo.mseqDeselected) throw Error('MSEQ component has no selected item.');
      const selected=combo?.selected;
      if(selected)return __insertKeyPublicValue(this,selected.code);
      if(this.valueListBackingText!==null)return this.scriptValue(this.valueListBackingText,false);
      if(this.byteaTextComponent())return this.byteaTextCurrent ?? '';if(this.binaryTextComponent())return '';if(this.isClob())return __arrayIncludes(['screen','batch','static-header'],this.kind)?'':this.clobCurrent;if(this.isBytea())this.materializeBinary();
      if(this.kind==='screen' && this.raw===null && this.getBasicType()==='STRING') return '';
      return this.isBytea() ? this.binaryValue : this.isBlobType() ? this.blobValue() : this.kind==='column' ? this.columnValue() : this.isDetail() ? this.detailValue(this.raw) : this.kind==='evaluator' ? (this.floatRead ? this.floatValue : this.raw === null ? this.getNullValue() : this.raw) : this.scriptValue(this.raw, false);
    }
    // A source numeric NULL setter exposes "", but keep raw NULL for nullable DB
    // persistence rather than accidentally rejecting it as a submitted empty number.
    blobValue() {
      if(__arrayIncludes(['screen','batch','static-header'],this.kind)) {
        if(this.binaryPending ? this.binaryPending.wire===null || this.componentRejectsBinaryRead(this.binaryPending) : this.binaryValue==null) return '';
        throw Error('BINARY項目のBlobを文字列に変換できません。');
      }
      return this.binaryValue;
    }
    set value(value) {
      // XFTextField has no BINARY branch. Only XF200 constructs XFBlobField.
      if(this.binaryTextComponent())return;
      if(this.byteaTextComponent()) {
        // XFTextField accepts BYTEA as trimmed object text; NULL is a no-op.
        if(value!=null) { this.byteaTextCurrent=this.detailTrim(String(value));this.binaryValue=value;this.ruleAssigned=true; }
        return;
      }
      // The shared editable setter has no CLOB branch (XFUtility:1056–1122).
      // Detail/column/evaluator CLOB setters remain arbitrary-object setters.
      if(this.definition.type==='CLOB' && __arrayIncludes(['screen','batch','static-header'],this.kind)) return;
      if(this.isClob()) { this.clobCurrent=value;this.raw=this.clobTransfer(value);this.columnOrigin='set';this.ruleAssigned=true;return; }
      this.binaryPending=null;
      if(this.isBlobType()) {
        this.binaryReadRejected=false;
        this.binaryValue=__arrayIncludes(['screen','batch','static-header'],this.kind) && !__isNativeBlob(value) ? null : value;
        this.floatRead=false;this.columnOrigin='set';this.ruleAssigned=true;return;
      }
      if(this.isBytea()) {
        this.binaryValue=this.kind==='column' ? new XFByteArray(value) : value;
        this.binaryReadNull=false;
        if(__arrayIncludes(['screen','batch','static-header'],this.kind) && (value==null || value==='')) {
          this.binaryType='null'; if(this.binaryTypeField) this.binaryTypeField.setValue('');
        }
        this.floatRead=false; this.columnOrigin='set'; this.ruleAssigned=true; return;
      }
      const priorRaw=this.raw;
      if(this.kind==='screen' && this.promptCode && String(this.definition.attributes.TypeOptions??'').includes('KUBUN')) {
        this.promptCodeValue=value===null ? '' : String(value);
      }
      const combo=__weakMapGet(__insertKeyCombos,this);
      if(!(combo && __assignInsertKeyCombo(this,combo,value,false,true))) {
        this.raw=__activeRecordKeyText(this) ? this.detailNumeric() ? this.editableAssignment(value ?? '') : this.detailTrim(value ?? '')
          : this.report ? this.reportAssignment(value) : value==null ? null : this.isDetail() || this.kind==='column' ? this.detailAssignment(value) : __arrayIncludes(['screen','batch','static-header'],this.kind) && this.detailNumeric() ? this.editableAssignment(value) : value;
      }
      if(this.kind==='screen' && this.recordList && !this.suppressRecordList && value!=null) {
        const source=this.alias+'.'+this.definition.id;
        const cells=Object.values(__scopes[this.scopeId]??{}), scope=Object.create(null), controls=Object.create(null);
        for(let i=0;i<cells.length;i++) {
          const cell=cells[i], name=cell.alias+'.'+cell.definition.id;
          scope[name]=cell.raw;
          controls[name]={editable:cell.isEditable(),enabled:cell.isEnabled(),visible:cell.isVisible()};
        }
        scope[source]=this.raw;
        const refreshed=JSON.parse(__scriptedReferenceListAssignment(JSON.stringify({
          source,value:String(value),previous:priorRaw==null?null:String(priorRaw),scope,controls,editable:this.isEditable()
        })));
        if(refreshed) {
          this.recordListCandidates=refreshed.candidates;
          this.raw=refreshed.selectedLabel;
          if(refreshed.linkedValues) for(const [name,linkedValue] of Object.entries(refreshed.linkedValues)) {
            const cell=__scopes[this.scopeId]?.[name.replace('.','_')];
            if(cell) {
              cell.suppressRecordList=true;
              try { cell.value=linkedValue; } finally { cell.suppressRecordList=false; }
            }
          }
        }
      }
      this.refreshValueListBackingText();
      this.floatRead=false; this.columnOrigin='set'; this.ruleAssigned=true;
    }
    refreshValueListBackingText() {
      const scale=this.definition.scale ?? 0;
      if(this.kind!=='screen' || this.valueList===null || this.getBasicType()!=='FLOAT' || this.raw==null || this.raw==='') {
        this.valueListBackingText=null;
      } else if(scale<0 || scale>9) this.valueListBackingText='';
      else {
        let input;
        try { input=__javaNumeric.parseDouble(String(this.raw)); }
        catch(error) {
          if(!(error instanceof SyntaxError)) throw error;
          const number=__javaNumeric.getStringNumber(String(this.raw));
          try { input=number ? __javaNumeric.parseDouble(number) : 0; }
          catch(fallbackError) { if(!(fallbackError instanceof SyntaxError)) throw fallbackError;input=0; }
        }
        if(!Number.isFinite(input)) this.valueListBackingText=null;
        else {
          const text=__reportNumericText(input,scale,true);
          this.valueListBackingText=this.getTypeOptionList().includes('ZIPNO') ? __javaNumeric.textFieldNumber(text,true) : text;
        }
      }
    }
    // XF290:1228 uses editable setters, but its public numeric getters (:1287)
    // throw on invalid components rather than XF200's catch-and-zero. The
    // XFTextField internal getter substitutes typed zero for an empty component.
    reportAssignment(value) {
      if(this.detailNumeric()) return this.reportComponentNumber(value==null ? '' : this.editableAssignment(value));
      if(this.definition.type==='DATE' && value==null) return this.raw;
      if(value==null) return '';
      const text=__javaNumeric.numberText(value);
      return this.definition.type==='TIMESTAMP' ? text.replaceAll('-','/') : __arrayIncludes(['TIME','DATE'],this.definition.type) ? text : this.detailTrim(text);
    }
    reportComponentNumber(value) {
      if(__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type)) return value==null || value===''?'0':value;
      const scale=this.definition.scale ?? 0;
      // XFUtility:319–347 and XFTextField:5054–5092 support FLOAT_FORMAT0..9.
      if(scale>9) return '';
      const number=value==null ? 0 : Number(value);
      return __reportNumericText(Object.is(number,-0)?'-0.0':number,scale,true);
    }
    // XF290:892–954 emits component internal strings, not numeric getter boxes
    // or raw persistence text. Keep this snapshot separate from original ZIPNO/DIAL text.
    reportInternalValue() {
      const value=this.detailNumeric() ? this.reportComponentNumber(this.raw) : this.scriptValue(this.raw,false);
      return value==null ? '' : String(value);
    }
    // XFUtility.setValueToEditableField shares numeric conversion with detail columns,
    // but permits the current INTEGER auto-number marker. Physical loads never call it.
    editableAssignment(value) {
      if(value==='*AUTO' && __arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type)) return value;
      let assigned;
      if(this.kind==='screen' && this.valueList!==null && this.getBasicType()==='FLOAT' && value!=null && value!=='') {
        let number;
        try { number=__javaNumeric.parseDouble(String(value)); }
        catch(error) {
          if(!(error instanceof SyntaxError)) throw error;
          const text=__javaNumeric.getStringNumber(String(value));
          try { number=text ? __javaNumeric.parseDouble(text) : 0; }
          catch(fallbackError) { if(!(fallbackError instanceof SyntaxError)) throw fallbackError;throw error; }
        }
        assigned=this.detailAssignment(number);
      } else assigned=this.detailAssignment(value);
      const options=this.getTypeOptionList();
      const integerMask=options.includes('NO_EDIT') ? 'NO_EDIT'
        : options.includes('ZERO_SUPPRESS') ? 'ZERO_SUPPRESS'
          : options.includes('HH_MM') ? 'HH_MM' : '';
      if(this.kind==='screen' && !__weakMapGet(__insertKeyCombos,this) && __arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type) && __arrayIncludes(['NO_EDIT','HH_MM'],integerMask)) {
        const digits=__javaNumeric.getStringNumber(assigned).split('.')[0].replace(/[-%]/g,'');
        if(digits && BigInt(digits)>2147483647n) {
          const message='XFTextField integer mask exceeds Java int range';
          if(this.successorKey) __successorSetterFailure(JSON.stringify({source:this.alias+'.'+this.definition.id,message}));
          throw Error(message);
        }
      }
      return assigned;
    }
    // XFUtility.getValueAccordingToBasicType trims literal fields with Java String.trim
    // (ASCII/control <= 32), except BYTEA. A setter's NULL is not a DB read's NULL.
    detailTrim(value) {
      const text=String(value); let start=0,end=text.length;
      while(start<end && text.charCodeAt(start)<=32) start++;
      while(end>start && text.charCodeAt(end-1)<=32) end--;
      return text.slice(start,end);
    }
    isDetail() { return __arrayIncludes(['detail110','detail310'],this.kind); }
    detailNumeric() { return __arrayIncludes(['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],this.definition.type); }
    detailLiteral() { return __arrayIncludes(['CHAR','VARCHAR','LONGVARCHAR','LONG VARCHAR','TEXT','DATE','TIME','TIMESTAMP'],this.definition.type); }
    detailAssignment(value) {
      if(value==null || value==='') return this.detailNumeric() || this.definition.type==='DATE' ? '' : value==null ? null : '';
      if(this.detailNumeric()) {
        const text=__javaNumeric.numberText(value);
        // Numeric DB transfer may omit the formatter's mandatory .0; STRING
        // component APIs (DIAL/ZIPNO) must keep it verbatim.
        const internal=__javaNumeric.getStringNumber(value);
        const number=typeof value==='number' || __stringIncludes(text,'E') ? internal.replace(/\\.0$/, '') : internal;
        if(!number || number==='NaN') return '';
        // DecimalFormat may expose infinity to STRING components, but Java
        // Long/Double cannot parse that glyph during numeric assignment.
        if(__stringIncludes(number,'∞')) throw Error('数値範囲を確認してください: '+text);
        if(__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type)) {
          const integer=number.replaceAll('.0','');
          if(!/^-?\\d+$/.test(integer)) throw Error('数値形式を確認してください: '+text);
          const exact=BigInt(integer);
          if(exact<-9223372036854775808n || exact>9223372036854775807n) throw Error('数値範囲を確認してください: '+text);
          return exact.toString();
        }
        if(!/^-?(?:\\d+(?:\\.\\d*)?|\\.\\d+)$/.test(number)) throw Error('数値形式を確認してください: '+text);
        // A DOUBLE setter stores the coerced binary value, not the input's
        // arbitrary decimal precision. DECIMAL/NUMERIC stay exact (ADR0009).
        // Strip the display-only .0, as on the numeric DB-transfer path above.
        if(__arrayIncludes(['DOUBLE','DOUBLE PRECISION','REAL','FLOAT'],this.definition.type)) return __javaNumeric.numberText(Number(number)).replace(/\\.0$/, '');
        return number;
      }
      return this.detailLiteral() ? this.detailTrim(value) : value;
    }
    detailValue(raw,origin=this.columnOrigin) {
      if ((raw==null || raw==='') && origin==='read') return this.detailNumeric() ? __arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type) ? '0' : '0.0' : '';
      if (raw==null) return this.detailNumeric() || this.definition.type==='DATE' ? '' : null;
      if (raw==='') return '';
      return this.detailLiteral() ? this.detailTrim(raw) : this.scriptValue(raw,false);
    }
    // Java Long/Double getters expose numbers even when JS cannot represent the raw decimal
    // exactly. Keep the raw text for persistence; conversion here is only for script reads.
    scriptValue(raw, old) {
      const type=this.definition.type;
      if(this.report && this.detailNumeric()) raw=this.reportComponentNumber(raw);
      if (__arrayIncludes(['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],type)) {
        if (raw==null || raw==='') {
          if(this.report || old && raw==='' && this.previousOrigin==='set') throw new Error((old?'旧値の':'')+'数値形式を確認してください: '+String(raw));
          return 0;
        }
        const text=String(raw).trim();
        const integer=__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],type);
        const valid=integer ? /^[-+]?\\d+$/.test(text) : /^[-+]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[eE][-+]?\\d+)?$/.test(text);
        const number=Number(text);
        if (!valid || Number.isNaN(number) || (integer && (BigInt(text)<-9223372036854775808n || BigInt(text)>9223372036854775807n))) {
          if (this.report || old) throw new Error('旧値の数値形式を確認してください: '+String(raw));
          return 0;
        }
        return number;
      }
      if(this.report && raw!=null) {
        const options=this.getTypeOptionList();
        if(__arrayIncludes(options,'DIAL') || __arrayIncludes(options,'ZIPNO')) {
          return __javaNumeric.textFieldNumber(__javaNumeric.numberText(raw),__arrayIncludes(options,'ZIPNO'));
        }
      }
      // Editable components expose empty internal text even for the distinct
      // CLOB basic type; column objects retain its actual NULL sentinel.
      return raw === null ? (type==='CLOB' || this.report) && __arrayIncludes(['screen','batch','static-header'],this.kind) ? '' : this.getNullValue() : raw;
    }
    columnValue() {
      const type=this.definition.type;
      // XFUtility:869–870,1005–1052: CLOB is not a literal STRING. Its
      // initialize sentinel is NULL and its basic-type setter preserves objects/text.
      if(type==='CLOB') return this.raw;
      const integer=__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],type);
      const float=__arrayIncludes(['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],type);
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
    // XF390:934–936 buffers the *internal object*'s toString(), not raw DB text.
    // Preserve Long identity; FLOAT is a Double whose Java text may enter the
    // shared E/30-digit setter branch when sorted rows are emitted (:979–980).
    reportColumnBufferValue() {
      const value=this.getValue();
      if(value==null) throw Error('NULL値のPDF明細バッファは作成できません。');
      if(this.detailNumeric() && typeof value==='number' && this.columnOrigin!=='initialize') {
        if(__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type)) return BigInt(this.raw).toString();
        return __javaNumeric.numberText(value);
      }
      return String(value);
    }
    // DB/display transfer stays exact; the script-facing column getter is Long/Double.
    columnReplyValue() {
      if(this.isClob()) return this.clobCurrent;
      if(this.isBlobType()) return this.binaryValue==null ? '' : String(this.binaryValue);
      if(this.isBytea()) return this.reportColumn && __isXFByteArray(this.binaryValue) ? this.binaryValue.getExternalValue() : this.binaryValue==null ? '' : String(this.binaryValue);
      return this.detailNumeric() && this.raw!=null && this.raw!=='' ? this.raw : this.columnValue();
    }
    // XF310:7810–7818 uses its own NULL-old fallback, not the shared type sentinel
    // (notably CLOB): numeric old NULL is 0, every nonnumeric old NULL is empty text.
    get oldValue() {
      if(this.byteaTextComponent())return this.byteaTextPrevious ?? '';
      if(this.binaryTextComponent())return this.kind==='screen' && !this.report ? (this.binaryTextPrevious ?? '') : '';
      if(this.isClob()) return __arrayIncludes(['column','batch','static-header'],this.kind)?this.value:this.kind==='screen'?'':this.kind==='detail310'&&this.clobPrevious===null?'':this.clobPrevious;
      if(this.kind==='screen' && this.binaryPreviousPending) {
        if(this.binaryPreviousPending.wire===null || this.componentRejectsBinaryRead(this.binaryPreviousPending))return '';
        throw Error(this.isBytea()?'BYTEA旧値を文字列に変換できません。':'BINARY旧値を文字列に変換できません。');
      }
      if(this.isBlobType()) {
        if(__arrayIncludes(['column','batch'],this.kind)) return this.value;
        if(this.kind==='static-header') { if(this.binaryValue==null)return '';throw Error('BINARY項目のBlobを文字列に変換できません。'); }
        if(this.kind==='screen') { if(this.binaryPrevious==null)return '';throw Error('BINARY旧値を文字列に変換できません。'); }
        return this.binaryPrevious;
      }
      if(this.isBytea()) {
        if(__arrayIncludes(['column','batch','static-header'],this.kind)) return this.value;
        if(this.kind==='detail110' || this.kind==='evaluator') return this.binaryPrevious;
        if(this.kind==='detail310') return this.binaryPrevious==null ? '' : this.binaryPrevious;
        // XF200/XF310 header's public old getter casts a non-null old component
        // to String; a loaded Java byte[] therefore throws, not a cloned array.
        if(this.binaryPrevious==null) return '';
        if(typeof this.binaryPrevious!=='string') throw Error('BYTEA旧値を文字列に変換できません。');
        return this.binaryPrevious;
      }
      return this.report || this.kind==='batch' ? this.value : this.kind==='static-header' ? (this.raw==null?'':String(this.raw)) : this.kind==='column' ? this.value : this.isDetail() ? this.previousOrigin==='read' ? this.detailValue(this.previous,'read') : this.kind==='detail310' && this.previous===null ? (this.detailNumeric()?0:'') : this.detailValue(this.previous,'set') : this.kind==='evaluator' ? (this.previous === null ? this.getNullValue() : this.previous) : this.scriptValue(this.previous, true);
    }
    set oldValue(value) {
      if(this.byteaTextComponent())return; // Shared BYTEA old setter has no branch.
      if(this.binaryTextComponent()) {
        if(this.kind==='screen' && !this.report) {
          if(value==null)throw Error('BINARY旧値がNULLです。');
          this.binaryTextPrevious=String(value);
        }
        return;
      }
      if(this.definition.type==='CLOB' && __arrayIncludes(['screen','batch','static-header'],this.kind)) return;
      if(this.isClob()) { if(this.kind!=='column')this.clobPrevious=value;return; }
      if(this.isBlobType()) {
        if(this.kind==='screen') { this.binaryPreviousPending=null;this.binaryPrevious=__isNativeBlob(value) ? value : null; }
        else if(!__arrayIncludes(['column','batch','static-header'],this.kind)) this.binaryPrevious=value;
        return;
      }
      if(this.isBytea()) {
        if(this.isDetail()) this.binaryPrevious=new XFByteArray(value);
        else if(this.kind==='evaluator') this.binaryPrevious=value;
        return;
      }
      if (!__arrayIncludes(['column','static-header','batch'],this.kind)) {
        this.previous=this.isDetail() || this.kind==='screen' && this.detailNumeric() ? this.detailAssignment(value) : value === undefined ? null : value;
        this.previousOrigin='set';
      }
    }
    capturePrevious(value,fromRead) {
      if(fromRead && this.byteaTextComponent()) {
        this.byteaTextPrevious=this.value;this.previous=value===undefined?null:value;return;
      }
      if(fromRead && this.binaryTextComponent() && this.kind==='screen' && !this.report) {
        this.binaryTextPrevious='';this.previous=value===undefined?null:value;return;
      }
      // Editable detail readers assign old=value even for virtual fields, but
      // skip result-set conversion. Keep the setter's NULL/type origin as well.
      if(fromRead && this.isDetail() && this.definition.virtual) {
        this.previous=this.detailNumeric() && this.raw===null && this.columnOrigin!=='read' ? '' : this.raw;
        this.previousOrigin=this.columnOrigin;
        this.binaryPrevious=this.binaryValue;this.binaryPreviousPending=null;this.clobPrevious=this.clobCurrent;
        return;
      }
      if(this.isClob()) {
        if(!__arrayIncludes(['column','batch','static-header','screen'],this.kind))this.clobPrevious=this.clobCurrent;
        this.previous=value===undefined?null:value;this.previousOrigin=fromRead?'read':'set';return;
      }
      if(this.kind==='screen' && fromRead && (this.isBytea() || this.isBlobType())) {
        const snapshot=value===undefined?null:value;
        this.previous=snapshot;this.previousOrigin='read';
        if(snapshot===this.raw && !this.binaryPending) {
          this.binaryPrevious=this.binaryValue;this.binaryPreviousPending=null;
        } else { this.binaryPrevious=null;this.binaryPreviousPending={wire:snapshot,read:true}; }
        return;
      }
      if(this.isBlobType()) {
        if(__arrayIncludes(['column','static-header','batch'],this.kind)) return;
        if(fromRead) {
          const snapshot=value===undefined?null:value;
          if(snapshot===this.raw) this.binaryPrevious=this.binaryValue;
          else {
            const bytes=__bytesFromWire(snapshot), object=bytes===null?null:this.definition.type==='BLOB'?new NativeBlob(bytes):bytes;
            this.binaryPrevious=this.isDetail()?object===null?'':String(object):object;
          }
          this.previous=snapshot;this.previousOrigin='read';
        }
        else this.oldValue=value;
        return;
      }
      if(this.isBytea()) {
        if(__arrayIncludes(['column','static-header','batch'],this.kind)) return;
        if(fromRead) {
          const snapshot=value===undefined?null:value;
          const old=snapshot===null ? '' : __bytesFromWire(snapshot);
          this.binaryPrevious=snapshot===this.raw ? this.binaryValue : this.isDetail() ? new XFByteArray(old) : old;
          this.previous=snapshot; this.previousOrigin='read';
        }
        else this.oldValue=value;
        return;
      }
      if (__arrayIncludes(['column','static-header','batch'],this.kind)) return;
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
      if(this.isBlobType()) {
        const current=this.value, old=this.oldValue;
        if(current==null)throw Error('BINARYの変更比較ができません。');
        return current!==old;
      }
      if(this.isBytea()) {
        const current=this.value, old=this.oldValue;
        if(this.isDetail() && this.binaryVisible) {
          if(!__isXFByteArray(current) || !__isXFByteArray(old) || current.getInternalValue()==null)
            throw Error('BYTEAの変更比較ができません。');
          return current.getInternalValue()!==old.getInternalValue();
        }
        if(current==null) throw Error('BYTEAの変更比較ができません。');
        return current!==old;
      }
      // Report isValueChanged invokes both getters; an invalid component still throws.
      if(this.report) { this.getValue(); this.getOldValue(); return false; }
      // XF390:3359 invokes current.equals(current), unlike listing columns'
      // unconditional false. Explicit literal NULL therefore fails visibly.
      if(this.reportColumn && this.getValue()===null) throw Error('NULL値の変更比較はできません。');
      if(__arrayIncludes(['column','batch'],this.kind)) return false;
      const current=this.value, old=this.oldValue;
      if(__arrayIncludes(['screen','detail110','detail310'],this.kind) && __arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type))
        return this.integerIdentity(this.raw,current)!==this.integerIdentity(this.previous,old);
      // Java Double.equals distinguishes -0.0 from +0.0, including a negative
      // tiny exponent rounded to zero. Preserve numeric and read-string origins.
      if(__arrayIncludes(['screen','detail110','detail310'],this.kind) && this.detailNumeric() && typeof current==='number' && typeof old==='number') return !Object.is(current,old);
      return current!==old;
    }
    get error() { return this.getError(); } set error(value) { this.setError(value); }
    getValue() { return this.value; } setValue(value) { this.value=value; }
    getOldValue() { return this.oldValue; } setOldValue(value) { this.oldValue=value; }
    isValueChanged() { return this.valueChanged; }
    getNullValue() {
      const combo=__weakMapGet(__insertKeyCombos,this);
      if(combo?.kind==='checkbox')return combo.items[1].code;
      if (__arrayIncludes(['CHAR','VARCHAR','LONGVARCHAR','LONG VARCHAR','TEXT','BOOLEAN','DATE','TIME','TIMESTAMP'],this.definition.type)) return '';
      return __arrayIncludes(['INTEGER','SMALLINT','BIGINT','DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],this.definition.type) ? 0 : null;
    }
    isNull() {
      // XFUtility.isNullValue has no CLOB or BINARY branch. BLOB and VARBINARY
      // have the BINARY basic type, not BYTEA (XFUtility.java:859–870).
      if(__arrayIncludes(['CLOB','BINARY','VARBINARY','BLOB'],this.definition.type)) return false;
      if(this.isBytea()) return !__isNativeByteArray(this.value);
      const selected=__weakMapGet(__insertKeyCombos,this)?.selected;
      if(selected)return this.detailNumeric() ? __arrayIncludes(['','0','0.0'],selected.code) : selected.code==='';
      // Reports test the component's internal value, not their throwing numeric getter.
      const value=this.report ? this.detailNumeric() ? this.reportComponentNumber(this.raw) : this.scriptValue(this.raw,false) : this.value;
      // XFUtility.isNullValue tests numeric sentinels by toString(), including
      // physical-read "0"/"0.0" and the explicit-set empty value. Do not coerce
      // arbitrary strings to zero or change the getter/old snapshot's type.
      // Java Double.toString(-0.0) is "-0.0", not a numeric NULL sentinel;
      // Long has no signed zero. JS String(-0) alone would lose this distinction.
      const numericText=Object.is(value,-0) && !__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type) ? '-0.0' : String(value);
      return this.detailNumeric() ? __arrayIncludes(['','0','0.0'],numericText) : value===this.getNullValue();
    }
    getFieldID() { return this.definition.id; } getTableID() { return this.table; }
    getBasicType() {
      const type=this.definition.type;
      if (__arrayIncludes(['SMALLINT','BIGINT'],type)) return 'INTEGER';
      if (__arrayIncludes(['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],type)) return 'FLOAT';
      if (type==='TIMESTAMP') return 'DATETIME';
      if (type==='TIME') return 'TIME';
      if (__arrayIncludes(['CHAR','VARCHAR','LONGVARCHAR','LONG VARCHAR','TEXT','BOOLEAN'],type)) return 'STRING';
      if (__arrayIncludes(['BINARY','VARBINARY','BLOB'],type)) return 'BINARY';
      return __arrayIncludes(['INTEGER','DATE','DATETIME','TIME','CLOB','BYTEA'],type)?type:'STRING';
    }
    getTypeOptionList() {
      const options=this.definition.attributes?.TypeOptions || ''; const result=[];
      let start=0, depth=0;
      for (let at=0;at<options.length;at++) {
        if(options[at]==='(') depth++;
        else if(options[at]===')') depth--;
        else if(options[at]===',' && depth===0) { __arrayPush(result,options.slice(start,at).trim()); start=at+1; }
      }
      __arrayPush(result,options.slice(start).trim()); return __arrayFilter(result,Boolean);
    }
    isNullable() { return this.definition.nullable; }
    isVirtualField() { return !!this.definition.virtual; }
    isFieldOnPrimaryTable() { return (this.report || this.kind==='evaluator') && !!this.primary; }
    isKey() { return !!this.key; }
    isNoUpdate() { return this.definition.attributes?.NoUpdate==='T'; }
    isAutoDetailRowNumber() { return !!this.detailRowNumber; }
    isAutoNumberField() { return this.isFieldOnPrimaryTable() && __stringIncludes(this.definition.attributes?.TypeOptions || '','AUTO_NUMBER('); }
    isTooLong() { return this.definition.type==='CHAR' && String(this.value).length>this.definition.size; }
    getDataSourceID() { return this.alias+'_'+this.definition.id; }
    getTableAlias() { return this.alias; } getName() { return this.definition.name; }
    getError() { return __arrayIncludes(['column','static-header'],this.kind) ? '' : this.message; }
    appendMessage(current,value) {
      if (!value || (this.kind!=='evaluator' && __stringIncludes(current,value))) return current;
      return current ? current+' '+value : value;
    }
    clearErrorState() { this.invalid=false; this.message=''; this.warning=''; }
    setError(value) {
      if (__arrayIncludes(['column','static-header'],this.kind)) return;
      if (typeof value==='boolean') {
        this.invalid=value;
        // W12 actual Nashorn overload retains the Evaluator notice. Host
        // operation initialization uses clearErrorState, not the script overload.
        if (!value) { this.message=''; if(this.kind!=='evaluator')this.warning=''; }
      } else if (String(value)) {
        // XF110_SubListDetailColumn's String overload does not set the error flag.
        // The Web save validator still rejects a nonempty error message (toJSON).
        if(this.controls!=='detail110') this.invalid=true;
        if(this.kind!=='batch' || !this.message) this.message=this.appendMessage(this.message,String(value));
      }
    }
    isError() { return this.invalid; }
    getWarning() { return __arrayIncludes(['column','static-header'],this.kind) ? '' : this.kind==='batch' ? '(警告)'+this.warning : this.warning; }
    setWarning(value) {
      if (__arrayIncludes(['column','static-header'],this.kind)) return;
      const text=String(value);
      if(text && (this.kind!=='batch' || !this.warning)) {
        // Both XF110 sublist classes flag warnings as errors, unlike XF200/310.
        if(this.kind==='batch' || this.controls==='detail110') this.invalid=true;
        this.warning=this.appendMessage(this.warning,text);
      }
    }
    isEditable() { return __arrayIncludes(['column','static-header'],this.kind) ? false : this.editable; }
    setEditable(value) { if (!__arrayIncludes(['column','static-header'],this.kind)) { if(this.controls==='detail110') this.checkEditable=!!value; this.editable=!!value && !this.permanent; } }
    // XF200_Field extends JPanel: visible/isVisible/setVisible are inherited component APIs.
    isVisible() { return this.visible; }
    setVisible(value) { if(!__arrayIncludes(['screen','detail110','batch'],this.kind)) __refuseAdapter('この項目の表示切替は未対応です。'); this.visible=!!value; }
    isEnabled() { return this.report || this.kind==='evaluator' ? true : this.enabled; }
    setEnabled(value) { if (!this.report && this.kind!=='evaluator') this.enabled=!!value; }
    getColor() { return this.color; }
    setColor(value) {
      // XFUtility.convertStringToColor: unknown/case-mismatched names become black.
      const color=String(value);
      this.color=__arrayIncludes(['black','red','blue','green','orange','magenta'],color)?color:'black';
    }
    getValueList() { return __arrayIncludes(['evaluator','column','static-header'],this.kind) ? [] : this.candidateReplacement ? null : this.valueList; }
    setValueList(value) {
      // XF200_Field#setValueList (2790–2793) only delegates to XFTextField,
      // not to a dedicated combo/checkbox component.
      if (__weakMapGet(__insertKeyCombos,this) || __arrayIncludes(['evaluator','column','static-header'],this.kind)) return;
      // Distribution XF200 swaps its text component; the 1.3.34 pin does not.
      // W01 version map + W12 fieldControls select the distribution contract.
      const replacement=this.kind==='screen' && !this.report && __functionType==='XF200' &&
        __arrayIncludes(['STRING','INTEGER','FLOAT'],this.getBasicType()) &&
        !__arraySome(this.getTypeOptionList(),option=>/^(?:BOOLEAN|VALUES|KUBUN|PROMPT_LIST|FYEAR|YMONTH|MSEQ|IMAGE|BINARY)(?:\\(|$)/.test(option));
      const nativeKeyText=__weakSetHas(__recordKeyText,this);
      if (value===null) {
        if(replacement && !nativeKeyText) { const error=new Error('候補のNULL指定はできません。');error.name='NullPointerException';throw error; }
        this.valueList=null; this.valueListBackingText=null; return;
      }
      // Native XF110 keeps the passed String[] (SubList:6627–6632). The
      // Web transfer limit is not a business exception the batch can recover.
      this.valueList=__adapterWire(()=>{
        const diagnostic='動的候補は1000件以内の文字列配列で指定してください。';
        if(!Array.isArray(value)) __refuseAdapter(diagnostic);
        const length=value.length;
        if(!Number.isInteger(length) || length<0 || length>1000) __refuseAdapter(diagnostic);
        const choices=[];
        for(let i=0;i<length;i++) {
          const item=value[i];
          if(typeof item!=='string') __refuseAdapter(diagnostic);
          choices[i]=item;
        }
        return choices;
      });
      if(nativeKeyText) {
        // XFTextField keeps its backing text independently of the combo model.
        // Only an empty text is filled by the first item during list setup.
        if(this.valueList.length) {
          __weakSetAdd(__recordKeyTextInUse,this);
          if(this.raw==null || this.raw==='')this.raw=this.valueList[0];
        }
      } else if(replacement) { this.previous=null;this.previousOrigin='initialize';this.candidateReplacement=true; }
      this.refreshValueListBackingText();
    }
    initializeCurrent() {
      this.load(this.getNullValue(),false);
      // initValue/initialize use the basic-type NULL, not a physical BYTEA read
      // and not the file-input replacement wrapper produced by load(false).
      if(this.isBytea() && (this.isDetail() || this.kind==='column')) {
        this.binaryValue=null;this.binaryPendingColumn=null;
      }
    }
    load(value,fromRead=true) {
      // Rule activation may pass a normalized SQL value (e.g. CHAR padding)
      // for this same component. That is not a native setter: keep the item
      // and its draft, even when the incoming string is different.
      if(__weakMapGet(__insertKeyCombos,this) || __activeRecordKeyText(this)) return;
      if(this.kind==='screen' && this.promptCode && String(this.definition.attributes.TypeOptions??'').includes('KUBUN') && value!=null) this.promptCodeValue=String(value);
      // XF290:1174–1216 / XF390:1870–1908 have no CLOB/BINARY read
      // branch. These text components stay empty; their setters are no-ops too.
      if(this.report && __arrayIncludes(['CLOB','BINARY','VARBINARY','BLOB'],this.definition.type)) return;
      if(this.binaryTextComponent()) { this.raw=value===undefined?null:value;this.ruleAssigned=false;return; }
      if(this.byteaTextComponent()) {
        this.raw=value===undefined?null:value;this.ruleAssigned=false;
        if(value!=null || fromRead) {
          this.binaryValue=fromRead ? value==null?'':__bytesFromWire(value) : value;
          this.byteaTextCurrent=this.detailTrim(String(this.binaryValue));
        }
        return;
      }
      if(this.isClob()) {
        const object=__isNativeClob(value)?value:value==null?null:new NativeClob(value);
        this.raw=__isNativeClob(object)?object.text_:null;
        this.ruleAssigned=false;this.columnOrigin=fromRead?'read':'initialize';
        this.clobCurrent=__arrayIncludes(['screen','batch','static-header'],this.kind)?null:fromRead?object===null?'':this.kind==='evaluator'?object:String(object):value;
        return;
      }
      // Editable components need raw wire values for UI/persistence, not a byte
      // array merely to open the form. Materialize only on a public BYTEA read;
      // screen BINARY getters retain the native String-cast refusal without it.
      if(this.kind==='screen' && (this.isBytea() || this.isBlobType())) {
        this.ruleAssigned=false;this.floatRead=false;this.raw=value===undefined?null:value;
        this.binaryPending={wire:this.raw,read:fromRead};this.binaryValue=null;
        this.binaryReadNull=this.isBytea() && this.raw===null && fromRead;
        return;
      }
      if(this.isBlobType()) {
        this.ruleAssigned=false;this.floatRead=false;this.raw=value===undefined?null:value;
        const bytes=__bytesFromWire(this.raw), object=bytes===null?null:!fromRead || this.definition.type==='BLOB'?new NativeBlob(bytes):bytes;
        this.binaryReadRejected=fromRead && __arrayIncludes(['batch','static-header'],this.kind) && __isNativeByteArray(object);
        // ResultSet.getObject distinguishes byte[] from Blob. List/detail reads
        // stringify either; Evaluator retains either; editable components reject
        // byte[] at their Blob cast, while raw storage remains byte-exact.
        this.binaryValue=(this.kind==='column' || this.isDetail() || this.kind==='evaluator' && object===null) && fromRead ? object===null?'':String(object) : __arrayIncludes(['batch','static-header'],this.kind) && !__isNativeBlob(object) ? null : object;
        if(this.isDetail() || this.kind==='column') this.columnOrigin=fromRead?'read':'set';
        return;
      }
      if(this.isBytea()) {
        this.ruleAssigned=false;this.floatRead=false;
        this.raw=value===undefined?null:value;
        // XFTableOperator.getValueOf maps SQL NULL to an empty String, while
        // the DB transfer must still retain NULL independently of empty byte[].
        const bytes=this.raw===null && fromRead ? '' : __bytesFromWire(this.raw);
        this.binaryReadNull=this.raw===null && fromRead;
        const linked=this.isDetail() && __isXFByteArray(this.binaryValue) ? this.binaryValue.getTypeColumn() : null;
        this.binaryValue=this.kind==='evaluator' && fromRead ? (bytes===''?'':String(bytes)) : this.kind==='column' && fromRead ? new XFByteArray(null) : this.isDetail() ? new XFByteArray(bytes) : bytes;
        // Explicit file replacement keeps the type-column pointer. Reconnect
        // after all cells have been rebound, so the new companion is visible.
        this.binaryPendingColumn=!fromRead && linked ? linked : null;
        if(this.isDetail() || this.kind==='column') this.columnOrigin=fromRead?'read':'set';
        return;
      }
      // Scope binding also loads unread reference placeholders. Column colors
      // reset only at RuleExecution.markColumnRead's physical result-set boundary.
      this.ruleAssigned=false;
      // XFTextField.setValue(null) ignores DATE; STRING/TIME/DATETIME setters
      // receive empty strings from XFUtility instead. Preserve report DATE state.
      if(this.report && this.definition.type==='DATE' && value==null) return;
      if(this.report && this.detailNumeric() && (value==null || value==='')) value=this.reportComponentNumber(value);
      if (!this.report && !this.reportColumn && value != null && this.definition.type==='CHAR') value=__unpadChar(String(value));
      this.floatRead=false;
      if (this.isDetail()) this.columnOrigin=fromRead?'read':'set';
      if (this.kind==='evaluator' && value != null) {
        if (__arrayIncludes(['INTEGER','SMALLINT','BIGINT'],this.definition.type) && Number.isSafeInteger(Number(value))) value=Number(value);
        if (__arrayIncludes(['DECIMAL','NUMERIC','REAL','FLOAT','DOUBLE','DOUBLE PRECISION'],this.definition.type)) {
          // The source loads every FLOAT via Float.parseFloat, including large decimals.
          // Keep the exact DB value for persistence; only a deliberate setValue replaces it.
          this.floatValue=Math.fround(Number(value)); this.floatRead=true;
        }
      }
      this.raw=value===undefined ? null : value;
      this.refreshValueListBackingText();
    }
    toJSON() {
      if(this.isClob() && (this.ruleAssigned || this.kind==='evaluator')) this.raw=this.evaluatorTransfer();
      // Keep guest byte identity, while exporting only actual byte content to DB.
      // Listing columns intentionally hold a placeholder while raw is the DB value.
      if(!this.binaryPending && this.isBytea() && (!this.byteaTextComponent() || this.ruleAssigned) && !this.byteaTextWritePending() && this.kind!=='column' && !(this.kind==='evaluator' && !this.ruleAssigned)) {
        const internal=__isXFByteArray(this.binaryValue) ? this.binaryValue.getInternalValue() : this.binaryValue;
        // Implicit XFTextField current text is a script value, not Base64. Keep
        // its last physical bytes while collecting; persistWrite refuses a
        // nonempty text current explicitly, rather than breaking read/wait.
        if(!(this.binaryReadNull && internal==='')) this.raw=this.byteaTextComponent() && !__isNativeByteArray(internal) ? '' : this.binaryTransfer(this.binaryValue);
      }
      if(!this.binaryPending && this.isBlobType() && !this.binaryTextComponent() && !(this.binaryReadRejected && !this.ruleAssigned) && this.kind!=='column' && !(this.isDetail() && !this.ruleAssigned && typeof this.binaryValue==='string') && !(this.definition.virtual && typeof this.binaryValue==='string' && this.binaryValue!=='')) this.raw=this.kind==='evaluator'?this.evaluatorTransfer():this.binaryTransfer(this.binaryValue);
      return {value:this.raw,oldValue:__arrayIncludes(['column','static-header','batch'],this.kind)?this.raw:this.previous,error:this.message,invalid:this.invalid || !!this.message,
        ...(this.kind==='column'?{replyValue:this.columnReplyValue(),columnOrigin:this.columnOrigin}:{}),
        ...(__arrayIncludes(['screen','detail110'],this.kind)?{visible:this.isVisible()}:{}),
        // Script getWarning() has a batch resource prefix even when empty; UI state is raw.
        warning:__arrayIncludes(['column','static-header'],this.kind)?'':this.warning,editable:this.isEditable(),enabled:this.isEnabled(),color:this.color,
        // Candidate getter null is not permission to remove actual UI choices.
        valueList:this.candidateReplacement?this.valueList:this.getValueList(),valueListBackingText:this.valueListBackingText,
        ...(this.recordListCandidates!==null?{recordListCandidates:this.recordListCandidates}:{}),
        ...(this.promptCode && String(this.definition.attributes.TypeOptions??'').includes('KUBUN')?{promptCode:this.promptCodeValue??this.raw??''}:{})};
    }
  }
`;
