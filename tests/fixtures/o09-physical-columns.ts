import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-physical-columns-1118-reference.json';
export type PhysicalColumnCase = (typeof reference.binary.physicalColumns)[number];
const clean = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(clean)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(
              ([k]) => !['sourceTree', 'sourceId', 'sourceFileId', 'sourceNodeId'].includes(k),
            )
            .map(([k, x]) => [k, clean(x)]),
        )
      : v;
function parse(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Physical columns',
    files: [{ name: 'physical.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
export function physicalColumnModel(imported: boolean, item: PhysicalColumnCase) {
  if (!item.admitted || !item.callerScript)
    throw Error('No original column/caller exists after refused physical input');
  let document = Object.assign(
    newDocument('runtime', 'PhysicalColumns', 'Physical columns'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const caller = newFunction('PC_CALLER', document.tables[0]!, 'XF000');
  caller.table = '';
  caller.fields = [];
  caller.columns = [];
  caller.filters = [];
  caller.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: item.callerScript,
    },
  ];
  document.functions.push(caller);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    document,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    table: document.tables[0]!,
    list: 'PC_LIST',
    caller: 'PC_CALLER',
  };
}
