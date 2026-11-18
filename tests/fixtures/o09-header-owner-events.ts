import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-header-owner-events-1118-reference.json';
export type HeaderOwnerCase = (typeof reference.binary.headerOwnerEvents)[number];
export type MixedOwnerCase = (typeof reference.binary.mixedOwnerEvents)[number];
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
    name: 'Owner events',
    files: [{ name: 'owners.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
export function ownerEventsModel(
  imported: boolean,
  item: { definitionXml: string; childScript?: string },
) {
  let doc = Object.assign(
    newDocument('runtime', 'OwnerEvents', 'Owner events'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const target = doc.functions[0]!;
  if (item.childScript !== undefined) {
    const child = newFunction('RE_CHILD', doc.tables[1]!, 'XF000');
    child.table = '';
    child.fields = [];
    child.columns = [];
    child.filters = [];
    child.scripts = [
      {
        id: 'execute',
        name: 'execute',
        event: 'execute',
        phase: '',
        attributes: {},
        text: item.childScript,
      },
    ];
    doc.functions.push(child);
  } else if (target.type === 'XF310')
    target.buttons = [
      { caption: 'Save', action: 'UPDATE', position: 0 },
      { caption: 'Add', action: 'ADD_ROW', position: 1 },
      { caption: 'Remove', action: 'REMOVE_ROW', position: 2 },
      { caption: 'Delete', action: 'DELETE', position: 3 },
    ];
  doc.menus = [{ id: 'MAIN', name: 'Main', functions: doc.functions.map((f) => f.id) }];
  if (imported) doc = parse(exportRuntimeFunctionsXml(doc));
  return {
    document: doc,
    definition: { formatVersion: 2 as const, documents: [doc], mappings: [] },
    functionId: target.id,
  };
}
