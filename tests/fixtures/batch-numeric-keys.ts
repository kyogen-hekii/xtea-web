import { newFunction } from '@xtea/model';
import { batchGroupingFixture } from './batch-grouping';

/** Shared unit/browser content, not a special runtime policy. */
export function batchNumericKeysFixture(
  values: (string | null)[],
  type: 'INTEGER' | 'DECIMAL' | 'DOUBLE' = 'DECIMAL',
) {
  const f = batchGroupingFixture('NumericKeys');
  for (const table of [f.table, f.header]) {
    const group = table.fields.find((field) => field.id === 'GROUP')!;
    Object.assign(group, {
      type,
      size: type === 'INTEGER' ? 8 : 31,
      scale: type === 'DECIMAL' ? 15 : 0,
      nullable: true,
    });
  }
  f.table.references = f.table.references.filter((ref) => ref.target === f.header.id);
  f.header.references = [];
  f.batch.columns = f.batch.columns.filter((field) => !field.source.startsWith('category.'));
  f.batch.filters = [];
  f.batch.scripts = [];
  f.header.scripts = [
    {
      id: 'batch-initialize',
      name: 'batch-initialize',
      event: 'BC',
      phase: 'AR()',
      attributes: {},
      text: `${f.header.id}_COMMENT.value='numeric';instance.returnMap.put('BC_CALLS',(instance.returnMap.get('BC_CALLS')||0)+1);`,
    },
  ];
  f.table.scripts = [
    {
      id: 'detail-entry',
      name: 'detail-entry',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: "instance.returnMap.put('BU_CALLS',(instance.returnMap.get('BU_CALLS')||0)+1);",
    },
    {
      id: 'update-order',
      name: 'update-order',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `instance.returnMap.put('ORDER',(instance.returnMap.get('ORDER')||'')+${f.table.id}_ID.value+',');`,
    },
  ];
  f.follow.scripts[0]!.text = "instance.returnMap.put('MARKER','executed');";
  const numbers = f.seed.scripts[0]!.text.slice(f.seed.scripts[0]!.text.indexOf('var n='));
  f.seed.scripts[0]!.text =
    values
      .map(
        (value, index) =>
          `var row=instance.createTableOperator('Insert','${f.table.id}');row.setValueOf('TENANT','2026');row.setValueOf('ID',${index + 1});row.setValueOf('GROUP',${JSON.stringify(value)});row.setValueOf('COUNT',1);row.execute();`,
      )
      .join('\n') +
    'instance.commit();' +
    numbers;
  return f;
}

/** Native setter origin/sign must survive the raw persistence snapshot. */
export function batchSetterKeysFixture(
  assignment: 'negative-zero' | 'null' | 'empty',
  readNull = false,
  late = false,
) {
  const f = batchNumericKeysFixture(readNull ? [null, null] : ['0', '0']);
  const value = assignment === 'negative-zero' ? "'-0.0'" : assignment === 'empty' ? "''" : 'null';
  f.table.scripts.push({
    id: 'set-group-key',
    name: 'set-group-key',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if(${f.table.id}_ID.value===1){${late ? "if(instance.getVariant('setterEntered'))" : ''}${f.table.id}_GROUP.setValue(${value});instance.setVariant('setterEntered',true);}`,
  });
  if (assignment === 'empty')
    f.table.scripts.push({
      id: 'after-empty',
      name: 'after-empty',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `if(${f.table.id}_ID.getValue()===1 && ${f.table.id}_GROUP.getValue()!=='')throw Error('AU saw SQL zero instead of native empty');`,
    });
  // One real successor effect per generated key; duplicate calls fail the PK.
  f.follow.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${f.groups.id}');op.setValueOf('TENANT','2026');op.setValueOf('CODE',String(instance.parmMap.get('ID')));op.setValueOf('NAME','successor');op.execute();`;
  const calls = newFunction(f.document.id + '_Successors', f.groups, 'XF100');
  f.document.functions.push(calls);
  return { ...f, calls };
}
