import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { aggregateNumberingDeleteFixture } from './aggregate-numbering-delete';

/** DELETE rules are application content; both unrelated key layouts use the same runtime. */
export function deleteCheckListFixture(schedule = false) {
  const f = aggregateNumberingDeleteFixture(schedule);
  const rule = (id: string, event: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  const title = f.header.id + '_TITLE';
  const number = f.line.id + '_' + f.number;
  const choices = (caption: string, field: string) => `
    var held=${field};var old=held.oldValue;var marker={};instance.setVariant('marker',marker);
    instance.setVariant('trace',(instance.getVariant('trace')||'')+${caption}+'|');
    var d=session.getCheckListDialog();d.clear();d.setWidth(640);
    d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();
    if(d.request(${caption})!==0) throw Error('delete checklist declined');
    if(d.getListSelected()!=='A;B') throw Error('delete selection lost');
    if(held!==${field} || held.oldValue!==old || marker!==instance.getVariant('marker')) throw Error('delete binding lost');
    if(instance.parmMap.get('FAIL_AT')===${caption}) throw Error('delete checklist exception');
  `;
  f.aggregate.details[0]!.scripts = [
    rule('detail-before', 'BD', 'BR()', choices("'Detail BD '+" + number + '.value', number)),
    rule('detail-after', 'AD', '', choices("'Detail AD '+" + number + '.value', number)),
  ];
  const effects = newTable(schedule ? 'CalendarEffects' : 'InvoiceEffects', 'Delete effects');
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    newField('VALUE', 'Value'),
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newFunction('DeleteRuleChild', effects, 'XF000');
  child.table = '';
  child.scripts = [
    rule(
      'child',
      'execute',
      '',
      `
    var d=session.getCheckListDialog();d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();
    if(d.request('Delete child')!==0 || d.getListSelected()!=='A;B') throw Error('delete child declined');
    if(instance.parmMap.get('FAIL_AT')==='Delete child') throw Error('delete checklist exception');
  `,
    ),
  ];
  f.aggregate.scripts = [
    rule(
      'header-before',
      'BD',
      '',
      `
      var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('ID',1);op.setValueOf('VALUE','pending');op.execute();
      session.setAttribute('DeleteCheckEffect','pending');
      ${choices("'Header BD'", title)}
      instance.callFunction('${child.id}');
      if(instance.parmMap.get('BOUNDARY')==='commit') instance.commit();
      if(instance.parmMap.get('BOUNDARY')==='rollback') {instance.rollback();throw Error('delete boundary rollback');}
    `,
    ),
    rule(
      'header-after',
      'AD',
      '',
      `
      ${choices("'Header AD'", title)}
      instance.returnMap.put('TRACE',instance.getVariant('trace'));
      instance.returnMap.put('CHECK_KEYS',d.getListSelected());
    `,
    ),
  ];
  const root = newFunction('DeleteCheckRoot', f.header, 'XF000');
  root.table = '';
  root.scripts = [
    rule(
      'root',
      'execute',
      '',
      `
    instance.callFunction('${f.aggregate.id}');instance.rollback();
    instance.returnMap.put('RETURN_MESSAGE','delete checklist complete');
  `,
    ),
  ];
  f.document.tables.push(effects);
  f.document.functions.push(child, root);
  return { ...f, effects, child, root };
}

export const deleteCheckListTitles = [
  'Detail BD 1',
  'Detail BD 2',
  'Detail AD 1',
  'Detail AD 2',
  'Header BD',
  'Delete child',
  'Header AD',
];
