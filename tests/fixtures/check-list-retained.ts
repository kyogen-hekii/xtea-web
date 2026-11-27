import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { batchFixture } from './batch-list';
import { headerDetailFixture } from './header-detail';

const rule = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

/** Definition content shared by unit/browser checks; no runtime ID dispatch. */
export function retainedCheckListFixture(type: 'XF110' | 'XF310', prefix: string) {
  const batch = batchFixture(prefix);
  const definition = type === 'XF110' ? batch.definition : headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const owner = document.functions.find((fn) => fn.type === type)!;
  const field = type === 'XF110' ? batch.table.id + '_COUNT' : prefix + '_PROJECT_TITLE';
  const active = type === 'XF110' ? `${field}.value>=10` : `${field}.value==='after'`;
  const effects = newTable(prefix + '_Effects', 'Checklist effects');
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('VALUE', 'Value'), type: 'INTEGER', nullable: false },
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  const choices = (title: string) => `
    var d=session.getCheckListDialog();d.clear();d.setWidth(640);
    d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();
    var answer=d.request('${title}');
    if(answer!==0) throw Error('checklist declined');
    if(d.getListSelected()!=='A;B') throw Error('selection not retained');`;
  // The second pass can meet CHECK's committed keys. Require a real
  // duplicate-key refusal and the exact original value; never treat any
  // other zero count as a successful effect.
  const insertEffect = (evaluator: string, id: number, value: number, onDuplicate = '') => `
    var inserted=${evaluator}.insert();
    if(inserted!==1) {
      if(inserted!==0 || !${evaluator}.getFieldOf('${effects.id}_ID').isError()) throw Error('effect insert failed');
      var existing=instance.createTableEvaluator('${effects.id}');existing.addKeyValue('ID',${id});
      if(!existing.next() || existing.getValueOf('${effects.id}_VALUE')!==${value}) throw Error('committed effect differs');
      ${onDuplicate}
    }`;
  const child = newFunction(prefix + '_RuleChild', effects, 'XF000');
  child.table = '';
  child.scripts = [
    rule(
      'child',
      'execute',
      '',
      `
    var nested=instance.createTableEvaluator('${effects.id}');
    nested.setValueOf('${effects.id}_ID',2);nested.setValueOf('${effects.id}_VALUE',42);
    ${type === 'XF310' ? insertEffect('nested', 2, 42) : "if(nested.insert()!==1) throw Error('nested insert');"}
    session.setAttribute('CheckListEffect','pending');
    ${choices('Nested evaluator choices')}
  `,
    ),
  ];
  effects.scripts = [
    rule(
      'before',
      'BC',
      'BR()',
      `
      if(${effects.id}_ID.value===1) {
        var held=${effects.id}_ID;
        ${choices('Before evaluator mutation')}
        instance.callFunction('${child.id}');
        if(held!==${effects.id}_ID || held.value!==1) throw Error('evaluator binding lost');
      }`,
    ),
    rule(
      'after',
      'AC',
      '',
      `
      if(${effects.id}_ID.value===1) {
        ${choices('After evaluator mutation')}
      }`,
    ),
  ];
  owner.scripts = [
    rule(
      'before-owner',
      'BU',
      'AR()',
      `
      if(${active}) {
        var callerField=${field};var marker={value:37};instance.setVariant('checkMarker',marker);
        ${choices('Before owner mutation')}
        var ev=instance.createTableEvaluator('${effects.id}');
        ev.setValueOf('${effects.id}_ID',1);ev.setValueOf('${effects.id}_VALUE',7);
        ${type === 'XF310' ? insertEffect('ev', 1, 7, choices('After duplicate evaluator attempt')) : "if(ev.insert()!==1) throw Error('outer insert');"}
        if(callerField!==${field} || marker!==instance.getVariant('checkMarker')) throw Error('caller VM lost');
        instance.returnMap.put('CHECK_KEYS',d.getListSelected());
      }`,
    ),
    rule(
      'after-owner',
      'AU',
      '',
      `
      if(${active}) {
        var old=${field}.oldValue;var held=${field};
        ${choices('After owner mutation')}
        if(held!==${field} || held.oldValue!==old) throw Error('old value lost');
        if(instance.parmMap.get('FAIL')) throw Error('late checklist failure');
      }`,
    ),
  ];
  if (type === 'XF310')
    owner.details[0]!.scripts = [rule('detail-wait', 'AU', '', choices('After detail mutation'))];
  const root = newFunction(prefix + '_CheckRoot', document.tables[0]!, 'XF000');
  root.table = '';
  root.scripts = [
    rule(
      'root',
      'execute',
      '',
      `
    instance.callFunction('${owner.id}');
    if(instance.returnMap.get('RETURN_CODE')!=='99') instance.commit();
    instance.returnMap.put('RETURN_MESSAGE','retained checklist complete');
  `,
    ),
  ];
  const effectsList = newFunction(prefix + '_EffectList', effects, 'XF100');
  document.tables.push(effects);
  document.functions.push(child, root, effectsList);
  return { definition, document, owner, root, effects, effectsList, batch };
}
