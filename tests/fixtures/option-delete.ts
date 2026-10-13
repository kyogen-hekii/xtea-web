import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { aggregateNumberingDeleteFixture } from './aggregate-numbering-delete';

export type OptionDeleteMode =
  | 'direct'
  | 'child'
  | 'atomicCheck'
  | 'atomicWrite'
  | 'checkpoint'
  | 'rollback';
export const optionDeleteTitles = [
  'Detail BD',
  'Detail AD',
  'Header BD',
  'Header BD after write',
  'Header AD',
];
const rule = (id: string, event: string, text: string, phase = ''): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

/** Content-only OptionDialog probes in native DELETE, with unrelated key/table shapes. */
export function optionDeleteFixture(alternate = false, mode: OptionDeleteMode = 'direct') {
  const f = aggregateNumberingDeleteFixture(alternate);
  const effects = newTable(alternate ? 'ScheduleNotes' : 'InvoiceNotes', 'Option effects');
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    newField('TEXT', 'Text'),
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(effects);
  const effectsList = newFunction('OptionDeleteEffects', effects, 'XF100');
  const write = (id: number) =>
    `var op=instance.createTableOperator('Insert','${effects.id}');op.addValue('ID',${id});op.addValue('TEXT','once');op.execute();`;
  const options = `var d=session.getOptionDialog();d.addOption('Continue');d.addOption('Continue');d.setWidth(480);`;
  const request = (title: string, key: string) =>
    `var selected=d.request('${title}');instance.returnMap.put('${key}',selected);if(selected!==1) throw Error('option declined: ${title}');if(instance.parmMap.get('FAIL')==='${title}') throw Error('option failure: ${title}');`;
  f.aggregate.details[0]!.scripts = [
    rule(
      'detail-options-before',
      'BD',
      `${options}${request('Detail BD', 'DETAIL_BD')}${write(20)}`,
      'BR()',
    ),
    rule(
      'detail-options-after',
      'AD',
      `${write(21)}${options}${request('Detail AD', 'DETAIL_AD')}`,
    ),
  ];
  f.aggregate.scripts = [
    rule(
      'header-options-before',
      'BD',
      `
      var held=${f.header.id}_TITLE, live={kept:true};instance.setVariant('optionDeleteLive',live);instance.setVariant('optionDeleteHeld',held);
      ${options}instance.setVariant('optionDeleteDialog',d);
      ${request('Header BD', 'HEADER_BD')}${write(11)}session.setAttribute('OptionDelete','pending');
      ${request('Header BD after write', 'HEADER_AFTER')}
      if(held!==${f.header.id}_TITLE || held.value!=='original' || held.oldValue!=='original' || instance.getVariant('optionDeleteLive')!==live) throw Error('header BD identity');
    `,
    ),
    rule(
      'header-options-after',
      'AD',
      `
      var held=instance.getVariant('optionDeleteHeld'), live=instance.getVariant('optionDeleteLive'), d=instance.getVariant('optionDeleteDialog');
      if(d.getRowCount()!==2 || d.getOptionAt(1)!=='Continue') throw Error('retained options');
      ${write(12)}
      ${mode === 'checkpoint' ? `instance.commit();${write(13)}session.setAttribute('OptionDeleteLater','discard');` : ''}
      ${request('Header AD', 'HEADER_AD')}
      if(held!==${f.header.id}_TITLE || held.value!=='original' || held.oldValue!=='original' || instance.getVariant('optionDeleteLive')!==live) throw Error('header AD identity');
      ${mode === 'rollback' ? "instance.rollback();throw Error('explicit option rollback');" : ''}
    `,
    ),
  ];
  const root = newFunction('OptionDeleteRoot', effects, 'XF000');
  root.table = '';
  if (mode === 'atomicCheck' || mode === 'atomicWrite') {
    effects.scripts = [
      rule(
        'atomic-call',
        'BC',
        `var held=${effects.id}_ID;instance.callFunction('${f.aggregate.id}');if(held!==${effects.id}_ID || held.value!==90) throw Error('atomic caller identity');`,
        'BR()',
      ),
    ];
    root.scripts = [
      rule(
        'root',
        'execute',
        `var e=instance.createTableEvaluator('${effects.id}');e.setValueOf('${effects.id}_ID',90);e.setValueOf('${effects.id}_TEXT','atomic');if(e.insert(${mode === 'atomicCheck'})!==${mode === 'atomicCheck' ? 0 : 1}) throw Error('atomic insert');instance.commit();`,
      ),
    ];
  } else {
    root.scripts = [
      rule('root', 'execute', `${write(90)}instance.callFunction('${f.aggregate.id}');`),
    ];
  }
  f.document.functions.push(root, effectsList);
  f.document.menus = [
    { id: 'OptionDeleteMenu', name: 'Option DELETE', functions: [f.aggregate.id] },
  ];
  return {
    ...f,
    mode,
    effects,
    effectsList,
    root,
    startFunction: mode === 'direct' ? f.aggregate : root,
  };
}
