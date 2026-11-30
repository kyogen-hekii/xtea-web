import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

export function maintenanceFixture(prefix = 'Maintenance') {
  const document = newDocument('runtime', prefix, '保守の検証');
  const table = newTable(`${prefix}_Lines`, '調整明細');
  table.fields = [
    { ...newField('GROUP_ID', 'グループ'), type: 'CHAR', size: 4, nullable: false },
    { ...newField('SEQ', '番号'), type: 'BIGINT', size: 19, nullable: false },
    { ...newField('PRICE', '価格'), type: 'DECIMAL', size: 30, scale: 4 },
    { ...newField('MEMO', 'メモ'), type: 'VARCHAR', size: 80 },
  ];
  table.keys = [
    { type: 'PK', fields: ['GROUP_ID', 'SEQ'] },
    { type: 'SK', fields: ['MEMO'] },
  ];
  const edit = newFunction(`${prefix}_Edit`, table, 'XF200');
  const list = newFunction(`${prefix}_List`, table, 'XF100');
  document.tables = [table];
  document.functions = [edit, list];
  document.menus = [{ id: 'MAIN', name: 'メイン', functions: [edit.id, list.id] }];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return { document, table, definition, edit, list };
}
