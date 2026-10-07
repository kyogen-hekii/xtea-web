import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';

export function batchFixture(prefix = 'Batch') {
  const document = newDocument('runtime', prefix, '対象の一括編集');
  const table = newTable(prefix + '_Rows', '対象');
  table.fields = [
    { ...newField('TENANT', '年度'), type: 'CHAR', size: 4, nullable: false },
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('GROUP', '分類'), type: 'CHAR', size: 4, nullable: false },
    { ...newField('COUNT', '数量'), type: 'INTEGER', size: 3, nullable: false },
    { ...newField('NOTE', '説明'), size: 20 },
    { ...newField('LOCKED', '固定'), attributes: { NoUpdate: 'T' } },
  ];
  table.keys = [{ type: 'PK', fields: ['TENANT', 'ID'] }];
  const groups = newTable(prefix + '_Groups', '分類');
  groups.fields = [
    { ...newField('TENANT', '年度'), type: 'CHAR', size: 4, nullable: false },
    { ...newField('CODE', '分類'), type: 'CHAR', size: 4, nullable: false },
    newField('NAME', '分類名'),
  ];
  groups.keys = [{ type: 'PK', fields: ['TENANT', 'CODE'] }];
  table.references = [
    {
      id: 'group',
      target: groups.id,
      alias: 'category',
      fields: ['TENANT', 'GROUP'],
      targetFields: ['TENANT', 'CODE'],
      displayFields: ['NAME'],
      enforce: true,
      attributes: {},
    },
  ];
  const batch = newFunction(prefix + '_Batch', table, 'XF110');
  batch.name = '対象の一括編集';
  batch.columns.push({ source: 'category.NAME', caption: '分類名', options: '', visible: true });
  batch.filters = [
    { source: 'category.NAME', caption: '分類名', options: 'SCAN', visible: true },
    { source: table.id + '.COUNT', caption: '数量', options: 'GE', visible: true },
  ];
  batch.attributes = { OrderBy: table.id + '.ID(D)', Unknown: 'preserved' };
  const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
    id,
    name: id,
    event,
    phase,
    text,
    attributes: {},
  });
  batch.scripts = [
    script(
      'read',
      'AR',
      'AR()',
      `var n=(instance.getVariant('reads')||0)+1; instance.setVariant('reads',n); instance.returnMap.put('READS',n);`,
    ),
    script(
      'entry',
      'BU',
      'AR()',
      `instance.returnMap.put('ENTRY_READS',instance.getVariant('reads')); ${table.id}_NOTE.value='edit-ready';`,
    ),
  ];
  const edit = newFunction(prefix + '_Edit', table, 'XF200');
  const list = newFunction(prefix + '_List', table, 'XF100');
  const seed = newFunction(prefix + '_Seed', table, 'XF000');
  seed.table = '';
  seed.scripts = [
    script(
      'seed',
      'execute',
      '',
      `
    for(var i=1;i<=2;i++) { var g=instance.createTableOperator('Insert','${groups.id}'); g.setValueOf('TENANT','2026'); g.setValueOf('CODE',String(i)); g.setValueOf('NAME',i===1?'Alpha':'Beta'); g.execute(); }
    for(var i=1;i<=3;i++) { var op=instance.createTableOperator('Insert','${table.id}'); op.setValueOf('TENANT','2026'); op.setValueOf('ID',i); op.setValueOf('GROUP',i===3?'2':'1'); op.setValueOf('COUNT',i); op.setValueOf('NOTE','row'+i); op.setValueOf('LOCKED','unchanged'); op.execute(); } instance.commit();
  `,
    ),
  ];
  const root = newFunction(prefix + '_Root', table, 'XF000');
  root.table = '';
  root.scripts = [
    script(
      'root',
      'execute',
      '',
      `instance.setVariant('owner','retained'); instance.parmMap.put('CONTEXT',{note:'same invocation'}); var op=instance.createTableOperator('Update','${table.id}'); op.addKeyValue('TENANT','2026'); op.addKeyValue('ID',1); op.setValueOf('COUNT',8); op.execute(); instance.callFunction('${batch.id}'); if(instance.getVariant('owner')!=='retained') throw new Error('owner lost'); instance.returnMap.put('OWNER',instance.getVariant('owner')); instance.returnMap.put('CONTEXT',instance.parmMap.get('CONTEXT')); if (instance.returnMap.get('RETURN_CODE') !== '99') instance.commit();`,
    ),
  ];
  document.tables = [table, groups];
  document.functions = [seed, batch, edit, list, root];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((fn) => fn.id) }];
  return {
    document,
    table,
    groups,
    batch,
    seed,
    root,
    edit,
    list,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
