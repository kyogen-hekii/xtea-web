import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';

export function executionFixture(prefix = 'Flow') {
  const document = newDocument('runtime', prefix, '対話処理');
  const table = newTable(prefix + '_Rows', '記録');
  table.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('COUNT', '数量'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('NOTE', '説明'), size: 100 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const script = (id: string, text: string): ModelScript => ({
    id,
    name: id,
    event: 'execute',
    phase: '',
    text,
    attributes: {},
  });
  const launcher = (id: string, name: string, text: string) => ({
    ...newFunction(id, table, 'XF000'),
    name,
    table: '',
    fields: [],
    columns: [],
    filters: [],
    scripts: [script(id + 'Script', text)],
  });
  const root = launcher(
    prefix + '_Start',
    '対話処理を開始',
    `
    instance.setVariant('LOCAL','親の状態');
    session.setAttribute('Runs',String(Number(session.getAttribute('Runs') || 0)+1));
    var insert=instance.createTableOperator('Insert','${table.id}');
    insert.setValueOf('ID',1); insert.setValueOf('COUNT',0); insert.execute();
    var options=session.getOptionDialog(); options.addOption('入力へ進む'); options.addOption('取り消す');
    if(options.request('処理の選択') !== 0) instance.cancelWithMessage('登録を取り消しました。');
    instance.parmMap.put('GREETING','引き継いだ説明');
    instance.callFunction('${prefix}_Child');
    if(instance.getVariant('LOCAL') !== '親の状態') throw new Error('親の状態が失われた');
    instance.returnMap.put('PARENT',instance.getVariant('LOCAL'));
    instance.returnMap.put('PARAMETER',instance.parmMap.get('CHANGED'));
    instance.commit();
    instance.returnMap.put('RETURN_MESSAGE','対話処理が完了しました。');
  `,
  );
  const child = launcher(
    prefix + '_Child',
    '入力して更新',
    `
    if(instance.getVariant('LOCAL') !== null) throw new Error('変数が混線した');
    var input=session.getInputDialog(); input.setMessage('数量と説明を入力してください。');
    var number=input.addField('数量','NUMERIC',0,'COUNT'); number.setSize(8); number.setValue(3);
    var note=input.addField('説明','KANJI',1,'NOTE'); note.setSize(100); note.setValue(instance.parmMap.get('GREETING'));
    if(input.request('更新内容') !== 0) instance.cancelWithMessage('入力を取り消しました。');
    var update=instance.createTableOperator('Update','${table.id}');
    update.addKeyValue('ID',1); update.setValueOf('COUNT',number.getValue()); update.setValueOf('NOTE',note.getValue());
    instance.returnMap.put('UPDATED',update.execute());
    instance.parmMap.put('CHANGED','子からの値');
  `,
  );
  document.tables = [table];
  document.functions = [
    root,
    child,
    newFunction(prefix + '_List', table, 'XF100'),
    newFunction(prefix + '_Edit', table, 'XF200'),
  ];
  document.menus = [
    { id: 'MAIN', name: 'メイン', functions: document.functions.map((fn) => fn.id) },
  ];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    root,
    child,
  };
}
