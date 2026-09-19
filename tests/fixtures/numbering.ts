import { newDocument, newField, newFunction, newTable } from '@xtea/model';

export function numberingFixture(prefix = 'Sequence') {
  const document = newDocument('runtime', prefix, '採番検証');
  const numbers = newTable(prefix + '_Control', '採番制御');
  numbers.fields = [
    { ...newField('IDNUMBER', '採番ID'), type: 'CHAR', size: 16, nullable: false },
    ...['NRCURRENT', 'NRNUMDIGIT'].map((id) => ({
      ...newField(id, id),
      type: 'INTEGER',
      size: 10,
      nullable: false,
    })),
    { ...newField('TXPREFIX', '接頭辞'), size: 8, nullable: false },
    { ...newField('FGWITHCD', 'チェック文字'), type: 'CHAR', size: 1, nullable: false },
  ];
  numbers.keys = [{ type: 'PK', fields: ['IDNUMBER'] }];
  const rows = newTable(prefix + '_Rows', '記録');
  rows.fields = [
    {
      ...newField('ID', '番号'),
      type: 'CHAR',
      size: 30,
      nullable: false,
      attributes: { TypeOptions: 'AUTO_NUMBER(PLAIN)' },
    },
    { ...newField('LABEL', '名称'), size: 100, nullable: false },
  ];
  rows.keys = [
    { type: 'PK', fields: ['ID'] },
    { type: 'SK', fields: ['LABEL'] },
  ];
  document.attributes.NumberingTable = numbers.id;
  document.tables = [numbers, rows];
  const launch = {
    ...newFunction(prefix + '_Start', rows, 'XF000'),
    name: '採番の実行',
    table: '',
    fields: [],
    columns: [],
    filters: [],
    scripts: [
      {
        id: 'run',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: "instance.returnMap.put('Number',session.getNextNumber('PLAIN'));",
      },
    ],
  };
  document.functions = [launch, newFunction(prefix + '_Edit', rows, 'XF200')];
  return {
    document,
    numbers,
    rows,
    launch,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
