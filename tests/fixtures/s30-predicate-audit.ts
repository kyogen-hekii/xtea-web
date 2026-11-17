import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';

/** Dedicated E18/S30 input, never a browser helper or discovery-only fixture.
 * Plain binary NULL check (other byte scalars are final-policy refusals);
 * SQLChar:2582–2610; CoalesceFunctionNode:258–312;
 * SQLDecimal:825–864. The exact expected rows are asserted by its owner test. */
export function s30PredicateAudit(imported: boolean) {
  const document = newDocument(
    'runtime',
    imported ? 'ImportedPredicates' : 'AuthoredPredicates',
    'Predicates',
  );
  const table = newTable('PREDICATE_ROWS', 'Predicate rows');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('S', 'Text'), type: 'VARCHAR', size: 20 },
    { ...newField('A', 'Amount'), type: 'DECIMAL', size: 8, scale: 2 },
    { ...newField('B', 'Bytes'), type: 'BLOB', size: 8 },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const list = newFunction('PREDICATE_LIST', table, 'XF100');
  list.attributes.FixedWhere =
    "B IS NOT NULL AND COALESCE(NULLIF(TRIM(S),'missing'),'fallback') IN('x','fallback') AND A/2>=0.50";
  document.tables = [table];
  document.functions = [list];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: 'Predicate audit',
          files: [
            {
              name: 'predicates.xeaf',
              base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
            },
          ],
        });
        return applicationFromLegacy(
          bundle,
          Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
        );
      })()
    : { formatVersion: 2 as const, documents: [document], mappings: [] };
  const live = definition.documents[0]!;
  return { definition, document: live, table: live.tables[0]!, list: live.functions[0]! };
}
