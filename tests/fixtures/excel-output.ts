import { newDocument, newTable, newField, newFunction, newDetail } from '@xtea/model';

export function excelOutputFixture(prefix = 'Warehouse', type = 'XF100') {
  const document = newDocument('runtime', prefix, 'Excel出力アプリ');
  const header = newTable(prefix + '_Books', '台帳');
  header.fields = [
    { ...newField('ID', '識別'), size: 20, nullable: false },
    { ...newField('TITLE', '日本語の名前'), size: 500, nullable: true },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 24, scale: 2 },
    { ...newField('DAY', '日付'), type: 'DATE', size: 10 },
    { ...newField('SECRET', '非表示'), size: 100 },
  ];
  header.keys = [{ type: 'PK', fields: ['ID'] }];
  const detail = newTable(prefix + '_Lines', '内訳');
  detail.fields = [
    { ...newField('OWNER', '所属'), nullable: false, size: 20 },
    { ...newField('SEQ', '順序'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('TEXT', '明細名'), size: 500 },
    { ...newField('PRICE', '単価'), type: 'DECIMAL', size: 24, scale: 2 },
  ];
  detail.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  const form = newFunction(prefix + '_Form', header, 'XF200');
  const lineForm = newFunction(prefix + '_LineForm', detail, 'XF200');
  const target = newFunction(prefix + '_Output', header, type);
  target.name = type + ' 出力確認';
  target.buttons = [{ caption: 'Excelへ出力', action: 'OUTPUT', number: '6', position: 4 }];
  if (type === 'XF110')
    target.buttons.push({ caption: '編集へ', action: 'NEXT', number: '8', position: 5 });
  for (const items of [target.fields, target.columns].filter((items) => items.length)) {
    items.find((i) => i.source.endsWith('.SECRET'))!.visible = false;
    items.find((i) => i.source.endsWith('.TITLE'))!.options = 'WIDTH(210),ROWS(2)';
  }
  target.attributes.OrderBy = header.id + '.ID(D)';
  if (['XF300', 'XF310'].includes(type)) {
    target.details = [newDetail('lines', header, detail)];
    target.details[0]!.headerFields = ['ID'];
    target.details[0]!.keyFields = ['OWNER', 'SEQ'];
    target.details[0]!.attributes.OrderBy = detail.id + '.SEQ(D)';
    target.details[0]!.buttons = target.buttons;
    if (type === 'XF300') target.buttons = []; // Native XF300 owns detail buttons, not header buttons.
  }
  if (type === 'XF110')
    target.columns.find((c) => c.source.endsWith('.TITLE'))!.options = 'WIDTH(210)';
  const root = newFunction(prefix + '_Start', header, 'XF000');
  root.name = '出力画面を開く';
  root.scripts = [
    {
      id: 'open',
      name: 'open',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.parmMap.put('ID','001');
    ${type === 'XF200' ? "instance.parmMap.put('INSTANCE_MODE','EDIT');" : ''}
    instance.setVariant('survives','yes');
    instance.callFunction('${target.id}');
    instance.returnMap.put('SURVIVES',instance.getVariant('survives'));
  `,
    },
  ];
  document.tables = [header, detail];
  document.functions = [root, target, form, lineForm];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id, target.id] }];
  return {
    document,
    header,
    detail,
    form,
    lineForm,
    root,
    target,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    headers: [
      {
        ID: '001',
        TITLE: '日本語\n二行目',
        AMOUNT: '999999999999999999.99',
        DAY: '2026-10-01',
        SECRET: 'hidden-one',
      },
      {
        ID: '002',
        TITLE: '=HYPERLINK("https://evil.test","click")',
        AMOUNT: '1234.50',
        DAY: null,
        SECRET: 'hidden-two',
      },
    ],
    lines: [
      { OWNER: '001', SEQ: '1', TEXT: '一番', PRICE: '100.25' },
      { OWNER: '001', SEQ: '2', TEXT: '+CMD|unsafe', PRICE: null },
    ],
  };
}
