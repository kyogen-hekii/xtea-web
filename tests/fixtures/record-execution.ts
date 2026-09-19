import { newDocument, newTable, newField, newFunction, type ModelScript } from '@xtea/model';

export function recordExecutionFixture(prefix = 'Entry') {
  const document = newDocument('runtime', prefix, '単票を呼び出すアプリ');
  const table = newTable(prefix + '_Rows', '記録');
  table.fields = [
    { ...newField('ID', '番号'), size: 20, nullable: false },
    { ...newField('TITLE', '件名'), size: 80, nullable: false },
    { ...newField('LOCKED', 'ルール管理値'), size: 80 },
    { ...newField('STATE', '状態'), size: 10 },
    { ...newField('EXACT', '正確な金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('TRACE', '実行状態'), virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const log = newTable(prefix + '_Log', '実行の記録');
  log.fields = [
    { ...newField('ID', '識別子'), size: 30, nullable: false },
    newField('TEXT', '記録'),
  ];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  const rule = (event: string, phase: string, text: string): ModelScript => ({
    id: event + phase,
    name: event + phase,
    event,
    phase,
    text,
    attributes: {},
  });
  table.scripts = [
    rule(
      'AR',
      'BR()',
      `if(instance.getVariant('loaded')) throw new Error('read replayed');
      instance.setVariant('loaded',{field:${table.id}_TITLE,old:${table.id}_TITLE.oldValue});
      var read=instance.createTableOperator('Insert','${log.id}'); read.addValue('ID','READ'); read.addValue('TEXT','once'); read.execute();`,
    ),
    rule(
      'BU',
      'BR()',
      `var loaded=instance.getVariant('loaded');
      if(loaded) {
        if(loaded.field!==${table.id}_TITLE) throw new Error('field replaced');
        var checks=(instance.getVariant('checks')||0)+1; instance.setVariant('checks',checks);
        ${table.id}_LOCKED.value='server'; ${table.id}_LOCKED.setEditable(false);
        ${table.id}_STATE.setValueList(['new','done']); ${table.id}_STATE.setColor('blue');
        ${table.id}_TITLE.setWarning('保存前に件名を確認してください');
        ${table.id}_TRACE.value='read=1; checks='+checks;
      }`,
    ),
    rule(
      'BU',
      'AR()',
      `if(${table.id}_TITLE.value==='reject') ${table.id}_TITLE.setError('この件名は登録できません');
      if(${table.id}_TITLE.value==='fatal') throw new Error('保存前ルールの例外');`,
    ),
    rule(
      'AU',
      '',
      `if(instance.getVariant('loaded')) {
      if(${table.id}_TITLE.oldValue!=='before') throw new Error('old value lost');
      var after=instance.createTableOperator('Insert','${log.id}'); after.addValue('ID','AFTER'); after.addValue('TEXT',${table.id}_TITLE.value); after.execute();
    }`,
    ),
  ];
  const form = newFunction(prefix + '_Form', table, 'XF200');
  form.name = '記録を確認して保存';
  const root = newFunction(prefix + '_Start', table, 'XF000');
  root.name = '単票を開く処理';
  root.scripts = [
    rule(
      'execute',
      '',
      `
    instance.setVariant('parent',{message:'parent state'});
    var parent=instance.createTableOperator('Insert','${log.id}'); parent.addValue('ID','PARENT'); parent.addValue('TEXT','before child'); parent.execute();
    instance.parmMap.put('ID','A'); instance.parmMap.put('INSTANCE_MODE','EDIT');
    instance.callFunction('${form.id}');
    if(instance.getVariant('parent').message!=='parent state') throw new Error('parent lost');
    if(instance.returnMap.get('RETURN_CODE')==='21') instance.rollback();
    instance.returnMap.put('RETURN_MESSAGE','単票から戻りました');
  `,
    ),
  ];
  document.tables = [table, log];
  document.functions = [root, form];
  document.menus = [{ id: 'main', name: 'メニュー', functions: [root.id, form.id] }];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    log,
    root,
    form,
  };
}
