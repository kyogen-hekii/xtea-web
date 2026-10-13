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

/** Dialog content in two structurally different owners; no runtime special cases. */
export function optionOwnerFixture(type: 'XF110' | 'XF310', atomic = false) {
  const prefix = (atomic ? 'Atomic' : 'Retained') + type;
  const batch = batchFixture(prefix);
  const definition = type === 'XF110' ? batch.definition : headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const owner = document.functions.find((fn) => fn.type === type)!;
  const effects = newTable(prefix + '_Effects', 'Dialog effects');
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('VALUE', 'Value'), type: 'INTEGER', nullable: false },
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables.push(effects);
  const effectsList = newFunction(prefix + '_EffectsList', effects, 'XF100');
  document.functions.push(effectsList);
  const write = (id: number) =>
    `var op=instance.createTableOperator('Insert','${effects.id}');op.addValue('ID',${id});op.addValue('VALUE',7);op.execute();`;
  const before = `
    var evalHeld=${effects.id}_ID;
    var evalDialog=session.getOptionDialog();evalDialog.addOption('Continue');evalDialog.addOption('Continue');evalDialog.setWidth(480);
    if(evalDialog.request('Before write')!==1) throw Error('option declined');
    ${write(2)} session.setAttribute('OptionOwnerEffect','pending');
    if(evalHeld!==${effects.id}_ID || evalHeld.value!==1) throw Error('Evaluator binding lost');`;
  const after = `
    var d=session.getOptionDialog();d.addOption('Continue');d.addOption('Continue');d.setWidth(480);
    if(d.request('After write')!==1) throw Error('option declined');`;
  if (atomic)
    effects.scripts = [rule('before', 'BC', 'BR()', before), rule('after', 'AC', '', after)];
  const field = type === 'XF110' ? batch.table.id + '_COUNT' : prefix + '_PROJECT_TITLE';
  const condition = type === 'XF110' ? `${field}.value>=10` : `${field}.value==='after'`;
  owner.scripts = [
    rule(
      'options',
      'BU',
      'AR()',
      `
    if(${condition}) {
      var held=${field};var live={owner:'kept'};instance.setVariant('optionLive',live);
      ${
        atomic
          ? `
        var ev=instance.createTableEvaluator('${effects.id}');
        ev.setValueOf('${effects.id}_ID',1);ev.setValueOf('${effects.id}_VALUE',7);
        if(ev.insert()!==1) throw Error('Evaluator insert');`
          : `
        var d=session.getOptionDialog();d.addOption('Continue');d.addOption('Continue');d.setWidth(480);
        if(d.request('Before write')!==1) throw Error('option declined');
        ${write(1)} session.setAttribute('OptionOwnerEffect','pending');
        if(d.request('After write')!==1) throw Error('option declined');`
      }
      if(held!==${field} || instance.getVariant('optionLive')!==live) throw Error('owner binding lost');
    }`,
    ),
    rule(
      'saved',
      'AU',
      '',
      `
      var d=session.getOptionDialog();d.addOption('Continue');d.addOption('Continue');
      if(d.request('After owner write')!==1) throw Error('option declined');
      if(instance.parmMap.get('FAIL')) throw Error('late owner failure');`,
    ),
  ];
  const root = newFunction(prefix + '_DialogRoot', document.tables[0]!, 'XF000');
  root.table = '';
  root.scripts = [rule('call', 'execute', '', `instance.callFunction('${owner.id}');`)];
  document.functions.push(root);
  // Start directly for plain waits; atomic waits also cover the common-child owner.
  return {
    prefix,
    type,
    atomic,
    definition,
    document,
    owner,
    effects,
    effectsList,
    root,
    batch,
    parameters: type === 'XF110' ? {} : { TENANT: '2026', CODE: 'A' },
  };
}
