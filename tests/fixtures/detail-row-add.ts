import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ApplicationDefinition,
  type RecordValues,
} from '@xtea/model';

/** Two independent business shapes; all identifiers and mappings live in content, never runtime dispatch. */
export function rowAdditionFixture(prefix = 'ORDER', alternate = false) {
  const document = newDocument('runtime', prefix, alternate ? '日別配送' : '注文と商品');
  const header = newTable(prefix + '_H', '見出し');
  const owner = alternate ? 'ROUTE' : 'ACCOUNT';
  header.fields = [
    { ...newField(owner, '所属'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TITLE', '見出し名'), nullable: false },
  ];
  if (!alternate)
    header.fields.unshift({ ...newField('YEAR', '年度'), type: 'INTEGER', nullable: false });
  header.keys = [{ type: 'PK', fields: alternate ? [owner] : ['YEAR', owner] }];
  const detail = newTable(prefix + '_D', '明細');
  const code = alternate ? 'DAY' : 'SKU',
    version = alternate ? 'SLOT' : 'EDITION';
  detail.fields = [
    { ...newField(owner, '所属'), type: 'CHAR', size: 8, nullable: false },
    {
      ...newField(code, '商品コード'),
      type: alternate ? 'DATE' : 'CHAR',
      size: alternate ? 10 : 8,
      nullable: false,
    },
    { ...newField(version, '版'), type: alternate ? 'CHAR' : 'INTEGER', size: 8, nullable: false },
    newField('LABEL', '内容'),
    { ...newField('COST', '数量'), type: 'DECIMAL', scale: 2 },
  ];
  if (!alternate)
    detail.fields.unshift({ ...newField('YEAR', '年度'), type: 'INTEGER', nullable: false });
  detail.keys = [{ type: 'PK', fields: [...header.keys[0]!.fields, code, version] }];
  const source = newTable(prefix + '_S', '候補');
  source.fields = [
    ...header.fields.filter((f) => f.id !== 'TITLE').map((f) => ({ ...f })),
    {
      ...newField('CODE', '候補コード'),
      type: alternate ? 'DATE' : 'CHAR',
      size: alternate ? 10 : 8,
      nullable: false,
    },
    {
      ...newField('VER', '候補版'),
      type: alternate ? 'CHAR' : 'INTEGER',
      size: 8,
      nullable: false,
    },
    newField('NAME', '候補名'),
    { ...newField('STATE', '公開'), type: 'CHAR', size: 1 },
    { ...newField('QTY', '候補数量'), type: 'DECIMAL', scale: 2 },
  ];
  source.keys = [{ type: 'PK', fields: [...header.keys[0]!.fields, 'CODE', 'VER'] }];
  const dictionary = newTable(prefix + '_LOOKUP', '分類');
  dictionary.fields = [
    { ...newField('STATE', '分類コード'), type: 'CHAR', size: 1, nullable: false },
    newField('DESCRIPTION', '分類名'),
  ];
  dictionary.keys = [{ type: 'PK', fields: ['STATE'] }];
  source.references = [
    {
      id: 'category',
      target: dictionary.id,
      alias: 'category',
      fields: ['STATE'],
      targetFields: ['STATE'],
      displayFields: ['DESCRIPTION'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  const edit = newFunction(prefix + '_EDIT', header, 'XF310');
  edit.name = '候補を追加する一括編集';
  edit.details = [newDetail('lines', header, detail)];
  edit.addRowList = {
    table: source.id,
    columns: [
      { source: source.id + '.NAME', caption: '候補名', options: '', visible: true },
      { source: 'category.DESCRIPTION', caption: '分類', options: '', visible: true },
    ],
    filters: [
      { source: source.id + '.NAME', caption: '候補名条件', options: 'SCAN', visible: true },
    ],
    buttons: [
      {
        caption: '選択した行を追加',
        action: 'ADD_SELECTED',
        attributes: { Extension: 'retained' },
      },
    ],
    mapping: [
      { from: source.id + '.CODE', to: detail.id + '.' + code },
      { from: source.id + '.VER', to: detail.id + '.' + version },
      { from: source.id + '.NAME', to: detail.id + '.LABEL' },
      { from: source.id + '.QTY', to: detail.id + '.COST' },
    ],
    headerMapping: header.keys[0]!.fields.map((field) => ({
      from: header.id + '.' + field,
      to: source.id + '.' + field,
    })),
    fixedWhere: "STATE = 'Y'",
    orderBy: '',
    attributes: { Unknown: 'keep' },
  };
  const child = newFunction(prefix + '_RETURN', header, 'XF000');
  child.name = '外部候補';
  child.scripts = [
    {
      id: 'return',
      name: 'return',
      event: 'execute',
      phase: '',
      text: `instance.returnMap.put('ITEM','${alternate ? '2026-10-01;2026-10-02' : 'X<ListSeparator>Y'}'); instance.returnMap.put('VERSION','${alternate ? 'M;N' : '1<ListSeparator>2'}'); instance.returnMap.put('LABEL','外部候補'); instance.returnMap.put('RETURN_CODE','10');`,
      attributes: {},
    },
  ];
  edit.buttons = [
    {
      caption: '外部から行を追加',
      action: `CALL_TO_ADD(${child.id}) PUT_FROM(${header.id}.${owner}) PUT_TO(OWNER) GET_FROM(ITEM;VERSION;LABEL) GET_TO(${detail.id}.${code};${detail.id}.${version};${detail.id}.LABEL)`,
    },
  ];
  document.tables = [header, detail, source, dictionary];
  document.functions = [
    edit,
    child,
    ...document.tables.map((table) => newFunction(table.id + '_CRUD', table, 'XF200')),
  ];
  const key: RecordValues = alternate ? { [owner]: 'A' } : { YEAR: '2026', [owner]: 'A' };
  const candidates: RecordValues[] = [0, 1, 2, 3].map((index) => ({
    ...key,
    CODE: alternate ? '2026-10-0' + (index + 1) : 'P' + index,
    VER: alternate ? 'AM' : String(index + 1),
    NAME: index === 1 ? null : '候補' + index,
    STATE: index === 3 ? 'N' : 'Y',
    QTY: '12.50',
  }));
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return {
    definition,
    document,
    header,
    detail,
    source,
    dictionary,
    edit,
    child,
    key,
    candidates,
    code,
    version,
  };
}
