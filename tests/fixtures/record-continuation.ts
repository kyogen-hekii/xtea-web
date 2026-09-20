import { newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import { numberingFixture } from './numbering';

export function recordContinuationFixture(prefix = 'Continued') {
  const model = numberingFixture(prefix);
  const { document, rows: table, numbers, launch: root } = model;
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  table.fields.push({ ...newField('TRACE', '検査回数'), virtual: true });
  const log = newTable(prefix + '_Log', '実行履歴');
  log.fields = [{ ...newField('ID', '識別子'), nullable: false }, newField('TEXT', '内容')];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables.push(log);
  const rule = (event: string, phase: string, text: string): ModelScript => ({
    id: event,
    name: event,
    event,
    phase,
    text,
    attributes: {},
  });
  table.scripts = [
    rule(
      'BC',
      'BR()',
      `
      var held=instance.getVariant('held');
      if(held && held!==${table.id}_LABEL) throw new Error('field object replaced');
      instance.setVariant('held',${table.id}_LABEL);
      var n=(instance.getVariant('checks')||0)+1;instance.setVariant('checks',n);
      ${table.id}_TRACE.value=String(n);
      if(${table.id}_LABEL.value==='reject') ${table.id}_LABEL.setError('この名称は登録できません');
    `,
    ),
    rule(
      'AC',
      '',
      `
      var op=instance.createTableOperator('Insert','${log.id}');
      op.addValue('ID',${table.id}_ID.value);op.addValue('TEXT',${table.id}_LABEL.value);op.execute();
    `,
    ),
  ];
  const form = newFunction(prefix + '_Edit', table, 'XF200');
  form.name = '記録の登録';
  form.attributes = { ContinueAdd: 'T', InitialMsg: '名称を入力してください。' };
  const child = newFunction(prefix + '_After', table, 'XF200');
  child.name = '登録した記録の確認';
  const seed = newFunction(prefix + '_Seed', numbers, 'XF200');
  seed.name = '採番設定';
  root.name = '連続登録を開始';
  root.scripts = [
    rule(
      'execute',
      '',
      `
    instance.setVariant('parent','kept');
    var op=instance.createTableOperator('Insert','${log.id}');op.addValue('ID','PARENT');op.execute();
    instance.parmMap.put('INSTANCE_MODE','ADD');instance.callFunction('${form.id}');
    if(instance.getVariant('parent')!=='kept') throw new Error('parent variant lost');
    if(instance.returnMap.get('RETURN_CODE')==='11') instance.rollback();
  `,
    ),
  ];
  document.functions = [root, form, child, seed];
  document.menus = [{ id: 'main', name: 'メニュー', functions: [root.id, form.id] }];
  return { ...model, table, form, child, seed, root, log };
}
