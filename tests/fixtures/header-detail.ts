import {
  newDocument,
  newTable,
  newField,
  newFunction,
  newDetail,
  type ApplicationDefinition,
} from '@xtea/model';

export function headerDetailFixture(prefix = 'PLAN'): ApplicationDefinition {
  const document = newDocument('runtime', prefix, 'プロジェクトと作業');
  const header = newTable(prefix + '_PROJECT', 'プロジェクト');
  header.fields = [
    { ...newField('TENANT', '年度'), type: 'INTEGER', size: 4, nullable: false },
    { ...newField('CODE', 'コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TITLE', 'プロジェクト名'), nullable: false },
  ];
  header.keys = [{ type: 'PK', fields: ['TENANT', 'CODE'] }];
  const detail = newTable(prefix + '_TASK', '作業');
  detail.fields = [
    { ...newField('YEAR', '所属年度'), type: 'INTEGER', size: 4, nullable: false },
    { ...newField('OWNER', '所属コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('SEQ', '作業番号'), type: 'INTEGER', size: 6, nullable: false },
    { ...newField('LABEL', '作業名'), nullable: false },
    { ...newField('COST', '費用'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  detail.keys = [{ type: 'PK', fields: ['YEAR', 'OWNER', 'SEQ'] }];
  detail.references = [
    {
      id: 'owner',
      target: header.id,
      alias: 'project',
      fields: ['YEAR', 'OWNER'],
      targetFields: ['TENANT', 'CODE'],
      displayFields: ['TITLE'],
      enforce: true,
      attributes: {},
    },
  ];
  const note = newTable(prefix + '_NOTE', 'メモ');
  note.fields = [
    { ...newField('DAY', '日付'), type: 'DATE', size: 10, nullable: false },
    { ...newField('REF', '対象コード'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('TEXT', 'メモ'), size: 500 },
  ];
  note.keys = [{ type: 'PK', fields: ['DAY'] }];
  const inquiry = newFunction(prefix + '_INQUIRY', header, 'XF300');
  inquiry.name = 'プロジェクトの詳細';
  inquiry.attributes.HeaderFunction = prefix + '_PROJECT_EDIT';
  inquiry.details = [
    newDetail('tasks', header, detail),
    { ...newDetail('notes', header, note), headerFields: ['CODE'], keyFields: ['REF', 'DAY'] },
  ];
  inquiry.details[0]!.attributes.DetailFunction = prefix + '_TASK_EDIT';
  inquiry.details[0]!.buttons = [
    { caption: '見出しを編集', action: 'HEADER' },
    { caption: '作業を追加', action: 'ADD' },
  ];
  inquiry.details[0]!.columns.push({
    source: 'project.TITLE',
    caption: '関連プロジェクト',
    options: '',
    visible: true,
  });
  const list = newFunction(prefix + '_LIST', header, 'XF100');
  list.name = 'プロジェクト一覧';
  list.attributes.DetailFunction = inquiry.id;
  document.tables = [header, detail, note];
  document.functions = [
    list,
    inquiry,
    newFunction(prefix + '_PROJECT_EDIT', header, 'XF200'),
    newFunction(prefix + '_TASK_EDIT', detail, 'XF200'),
    newFunction(prefix + '_NOTE_EDIT', note, 'XF200'),
  ];
  const edit = structuredClone(inquiry);
  edit.id = prefix + '_BATCH';
  edit.name = 'プロジェクトと作業を一括編集';
  edit.type = 'XF310';
  edit.details = [structuredClone(inquiry.details[0]!)];
  edit.details[0]!.buttons = [];
  edit.buttons = [
    { caption: '保存する', action: 'UPDATE' },
    { caption: '行を追加', action: 'ADD_ROW' },
  ];
  document.functions.push(edit);
  return { formatVersion: 2, documents: [document], mappings: [] };
}
