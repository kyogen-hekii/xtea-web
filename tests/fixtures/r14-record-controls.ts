import { newField, newTable, newFunction, newDetail } from '@xtea/model';
import { recordExecutionFixture } from './record-execution';

export function recordControlsFixture(prefix = 'Controls') {
  const model = recordExecutionFixture(prefix);
  const { table, form, document } = model;
  const scalar = (id: string, name: string, type: string, size: number, options: string) => ({
    ...newField(id, name),
    type,
    size,
    attributes: { TypeOptions: options },
  });
  table.fields.push(
    scalar('YM', '年月', 'CHAR', 6, 'YMONTH'),
    scalar('FY', '年度', 'CHAR', 4, 'FYEAR'),
    scalar('MS', '月度', 'INTEGER', 2, 'MSEQ'),
    scalar('DAY', '日付', 'DATE', 0, ''),
    scalar('ZERO', 'ゼロ埋め', 'INTEGER', 4, 'NO_EDIT'),
    scalar('RATE', '率', 'INTEGER', 6, 'PERCENT,ACCEPT_MINUS'),
    scalar('TIME', '時分', 'INTEGER', 4, 'HH_MM'),
    scalar('PHONE', '電話', 'CHAR', 30, 'DIAL'),
    scalar('ZIP', '郵便番号', 'CHAR', 8, 'ZIPNO'),
    scalar('LINK', 'リンク', 'CHAR', 200, 'URL'),
    { ...scalar('NOTE', '複数行', 'VARCHAR', 500, 'KANJI'), nullable: true },
    scalar('UNKNOWN', '未知の入力', 'CHAR', 20, 'FUTURE_INPUT'),
    scalar('GROUP', '候補分類', 'CHAR', 2, ''),
    scalar('CODE', '候補コード', 'CHAR', 4, ''),
    scalar('SEARCH', '検索入力', 'CHAR', 30, ''),
  );
  const catalog = newTable(prefix + '_Catalog', '候補');
  catalog.fields = [
    scalar('GROUP', '分類', 'CHAR', 2, ''),
    scalar('CODE', 'コード', 'CHAR', 4, ''),
    scalar('LABEL', '名称', 'CHAR', 30, ''),
  ];
  catalog.keys = [{ type: 'PK', fields: ['GROUP', 'CODE'] }];
  table.references.push({
    id: 'catalog',
    target: catalog.id,
    alias: 'Pick',
    fields: ['GROUP', 'CODE'],
    targetFields: ['GROUP', 'CODE'],
    displayFields: ['LABEL'],
    enforce: false,
    attributes: {},
  });
  form.fields = newFunction(form.id, table, 'XF200').fields;
  form.tabs = [
    { id: 'controls', caption: '状態と候補', attributes: { FutureTab: 'retained' } },
    { id: 'calendar', caption: '日付と数値', attributes: {} },
    { id: 'extra', caption: '連絡先', attributes: {} },
  ];
  for (const item of form.fields) {
    const id = item.source.split('.')[1]!;
    if (['LOCKED', 'STATE', 'EXACT', 'GROUP', 'CODE'].includes(id)) item.tab = 'controls';
    if (['YM', 'FY', 'MS', 'DAY', 'ZERO', 'RATE', 'TIME'].includes(id)) item.tab = 'calendar';
    if (['PHONE', 'ZIP', 'LINK', 'NOTE', 'UNKNOWN'].includes(id)) item.tab = 'extra';
    if (id === 'CODE') {
      item.visible = false;
      item.options = 'HIDDEN';
    }
    if (id === 'NOTE') item.options = 'ROWS(4),WIDTH(420),COMMENT(入力内容は保持されます)';
    if (id === 'PHONE') item.options = 'NO_CAPTION';
    if (id === 'ZIP') item.options = 'HORIZONTAL(4),CAPTION_WIDTH(120)';
  }
  form.fields.push({
    source: 'Pick.LABEL',
    caption: '参照候補',
    options: 'PROMPT_LIST',
    visible: true,
    tab: 'controls',
  });
  document.tables.push(catalog);
  const catalogEdit = newFunction(prefix + '_CatalogEdit', catalog, 'XF200');
  const catalogList = newFunction(prefix + '_CatalogList', catalog, 'XF100');
  catalogList.name = '候補を検索';
  catalogList.attributes = { ParmType: 'COLUMNS', InitialListing: 'T' };
  document.functions.push(catalogEdit, catalogList);
  const search = form.fields.find((item) => item.source.endsWith('.SEARCH'))!;
  search.tab = 'extra';
  search.options = `PROMPT_CALL(${catalogList.id}),PROMPT_CALL_TO_GET(${catalog.id}.LABEL),PROMPT_CALL_TO_GET_TO(${table.id}.SEARCH)`;
  table.scripts.find((script) => script.event === 'BU' && script.phase === 'BR()')!.text += `
    if(${table.id}_TITLE.value==='wait' && instance.getVariant('checks')===2) {
      ${table.id}_UNKNOWN.setVisible(false);
      var input=session.getInputDialog();var confirm=input.addField('確認入力','KANJI');confirm.setValue('確認');
      input.request('入力を確認');
    }
  `;
  return { ...model, catalog, catalogEdit, catalogList };
}

