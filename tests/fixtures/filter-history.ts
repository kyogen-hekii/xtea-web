import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

export function filterHistoryFixture(prefix = 'History') {
  const document = newDocument('runtime', prefix, '検索値');
  const table = newTable(prefix + '_Rows', '行');
  table.fields = [
    { ...newField('ID', '番号'), nullable: false },
    newField('NOTE', 'メモ'),
    { ...newField('N', '数値'), type: 'INTEGER' },
    { ...newField('FLAG', '確認'), attributes: { TypeOptions: 'BOOLEAN(Y;N)' } },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const history = newTable(prefix + '_Preferences', '利用者検索値');
  history.fields = ['IDUSER', 'IDFUNCTION', 'IDFILTER', 'TXVALUE'].map((id) => ({
    ...newField(id, id),
    nullable: false,
  }));
  history.keys = [{ type: 'PK', fields: ['IDUSER', 'IDFUNCTION', 'IDFILTER'] }];
  document.attributes.UserFilterValueTable = history.id;
  const list = newFunction(prefix + '_List', table, 'XF100');
  list.filters = [
    { source: table.id + '.NOTE', caption: 'メモ', options: 'EQ', visible: true },
    { source: table.id + '.N', caption: '数値', options: 'EQ,VALUE(0)', visible: true },
    { source: table.id + '.FLAG', caption: '確認', options: 'EQ', visible: true },
  ];
  const edit = newFunction(prefix + '_Edit', table, 'XF200');
  const start = newFunction(prefix + '_Start', table, 'XF000');
  start.table = '';
  start.name = '検索を起動';
  start.scripts = [
    {
      id: 'call',
      name: 'call',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${list.id}');`,
    },
  ];
  document.tables = [table, history];
  document.functions = [start, list, edit];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return { definition, document, table, history, list, edit, start };
}
