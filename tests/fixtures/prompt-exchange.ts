import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

/** Independent single-key/dialog design, unlike the composite-key record/header fixtures. */
export function inputPromptFixture(prefix = 'Dialog'): ApplicationDefinition {
  const doc = newDocument('runtime', prefix, 'Input exchange');
  const table = newTable(prefix + '_CHOICE', 'Choices');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('TITLE', 'Title'), size: 80 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const edit = newFunction(prefix + '_EDIT', table, 'XF200');
  const list = newFunction(prefix + '_LIST', table, 'XF100');
  list.name = 'Nested choices';
  list.attributes = { ParmType: 'COLUMNS', InitialListing: 'T' };
  list.buttons.push({ action: 'NULL', caption: 'Return empty' });
  const root = newFunction(prefix + '_START', table, 'XF000');
  root.name = 'Dialog exchange';
  root.table = '';
  root.scripts = [
    {
      id: 'root',
      name: 'root',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var input=session.getInputDialog();
    var code=input.addField('Code','ALPHA',0,'code');code.setSize(80);code.setValue('draft');
    var number=input.addField('Number','NUMERIC',0,'number');number.setValue(0);
    var empty=input.addField('Empty','ALPHA',0,'empty');empty.setValue('');
    var note=input.addField('Note','KANJI',0,'note');note.setValue('keep null');
    var flag=input.addField('Flag','CHECKBOX',0,'flag');flag.setValue(false);
    var scenario=input.addField('Scenario','ALPHA',-1,'scenario');scenario.setValue(instance.parmMap.get('OUTCOME')||'normal');
    code.setPrompter('${prefix}_CHILD','number;empty;flag;scenario','N;E;F;OUTCOME','CODE;NUMBER;EMPTY;NOTE;FLAG','code;number;empty;note;flag');
    instance.setVariant('inputField',code);code.marker=37;
    var result=input.request('Parent input');
    if(instance.getVariant('inputField')!==code || code.marker!==37)throw Error('input field replaced');
    instance.returnMap.put('VALUES',{code:code.getValue(),number:number.getValue(),empty:empty.getValue(),note:note.getValue(),flag:flag.getValue(),request:result});
  `,
    },
  ];
  const child = newFunction(prefix + '_CHILD', table, 'XF000');
  child.table = '';
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    if(instance.parmMap.get('N')!==0 || instance.parmMap.get('E')!=='' || instance.parmMap.get('F')!==false)
      throw Error('PUT lost value/type');
    if(instance.parmMap.get('RETURN_TO')!=='${prefix}_CHILD')throw Error('InputDialog RETURN_TO must be child');
    var outcome=instance.parmMap.get('OUTCOME');
    if(outcome==='exception')throw Error('child exploded');
    if(outcome==='code99'){instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('CODE','ignored');}
    else {
      var nested=session.getInputDialog();
      var value=nested.addField('Child value','ALPHA',0,'selected');value.setSize(80);value.setValue('child draft');
      value.setPrompter('${list.id}','','','${table.id}.TITLE','selected');
      var accepted=nested.request('Child input');
      instance.returnMap.put('RETURN_CODE',accepted===-1?'99':outcome==='code10'?'10':'00');
      instance.returnMap.put('CODE',value.getValue());
      instance.returnMap.put('NUMBER',0);instance.returnMap.put('EMPTY','');
      instance.returnMap.put('NOTE',null);instance.returnMap.put('FLAG',false);
      if(outcome==='MENU')instance.returnMap.put('RETURN_TO','MENU');
      if(outcome==='invalid')instance.returnMap.put('CODE',{forged:'not scalar'});
    }
  `,
    },
  ];
  doc.tables = [table];
  doc.functions = [root, child, list, edit];
  return { formatVersion: 2, documents: [doc], mappings: [] };
}

/** RV-R28-01: the trusted numeric destination may be editable or protected. */
export function numericPromptFixture(editable: boolean, prefix = 'Numeric'): ApplicationDefinition {
  const definition = inputPromptFixture(prefix),
    doc = definition.documents[0]!;
  const root = doc.functions.find((fn) => fn.id === prefix + '_START')!;
  const child = doc.functions.find((fn) => fn.id === prefix + '_CHILD')!;
  root.scripts[0]!.text = `
    var input=session.getInputDialog();
    var trigger=input.addField('Exchange','ALPHA',0,'trigger');
    var amount=input.addField('Amount','NUMERIC',0,'amount');
    amount.setDecimal(2);amount.setSize(20);amount.setValue(8.876);amount.setEditable(${editable});
    if(amount.getValue()!==Math.fround(8.88))throw Error('numeric setValue conversion differs');
    trigger.setPrompter('${child.id}','amount','N','VALUE','amount');
    amount.marker=73;instance.setVariant('numericField',amount);
    var result=input.request('Numeric exchange');
    if(instance.getVariant('numericField')!==amount || amount.marker!==73)throw Error('numeric field replaced');
    instance.returnMap.put('VALUES',{value:amount.getValue(),request:result});
  `;
  child.scripts[0]!.text = `
    var value=instance.parmMap.get('N');
    if(typeof value!=='number' || (value!==Math.fround(8.88) && value!==Math.fround(1.23)))
      throw Error('numeric re-PUT differs: '+value);
    var input=session.getInputDialog();input.setMessage('Received '+value);input.request('Numeric child');
    instance.returnMap.put('VALUE',1.234);
  `;
  return definition;
}
