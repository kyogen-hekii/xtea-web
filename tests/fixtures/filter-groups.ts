import { newField, newFunction, type ScreenField } from '@xtea/model';
import { headerDetailFixture } from './header-detail';

export function filterGroupsFixture(prefix = 'FILTER') {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const header = document.tables[0]!;
  const table = document.tables[1]!;
  table.fields.find((field) => field.id === 'LABEL')!.nullable = true;
  table.fields.push(
    { ...newField('DAY', '日付'), type: 'DATE', size: 10 },
    { ...newField('STAMP', '日時'), type: 'TIMESTAMP', size: 26 },
    { ...newField('INPUT', '反映値'), virtual: true },
    { ...newField('TRACE', 'イベント順序'), virtual: true, size: 500 },
  );
  header.fields.push({ ...newField('ECHO', '参照反映値'), virtual: true });
  table.scripts = [
    {
      id: 'primary',
      name: '',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `${table.id}_TRACE.value = 'primary:' + (${table.id}_INPUT.value || 'blank');`,
    },
    {
      id: 'refer',
      name: '',
      event: 'AR',
      phase: 'AR(project)',
      attributes: {},
      text: `${table.id}_TRACE.value += '|refer:' + ${table.id}_INPUT.value;
        project_ECHO.value = 'rule';`,
    },
    {
      id: 'terminal',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${table.id}_TRACE.value += '|terminal:' + ${table.id}_INPUT.value + ':' + project_ECHO.value;
        ${table.id}_INPUT.value = 'terminal rule';`,
    },
  ];
  const filter = (field: string, caption: string, options = ''): ScreenField => ({
    source: field.includes('.') ? field : table.id + '.' + field,
    caption,
    options,
    visible: true,
  });
  document.functions
    .find((fn) => fn.id === prefix + '_TASK_EDIT')!
    .fields.push(filter('DAY', '日付'), filter('STAMP', '日時'));
  const list = newFunction(prefix + '_FILTERS', table, 'XF100');
  list.name = '条件グループ';
  list.attributes.InitialListing = 'T';
  list.attributes.FixedWhere = 'SEQ >= 1';
  list.filters = [
    filter('LABEL', '名称A', 'EQ'),
    filter('DAY', '日付（空の条件）', 'EQ'),
    filter('LABEL', '名称B', 'EQ'),
    filter('COST', '下限', 'IGNORE_IF_ZERO,GE'),
    filter('INPUT', '反映', 'REFLECT,EQ'),
    filter('project.ECHO', '参照反映', 'REFLECT'),
    filter('project.TITLE', '参照名', 'SCAN'),
  ];
  list.columns.push(filter('project.ECHO', '参照反映値'));
  const inquiry = document.functions[1]!;
  const detail = inquiry.details[0]!;
  detail.filters = structuredClone(list.filters);
  detail.columns = structuredClone(list.columns);
  detail.attributes.InitialListing = 'T';
  detail.attributes.FixedWhere = list.attributes.FixedWhere;
  // Also exercise the already implemented XF310 aggregate owner.
  document.functions.find((fn) => fn.type === 'XF310')!.details[0] = structuredClone(detail);
  document.functions.push(list);
  const root = newFunction(prefix + '_START', table, 'XF000');
  root.table = '';
  root.scripts = [
    {
      id: 'call',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${list.id}');`,
    },
  ];
  document.functions.push(root);
  return { definition, document, header, table, list, inquiry, detail, root, filter };
}

/** Same canonical filters with the newly available XF110 owning runtime. */
export function batchFilterGroupsFixture(prefix = 'BATCHFILTER') {
  const f = filterGroupsFixture(prefix);
  f.list.type = 'XF110';
  f.list.buttons = newFunction(f.list.id, f.table, 'XF110').buttons;
  f.list.name = '一括条件グループ';
  f.table.fields.push({ ...newField('ENTRY', '編集開始値'), virtual: true });
  f.list.columns.push(f.filter('ENTRY', '編集開始値'));
  f.table.scripts.push({
    id: 'edit-entry',
    name: '',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: `${f.table.id}_ENTRY.value = 'edit:' + (${f.table.id}_INPUT.value || 'blank') + ':' + (${f.table.id}_LABEL.value || 'blank');`,
  });
  return f;
}
