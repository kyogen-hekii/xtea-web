import { newFunction } from '@xtea/model';
import { recordRuleCallFixture } from './record-rule-call';

/** Independent content: no runtime branch depends on these names or values. */
export function callLifetimeFixture(prefix = 'Lifetime') {
  const f = recordRuleCallFixture(prefix);
  f.form.scripts = [
    f.script(
      'BU',
      'BR()',
      `
    var count=(instance.getVariant('checks')||0)+1;
    instance.setVariant('checks',count);
    if(!instance.getVariant('field')) instance.setVariant('field',${f.table.id}_LABEL);
    if(instance.getVariant('field')!==${f.table.id}_LABEL) throw new Error('field replaced');
    if(${f.table.id}_LABEL.oldValue!=='保存前') throw new Error('oldValue replaced');
    ${f.table.id}_TRACE.value='checks:'+count;
  `,
    ),
  ];
  const controller = newFunction(prefix + '_Controller', f.log, 'XF000');
  controller.name = '保持する子呼出';
  controller.scripts = [
    f.script(
      'execute',
      '',
      `
    var scenario=instance.parmMap.get('CASE')||'normal';
    var before=instance.createTableOperator('Insert','${f.log.id}');
    before.addValue('ID','before-'+scenario); before.execute();
    if(scenario==='committed-error') instance.commit();
    if(scenario==='error' || scenario==='committed-error') throw new Error('child failure');
    if(scenario==='99') { instance.returnMap.put('RETURN_CODE','99'); }
    else {
      var held={marker:'same'}; instance.setVariant('held',held);
      var input=session.getInputDialog(); var field=input.addField('子の回答','KANJI'); field.setSize(40);
      input.request('保持中の入力'); var answer=field.getValue();
      instance.parmMap.clear(); instance.callFunction('${f.child.id}');
      if(held!==instance.getVariant('held')) throw new Error('VM replaced');
      var after=instance.createTableOperator('Insert','${f.log.id}');
      after.addValue('ID','after-'+scenario); after.addValue('TEXT',answer); after.execute();
      instance.returnMap.put('RETURN_CODE','00');
      instance.returnMap.put('RETURN_MESSAGE',answer+' / retained');
    }
  `,
    ),
  ];
  f.form.buttons = [
    { caption: '編集・保存', action: 'EDIT', number: '2', position: 0 },
    ...['normal', '99', 'error', 'committed-error'].map((scenario, index) => ({
      caption: '呼出 ' + scenario,
      action: `CALL(${controller.id},CASE:${scenario})`,
      number: String(index + 3),
      position: index + 1,
    })),
    { caption: '閉じる', action: 'EXIT', number: '10', position: 5 },
  ];
  const list = newFunction(prefix + '_List', f.table, 'XF100');
  list.name = '保持する一覧';
  list.attributes.DetailFunction = 'NONE';
  list.scripts = [
    f.script(
      'AR',
      'BR()',
      `
    if(!instance.getVariant('read')) {
      instance.setVariant('read',true);
      var kept=${f.table.id}_LABEL; var old=kept.oldValue;
      var input=session.getInputDialog(); input.addField('一覧の回答','KANJI').setValue('list');
      input.request('一覧の読取中');
      instance.parmMap.clear(); instance.callFunction('${f.child.id}');
      if(kept!==${f.table.id}_LABEL || kept.oldValue!==old) throw new Error('list field replaced');
      ${f.table.id}_TRACE.value='resumed once';
    }
  `,
    ),
  ];
  f.document.functions.push(controller, list);
  f.document.menus[0]!.functions.push(list.id);
  return { ...f, controller, list };
}
