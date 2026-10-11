import { newField, newFunction } from '@xtea/model';
import { headerDetailFixture } from './header-detail';

export function computedQueryFixture(prefix = 'QUERY') {
  const definition = headerDetailFixture(prefix);
  const doc = definition.documents[0]!;
  const parent = doc.tables[0]!;
  const task = doc.tables[1]!;
  parent.fields.push({ ...newField('COMPUTED', '関連先の計算結果'), virtual: true });
  task.fields.push(
    { ...newField('STATE', '計算した状態'), virtual: true },
    { ...newField('RANK', '計算した順番'), type: 'INTEGER', size: 6, virtual: true },
    { ...newField('EXACT', '計算した金額'), type: 'DECIMAL', size: 20, scale: 2, virtual: true },
  );
  task.scripts = [
    {
      id: 'reference',
      name: '',
      event: 'AR',
      phase: 'AR(project)',
      attributes: {},
      text: 'project_COMPUTED.value = project_TITLE.value.toUpperCase();',
    },
    {
      id: 'calculate',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${task.id}_STATE.value = Number(${task.id}_SEQ.value) >= 30 ? '対象' : '対象外';
        ${task.id}_RANK.value = 100 - Number(${task.id}_SEQ.value);
        // The field getter is a source Double; use a raw operator read when the
        // fixture intentionally tests exact twenty-digit query values, not arithmetic.
        var exactRows=instance.getVariant('exactQueryRows');
        if(!exactRows) {
          exactRows={};var exactRead=instance.createTableOperator('Select','${task.id}');
          while(exactRead.next()) exactRows[JSON.stringify([String(exactRead.getValueOf('YEAR')),String(exactRead.getValueOf('OWNER')).trim(),String(exactRead.getValueOf('SEQ'))])]=exactRead.getValueOf('COST').toString();
          instance.setVariant('exactQueryRows',exactRows);
        }
        ${task.id}_EXACT.value = exactRows[JSON.stringify([String(${task.id}_YEAR.value),String(${task.id}_OWNER.value).trim(),String(${task.id}_SEQ.value)])];`,
    },
  ];
  const list = newFunction(prefix + '_COMPUTED', task, 'XF100');
  list.name = '計算結果の検索';
  list.filters = [
    { source: task.id + '.STATE', caption: '状態', options: 'EQ,VALUE(対象)', visible: true },
    { source: task.id + '.STATE', caption: 'または', options: 'EQ', visible: true },
    { source: task.id + '.SEQ', caption: '番号下限', options: 'GE', visible: true },
    { source: 'project.COMPUTED', caption: 'プロジェクト', options: 'SCAN', visible: true },
    { source: task.id + '.EXACT', caption: '金額下限', options: 'GE', visible: true },
    { source: task.id + '.LABEL', caption: '名称', options: 'SCAN', visible: true },
  ];
  list.attributes.OrderBy = task.id + '.RANK(D)';
  const detail = doc.functions[1]!.details[0]!;
  detail.filters = structuredClone(list.filters);
  detail.columns = structuredClone(list.columns);
  detail.attributes.OrderBy = list.attributes.OrderBy;
  doc.functions.push(list);
  return definition;
}
