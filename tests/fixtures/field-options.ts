import { newDocument, newTable, newField, newFunction } from '@xtea/model';

export function fieldOptionsFixture(prefix = 'Choices') {
  const document = newDocument('runtime', prefix, '候補付き入力');
  const variants = newTable(prefix + '_Codes', '区分設定');
  variants.fields = [
    { ...newField('IDUSERKUBUN', '区分ID'), type: 'CHAR', size: 16, nullable: false },
    { ...newField('KBUSERKUBUN', 'コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TXUSERKUBUN', '表示名'), size: 40, nullable: false },
    { ...newField('SQLIST', '並び順'), type: 'INTEGER', size: 8, nullable: false },
  ];
  variants.keys = [{ type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
  const table = newTable(prefix + '_Rows', '候補付きの記録');
  table.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
    {
      ...newField('STATE', '状態'),
      type: 'CHAR',
      size: 1,
      nullable: false,
      attributes: { TypeOptions: 'KUBUN(STATUS)' },
    },
    {
      ...newField('CHANNEL', '受付方法'),
      size: 20,
      nullable: false,
      attributes: { TypeOptions: 'VALUES(email;office;日本語)' },
    },
    {
      ...newField('CONFIRM', '確認済み'),
      type: 'CHAR',
      size: 1,
      nullable: false,
      attributes: { TypeOptions: 'BOOLEAN(Y)' },
    },
    {
      ...newField('AMOUNT', '金額'),
      type: 'DECIMAL',
      size: 20,
      scale: 2,
      nullable: false,
      attributes: { TypeOptions: 'VALUES(999999999999999999.99;1.5)' },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const edit = newFunction(prefix + '_Edit', table, 'XF200');
  const list = newFunction(prefix + '_List', table, 'XF100');
  list.filters = ['STATE', 'CONFIRM'].map((field) => ({
    source: table.id + '.' + field,
    caption: '',
    options: 'EQ',
    visible: true,
  }));
  document.attributes.UserVariantsTable = variants.id;
  document.tables = [variants, table];
  document.functions = [edit, list, newFunction(prefix + '_CodesEdit', variants, 'XF200')];
  return {
    document,
    variants,
    table,
    edit,
    list,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
