import { executionFixture } from './execution';

/** Content-only fixture: the same dialog APIs run with unrelated definition IDs. */
export function inputDialogFixture(prefix = 'Input') {
  const f = executionFixture(prefix);
  f.root.scripts[0]!.text = `
    function assert(ok,message){if(!ok)throw Error(message);}
    var input=session.getInputDialog();
    assert(input.getSession()===session,'getSession');
    var oldList=input.getFieldList();
    input.addField('Discarded','ALPHA'); input.setMessage('discarded'); input.setWidth(999); input.setMessageHeight(999);
    input.clear(); assert(oldList.size()===0,'live list clear');
    var again=session.getInputDialog(); assert(again===input,'session reuses cleared nonvisible dialog');
    assert(session.getOptionDialog()!==session.getOptionDialog(),'OptionDialog is fresh');
    var center=input.addField('Center','KANJI',1,'center'); center.setSize(24); center.setValue('漢字');
    var code=input.addField('Code','ALPHA',0,'code'); code.setSize(4); code.setValue('abcdef'); code.setComment('Four characters');
    assert(code.getValue()==='abcd','text setValue truncation');
    var zero=input.addField('Padded','ZEROFILL',0,'padded'); zero.setSize(4); zero.setValue('12');
    var number=input.addField('Amount','NUMERIC',0,'amount'); number.setSize(10); number.setDecimal(2); number.setValue(1.375);
    assert(number.getStringNumber('')==='0.00','numeric empty');
    var date=input.addField('Date','DATE',1,'date'); assert(date.getValue()===null,'empty date'); date.setValue('20240229');
    var list=input.addField('Candidate','LISTBOX',1,'candidate');
    list.addItem('Seven',7); list.addItem('False',false); list.addItem('Null',null); list.addItem('Second seven',7); list.setValue('7');
    assert(list.getItem()==='Seven' && list.getItemCount()===4,'candidate label/value/count');
    code.addItem('ignored',1); assert(code.getItem()===null && code.getItemCount()===0,'nonlist item API');
    var check=input.addField('Flag','CHECKBOX',0,'flag'); check.setValue('true');
    var note=input.addField('Note','TEXTAREA',1,'note'); note.setSize(40); note.setValue('line one\\nline two');
    var password=input.addField('Password','PASSWORD',1,'password'); password.setValue('secret');
    var hidden=input.addField('Hidden','ALPHA',-1,'hidden'); hidden.setValue('trusted');
    var locked=input.addField('Locked','ALPHA',0,'locked'); locked.setValue('fixed'); locked.setEditable(false);
    assert(!locked.isEditable() && code.isEditable(),'editable');
    var empty=input.addField('Empty list','LISTBOX',1,'emptyList');
    var emptyRefused=false;try{empty.getValue();}catch(error){emptyRefused=true;}
    assert(emptyRefused && empty.getItem()===null,'empty candidate getter refuses');
    var fallback=input.addField('Fallback','ALPHA',99); fallback.setValue(null);
    assert(input.getFieldList().get(1)===code && input.getFieldList().size()===13,'field identities');
    assert(input.getValueOfFieldByParmID('missing')===null && input.getValueOfFieldByParmID('padded')==='0012','parm lookup');
    input.setMessage('A message below both input areas.'); input.setMessageHeight(90); input.setWidth(920);
    instance.setVariant('ONCE','retained');
    var request=input.request('Typed input');
    function values(){var emptyRefused=false;try{empty.getValue();}catch(error){emptyRefused=true;}assert(emptyRefused,'empty getter must throw');return {code:code.getValue(),padded:zero.getValue(),amount:number.getValue(),date:date.getValue(),candidate:list.getValue(),candidateLabel:list.getItem(),flag:check.getValue(),note:note.getValue(),password:password.getValue(),hidden:hidden.getValue(),locked:locked.getValue(),emptyListError:emptyRefused,center:center.getValue()};}
    var first=values();
    if(request===0) {
      assert(instance.getVariant('ONCE')==='retained','VM lifetime');
      var second=input.request('Repeat input');
      instance.returnMap.put('SECOND',second);
    }
    instance.returnMap.put('FIRST',first); instance.returnMap.put('VALUES',values()); instance.returnMap.put('REQUEST',request);
    input.clear(); assert(oldList.size()===0,'same live list after requests');
    instance.commit(); instance.returnMap.put('RETURN_MESSAGE','Input complete');
  `;
  return f;
}

/** XFInputDialogField:299–324 limits only its empty-result fallback to Decimal 0–6. */
export function inputDialogDecimalFallbackFixture(prefix = 'DecimalFallback') {
  const f = executionFixture(prefix);
  f.root.scripts[0]!.text = `
    var d=session.getInputDialog(), held=[];
    function check(field,scale) {
      var fallback=scale<=6?'0.'+'0'.repeat(scale):'';
      for(var input of ['', ' ', '\\t\\r\\n', 'abc', 'letters', '+', 'NaN', 'Infinity', null]) {
        if(field.getStringNumber(input)!==fallback) throw Error('empty caller fallback at '+scale);
      }
      for(var pair of [['badE','0'],['1E','0'],['1E+','0'],['1E3DD','0'],['0','0'],['0.0','0.0'],['-','-'],['.','.'],['1e3','13'],['1e-7','1-7'],['1E3D','1000.0'],['1E-40','0.0']]) {
        if(field.getStringNumber(pair[0])!==pair[1]) throw Error('adjacent caller input at '+scale+': '+pair[0]);
      }
    }
    for(var scale of [6,7,8,9]) {
      var field=d.addField('Scale '+scale,'NUMERIC',0,'N'+scale);field.setSize(20);field.setDecimal(scale);
      check(field,scale);
      var failed=false;try{field.getValue();}catch(error){failed=true;}
      if(failed!==(scale>6)) throw Error('initial blank getter at '+scale);
      for(var input of ['', 'abc', null, 0, 'badE']) {
        field.setValue(input);
        if(field.getValue()!==0) throw Error('setter zero at '+scale);
        check(field,scale);
      }
      held.push(field);
    }
    d.request('Decimal fallback');
    for(var index=0;index<held.length;index++) {
      var field=held[index],scale=index+6;
      if(field!==d.getFieldList().get(index) || field.getValue()!==0) throw Error('retained numeric field at '+scale);
      check(field,scale);
    }
    instance.returnMap.put('RETURN_MESSAGE','Decimal fallback complete');
  `;
  return f;
}
