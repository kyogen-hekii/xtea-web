import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
} from '@xtea/model';

export function recordDetailFixture(prefix = 'Lines') {
  const document = newDocument('runtime', prefix, '複合キー登録');
  const table = newTable(prefix + '_Rows', '明細');
  table.attributes.DetailRowNumberAuto = 'T';
  // Physical/screen order deliberately differs from declared PK order.
  table.fields = [
    { ...newField('LINE', '行番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('GROUP', 'グループ'), nullable: false },
    { ...newField('LABEL', '名称'), nullable: false },
    { ...newField('ORG', '組織'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TRACE', '初期値'), virtual: true },
  ];
  table.keys = [{ type: 'PK', fields: ['ORG', 'GROUP', 'LINE'] }];
  table.scripts = [
    {
      id: 'BC',
      name: 'BC',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `
      ${table.id}_TRACE.value=String(${table.id}_LINE.value);
      if(${table.id}_LABEL.value==='reject') ${table.id}_LABEL.setError('拒否されました');
    `,
    },
    {
      id: 'AC',
      name: 'AC',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `
      if(${table.id}_LABEL.value==='rollback') instance.cancelWithMessage('取り消しました');
      if(${table.id}_LABEL.value==='throw') throw new Error('AC failure');
    `,
    },
  ];
  const form = newFunction(prefix + '_Form', table, 'XF200');
  form.attributes = { ContinueAdd: 'T' };
  const child = newFunction(prefix + '_Child', table, 'XF200');
  const seed = newFunction(prefix + '_Seed', table, 'XF200');
  document.tables = [table];
  document.functions = [form, child, seed];
  document.menus = [{ id: 'main', name: 'Main', functions: [form.id] }];
  return {
    document,
    table,
    form,
    child,
    seed,
    definition: { formatVersion: 2, documents: [document], mappings: [] } as ApplicationDefinition,
  };
}
