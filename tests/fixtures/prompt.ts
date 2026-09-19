import { newFunction } from '@xtea/model';
import { headerDetailFixture } from './header-detail';

export function promptFixture(prefix = 'LOOKUP') {
  const definition = headerDetailFixture(prefix);
  const document = definition.documents[0]!;
  const project = document.tables[0]!;
  const task = document.tables[1]!;
  const lookup = newFunction(prefix + '_SELECT', project, 'XF100');
  lookup.name = 'プロジェクトの選択';
  lookup.attributes = { ParmType: 'COLUMNS', FixedWhere: "CODE <> 'EXCLUDE'", OrderBy: 'CODE' };
  lookup.columns[0]!.visible = false;
  lookup.filters = [
    { source: project.id + '.TENANT', caption: '対象年度', options: 'NON_EDITABLE', visible: true },
    { source: project.id + '.TITLE', caption: '候補名', options: 'SCAN', visible: true },
  ];
  document.functions.push(lookup);
  const formOptions = `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${task.id}.YEAR),PROMPT_CALL_TO_PUT_TO(${project.id}.TENANT),PROMPT_CALL_TO_GET(${project.id}.TENANT;${project.id}.CODE;${project.id}.TITLE;${project.id}.TITLE),PROMPT_CALL_TO_GET_TO(${task.id}.YEAR;${task.id}.OWNER;${task.id}.LABEL;project.TITLE)`;
  const form = document.functions.find((fn) => fn.id === prefix + '_TASK_EDIT')!;
  form.fields.find((field) => field.source === task.id + '.OWNER')!.options = formOptions;
  form.fields.push({
    source: 'project.TITLE',
    caption: '関連名',
    options: 'NO_EDIT',
    visible: true,
  });
  const list = document.functions[0]!;
  list.filters = [
    { source: project.id + '.TENANT', caption: '対象年度', options: 'VALUE(2026)', visible: true },
    {
      source: project.id + '.CODE',
      caption: '選択コード',
      options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${project.id}.TENANT),PROMPT_CALL_TO_PUT_TO(${project.id}.TENANT),PROMPT_CALL_TO_GET(${project.id}.CODE),PROMPT_CALL_TO_GET_TO(${project.id}.CODE)`,
      visible: true,
    },
  ];
  for (const type of ['XF300', 'XF310']) {
    const fn = document.functions.find((fn) => fn.type === type)!;
    const detail = fn.details[0]!;
    if (type === 'XF300')
      detail.filters = [
        {
          source: task.id + '.YEAR',
          caption: '年度',
          options: 'HIDDEN,VALUE(2026)',
          visible: false,
        },
        {
          source: task.id + '.LABEL',
          caption: '作業名',
          options: `PROMPT_CALL(${lookup.id}),PROMPT_CALL_TO_PUT(${task.id}.YEAR),PROMPT_CALL_TO_PUT_TO(${project.id}.TENANT),PROMPT_CALL_TO_GET(${project.id}.TITLE),PROMPT_CALL_TO_GET_TO(${task.id}.LABEL)`,
          visible: true,
        },
      ];
    else detail.columns.find((field) => field.source === task.id + '.LABEL')!.options = formOptions;
  }
  return definition;
}
