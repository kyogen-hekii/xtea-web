import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
} from '@xtea/model';

export function sessionFixture(prefix = 'AGENDA'): ApplicationDefinition {
  const document = newDocument('runtime', prefix, 'セッション付き予定帳');
  const table = newTable(prefix + '_ENTRY', '予定');
  table.fields = [
    { ...newField('ID', '番号'), nullable: false, type: 'CHAR', size: 8 },
    { ...newField('DAY', '予定日'), type: 'DATE', size: 10, nullable: false },
    { ...newField('NOTE', 'メモ'), size: 1000 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const list = newFunction(prefix + '_LIST', table, 'XF100');
  list.filters = [
    {
      source: table.id + '.DAY',
      caption: '開始日',
      options: 'GE,VALUE(SESSION_ATTRIBUTE:Cutoff)',
      visible: true,
    },
  ];
  document.tables = [table];
  document.functions = [list, newFunction(prefix + '_EDIT', table, 'XF200')];
  document.scripts = [
    {
      id: 'startup',
      name: '開始時の初期化',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: `
    session.setAttribute('Cutoff', session.getOffsetDate('2028-02-28', 1, 0));
    session.setAttribute('Reads', '0');
    session.setAttribute('Starts', Number(session.getAttribute('Starts') || 0) + 1);
    session.setAttribute('Started', session.getTimeStamp());
    session.setAttribute('Identity', session.sessionID);
  `,
    },
  ];
  table.scripts = [
    {
      id: 'read',
      name: '読取回数',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    session.setAttribute('Reads', Number(session.getAttribute('Reads')) + 1);
    if (${table.id}_NOTE.value === '読取失敗') throw new Error('読取を取り消し');
  `,
    },
    {
      id: 'write',
      name: '保存検証',
      event: 'AC',
      phase: '',
      attributes: {},
      text: `
    session.setAttribute('LastWrite', ${table.id}_ID.value);
    if (${table.id}_NOTE.value === '保存失敗') throw new Error('保存を取り消し');
  `,
    },
  ];
  return { formatVersion: 2, documents: [document], mappings: [] };
}
