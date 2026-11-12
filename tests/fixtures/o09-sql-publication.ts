import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
export function o09SqlPublication(imported: boolean) {
  const prefix = imported ? 'ImportedPublication' : 'AuthoredPublication',
    document = newDocument('runtime', prefix, 'SQL/publication audit');
  const table = newTable(prefix + '_Rows', 'Rows');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('LABEL', 'Label'), type: 'VARCHAR', size: 50 },
    {
      ...newField('V', 'Default value'),
      type: 'DATE',
      size: 10,
      attributes: { Default: 'DATE(7)' },
    },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction(prefix + '_Form', table, 'XF200');
  document.tables = [table];
  document.functions = [form];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: prefix,
          files: [
            {
              name: 'publication.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
        );
      })()
    : { formatVersion: 2 as const, documents: [document], mappings: [] };
  const live = definition.documents[0]!;
  return { definition, document: live, table: live.tables[0]!, form: form.id };
}
