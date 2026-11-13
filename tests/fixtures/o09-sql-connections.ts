import reference from '../../docs/inventory/driver-sql-connections-1113a-reference.json';
import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
export { reference as sqlConnectionReference };
/** Original console emits unquoted simple rows; these finite cases contain no commas/newlines in cells. */
export function nativeConsoleRows(message: string) {
  const lines = message.split(/\r?\n/),
    header = lines.findIndex((line) => line.startsWith('No.,'));
  if (header < 0) throw Error('Original console table header missing');
  const rows: string[][] = [];
  for (const line of lines.slice(header + 1)) {
    if (!/^\d+,/.test(line)) break;
    rows.push(line.split(',').slice(1));
  }
  return rows;
}
export const nativeSqlCase = (name: string) => {
  const item = reference.binary.sqlConsoleCases.find((c) => c.case === name);
  if (!item) throw Error('Missing native SQL case ' + name);
  return item;
};
export const nativeConnectionCase = (name: string) => {
  const item = reference.binary.connectionCases.find((c) => c.case === name);
  if (!item) throw Error('Missing native connection case ' + name);
  return item;
};
export function sqlRows(rows: Record<string, unknown>[], fields: string[]) {
  return rows.map((row) =>
    Object.fromEntries(
      fields.map((field) => [field, row[field] == null ? row[field] : String(row[field])]),
    ),
  );
}
const clean = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(clean)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(([key]) => !['sourceTree', 'sourceId', 'sourceNodeId'].includes(key))
            .map(([key, v]) => [key, clean(v)]),
        )
      : value;
function parse(text: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Native SQL connections',
    files: [{ name: 'connections.xeaf', base64: Buffer.from(text).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
export function o09SqlConnections(
  imported: boolean,
  operation: 'read' | 'write' | 'checkpoint' = 'read',
) {
  let document = Object.assign(
    newDocument('runtime', 'AuthoredSqlConnections', 'SQL connections'),
    clean(parse(reference.binary.sqlDefinitionXml)),
  ) as ModelDocument;
  for (const table of document.tables)
    document.functions.push(newFunction(table.id + '_FORM', table, 'XF200'));
  const main = document.tables.find((t) => t.id === 'SQL_ROWS')!,
    remote = document.tables.find((t) => t.id === 'REMOTE_ROWS')!,
    header = document.tables.find((t) => t.id === 'REMOTE_HEADER')!,
    log = document.tables.find((t) => t.id === 'CALLER_LOG')!;
  const root = newFunction('CONNECTION_RUN', main, 'XF000');
  root.table = '';
  root.fields = [];
  const read = `function read(table,fields){var op=instance.createTableOperator('Select',table);op.setOrderBy('ID');var rows=[];while(op.next()){var row={};for(var i=0;i<fields.length;i++){var value=op.getValueOf(fields[i]);row[fields[i]]=value==null?null:String(value);}rows.push(row);}return rows;}`;
  const text =
    operation === 'read'
      ? `${read}instance.returnMap.put('DATA',JSON.stringify({main:read('${main.id}',['ID','LABEL','V']),remote:read('${remote.id}',['ID','COUNT','NOTE']),header:read('${header.id}',['ID','TITLE'])}));`
      : operation === 'write'
        ? `var op=instance.createTableOperator('Insert','${remote.id}');op.addValue('ID',2);op.addValue('COUNT',9);op.addValue('NOTE','forbidden');op.execute();`
        : `${read}var op=instance.createTableOperator('Insert','${log.id}');op.addValue('ID','committed');op.addValue('LABEL','keep');op.execute();session.setAttribute('checkpoint','kept');instance.commit();op=instance.createTableOperator('Insert','${log.id}');op.addValue('ID','pending');op.addValue('LABEL','discard');op.execute();session.setAttribute('pending','discard');var held=read('${header.id}',['ID','TITLE']);var dialog=session.getOptionDialog();dialog.addOption('Done');dialog.request(JSON.stringify(held));`;
  root.scripts = [
    {
      id: 'execute',
      name: 'SQL connection operation',
      event: 'execute',
      phase: '',
      text,
      attributes: {},
    },
  ];
  document.functions.push(root);
  if (imported) {
    // Import the captured native schema/SubDB nodes intact, plus the same newly
    // authored functions. Runtime-only export does not carry Editor SubDB nodes.
    const functions =
      exportRuntimeFunctionsXml(document).match(/<Function\s[\s\S]*?<\/Function>/g) ?? [];
    document = parse(
      reference.binary.sqlDefinitionXml.replace('</System>', functions.join('') + '</System>'),
    );
  }
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    main: main.id,
    remote: remote.id,
    header: header.id,
    log: log.id,
    root: root.id,
  };
}
