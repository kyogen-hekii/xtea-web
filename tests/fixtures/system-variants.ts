import { newDocument, newField, newFunction, newTable } from '@xtea/model';

export function systemVariantsFixture(prefix = 'Settings') {
  const document = newDocument('runtime', prefix, 'システム変数');
  const table = newTable(prefix + '_control', '変数');
  table.fields = ['IDVARIANT', 'TXNAME', 'TXTYPE', 'TXVALUE'].map((id) => ({
    ...newField(id, id),
    type: 'CHAR' as const,
    size: id === 'TXVALUE' ? 200 : 40,
    nullable: false,
  }));
  table.keys = [{ type: 'PK', fields: ['IDVARIANT'] }];
  document.tables.push(table);
  document.functions.push(newFunction(prefix + '_edit', table, 'XF200'));
  document.attributes.VariantsTable = table.id;
  return {
    document,
    table,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
