import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';

/** Dedicated definitions, never original/user data. Both routes use the canonical runtime. */
export function o09NativeCore(imported: boolean, counter = '', references = false) {
  const prefix = imported ? 'ImportedOracle' : 'AuthoredOracle';
  const document = newDocument('runtime', prefix, 'Native core comparison');
  const table = newTable(prefix + '_Rows', 'Rows');
  table.attributes.UpdateCounter = counter;
  table.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('QUANTITY', 'Quantity'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('LABEL', 'Label'), type: 'VARCHAR', size: 60, nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const lookup = newTable(prefix + '_Lookup', 'Lookup');
  lookup.attributes.UpdateCounter = '*NONE';
  lookup.fields = [table.fields[0]!, table.fields[2]!].map((field) => structuredClone(field));
  lookup.keys = [{ type: 'PK', fields: ['ID'] }];
  if (references)
    table.references = [
      {
        id: 'LOOK',
        target: lookup.id,
        alias: 'LOOK',
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['LABEL'],
        enforce: true,
        attributes: {},
      },
    ];
  const script = (event: string, phase: string, held = false): ModelScript => ({
    id: event + phase + (held ? '_held' : ''),
    name: event + '/' + phase,
    event,
    phase,
    attributes: held ? { Hold: 'T' } : {},
    text: held ? "throw Error('held must not run');" : `trace.push('${event}/${phase}');`,
  });
  for (const event of ['BR', 'AR', 'BC', 'AC', 'BU', 'AU', 'BD', 'AD'])
    for (const phase of ['AR', 'BC', 'BU', 'BD'].includes(event)
      ? ['BR()', ...(references ? ['BR(LOOK)', 'AR(LOOK)'] : []), 'AR()']
      : [''])
      table.scripts.push(script(event, phase), script(event, phase, true));
  const pending = newTable(prefix + '_Pending', 'Pending');
  pending.attributes.UpdateCounter = '*NONE';
  pending.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false }];
  pending.keys = [{ type: 'PK', fields: ['ID'] }];
  const root = newFunction(prefix + '_Root', table, 'XF000');
  const child = newFunction(prefix + '_Child', table, 'XF000');
  for (const fn of [root, child]) {
    fn.table = '';
    fn.fields = [];
    fn.columns = [];
    fn.filters = [];
    fn.scripts = [
      { ...script('execute', ''), text: '/* Dedicated script supplied by the case. */' },
    ];
  }
  document.tables = [table, lookup, pending];
  document.functions = [root, child];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: prefix,
          files: [
            {
              name: 'dedicated.xeaf',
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
  return {
    definition,
    document: live,
    table: live.tables.find((item) => item.id === table.id)!,
    lookup: lookup.id,
    pending: pending.id,
    root: root.id,
    child: child.id,
  };
}
