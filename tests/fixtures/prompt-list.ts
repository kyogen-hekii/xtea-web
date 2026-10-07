import { newDocument, newTable, newField, newFunction, newDetail } from '@xtea/model';

export function promptListFixture(prefix = 'Prompt') {
  const document = newDocument('runtime', prefix, '候補一覧の検証');
  const codes = newTable(prefix + '_Codes', '区分設定');
  codes.fields = [
    { ...newField('IDUSERKUBUN', '区分ID'), type: 'CHAR', size: 16, nullable: false },
    { ...newField('KBUSERKUBUN', 'コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TXUSERKUBUN', '名称'), size: 40, nullable: false },
    { ...newField('SQLIST', '順番'), type: 'INTEGER', size: 8, nullable: false },
  ];
  codes.keys = [{ type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
  const lookup = newTable(prefix + '_Lookup', '参照候補');
  lookup.fields = [
    { ...newField('ID', '番号'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('TITLE', '参照名'), size: 40 },
  ];
  lookup.keys = [{ type: 'PK', fields: ['ID'] }];
  const header = newTable(prefix + '_Header', '見出し');
  header.fields = [{ ...newField('ID', '見出し番号'), type: 'CHAR', size: 8, nullable: false }];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const rows = newTable(prefix + '_Rows', '候補の記録');
  rows.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('OWNER', '見出し番号'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TERM', '自由入力'), size: 40 },
    {
      ...newField('STATE', '区分選択'),
      type: 'CHAR',
      size: 8,
      attributes: { TypeOptions: 'KUBUN(STATE)' },
    },
    {
      ...newField('CHANNEL', '必須選択'),
      size: 20,
      attributes: { TypeOptions: 'VALUES(beta;alpha;beta)' },
    },
    { ...newField('REF', '参照番号'), type: 'INTEGER', size: 8 },
  ];
  rows.keys = [{ type: 'PK', fields: ['ID'] }];
  rows.references = [
    {
      id: 'lookup',
      target: lookup.id,
      alias: 'names',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['TITLE'],
      enforce: true,
      attributes: {},
    },
    {
      id: 'owner',
      target: header.id,
      alias: 'owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ];
  const list = newFunction(prefix + '_List', rows, 'XF100');
  list.name = '候補の一覧';
  list.filters = [
    {
      source: rows.id + '.TERM',
      caption: '自由入力',
      options: 'PROMPT_LIST0,GENERIC',
      visible: true,
    },
    { source: rows.id + '.STATE', caption: '区分選択', options: 'PROMPT_LIST1', visible: true },
    { source: rows.id + '.CHANNEL', caption: '必須選択', options: 'PROMPT_LIST2', visible: true },
    { source: 'names.TITLE', caption: '参照名', options: 'PROMPT_LIST1', visible: true },
  ];
  const inquiry = newFunction(prefix + '_Inquiry', header, 'XF300');
  inquiry.name = '候補の明細';
  const detail = newDetail('items', header, rows);
  detail.filters = structuredClone(list.filters);
  detail.attributes.InitialListing = 'T';
  const other = structuredClone(detail);
  other.id = 'other';
  other.name = '別の候補タブ';
  inquiry.details = [detail, other];
  const start = newFunction(prefix + '_Start', rows, 'XF000');
  start.table = '';
  start.name = '候補一覧を呼ぶ';
  start.scripts = [
    {
      id: 'call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${list.id}');`,
    },
  ];
  document.attributes.UserVariantsTable = codes.id;
  document.tables = [codes, lookup, header, rows];
  document.functions = [
    list,
    inquiry,
    start,
    newFunction(prefix + '_Edit', rows, 'XF200'),
    newFunction(prefix + '_CodesEdit', codes, 'XF200'),
    newFunction(prefix + '_LookupEdit', lookup, 'XF200'),
    newFunction(prefix + '_HeaderEdit', header, 'XF200'),
  ];
  const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
  return { document, codes, lookup, header, rows, list, inquiry, start, definition, detail };
}
