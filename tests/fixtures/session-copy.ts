import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

export function sessionCopyFixture(prefix = 'TRANSFER') {
  const document = newDocument('runtime', prefix, 'Session table copy');
  const source = newTable(prefix + '_IN', '入力');
  const target = newTable(prefix + '_OUT', '出力');
  const setup = (table: typeof source) => {
    table.fields = [
      { ...newField('ID', '番号'), type: 'INTEGER', size: 10, nullable: false },
      { ...newField('CAT', '種類'), type: 'CHAR', size: 5, nullable: false },
      { ...newField('LABEL', '名称'), size: 30 },
    ];
    table.keys = [{ type: 'PK', fields: ['ID', 'CAT'] }];
  };
  setup(source);
  setup(target);
  target.fields.push(newField('EXTRA', '追加'));
  const input = newFunction(prefix + '_INPUT', source, 'XF200');
  const output = newFunction(prefix + '_OUTPUT', target, 'XF200');
  const run = newFunction(prefix + '_RUN', source, 'XF000');
  run.name = '表を複写';
  run.scripts = [
    {
      id: 'copy',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var parms=instance.parmMap, mode=parms.get('MODE') || 'MERGE';
    var n=session.copyTableRecords('${source.id}','${target.id}',mode,Number(parms.get('COUNT')||0),parms.get('EACH')==='T');
    instance.returnMap.put('COPIED',n);
    if(parms.get('END')==='commit' && n>=0) instance.commit();
    if(parms.get('END')==='rollback') instance.rollback();
    var size=session.getFieldSize('${source.id}','LABEL');
    if(typeof size!=='string') throw Error('size must be String');
    instance.returnMap.put('SIZE',size);
    session.setAttribute('CopyResult',[n, session.getTableName('${target.id}'), size].join('|'));
  `,
    },
  ];
  document.tables = [source, target];
  document.functions = [input, output, run];
  const definition: ApplicationDefinition = {
    formatVersion: 2,
    documents: [document],
    mappings: [],
  };
  return { definition, document, source, target, input, output, run };
}
