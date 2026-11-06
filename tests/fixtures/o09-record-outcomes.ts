import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';

/** Authored method-probe inputs, not an imported sample or a production dispatch key. */
export function o09RecordOutcomes(prefix: string, composite = false, insert = false) {
  const document = newDocument('runtime', prefix, 'O09 record outcome definition');
  const table = newTable(prefix + '_Items', 'Items');
  table.fields = [
    { ...newField('ID', 'Key'), nullable: false, size: 20 },
    ...(composite ? [{ ...newField('PART', 'Part'), type: 'INTEGER', nullable: false }] : []),
    { ...newField('LABEL', 'Label'), size: 40 },
  ];
  table.keys = [{ type: 'PK', fields: composite ? ['ID', 'PART'] : ['ID'] }];
  const pending = newTable(prefix + '_Pending', 'Caller work');
  pending.fields = [{ ...newField('ID', 'Key'), type: 'INTEGER', nullable: false }];
  pending.keys = [{ type: 'PK', fields: ['ID'] }];
  const script = (event: string, phase: string, text: string): ModelScript => ({
    id: event + phase,
    name: event,
    event,
    phase,
    attributes: {},
    text,
  });
  table.scripts = [
    script(
      insert ? 'BC' : 'BU',
      'AR()',
      `if(instance.parmMap.get('reject')) ${table.id}_LABEL.setError('Injected validator rejection');`,
    ),
  ];
  const form = newFunction(prefix + '_Form', table, 'XF200');
  const root = newFunction(prefix + '_Root', table, 'XF000');
  root.table = '';
  root.scripts = [
    script(
      'execute',
      '',
      `var p=instance.createTableOperator('Insert','${pending.id}');p.setValueOf('ID',7);p.execute();
      ${insert ? '' : "instance.parmMap.put('INSTANCE_MODE','EDIT');"}
      ${insert ? '' : "instance.parmMap.put('ID','A');"}
      ${composite ? "instance.parmMap.put('PART',1);" : ''}
      instance.callFunction('${form.id}');instance.rollback();`,
    ),
  ];
  document.tables = [table, pending];
  document.functions = [root, form];
  document.menus = [{ id: 'entry', name: 'Entry', functions: [root.id, form.id] }];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    pending,
    form,
    root,
    key: { ID: 'A', ...(composite ? { PART: '1' } : {}) },
  };
}
