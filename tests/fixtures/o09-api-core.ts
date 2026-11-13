import { readO09CapturedInput } from './o09-captured-input';
import { newDocument, newTable, newField, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
  parseXml,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-api-core-1113a-reference.json';
export type ApiCoreCase = (typeof reference.binary.coreApiCases)[number];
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
function parsed(xml: string, imported: boolean) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Native APIs',
    files: [{ name: 'api.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const doc = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  return imported
    ? doc
    : (Object.assign(
        newDocument('runtime', 'AuthoredAPIs', 'Native APIs'),
        clean(doc),
      ) as ModelDocument);
}
export function o09ApiCore(imported: boolean, item: ApiCoreCase) {
  const xml = readO09CapturedInput(reference, 'tests/fixtures/o09-api-core-input.xml'),
    tree = parseXml(xml),
    document = parsed(xml, imported),
    roles = tree.children.find((n) => n.name === 'ProbeRoles')!.attributes;
  // Native has no global session binding; Web already reserves that global.
  // Remove only the declared adapter prologue, never transform a business rule.
  const bridge = (text: string) => text.replace(/^var session=instance\.getSession\(\);/, '');
  for (const table of document.tables)
    for (const script of table.scripts) script.text = bridge(script.text);
  const root = document.functions.find((f) => f.type === 'XF000' && f.id.endsWith('_RUN'))!;
  root.scripts = [
    {
      id: 'execute',
      name: 'Exact captured core API program',
      event: 'execute',
      phase: '',
      attributes: {},
      text: bridge(item.script),
    },
  ];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    root,
    roles,
    seeds: tree.children
      .filter((n) => n.name === 'ProbeSeed')
      .map((n) => ({
        table: n.attributes.Table!,
        rows: n.children.filter((r) => r.name === 'Row').map((r) => r.attributes),
      })),
  };
}
export function o09ApiFieldModel(imported: boolean, type: 'XF100' | 'XF200') {
  const document = newDocument(
      'runtime',
      imported ? 'ImportedAPIs' : 'AuthoredAPIs',
      'Live API controls',
    ),
    table = newTable('API_FIELDS', 'Fields');
  table.fields = [
    { ...newField('KEY', 'Key'), type: 'VARCHAR', size: 20, nullable: false },
    { ...newField('LABEL', 'Label'), type: 'CHAR', size: 20, nullable: false },
  ];
  table.keys = [{ type: 'PK', fields: ['KEY'] }];
  document.tables.push(table);
  const fn = newFunction('API_OWNER', table, type);
  document.functions.push(fn);
  const doc = imported ? parsed(exportRuntimeFunctionsXml(document), true) : document;
  return {
    definition: { formatVersion: 2 as const, documents: [doc], mappings: [] },
    document: doc,
    table: doc.tables[0]!,
    fn: doc.functions[0]!,
  };
}
