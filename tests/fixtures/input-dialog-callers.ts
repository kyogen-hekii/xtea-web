import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { batchFixture } from './batch-list';
import { headerDetailFixture } from './header-detail';
import { executionFixture } from './execution';

export type InputCaller = 'XF000' | 'XF110' | 'XF310';
export type InputMutation = 'insert' | 'update' | 'delete';
const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

/** Only definitions: all waits/prompts use the shared retained VM and Evaluator owner. */
export function inputDialogCallerFixture(
  kind: InputCaller,
  prefix: string,
  commonChild = false,
  mutation: InputMutation = 'insert',
  checkFieldValue?: string | number,
) {
  const batch = batchFixture(prefix);
  const definition =
    kind === 'XF110'
      ? batch.definition
      : kind === 'XF310'
        ? headerDetailFixture(prefix)
        : executionFixture(prefix).definition;
  const document = definition.documents[0]!;
  const caller = document.functions.find((fn) => fn.type === kind)!;
  caller.name = 'Input caller ' + kind;
  const effects = newTable(prefix + '_Effects', 'Dialog effects');
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('VALUE', 'Value'), type: 'DECIMAL', size: 12, scale: 2, nullable: false },
    { ...newField('TEXT', 'Text'), size: 40 },
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  const nested = newFunction(prefix + '_Nested', effects, 'XF000');
  nested.table = '';
  nested.scripts = [
    script(
      'nested',
      'execute',
      '',
      `
    var d=session.getInputDialog();var f=d.addField('Nested value','ALPHA',0,'nested');f.setSize(40);
    f.setValue(instance.parmMap.get('CODE'));
    if(d.request('Nested retained input')!==0){instance.returnMap.put('RETURN_CODE','99');}
    else instance.returnMap.put('CODE',f.getValue());
  `,
    ),
  ];
  const prompt = newFunction(prefix + '_Prompt', effects, 'XF000');
  prompt.table = '';
  prompt.scripts = [
    script(
      'prompt',
      'execute',
      '',
      `
    for(var action of ['commit','rollback']) {
      var denied=false;try{instance[action]();}catch(e){denied=String(e).includes('TableEvaluator');}
      if(!denied)throw Error('prompt escaped atomic owner');
    }
    var d=session.getInputDialog();var f=d.addField('Prompt value','ALPHA',0,'code');f.setSize(40);
    f.setValue(instance.parmMap.get('CODE'));
    f.setPrompter('${nested.id}','code','CODE','CODE','code');
    var held={field:f};instance.setVariant('held',held);
    if(d.request('Atomic prompt')!==0){instance.returnMap.put('RETURN_CODE','99');}
    else {
      if(instance.getVariant('held')!==held || d.getFieldList().get(0)!==f)throw Error('prompt VM replay');
      if(f.getValue()==='explode')throw Error('prompt exploded');
      instance.returnMap.put('CODE',f.getValue());instance.returnMap.put('NUMBER',0);
      instance.returnMap.put('EMPTY','');instance.returnMap.put('FLAG',false);
    }
  `,
    ),
  ];
  const wait = (phase: string) => `
    var held=${effects.id}_VALUE;var old=held.oldValue;var token={phase:'${phase}'};
    instance.setVariant('dialogToken',token);session.setAttribute('InputWaitPhase','${phase}');
    var d=session.getInputDialog();var fields=d.getFieldList();
    var code=d.addField('Rule code','ALPHA',0,'code');code.setSize(40);code.setValue('${phase}');
    var amount=d.addField('Rule amount','NUMERIC',0,'amount');amount.setSize(8);amount.setDecimal(2);amount.setValue(2.25);
    var date=d.addField('Rule date','DATE',1,'date');date.setValue('20240229');
    var choice=d.addField('Rule choice','LISTBOX',1,'choice');choice.addItem('False',false);choice.addItem('Zero',0);
    var empty=d.addField('Rule empty','ALPHA',1,'empty');empty.setValue('keep');
    var flag=d.addField('Rule flag','CHECKBOX',1,'flag');flag.setValue(true);
    var locked=d.addField('Rule locked','ALPHA',-1,'locked');locked.setValue('trusted');
    code.setPrompter('${prompt.id}','code;amount;choice','CODE;AMOUNT;CHOICE','CODE;NUMBER;EMPTY;FLAG','code;amount;empty;flag');
    d.setMessage('Atomic ${phase} mutation wait');d.setMessageHeight(75);d.setWidth(700);
    var request=d.request('${phase} mutation input');
    if(fields.get(0)!==code || instance.getVariant('dialogToken')!==token || ${effects.id}_VALUE!==held || held.oldValue!==old)
      throw Error('rule control or field binding replayed');
    if(request!==0)throw Error('Input declined');
    if(code.getValue()==='reject')throw Error('late input failure');
    if(locked.getValue()!=='trusted')throw Error('protected input changed');
    instance.returnMap.put('${phase}',{code:code.getValue(),amount:amount.getValue(),date:date.getValue(),choice:choice.getValue(),empty:empty.getValue(),flag:flag.getValue()});
    ${phase === 'Before' ? `${effects.id}_VALUE.value=amount.getValue();${effects.id}_TEXT.value=code.getValue();` : ''}
  `;
  effects.scripts = [
    script(
      'before',
      mutation === 'insert' ? 'BC' : mutation === 'update' ? 'BU' : 'BD',
      'BR()',
      wait('Before'),
    ),
    script(
      'after',
      mutation === 'insert' ? 'AC' : mutation === 'update' ? 'AU' : 'AD',
      '',
      wait('After'),
    ),
  ];
  const checkEffect =
    checkFieldValue !== undefined && kind !== 'XF000'
      ? `${kind === 'XF110' ? batch.table.id + '_COUNT' : prefix + '_PROJECT_TITLE'}.value===${JSON.stringify(checkFieldValue)}`
      : 'false';
  const insert = `
    var original=${kind === 'XF110' ? batch.table.id + '_COUNT' : kind === 'XF310' ? prefix + '_PROJECT_TITLE' : 'null'};
    var ev=instance.createTableEvaluator('${effects.id}');
    ${mutation === 'insert' ? `ev.setValueOf('${effects.id}_ID',${checkEffect}?2:1);` : "ev.addKeyValue('ID',1);if(!ev.next())throw Error('missing mutation row');"}
    ev.setValueOf('${effects.id}_VALUE',7);ev.setValueOf('${effects.id}_TEXT','initial');
    var count=ev.${mutation}(${kind === 'XF000' ? "instance.parmMap.get('MODE')==='preview'" : 'false'});
    instance.returnMap.put('COUNT',count);
    ${kind !== 'XF000' ? `if(original!==${kind === 'XF110' ? batch.table.id + '_COUNT' : prefix + '_PROJECT_TITLE'})throw Error('caller binding lost');` : ''}
  `;
  if (kind === 'XF000')
    caller.scripts = [
      script(
        'execute',
        'execute',
        '',
        `if(!instance.parmMap.get('MODE'))instance.parmMap.put('MODE','save');` +
          insert +
          `
    if(instance.parmMap.get('MODE')==='save')instance.commit();
    if(instance.parmMap.get('MODE')==='rollback')instance.rollback();
  `,
      ),
    ];
  else
    caller.scripts = [
      script(
        'evaluate',
        'BU',
        'AR()',
        `
    if((${kind === 'XF110' ? batch.table.id + '_COUNT.value===12' : prefix + "_PROJECT_TITLE.value==='after'"}) || ${checkEffect}) { ${insert} }
  `,
      ),
    ];
  document.tables.push(effects);
  const effectsList = newFunction(prefix + '_EffectList', effects, 'XF100');
  const effectsSeed = newFunction(prefix + '_EffectSeed', effects, 'XF000');
  effectsSeed.table = '';
  effectsSeed.scripts = [
    script(
      'seed',
      'execute',
      '',
      `
    var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('ID',1);
    op.setValueOf('VALUE','9.50');op.setValueOf('TEXT','before');op.execute();instance.commit();
  `,
    ),
  ];
  document.functions.push(prompt, nested, effectsList, effectsSeed);
  const wrapper = newFunction(prefix + '_Owner', effects, 'XF000');
  wrapper.table = '';
  wrapper.name = 'Retained input owner';
  wrapper.scripts = [
    script(
      'call',
      'execute',
      '',
      `
    var token={owner:'retained'};instance.setVariant('owner',token);
    ${kind === 'XF310' ? "instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');" : ''}
    instance.callFunction('${caller.id}');
    if(instance.getVariant('owner')!==token)throw Error('owner VM replay');
    instance.returnMap.put('OWNER','retained');instance.commit();
  `,
    ),
  ];
  document.functions.push(wrapper);
  document.menus = [
    { id: 'MAIN', name: 'Main', functions: [commonChild ? wrapper.id : caller.id] },
  ];
  return {
    definition,
    document,
    caller,
    effects,
    effectsList,
    effectsSeed,
    prompt,
    nested,
    wrapper,
    batch,
    startId: commonChild ? wrapper.id : caller.id,
    parameters: kind === 'XF310' ? { TENANT: '2026', CODE: 'A' } : {},
  };
}
