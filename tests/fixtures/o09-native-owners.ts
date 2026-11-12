import {
  newDocument,
  newField,
  newFunction,
  newTable,
  newDetail,
  type ModelScript,
} from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { numberingFixture } from './numbering';

export const nativeOwnerTypes = ['XF100', 'XF110', 'XF200', 'XF300', 'XF310'] as const;
export function nativeOwnersFixture(imported: boolean, phases = false) {
  const prefix = imported ? 'ImportedOwners' : 'AuthoredOwners';
  const document = newDocument('runtime', prefix, 'Native owner comparison');
  const rows = newTable(prefix + '_Rows', 'Rows');
  rows.fields = [
    { ...newField('ID', 'ID'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('QUANTITY', 'Quantity'), type: 'INTEGER', size: 8, nullable: false },
    { ...newField('LABEL', 'Label'), type: 'VARCHAR', size: 60, nullable: false },
    {
      ...newField('TRACE', 'Trace'),
      type: 'VARCHAR',
      size: 4000,
      virtual: true,
      attributes: { TypeOptions: 'VIRTUAL' },
    },
  ];
  rows.keys = [{ type: 'PK', fields: ['ID'] }];
  const lookup = newTable(prefix + '_Lookup', 'Lookup');
  lookup.attributes.UpdateCounter = '*NONE';
  lookup.fields = [structuredClone(rows.fields[0]!), structuredClone(rows.fields[2]!)];
  lookup.keys = [{ type: 'PK', fields: ['ID'] }];
  if (phases)
    rows.references = [
      {
        id: 'LOOK',
        target: lookup.id,
        alias: 'LOOK',
        fields: ['ID'],
        targetFields: ['ID'],
        displayFields: ['LABEL'],
        enforce: false,
        attributes: { Optional: 'T' },
      },
    ];
  const childRows = newTable(prefix + '_Details', 'Details');
  childRows.fields = [
    { ...newField('OWNER', 'Owner'), type: 'CHAR', size: 8, nullable: false },
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', size: 8, nullable: false },
  ];
  childRows.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  const pending = newTable(prefix + '_Pending', 'Pending');
  pending.attributes.UpdateCounter = '*NONE';
  pending.fields = [{ ...newField('ID', 'ID'), type: 'INTEGER', size: 8, nullable: false }];
  pending.keys = [{ type: 'PK', fields: ['ID'] }];
  const numbers = numberingFixture(prefix + '_Numbers').numbers;
  // Match the original probe's VARCHAR(16) control key exactly, without a padding projection.
  numbers.fields.find((field) => field.id === 'IDNUMBER')!.type = 'VARCHAR';
  document.attributes.NumberingTable = numbers.id;
  const functions = nativeOwnerTypes.map((type) => {
    const fn = newFunction(prefix + '_' + type, rows, type);
    if (type === 'XF100' || type === 'XF110') fn.attributes.DetailFunction = 'NONE';
    if (type === 'XF100')
      fn.buttons = [{ caption: 'Exit', action: 'EXIT', position: 0, number: '9' }];
    if (type === 'XF300' || type === 'XF310')
      fn.details = [
        {
          ...newDetail('items', rows, childRows),
          headerFields: ['ID'],
          keyFields: ['OWNER', 'SEQ'],
          buttons:
            type === 'XF300' ? [{ caption: 'Exit', action: 'EXIT', position: 0, number: '9' }] : [],
        },
      ];
    if (phases && type === 'XF200')
      fn.fields.push({ source: 'LOOK.LABEL', caption: 'Reference', options: '', visible: true });
    return fn;
  });
  const root = newFunction(prefix + '_Root', pending, 'XF000');
  root.table = '';
  root.fields = [];
  root.scripts = [
    {
      id: 'root',
      name: 'root',
      event: 'execute',
      phase: '',
      attributes: {},
      text: '/* supplied by case */',
    },
  ];
  if (phases)
    for (const event of ['BR', 'AR', 'BC', 'AC', 'BU', 'AU', 'BD', 'AD'])
      for (const phase of ['AR', 'BC', 'BU', 'BD'].includes(event)
        ? ['BR()', 'BR(LOOK)', 'AR(LOOK)', 'AR()']
        : ['']) {
        const label = event + '/' + phase;
        const script: ModelScript = {
          id: label,
          name: label,
          event,
          phase,
          attributes: {},
          text: `${rows.id}_TRACE.setValue(String(${rows.id}_TRACE.getValue()||'')+${JSON.stringify(label + '|')});instance.returnMap.put('TRACE',${rows.id}_TRACE.getValue());`,
        };
        rows.scripts.push(script, {
          ...script,
          id: label + '_held',
          attributes: { Hold: 'T' },
          text: "throw Error('held native owner rule');",
        });
      }
  document.tables = [rows, lookup, childRows, pending, numbers];
  document.functions = [...functions, root];
  const definition = imported
    ? (() => {
        const { bundle, sources } = importLegacyFiles({
          name: prefix,
          files: [
            {
              name: 'owners.xeaf',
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
  return {
    definition,
    document: definition.documents[0]!,
    rows: rows.id,
    lookup: lookup.id,
    pending: pending.id,
    numbers: numbers.id,
    root: root.id,
    functions: Object.fromEntries(functions.map((fn) => [fn.type, fn.id])) as Record<
      (typeof nativeOwnerTypes)[number],
      string
    >,
  };
}
