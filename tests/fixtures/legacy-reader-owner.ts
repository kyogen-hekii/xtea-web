import { newField, type ModelDocument } from '@xtea/model';

/** Unit-only setup: old synthetic exporter fixtures predated the originals' required
 * subsystem owner. Make positive fixtures complete; negative reader tests use the API directly. */
export function withNativeReaderOwner(input: ModelDocument): ModelDocument {
  const document = structuredClone(input);
  if (!document.tables.length && !document.functions.length) return document;
  const id = document.groups[0]?.id ?? (document.kind === 'design' ? '1' : 'export-owner');
  if (!document.groups.length) document.groups.push({ id, name: 'Export fixture application' });
  for (const owner of [...document.tables, ...document.functions])
    if (!owner.group) owner.group = id;
  if (document.kind === 'design') {
    const entries = document.nativeDefinitions!.entries;
    let type = entries.find((entry) => entry.kind === 'TableType');
    if (!type) {
      type = {
        id: 'fixture-table-type',
        kind: 'TableType',
        parentId: '$system',
        attributes: { ID: '987654', Name: 'Fixture type' },
      };
      entries.push(type);
    }
    for (const table of document.tables) {
      table.attributes.TableTypeID ||= type.attributes.ID!;
      if (!table.fields.length) table.fields.push(newField('fixture-key', 'Fixture identifier'));
      if (!table.keys.length)
        table.keys.push({ id: 'fixture-key', type: 'PK', fields: [table.fields[0]!.id] });
    }
    for (const relation of document.relationships) {
      relation.attributes.TableKey1ID ||=
        document.tables.find((table) => table.id === relation.from)?.keys[0]?.id ?? '';
      relation.attributes.TableKey2ID ||=
        document.tables.find((table) => table.id === relation.to)?.keys[0]?.id ?? '';
    }
  }
  return document;
}
