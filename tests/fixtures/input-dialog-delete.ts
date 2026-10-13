import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { aggregateNumberingDeleteFixture } from './aggregate-numbering-delete';

const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

/** Content-only InputDialog callers in the real XF310 header DELETE lifecycle. */
export function inputDialogDeleteFixture(alternate = false, commonChild = false) {
  const f = aggregateNumberingDeleteFixture(alternate);
  const effects = newTable(
    alternate ? 'CalendarInputEffects' : 'DocumentInputEffects',
    'Input effects',
  );
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('TEXT', 'Text'), size: 40 },
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  const nested = newFunction('DeleteNestedInput', effects, 'XF000');
  nested.table = '';
  nested.scripts = [
    script(
      'nested',
      'execute',
      '',
      `
    var d=session.getInputDialog();var field=d.addField('Nested value','ALPHA');field.setSize(40);
    field.setValue(instance.parmMap.get('CODE'));
    // A cancelled request need not error-close its owning function. No GET on cancel.
    if(d.request('Delete nested input')===0)instance.returnMap.put('CODE',field.getValue());
  `,
    ),
  ];
  const prompt = newFunction('DeleteInputPrompt', effects, 'XF000');
  prompt.table = '';
  prompt.scripts = [
    script(
      'prompt',
      'execute',
      '',
      `
    var code=instance.parmMap.get('CODE');
    if(instance.parmMap.get('AMOUNT')!==2.25 || instance.parmMap.get('FLAG')!==false || instance.parmMap.get('EMPTY')!=='')
      throw Error('typed DELETE PUT lost');
    if(['commit','rollback','explode','normal99'].includes(code)) {
      var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('ID',3);op.setValueOf('TEXT',code);op.execute();
      session.setAttribute('DeletePromptEffect',code);
    }
    var d=session.getInputDialog();var field=d.addField('Prompt value','ALPHA',0,'code');field.setSize(40);field.setValue(code);
    field.setPrompter('${nested.id}','code','CODE','CODE','code');
    var token={field};instance.setVariant('promptToken',token);
    var status=d.request('Delete input prompt');
    if(instance.getVariant('promptToken')!==token || token.field!==field)throw Error('prompt VM replay');
    if(code==='explode')throw Error('delete prompt exploded');
    if(code==='commit')instance.commit();
    if(code==='rollback')instance.rollback();
    if(code==='normal99') {instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('CODE','forbidden GET');}
    else if(status===0) {
      instance.returnMap.put('CODE',field.getValue());instance.returnMap.put('AMOUNT',0);
      instance.returnMap.put('FLAG',false);instance.returnMap.put('EMPTY','');
    }
  `,
    ),
  ];
  f.aggregate.scripts.push(
    script(
      'remember',
      'AR',
      'AS()',
      `
    instance.setVariant('deleteHeader',${f.header.id}_TITLE);
    instance.setVariant('deleteDetail',${f.line.id}_TEXT);
    instance.setVariant('deleteAlias',parent_TITLE);
  `,
    ),
  );
  for (const phase of ['BD', 'AD']) {
    f.aggregate.scripts.push(
      script(
        'input' + phase,
        phase,
        phase === 'BD' ? 'BR(InputDialog)' : '',
        `
      var header=${f.header.id}_TITLE;var detail=${f.line.id}_TEXT;var alias=parent_TITLE;
      var old=header.oldValue;var token={phase:'${phase}'};instance.setVariant('deleteWait',token);
      if(header!==instance.getVariant('deleteHeader') || detail!==instance.getVariant('deleteDetail') || alias!==instance.getVariant('deleteAlias'))
        throw Error('DELETE binding identity lost');
      var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('ID',${phase === 'BD' ? 1 : 2});op.setValueOf('TEXT','${phase}');op.execute();
      session.setAttribute('DeleteInputPhase','${phase}');
      var d=session.getInputDialog();var list=d.getFieldList();
      var code=d.addField('Delete code','ALPHA',0,'code');code.setSize(40);code.setValue('${phase}');
      var amount=d.addField('Delete amount','NUMERIC',0,'amount');amount.setSize(8);amount.setDecimal(2);amount.setValue(2.25);
      var date=d.addField('Delete date','DATE',1,'date');date.setValue('20240229');
      var choice=d.addField('Delete choice','LISTBOX',1,'choice');var item={phase:'${phase}'};choice.addItem('Original',item);choice.addItem('False',false);
      var flag=d.addField('Delete flag','CHECKBOX',1,'flag');flag.setValue(false);
      var empty=d.addField('Delete empty','ALPHA',1,'empty');empty.setValue('');
      var locked=d.addField('Delete locked','ALPHA',-1,'locked');locked.setEditable(false);locked.setValue('trusted');
      code.setPrompter('${prompt.id}','code;amount;flag;empty','CODE;AMOUNT;FLAG;EMPTY','CODE;AMOUNT;FLAG;EMPTY','code;amount;flag;empty');
      d.setWidth(700);d.setMessageHeight(75);d.setMessage('Header ${phase} wait');
      var status=d.request('Delete ${phase} input');
      if(list.get(0)!==code || choice.getValue()!==item || instance.getVariant('deleteWait')!==token || header!==${f.header.id}_TITLE || header.oldValue!==old || detail!==${f.line.id}_TEXT || alias!==parent_TITLE)
        throw Error('DELETE input or VM replay');
      if(status!==0)throw Error('Delete input declined ${phase}');
      if(code.getValue()==='reject')throw Error('Delete late failure ${phase}');
      if(locked.getValue()!=='trusted')throw Error('hidden input forged');
      instance.returnMap.put('${phase}',{code:code.getValue(),amount:amount.getValue(),date:date.getValue(),flag:flag.getValue(),empty:empty.getValue()});
    `,
      ),
    );
  }
  const root = newFunction('DeleteInputOwner', effects, 'XF000');
  root.table = '';
  root.scripts = [
    script(
      'owner',
      'execute',
      '',
      `
    var token={owner:true};instance.setVariant('deleteOwner',token);
    var result=session.executeFunction('${f.aggregate.id}',instance.parmMap);
    if(instance.getVariant('deleteOwner')!==token)throw Error('DELETE parent VM replay');
    instance.returnMap.put('CHILD_CODE',result.get('RETURN_CODE'));
    instance.returnMap.put('BD',result.get('BD'));instance.returnMap.put('AD',result.get('AD'));
    instance.returnMap.put('OWNER','retained');
  `,
    ),
  ];
  f.document.tables.push(effects);
  f.document.functions.push(prompt, nested, root);
  f.document.menus = [
    { id: 'MAIN', name: 'Main', functions: [commonChild ? root.id : f.aggregate.id] },
  ];
  return { ...f, effects, prompt, nested, root, startId: commonChild ? root.id : f.aggregate.id };
}
