import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportRuntimeFunctionsXml,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-numeric-contracts-1118-reference.json';
export type NumericContractCase = (typeof reference.binary.numericContracts)[number];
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
    name: 'Numeric contracts',
    files: [{ name: 'numeric.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
export function numericContractModel(
  imported: boolean,
  rootScript = reference.binary.numericRootScript,
  childScript = reference.binary.numericChildScript,
  definitionXml = reference.binary.numericDefinitionXml,
) {
  let document = Object.assign(
    newDocument('runtime', 'NumericContracts', 'Numeric contracts'),
    clean(parse(definitionXml)),
  ) as ModelDocument;
  for (const [id, text] of [
    ['NC_ROOT', rootScript],
    ['NC_CHILD', childScript],
  ]) {
    const fn = newFunction(id!, document.tables[0]!, 'XF000');
    fn.table = '';
    fn.fields = [];
    fn.columns = [];
    fn.filters = [];
    fn.scripts = [
      { id: 'execute', name: 'execute', event: 'execute', phase: '', attributes: {}, text: text! },
    ];
    document.functions.push(fn);
  }
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    document,
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
  };
}
