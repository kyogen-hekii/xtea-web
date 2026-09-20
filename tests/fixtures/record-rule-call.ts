import { newDocument, newField, newTable, newFunction, type ModelScript } from '@xtea/model';

export function recordRuleCallFixture(prefix = 'RuleCall') {
  const document = newDocument('runtime', prefix, 'ルールから子画面を開く');
  const table = newTable(prefix + '_Notes', 'メモ');
  table.fields = [
    { ...newField('ID', '番号'), nullable: false },
    { ...newField('LABEL', '件名'), nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('TRACE', '呼出の状態'), virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const log = newTable(prefix + '_Log', '処理記録');
  log.fields = [{ ...newField('ID', '番号'), nullable: false }, newField('TEXT', '内容')];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction(prefix + '_Edit', table, 'XF200');
  form.name = '親のメモ';
  const child = newFunction(prefix + '_Child', log, 'XF200');
  child.name = '子の処理記録';
  const script = (event: string, phase: string, text: string): ModelScript => ({
    id: event + phase,
    name: event,
    event,
    phase,
    text,
    attributes: {},
  });
  form.scripts = [
    script(
      'BU',
      'BR()',
      `
    var runs=(instance.getVariant('runs')||0)+1;instance.setVariant('runs',runs);
    if(!instance.getVariant('field')) instance.setVariant('field',${table.id}_LABEL);
    if(instance.getVariant('field')!==${table.id}_LABEL) throw new Error('field replaced');
    if(runs===1) {
      var op=instance.createTableOperator('Insert','${log.id}');op.addValue('ID','BEFORE');op.execute();
      var input=session.getInputDialog();var field=input.addField('確認用の名前','KANJI');field.setValue('初期値');
      var answer=input.request('親ルールからの入力');
      instance.setVariant('answer',answer===-1?'取消':field.getValue());
      instance.parmMap.clear();instance.parmMap.put('INSTANCE_MODE','ADD');
      instance.callFunction('${child.id}');
      instance.setVariant('childCode',instance.returnMap.get('RETURN_CODE'));
      var after=instance.createTableOperator('Insert','${log.id}');after.addValue('ID','AFTER');after.execute();
    }
    if(${table.id}_LABEL.oldValue!=='保存前') throw new Error('old value lost');
    ${table.id}_TRACE.value=instance.getVariant('answer')+' / '+instance.getVariant('childCode')+' / '+runs;
  `,
    ),
  ];
  document.tables = [table, log];
  document.functions = [form, child];
  document.menus = [{ id: 'main', name: 'メニュー', functions: [form.id] }];
  return {
    document,
    table,
    log,
    form,
    child,
    script,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
