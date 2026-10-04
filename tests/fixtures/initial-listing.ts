import { newFunction } from '@xtea/model';
import { multiRowFixture } from './multi-row';

/** An editable search and a read rule with observable writes; never production-specific. */
export function initialListingFixture(prefix = 'InitialListing', count = 3) {
  const f = multiRowFixture(prefix, count);
  f.selection.filters = [
    { source: f.table.id + '.LABEL', caption: '対象名', options: 'SCAN', visible: true },
  ];
  f.selection.scripts = [
    {
      id: 'read',
      name: 'read',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `if (Number(${f.table.id}_ID.value) === 1) {
      var op = instance.createTableOperator('Update', '${f.table.id}');
      op.addKeyValue('ID', 1); op.setValueOf('LABEL', 'read'); op.execute();
    }`,
    },
  ];
  const observer = newFunction(prefix + '_Observer', f.table, 'XF100');
  observer.filters = structuredClone(f.selection.filters);
  f.document.functions.push(observer);
  return { ...f, observer };
}
