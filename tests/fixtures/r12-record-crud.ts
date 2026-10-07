import { newDocument, newTable, newField, newFunction, type ModelScript } from '@xtea/model';

/** Source-event probe definitions, not platform dispatch names. */
export function r12CrudFixture(prefix = 'Crud', allTypes = false) {
  const document = newDocument('runtime', prefix, '単票CRUD');
  const target = newTable(prefix + '_Target', '参照先');
  target.fields = [
    { ...newField('A', '参照番号'), nullable: false, size: 6 },
    { ...newField('B', '参照区分'), nullable: false, size: 6 },
    newField('NAME', '参照名称'),
  ];
  target.keys = [{ type: 'PK', fields: ['A', 'B'] }];
  const table = newTable(prefix + '_Rows', '記録');
  table.fields = [
    { ...newField('ID', '番号'), type: 'CHAR', size: 6, nullable: false },
    { ...newField('LABEL', '名称'), size: 12, nullable: false },
    { ...newField('REF_A', '参照番号'), size: 6 },
    { ...newField('REF_B', '参照区分'), size: 6 },
    { ...newField('EXACT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('PROTECTED', '更新禁止値'), attributes: { NoUpdate: 'T' } },
    { ...newField('TRACE', 'イベント順序'), virtual: true, size: 4000 },
  ];
  if (allTypes)
    table.fields.push(
      { ...newField('SMALL', '小整数'), type: 'SMALLINT', size: 5 },
      { ...newField('INT', '整数'), type: 'INTEGER', size: 10 },
      { ...newField('BIG', '長整数'), type: 'BIGINT', size: 19 },
      { ...newField('NUM', '数値'), type: 'NUMERIC', size: 20, scale: 4 },
      { ...newField('LONG', '長文'), type: 'LONG VARCHAR', size: 300 },
      { ...newField('DAY', '日付'), type: 'DATE' },
      { ...newField('TIME', '時刻'), type: 'TIME' },
      { ...newField('STAMP', '日時'), type: 'TIMESTAMP' },
      { ...newField('BOOL', '真偽値'), type: 'BOOLEAN' },
      { ...newField('FIXED_BIN', '固定バイナリ'), type: 'CHAR FOR BIT DATA', size: 2 },
      { ...newField('BIN', '可変バイナリ'), type: 'VARCHAR FOR BIT DATA', size: 4 },
      { ...newField('LONG_BIN', '長バイナリ'), type: 'LONG VARCHAR FOR BIT DATA', size: 8 },
    );
  table.keys = [
    { type: 'PK', fields: ['ID'] },
    { type: 'SK', fields: ['LABEL'] },
  ];
  table.references = [
    {
      id: 'reference',
      alias: 'lookup',
      target: target.id,
      fields: ['REF_A', 'REF_B'],
      targetFields: ['A', 'B'],
      displayFields: ['NAME'],
      enforce: false,
      attributes: {},
    },
  ];
  const log = newTable(prefix + '_Log', 'イベントの副作用');
  log.fields = [{ ...newField('ID', '番号'), nullable: false }, newField('TEXT', '内容')];
  log.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction(prefix + '_Form', table, 'XF200');
  form.name = 'CRUD単票';
  form.fields.push({
    source: 'lookup.NAME',
    caption: '参照名称',
    options: 'PROMPT_LIST',
    visible: true,
  });
  const seed = newFunction(prefix + '_Seed', target, 'XF200');
  const root = newFunction(prefix + '_Parent', table, 'XF000');
  root.scripts = [
    {
      id: 'call',
      name: '親呼出',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    instance.parmMap.put('ID','A'); instance.parmMap.put('INSTANCE_MODE','EDIT');
    instance.callFunction('${form.id}');
  `,
    },
  ];
  document.tables = [table, target, log];
  document.functions = [form, seed, root];
  document.menus = [{ id: 'main', name: 'メニュー', functions: [form.id, root.id] }];
  const script = (event: string, phase: string, text: string): ModelScript => ({
    id: event + ':' + phase,
    name: event + ':' + phase,
    event,
    phase,
    text,
    attributes: {},
  });
  const probe = (tag: string) => `
    var events=instance.getVariant('events')||[]; events.push('${tag}');
    instance.setVariant('events',events); ${table.id}_TRACE.value=events.join('|');
  `;
  table.scripts = [script('BR', '', probe('BR'))];
  for (const event of ['AR', 'BC', 'BU', 'BD']) {
    for (const phase of ['BR()', 'BR(lookup)', 'AR(lookup)', 'AR()'])
      table.scripts.push(script(event, phase, probe(event + '/' + phase)));
  }
  table.scripts.push(
    script(
      'BC,BU',
      'AR()',
      `
    if (${table.id}_LABEL.value==='reject') ${table.id}_LABEL.setError('名称を修正してください');
    if (${table.id}_LABEL.value==='beforeThrow') throw Error('before write failure');
    if (${table.id}_LABEL.value==='beforeClose') instance.cancelWithMessage('before write closure');
  `,
    ),
  );
  for (const event of ['AC', 'AU', 'AD']) {
    table.scripts.push(
      script(
        event,
        '',
        probe(event) +
          `
      var op=instance.createTableOperator('Insert','${log.id}');
      op.addValue('ID','${event}'); op.addValue('TEXT',${table.id}_LABEL.value); op.execute();
      if (${table.id}_LABEL.value==='afterThrow') throw Error('after write failure');
      if (${table.id}_LABEL.value==='afterError') ${table.id}_LABEL.setError('after write field error');
      if (${table.id}_LABEL.value==='afterClose') instance.cancelWithMessage('after write closure');
    `,
      ),
    );
  }
  table.scripts.push({
    ...script('BR,AR,BC,BU,BD,AC,AU,AD', 'unknown', "throw Error('held rule');"),
    attributes: { Hold: 'T' },
  });
  return {
    document,
    table,
    target,
    log,
    form,
    seed,
    root,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}

export const r12TypedValues = {
  SMALL: '-32768',
  INT: '2147483647',
  BIG: '9223372036854775807',
  NUM: '9999999999999999.9999',
  LONG: '長文',
  DAY: '2024-02-29',
  TIME: '23:59:59',
  STAMP: '2024-02-29 23:59:59.123456789',
  BOOL: 'false',
  FIXED_BIN: 'AAE=',
  BIN: 'AP8=',
  LONG_BIN: 'AAECAwQFBgc=',
};
