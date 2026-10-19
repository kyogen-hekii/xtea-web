import { newField, newFunction } from '@xtea/model';
import { filterGroupsFixture } from './filter-groups';

export function floatingFilterFixture(prefix = 'FloatingFilters', type = 'FLOAT', owner = 'XF100') {
  const f = filterGroupsFixture(prefix);
  const input = f.table.fields.find((field) => field.id === 'INPUT')!;
  input.type = type;
  f.table.fields.push({ ...newField('CALC', 'Calculated number'), type, virtual: true });
  f.list.type = owner;
  if (owner === 'XF110') f.list.buttons = newFunction(f.list.id, f.table, 'XF110').buttons;
  f.list.attributes.OrderBy = f.table.id + '.CALC(D)';
  f.list.filters = [
    f.filter('CALC', 'GE', 'GE'),
    f.filter('CALC', 'LE', 'LE'),
    // Terminal readiness must remain independent from the REFLECT setter.
    f.filter('INPUT', 'Before REFLECT', 'EQ,VALUE(99)'),
    f.filter('INPUT', 'Float reflection', 'REFLECT,VALUE(1.25)'),
    f.filter('project.TITLE', 'Parent', 'EQ,VALUE(Alpha Plan)'),
    f.filter('CALC', 'EQ one', 'EQ'),
    f.filter('CALC', 'EQ two', 'EQ'),
    f.filter('CALC', 'NE', 'NE'),
    f.filter('CALC', 'GT', 'GT'),
    f.filter('CALC', 'LT', 'LT'),
  ];
  f.list.columns.push(f.filter('CALC', 'Calculated number'));
  f.table.scripts = [
    {
      id: 'float-primary',
      name: '',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `${f.table.id}_CALC.setValue((${f.table.id}_SEQ.getValue()-33)/4);
        ${f.table.id}_TRACE.setValue('primary:'+${f.table.id}_INPUT.getValue());`,
    },
    {
      id: 'float-reference',
      name: '',
      event: 'AR',
      phase: 'AR(project)',
      attributes: {},
      text: `${f.table.id}_TRACE.setValue(${f.table.id}_TRACE.getValue()+'|refer:'+${f.table.id}_INPUT.getValue());`,
    },
    {
      id: 'float-terminal',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `${f.table.id}_TRACE.setValue(${f.table.id}_TRACE.getValue()+'|terminal:'+${f.table.id}_INPUT.getValue());
        ${f.table.id}_INPUT.setValue(99);`,
    },
  ];
  return f;
}
