import type { DatabaseSync } from 'node:sqlite';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
  type Definition,
  type Project,
} from '@xtea/model';
import { hasTable, quoteIdentifier } from './application-store';

/** Read the prototype's declared schema and physical columns; never dispatch on an application ID. */
export function applicationFromV1(
  db: DatabaseSync,
  definition: Definition,
  project: Project,
): ApplicationDefinition {
  const document = newDocument('runtime', project.id, project.name);
  document.tables = definition.tables.map((old, index) => {
    const columns = hasTable(db, old.id)
      ? db.prepare('PRAGMA table_info(' + quoteIdentifier(old.id) + ')').all()
      : [];
    const physicalId = (id: string) =>
      columns.some((column) => column.name === id)
        ? id
        : id.replace(/[A-Z]/g, (char) => '_' + char.toLowerCase());
    const table = newTable(old.id, old.name, index);
    table.fields = old.fields.map((field) => ({
      ...newField(physicalId(field.id), field.name),
      size: field.maxLength,
      nullable: !field.required,
    }));
    table.keys = [
      {
        type: 'PK',
        fields: old.fields
          .filter((field) => field.role === 'key')
          .map((field) => physicalId(field.id)),
      },
    ];
    table.references = old.fields
      .filter((field) => field.role === 'reference')
      .map((field) => ({
        id: field.id,
        target: old.id,
        alias: 'parent',
        fields: [physicalId(field.id)],
        targetFields: table.keys[0]!.fields,
        displayFields: [],
        enforce: true,
        attributes: { Acyclic: 'true' },
      }));
    table.attributes.UpdateCounter = '*NONE';
    return table;
  });
  document.functions = document.tables.flatMap((table) => [
    newFunction(table.id + '_list', table, 'XF100'),
    newFunction(table.id + '_form', table, 'XF200'),
  ]);
  return { formatVersion: 2, documents: [document], mappings: [] };
}
