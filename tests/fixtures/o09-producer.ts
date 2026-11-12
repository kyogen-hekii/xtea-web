import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
export function o09ProducerDefinition(imported: boolean, mode: 'normal' | 'failure' | 'cancel') {
  const prefix = imported ? 'ImportedProducer' : 'AuthoredProducer',
    document = newDocument('runtime', prefix, 'Comparison producer lifecycle');
  const pending = newTable(prefix + '_Pending', 'Pending');
  pending.attributes.UpdateCounter = '*NONE';
  pending.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false }];
  pending.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction(prefix + '_Form', pending, 'XF200'),
    root = newFunction(prefix + '_Root', pending, 'XF000');
  root.table = '';
  root.fields = [];
  root.columns = [];
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `function put(id){var op=instance.createTableOperator('Insert','${pending.id}');op.setValueOf('ID',id);op.execute();} put(1); ${mode === 'failure' ? "throw Error('dedicated producer failure');" : mode === 'cancel' ? `instance.callFunction('${form.id}');` : 'instance.commit();put(2);instance.rollback();'} instance.returnMap.put('RETURN_MESSAGE','Observed');`,
    },
  ];
  document.tables = [pending];
  document.functions = [root, form];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: prefix,
          files: [
            {
              name: 'producer.xeaf',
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
  return { definition, document: definition.documents[0]!, table: pending.id, root: root.id };
}
