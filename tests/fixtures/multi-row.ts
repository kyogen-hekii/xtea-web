import { newField, newFunction } from '@xtea/model';
import { executionFixture } from './execution';

export function multiRowFixture(
  prefix = 'MultiRows',
  count = 3,
  target: 'caller' | 'none' | 'self' = 'caller',
) {
  const f = executionFixture(prefix);
  f.table.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('LABEL', '対象名'), size: 100, nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  const selection = newFunction(prefix + '_Select', f.table, 'XF100');
  selection.name = '複数の行を選択';
  selection.columns = selection.columns.filter((column) => !column.source.endsWith('.ID'));
  selection.columns.find((column) => column.source.endsWith('.AMOUNT'))!.visible = false;
  selection.attributes.ParmType = 'KEYS';
  selection.buttons = [{ action: 'RETURN_ROWS', caption: '選択した行を返信' }];
  f.root.name = '一覧からまとめて選ぶ';
  f.root.scripts[0]!.text = `
    for(var id=1;id<=${count};id++) {
      var find=instance.createTableOperator('Select','${f.table.id}');find.addKeyValue('ID',id);
      if(!find.next()) {
        var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',id);
        op.setValueOf('LABEL',instance.parmMap.get('EMPTY')?(id===1?'':'third'):'row'+id);
        op.setValueOf('AMOUNT',id===1?'999999999999999999.99':'0');op.execute();
      }
    }
    instance.parmMap.put('CONTEXT','keep');
    ${target === 'caller' ? "instance.parmMap.put('RETURN_TO',instance.getFunctionID());" : target === 'self' ? "instance.parmMap.put('RETURN_TO','" + selection.id + "');" : ''}
    instance.callFunction('${selection.id}');
    instance.returnMap.put('RETURN_MESSAGE',instance.returnMap.get('RETURN_CODE')==='10'?'選択した行: '+String(instance.returnMap.get('${f.table.id}.ID')).split('<ListSeparator>').join('、'):'行を返信せずに戻りました。');
  `;
  f.document.name = '一覧の複数行返信';
  f.document.functions = [f.root, selection];
  f.document.menus[0]!.functions = [f.root.id, selection.id];
  return { ...f, selection };
}
