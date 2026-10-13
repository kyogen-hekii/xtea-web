import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { aggregateNumberingDeleteFixture } from './aggregate-numbering-delete';

export type AggregateCallPhase =
  | 'number-BC'
  | 'detail-BD'
  | 'detail-AD'
  | 'header-BD'
  | 'header-AD';
export type AggregateChildEnding =
  | 'save'
  | 'cancel'
  | '99'
  | 'error'
  | 'committed-error'
  | 'rollback';

/** R22 operations on the existing retained owner, with two unrelated key layouts. */
export function aggregateCallLifetimeFixture(
  phase: AggregateCallPhase,
  childEnding: AggregateChildEnding = 'save',
  parentEnding: 'cancel' | 'success' | 'error' = 'cancel',
  schedule = false,
) {
  const f = aggregateNumberingDeleteFixture(schedule);
  const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  const log = newTable(schedule ? 'Journal' : 'Notes', '呼出記録');
  log.fields = [{ ...newField('ID', '記録番号'), nullable: false }, newField('TEXT', '記録内容')];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newFunction('LifetimeChild', log, 'XF200');
  child.name = '削除採番の子';
  const controller = newFunction('LifetimeControl', log, 'XF000');
  const insert = (key: string) =>
    `var op=instance.createTableEvaluator('${log.id}'); op.setValueOf('${log.id}_ID','${key}'); op.setValueOf('${log.id}_TEXT','${key}'); op.insert(false);`;
  controller.scripts = [
    script(
      'child',
      'execute',
      '',
      `
    ${insert('child-before')}
    var input=session.getInputDialog(); input.request('子の終了前');
    ${childEnding === 'committed-error' ? 'instance.commit();' : ''}
    ${childEnding === 'rollback' ? 'instance.rollback();' : ''}
    ${childEnding.includes('error') ? "throw Error('child lifetime failure');" : "instance.returnMap.put('RETURN_CODE','99');"}
  `,
    ),
  ];
  const root = newFunction('LifetimeRoot', f.header, 'XF000');
  root.name = '保持する呼出元';
  root.scripts = [
    script(
      'root',
      'execute',
      '',
      `
    var held={marker:'root'}; instance.setVariant('held',held);
    instance.callFunction('${f.aggregate.id}');
    if(held!==instance.getVariant('held')) throw Error('root VM replaced');
    instance.returnMap.put('ROOT_RESUMED','once');
  `,
    ),
  ];
  f.document.tables.push(log);
  f.document.functions.push(child, controller, root);
  f.aggregate.scripts = [
    script(
      'read',
      'AR',
      'BR()',
      `
    instance.setVariant('headerField',${f.header.id}_TITLE);
    instance.setVariant('headerOld',${f.header.id}_TITLE.oldValue);
    instance.setVariant('held',{marker:'owner'});
  `,
    ),
  ];
  const target = phase.startsWith('header-') ? `${f.header.id}_TITLE` : `${f.line.id}_TEXT`;
  const number = `${f.line.id}_${f.number}`;
  const body = `
    var count=(instance.getVariant('turns')||0)+1; instance.setVariant('turns',count);
    if(count!==1) throw Error('event replayed');
    var field=${target}; var old=field.oldValue; var value=field.value;
    var header=${f.header.id}_TITLE; var held=instance.getVariant('held');
    var numberField=${number}; var numberValue=numberField.value; var numberOld=numberField.oldValue;
    var alias=parent_TITLE; var aliasValue=alias.value; var aliasOld=alias.oldValue;
    ${phase === 'number-BC' ? "if(String(numberValue)!=='2') throw Error('missing pre-BC number');" : ''}
    var input=session.getInputDialog(); input.request('owner ${phase}');
    instance.parmMap.clear();
    try { instance.callFunction('${['save', 'cancel'].includes(childEnding) ? child.id : controller.id}'); }
    catch(error) { instance.returnMap.put('CHILD_ERROR',String(error)); instance.setProcessLog('child failure: '+String(error)); }
    if(field!==${target} || field.oldValue!==old || field.value!==value) throw Error('active field lost');
    if(header!==${f.header.id}_TITLE || header!==instance.getVariant('headerField') || header.oldValue!==instance.getVariant('headerOld')) throw Error('header field lost');
    if(held!==instance.getVariant('held') || numberField!==${number} || numberField.value!==numberValue || numberField.oldValue!==numberOld) throw Error('owner VM/number lost');
    if(alias!==parent_TITLE || alias.value!==aliasValue || alias.oldValue!==aliasOld) throw Error('alias field lost');
    var after=session.getInputDialog(); after.request('parent after child');
    instance.returnMap.put('TURNS',count); instance.returnMap.put('NUMBER',String(numberValue));
    instance.setProcessLog('retained ${phase} / '+count+' / '+numberValue);
    ${insert('parent-tail')}
    session.setAttribute('LifetimeTail','pending');
    ${parentEnding === 'cancel' ? "instance.cancelWithMessage('lifetime parent cancelled');" : parentEnding === 'error' ? "throw Error('parent lifetime failure');" : ''}
  `;
  const event = phase.slice(phase.indexOf('-') + 1);
  (phase.startsWith('header-') ? f.aggregate.scripts : f.aggregate.details[0]!.scripts).push(
    script('lifetime', event, phase === 'header-BD' ? '' : event === 'AD' ? '' : 'BR()', body),
  );
  return { ...f, log, child, controller, root, phase };
}
