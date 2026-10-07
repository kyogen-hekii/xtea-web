import { inputNumericText } from '@xtea/model';

/** Runs only inside QuickJS. request() suspends the existing VM instead of replaying scripts. */
export const scriptDialogEnvironment = `
const __xteaInputNumericText = ${inputNumericText.toString()};
class OptionDialog {
  constructor() { this.options=[]; this.width=0; }
  clear() { this.options=[]; }
  addOption(text) { this.options.push(String(text)); }
  getOptionAt(index) { return Number.isInteger(index) && index>=0 && index<this.options.length ? this.options[index] : ''; }
  getRowCount() { return this.options.length; }
  setWidth(width) { this.width=Number(width); }
  request(title) {
    // XFOptionDialog caches its first automatic width. Browser fonts replace Swing
    // FontMetrics: estimate 8px Latin / 16px wide glyphs, with the source's 30px margin.
    if(this.width===0) this.width=30+Math.max(0,...this.options.map(text=>Array.from(text).reduce((sum,ch)=>sum+(ch.codePointAt(0)>255?16:8),0)));
    const reply=__xteaControl('dialog',{kind:'option',title:String(title),message:'',options:this.options,fields:[],width:this.width});
    return reply.cancel ? -1 : reply.choice;
  }
}
class InputField {
  constructor(caption,type,area,key,parmID) {
    this.parmID=String(parmID);
    this.state={key,parmID:this.parmID,caption:String(caption),type:String(type),area:[-1,0,1].includes(area)?area:0,
      editable:true,size:20,decimal:0,value:type==='CHECKBOX'?false:type==='NUMERIC'?0:'',comment:'',items:[]};
  }
  getParmID() { return this.parmID; }
  setEditable(value) { this.state.editable=!!value; }
  isEditable() { return this.state.editable; }
  setSize(size) { this.state.size=Number(size); }
  setDecimal(decimal) { this.state.decimal=Number(decimal); }
  setValue(value) { this.state.value=this.state.type==='NUMERIC' ? __xteaInputNumericText(value,this.state.decimal) : value; }
  getValue() {
    if(this.state.type==='NUMERIC') return this.state.decimal===0 ? Number(this.state.value) : Math.fround(Number(this.state.value));
    if(this.state.type==='ZEROFILL') return String(this.state.value).padStart(this.state.size,'0');
    return this.state.value;
  }
  addItem(label,value) { this.state.items.push({label:String(label),value}); if(this.state.items.length===1)this.state.value=value; }
  getItemCount() { return this.state.items.length; }
  setComment(comment) { this.state.comment=String(comment); }
  setPrompter(functionId,sendFrom,sendTo,receiveFrom,receiveTo) {
    if(!['ALPHA','ZEROFILL','NUMERIC'].includes(this.state.type))return;
    this.state.prompt={functionId:String(functionId),sendFrom:String(sendFrom),sendTo:String(sendTo),
      receiveFrom:String(receiveFrom),receiveTo:String(receiveTo)};
  }
  setFileChooser() { throw new Error('ファイル選択は未対応です。'); }
  setDirectoryChooser() { throw new Error('フォルダー選択は未対応です。'); }
}
class InputDialog {
  constructor() { this.clear(); }
  clear() { this.fields=[]; this.message=''; }
  setMessage(text) { this.message=String(text); }
  setWidth() {} setMessageHeight() {}
  addField(caption,type,area=0,parmID='') {
    const field=new InputField(caption,type,Number(area),String(this.fields.length),parmID);
    this.fields.push(field); return field;
  }
  getValueOfFieldByParmID(id) { return this.fields.find(field=>field.parmID===id)?.getValue() ?? null; }
  request(title) {
    const reply=__xteaControl('dialog',{kind:'input',title:String(title),message:this.message,options:[],fields:this.fields.map(f=>f.state)});
    for(const field of this.fields) if(Object.hasOwn(reply.values,field.state.key))field.setValue(reply.values[field.state.key]);
    return reply.cancel ? -1 : 0;
  }
}
session.getOptionDialog=()=>new OptionDialog();
session.getInputDialog=()=>new InputDialog();
const __xteaCheckList = Object.freeze({
  clear:()=>__xteaControl('checklist','clear'),
  addRow:(key,text,selected=false)=>__xteaControl('checklist','addRow',String(key),String(text),!!selected),
  sortList:(ascending=true)=>__xteaControl('checklist','sortList',!!ascending),
  setWidth:(width)=>__xteaControl('checklist','setWidth',Number(width)),
  request:(title)=>__xteaControl('checklist','request',String(title)),
  getRowCount:()=>__xteaControl('checklist','getRowCount'),
  setListSelected:(keys)=>__xteaControl('checklist','setListSelected',String(keys)),
  getListSelected:()=>__xteaControl('checklist','getListSelected'),
  isSelected:(key)=>__xteaControl('checklist','isSelected',String(key)),
});
session.getCheckListDialog=()=>__xteaCheckList;
session.commit=()=>instance.commit();
session.rollback=()=>instance.rollback();
`;