/** Retained invocation owners share the existing four-list XF200 exchange adapter. */
export function addRecordControlPromptOwner(
  model: ReturnType<typeof recordControlsFixture>,
  type: 'XF110' | 'XF310',
) {
  const { catalog, table, form, document } = model;
  table.scripts.find((script) => script.event === 'BU' && script.phase === 'BR()')!.text +=
    `${table.id}_UNKNOWN.setVisible(false);${table.id}_LINK.setEnabled(false);${table.id}_LOCKED.setWarning('保持された警告');`;
  const target = newFunction(catalog.id + '_' + type, catalog, type);
  target.name = type + ' retained prompt';
  target.attributes.InitialListing = 'T';
  if (type === 'XF310') {
    const detail = newTable(catalog.id + '_Details', '候補明細');
    detail.fields = [
      ...catalog.fields.slice(0, 2).map((field) => structuredClone(field)),
      { ...newField('LINE', '行番号'), type: 'INTEGER', nullable: false },
      newField('TEXT', '明細メモ'),
    ];
    detail.keys = [{ type: 'PK', fields: ['GROUP', 'CODE', 'LINE'] }];
    detail.references = [
      {
        id: 'catalog',
        target: catalog.id,
        alias: 'catalog',
        fields: ['GROUP', 'CODE'],
        targetFields: ['GROUP', 'CODE'],
        displayFields: ['LABEL'],
        enforce: true,
        attributes: {},
      },
    ];
    document.tables.push(detail);
    target.details = [newDetail('rows', catalog, detail)];
  }
  target.scripts = [
    {
      id: 'reply',
      name: 'reply',
      event: 'AR',
      phase: type === 'XF110' ? 'AR()' : 'BR()',
      attributes: {},
      text: `var outcome=instance.parmMap.get('OUTCOME');
      if(outcome!=='default') instance.returnMap.put('RETURN_CODE',outcome);
      if(instance.parmMap.get('GROUP')!=='A' || instance.parmMap.get('CODE')!=='1') throw Error('ordered PUT lost');
      instance.returnMap.put('VALUE','returned ${type}');instance.returnMap.put('EMPTY','');
      instance.returnMap.put('NIL',null);instance.returnMap.put('CODE','1');`,
    },
  ];
  document.functions.push(target);
  const search = form.fields.find((item) => item.source.endsWith('.SEARCH'))!;
  search.options = `PROMPT_CALL(${target.id}),PROMPT_CALL_TO_PUT(${table.id}.GROUP;${table.id}.CODE;${table.id}.SEARCH),PROMPT_CALL_TO_PUT_TO(GROUP;CODE;OUTCOME),PROMPT_CALL_TO_GET(VALUE;EMPTY;NIL;CODE),PROMPT_CALL_TO_GET_TO(${table.id}.SEARCH;${table.id}.PHONE;${table.id}.NOTE;${table.id}.CODE)`;
  return target;
}
