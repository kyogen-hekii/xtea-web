import { createInputNumericText, createInputFieldAdapters, isLongTransfer } from '@xtea/model';

/** Runs only inside QuickJS. request() suspends the existing VM instead of replaying scripts. */
export const scriptDialogEnvironment = `
const inputNumericText = (${createInputNumericText.toString()})(__javaNumeric);
const isLongTransfer = ${isLongTransfer.toString()};
// TSX/esbuild keepNames may emit this helper inside serialized nested functions.
const __name=(value)=>value;
const {setValue:inputFieldSetValue,getValue:inputFieldGetValue,getStringNumber:inputFieldStringNumber,itemIndex:inputFieldItemIndex}=(${createInputFieldAdapters.toString()})(inputNumericText,isLongTransfer,__javaNumeric);
class OptionDialog {
  constructor() { this.options=[]; this.width=0; }
  clear() { this.options=[]; }
  addOption(text) { __arrayPush(this.options,String(text)); }
  getOptionAt(index) {
    // Nashorn's Java int argument conversion is ToInt32, not RPC reply validation.
    const nativeIndex=Number(index)>>0;
    return nativeIndex>=0 && nativeIndex<this.options.length ? this.options[nativeIndex] : '';
  }
  getRowCount() { return this.options.length; }
  setWidth(width) { this.width=Number(width); }
  request(title) {
    // XFOptionDialog caches its first automatic width. Browser fonts replace Swing
    // FontMetrics: estimate 8px Latin / 16px wide glyphs, with the source's 30px margin.
    const payload=__adapterWire(()=>{
      if(this.width===0) this.width=30+Math.max(0,...__arrayMap(this.options,text=>Array.from(text).reduce((sum,ch)=>sum+(ch.codePointAt(0)>255?16:8),0)));
      return {kind:'option',title:String(title),message:'',options:this.options,fields:[],width:this.width};
    });
    const reply=__xteaControl('dialog',payload);
    return __adapterWire(()=>reply.cancel ? -1 : reply.choice);
  }
}
class InputField {
  constructor(caption,type,area,key,parmID) {
    this.parmID=String(parmID);
    if(!__arrayIncludes(['ALPHA','KANJI','TEXTAREA','ZEROFILL','NUMERIC','DATE','LISTBOX','CHECKBOX','PASSWORD'],String(type)))
      __refuseAdapter('未対応のInputDialog入力タイプです: '+type);
    this.state={key,parmID:this.parmID,caption:String(caption),type:String(type),area:__arrayIncludes([-1,0,1],area)?area:0,
      editable:true,size:10,decimal:0,value:type==='CHECKBOX'?false:type==='LISTBOX'?null:'',comment:'',items:[],...(type==='LISTBOX'?{itemIndex:-1}:{})};
  }
  getParmID() { return this.parmID; }
  setEditable(value) { this.state.editable=!!value; }
  isEditable() { return this.state.editable; }
  setSize(size) {
    size=Number(size); if(!Number.isInteger(size)||size<0||size>10000)__refuseAdapter('入力項目の桁数は0〜10000で指定してください。');
    this.state.size=size;
  }
  setDecimal(decimal) {
    decimal=Number(decimal); if(!Number.isInteger(decimal)||decimal<0||decimal>9)__refuseAdapter('入力数値の小数桁は0〜9で指定してください。');
    this.state.decimal=decimal;
  }
  setValue(value) {
    if(this.state.type==='LISTBOX') {
      const index=inputFieldItemIndex(this.state,value);if(index>=0)this.state.itemIndex=index;
    }
    this.state.value=inputFieldSetValue(this.state,value);
  }
  getValue() { return inputFieldGetValue(this.state); }
  getStringNumber(text) { return inputFieldStringNumber(text,this.state.decimal); }
  addItem(label,value) {
    if(this.state.type!=='LISTBOX')return;
    __arrayPush(this.state.items,{label:String(label),value}); if(this.state.items.length===1){this.state.value=value;this.state.itemIndex=0;}
  }
  getItem() {
    if(this.state.type!=='LISTBOX')return null;
    return this.state.items[this.state.itemIndex]?.label ?? null;
  }
  getItemCount() { return this.state.type==='LISTBOX'?this.state.items.length:0; }
  setComment(comment) { this.state.comment=String(comment); }
  setPrompter(functionId,sendFrom,sendTo,receiveFrom,receiveTo) {
    if(!__arrayIncludes(['ALPHA','ZEROFILL','NUMERIC'],this.state.type))return;
    this.state.prompt={functionId:String(functionId),sendFrom:String(sendFrom),sendTo:String(sendTo),
      receiveFrom:String(receiveFrom),receiveTo:String(receiveTo)};
  }
  setFileChooser(title,extensions,currentFolder=String(this.state.value??'')) {
    if(this.state.type!=='ALPHA')return;
    this.state.chooser={kind:'file',title:String(title),extensions:String(extensions),currentFolder:String(currentFolder)};
  }
  setDirectoryChooser(title,currentFolder=String(this.state.value??'')) {
    if(this.state.type!=='ALPHA')return;
    this.state.chooser={kind:'directory',title:String(title),extensions:'',currentFolder:String(currentFolder)};
  }
  jFileChooser_actionPerformed() {
    __refuseAdapter('InputDialog chooser approval requires an authorized host filesystem adapter. No native chooser is configured.');
  }
}
class InputFieldList extends globalThis.Array {
  size() { return this.length; }
  get(index) { if(!Number.isInteger(index)||index<0||index>=this.length)throw new Error('InputDialog field index out of range'); return this[index]; }
}
class InputDialog {
  constructor() { this.fields=new InputFieldList(); this.visible=false; this.clear(); }
  clear() { this.fields.length=0; this.message=''; this.width=300; this.messageHeight=55; }
  setMessage(text) { this.message=String(text); }
  setWidth(width) {
    width=Number(width); if(!Number.isInteger(width)||width<1||width>10000)__refuseAdapter('入力ダイアログの幅は1〜10000で指定してください。');
    this.width=width;
  }
  setMessageHeight(height) {
    height=Number(height); if(!Number.isInteger(height)||height<0||height>10000)__refuseAdapter('入力メッセージの高さは0〜10000で指定してください。');
    this.messageHeight=height;
  }
  getFieldList() { return this.fields; }
  getSession() { return session; }
  addField(caption,type,area=0,parmID='') {
    const field=new InputField(caption,type,Number(area),String(this.fields.length),parmID);
    __arrayPush(this.fields,field); return field;
  }
  getValueOfFieldByParmID(id) { return __arrayFind(this.fields,field=>field.parmID===String(id))?.getValue() ?? null; }
  request(title) {
    this.visible=true;
    try {
      const payload=__adapterWire(()=>({kind:'input',title:String(title),message:this.message,width:this.width,messageHeight:this.messageHeight,options:[],fields:__arrayMap(this.fields,f=>typeof __borrowedFunctionId==='undefined'?f.state:__hostMapValues(f.state))}));
      const reply=__xteaControl('dialog',payload);
      return __adapterWire(()=>{
        // Replies are validated drafts or trusted prompt setValue results. Do not format a
        // second time (or turn a cancelled unfinished numeric draft into a different value).
        for(const field of this.fields) if(Object.hasOwn(reply.values,field.state.key)) {
          field.state.value=reply.values[field.state.key];
          if(field.state.type==='LISTBOX') {
            const index=reply.inputItems?.[field.state.key] ?? __arrayFindIndex(field.state.items,item=>__nativeStringify(item.value)===__nativeStringify(field.state.value));
            field.state.itemIndex=index;
            field.state.value=index<0?null:field.state.items[index].value;
          }
        }
        for(const field of this.fields) if(field.state.chooser && reply.choosers?.[field.state.key])
          Object.assign(field.state.chooser,reply.choosers[field.state.key]);
        return reply.cancel ? -1 : 0;
      });
    } finally { this.visible=false; }
  }
}
session.showDialogToChooseFile=(...args)=>__xteaControl('workspaceFile',...args);
session.getOptionDialog=()=>new OptionDialog();
const __xteaInputDialog=new InputDialog();
session.getInputDialog=()=>{
  if(__xteaInputDialog.visible)return new InputDialog();
  __xteaInputDialog.clear(); return __xteaInputDialog;
};
const __xteaCheckList = Object.freeze({
  clear:()=>__xteaControl('checklist','clear'),
  addRow:(key,text,selected=false)=>__controlWire('checklist',()=>['addRow',String(key),String(text),!!selected]),
  sortList:(ascending=true)=>__xteaControl('checklist','sortList',!!ascending),
  setWidth:(width)=>__controlWire('checklist',()=>['setWidth',Number(width)]),
  request:(title)=>__controlWire('checklist',()=>['request',String(title)]),
  getRowCount:()=>__xteaControl('checklist','getRowCount'),
  setListSelected:(keys)=>__controlWire('checklist',()=>['setListSelected',String(keys)]),
  getListSelected:()=>__xteaControl('checklist','getListSelected'),
  isSelected:(key)=>__controlWire('checklist',()=>['isSelected',String(key)]),
});
session.getCheckListDialog=()=>__xteaCheckList;
session.commit=()=>instance.commit();
session.rollback=()=>instance.rollback();
`;
