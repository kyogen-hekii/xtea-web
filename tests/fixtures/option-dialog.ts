import { newField, newTable } from '@xtea/model';
import { executionFixture } from './execution';

/** Arbitrary content; the second definition also changes the table graph and field layout. */
export function optionDialogFixture(prefix = 'Options', distinct = false) {
  const f = executionFixture(prefix);
  if (distinct) {
    f.table.fields.push({ ...newField('EXTRA', 'Extra payload'), size: 64 });
    const auxiliary = newTable(prefix + '_Archive', 'Unrelated design table');
    auxiliary.fields = [{ ...newField('TOKEN', 'Token'), nullable: false }];
    auxiliary.keys = [{ type: 'PK', fields: ['TOKEN'] }];
    f.document.tables.push(auxiliary);
    f.document.menus[0]!.id = 'RENAMED_MENU';
  }
  f.root.name = 'Option API exercise';
  f.root.scripts[0]!.text = `
    var once=instance.createTableOperator('Insert','${f.table.id}');
    once.addValue('ID',1); once.addValue('COUNT',7); once.execute();
    session.setAttribute('OptionRuns',String(Number(session.getAttribute('OptionRuns')||0)+1));
    var live={token:'kept'}; instance.setVariant('live',live);
    var d=session.getOptionDialog();
    if(d.getRowCount()!==0 || d.getOptionAt(0)!=='') throw Error('not fresh');
    d.addOption('Same'); d.addOption('Same'); d.addOption('Tail');
    for(var invalid of [-1,3,99]) if(d.getOptionAt(invalid)!=='') throw Error('invalid index');
    for(var coerced of [0.5,'length']) if(d.getOptionAt(coerced)!=='Same') throw Error('native index coercion');
    if(d.getRowCount()!==3 || d.getOptionAt(0)!=='Same' || d.getOptionAt(1)!=='Same' || d.getOptionAt(2)!=='Tail') throw Error('order');
    instance.returnMap.put('FIRST',d.request('Ordered options'));
    d.addOption('長い選択肢'.repeat(30));
    instance.returnMap.put('SECOND',d.request('Ordered options'));
    d.setWidth(620);
    instance.returnMap.put('THIRD',d.request('Wide options'));
    if(d.getRowCount()!==4 || d.getOptionAt(1)!=='Same' || instance.getVariant('live')!==live) throw Error('VM state lost');
    var fresh=session.getOptionDialog();
    if(fresh===d || fresh.getRowCount()!==0 || fresh.getOptionAt(0)!=='') throw Error('not independent');
    instance.returnMap.put('EMPTY',fresh.request('Empty options'));
    instance.returnMap.put('COUNT',d.getRowCount());
    instance.commit();
    instance.returnMap.put('RETURN_MESSAGE','Option flow completed');
  `;
  return f;
}
