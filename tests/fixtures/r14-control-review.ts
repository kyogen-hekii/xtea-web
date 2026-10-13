import { newDocument, newTable, newField, newFunction } from '@xtea/model';

/** Source-backed RV-04/05/06 controls, independent of the retained-call fixtures. */
export function recordControlReviewFixture(prefix = 'ReviewControls') {
  const document = newDocument('runtime', prefix, '共有入力の回帰');
  const table = newTable(prefix + '_Rows', '入力の記録');
  const field = (id: string, name: string, options = '', noUpdate = false, virtual = false) => ({
    ...newField(id, name),
    type: 'CHAR',
    size: 40,
    virtual,
    attributes: { TypeOptions: options, ...(noUpdate ? { NoUpdate: 'T' } : {}) },
  });
  table.fields = [
    { ...field('ID', '番号', '', true), nullable: false },
    field('CALL', '更新不可プロンプト', '', true),
    field('LIST', '更新不可リスト', 'VALUES(one;two)', true),
    field('PLAIN', '通常更新不可', '', true),
    field('KCODE', '区分プロンプト', 'KUBUN(STATUS)', true),
    field('OTHER_CODE', '別の区分プロンプト', 'KUBUN(STATUS)'),
    field('RULELOCK', 'ルール保護プロンプト', '', true),
    field('DISABLED', '無効プロンプト', '', true),
    field('VINPUT', '入力補助', 'VIRTUAL', false, true),
    field('VLOCK', '仮想保護値', 'VIRTUAL', false, true),
    field('CALC', '計算結果'),
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const codes = newTable(prefix + '_Codes', '区分');
  codes.fields = [
    { ...newField('IDUSERKUBUN', '区分ID'), type: 'CHAR', size: 16, nullable: false },
    { ...newField('KBUSERKUBUN', 'コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TXUSERKUBUN', '表示名'), nullable: false },
    { ...newField('SQLIST', '順序'), type: 'INTEGER', nullable: false },
  ];
  codes.keys = [{ type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
  document.attributes.UserVariantsTable = codes.id;
  table.scripts = [
    {
      id: 'read',
      name: '',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `${table.id}_VINPUT.value='initial helper';
      instance.setVariant('helper',{field:${table.id}_VINPUT,old:${table.id}_VINPUT.oldValue});`,
    },
    {
      id: 'calculate',
      name: '',
      event: 'BC,BU',
      phase: 'BR()',
      attributes: {},
      text: `var held=instance.getVariant('helper');
      if(held && (held.field!==${table.id}_VINPUT || held.old!==${table.id}_VINPUT.oldValue)) throw Error('virtual identity/oldValue lost');
      ${table.id}_RULELOCK.setEditable(false);${table.id}_DISABLED.setEnabled(false);
      ${table.id}_VLOCK.value='rule-owned';${table.id}_VLOCK.setEditable(false);
      ${table.id}_CALC.value='calc:'+${table.id}_VINPUT.value;
      if(${table.id}_VINPUT.value==='reject') ${table.id}_VINPUT.setError('入力補助を修正してください');`,
    },
  ];
  const form = newFunction(prefix + '_Form', table, 'XF200');
  form.name = '共有入力の確認';
  form.tabs = [
    { id: 'controls', caption: '候補', attributes: {} },
    { id: 'helper', caption: '計算補助', attributes: {} },
  ];
  const child = newFunction(prefix + '_Prompt', table, 'XF000');
  child.scripts = [
    {
      id: 'reply',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `var dialog=session.getInputDialog();var selected=dialog.addField('返却値','ALPHA',0,'reply');
      selected.setValue(instance.parmMap.get('INPUT')==='A'?'B':'child value');
      var accepted=dialog.request('共有プロンプト');
      instance.returnMap.put('RETURN_CODE',accepted===-1?'99':'00');instance.returnMap.put('VALUE',selected.getValue());`,
    },
  ];
  for (const item of form.fields) {
    const id = item.source.split('.')[1]!;
    if (['ID', 'CALL', 'KCODE', 'OTHER_CODE', 'RULELOCK', 'DISABLED'].includes(id))
      item.options = `PROMPT_CALL(${child.id}),PROMPT_CALL_TO_PUT(${item.source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${item.source})`;
    if (id === 'LIST') item.options = 'PROMPT_LIST';
    if (!['ID', 'PLAIN'].includes(id))
      item.tab = id.startsWith('V') || id === 'CALC' ? 'helper' : 'controls';
  }
  const seed = newFunction(prefix + '_Seed', table, 'XF200');
  const codeEdit = newFunction(prefix + '_CodesEdit', codes, 'XF200');
  document.tables = [table, codes];
  document.functions = [form, child, seed, codeEdit];
  document.menus = [{ id: 'main', name: 'メニュー', functions: [form.id] }];
  return {
    document,
    table,
    codes,
    form,
    child,
    seed,
    codeEdit,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    seedValues: {
      ID: 'A',
      CALL: 'before',
      LIST: 'one',
      PLAIN: 'protected',
      KCODE: 'A',
      OTHER_CODE: 'A',
      RULELOCK: 'locked',
      DISABLED: 'disabled',
    },
  };
}
