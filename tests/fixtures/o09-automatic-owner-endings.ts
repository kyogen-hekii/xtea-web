import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-automatic-owner-endings-1118-reference.json';
export type AutomaticOwnerCase = (typeof reference.binary.automaticOwnerEndings)[number];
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
    name: 'Automatic owners',
    files: [{ name: 'owners.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
export function automaticOwnerModel(
  imported: boolean,
  item: Pick<AutomaticOwnerCase, 'definitionXml' | 'rootScript'>,
  rootId = 'AE_ROOT',
) {
  let document = Object.assign(
    newDocument('runtime', 'AutomaticOwners', 'Automatic owners'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const target = document.functions[0]!,
    root = newFunction(rootId, document.tables[0]!, 'XF000');
  root.table = '';
  root.fields = [];
  root.columns = [];
  root.filters = [];
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: item.rootScript,
    },
  ];
  document.functions.push(root);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    document,
    target: target.id,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
export const automaticDataKeys = {
  AE_ROWS: 'rows',
  RE_HEAD: 'header',
  RE_LOOK: 'lookup',
  RE_ROWS: 'detail',
  RE_NOTES: 'notes',
  AE_PENDING: 'pending',
  AE_AUDIT: 'audit',
} as const;
