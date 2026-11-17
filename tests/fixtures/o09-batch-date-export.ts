import { newDocument, newFunction, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-batch-date-export-1118-reference.json';
export type BatchDateCase = (typeof reference.binary.batchDateExports)[number];
function parse(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'Batch date workbook',
    files: [{ name: 'batch-date.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
}
const clean = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(clean)
    : value && typeof value === 'object'
      ? Object.fromEntries(
          Object.entries(value)
            .filter(
              ([key]) => !['sourceTree', 'sourceId', 'sourceFileId', 'sourceNodeId'].includes(key),
            )
            .map(([key, v]) => [key, clean(v)]),
        )
      : value;
export function batchDateModel(imported: boolean, item: BatchDateCase) {
  let document = Object.assign(
    newDocument('runtime', 'AuthoredBatchDate', 'Batch date workbook'),
    clean(parse(item.definitionXml)),
  ) as ModelDocument;
  const target = document.functions.find((f) => f.id === 'BATCH_DATE_OUTPUT')!;
  target.buttons = [
    { caption: 'Excel', action: 'OUTPUT', number: '6', position: 4 },
    { caption: 'Next', action: 'NEXT', number: '8', position: 5 },
  ];
  const table = document.tables.find((t) => t.id === 'DATE_ROWS')!,
    batch = document.tables.find((t) => t.id === 'DATE_BATCH')!,
    form = newFunction('DATE_ROW_FORM', table, 'XF200'),
    batchForm = newFunction('DATE_BATCH_FORM', batch, 'XF200'),
    root = newFunction('DATE_ROOT', table, 'XF000');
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
      text: `instance.callFunction('${target.id}');instance.returnMap.put('SURVIVES','yes');`,
    },
  ];
  document.functions.push(root, form, batchForm);
  document.menus = [{ id: 'MAIN', name: 'Main', functions: document.functions.map((f) => f.id) }];
  if (imported) document = parse(exportRuntimeFunctionsXml(document));
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    target: target.id,
    root: root.id,
    form: form.id,
    batchForm: batchForm.id,
  };
}
