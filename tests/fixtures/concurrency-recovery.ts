import { newFunction } from '@xtea/model';
import { recordRuleCallFixture } from './record-rule-call';

export function concurrencyRecoveryFixture(prefix = 'Concurrent') {
  const f = recordRuleCallFixture(prefix);
  f.form.scripts = [];
  f.table.attributes.UpdateCounter = 'UPDCOUNTER';
  const controller = newFunction(prefix + '_Owner', f.log, 'XF000');
  controller.name = 'Recovery owner';
  controller.scripts = [
    f.script(
      'execute',
      '',
      `
    var op=instance.createTableOperator('Insert','${f.log.id}');
    op.addValue('ID','committed'); op.execute(); instance.commit();
    op=instance.createTableOperator('Insert','${f.log.id}');
    op.addValue('ID','pending'); op.execute();
    var input=session.getInputDialog(); input.addField('Answer','KANJI'); input.request('Recovery wait');
    instance.commit();
  `,
    ),
  ];
  f.document.functions.push(controller);
  f.document.menus[0]!.functions.push(controller.id);
  return { ...f, controller };
}
