import { newDocument, newField, newFunction, newTable, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import capture from '../../docs/inventory/driver-outputs-1111a-reference.json';
export type NativePdfCase = (typeof capture.binary.pdfOutputs)[number];
function route(document: ModelDocument, imported: boolean) {
  if (!imported) return { formatVersion: 2 as const, documents: [document], mappings: [] };
  const { bundle, sources } = importLegacyFiles({
    name: document.name,
    files: [
      {
        name: 'output-comparison.xeaf',
        base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
      },
    ],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
}
export function o09PdfModel(
  imported: boolean,
  reference: Pick<NativePdfCase, 'attributes' | 'phrases'> & {
    displays: Record<string, string | undefined>;
  },
  extraFonts: NonNullable<ModelDocument['editorSystem']>['printFonts'] = [],
) {
  const prefix = imported ? 'ImportedPrint' : 'AuthoredPrint',
    document = newDocument('runtime', prefix, 'O09 actual PDF comparison');
  document.attributes.ImageFileFolder = '<CURRENT>/pictures/';
  document.editorSystem = {
    format: 1,
    subDBs: [],
    printFonts: [
      {
        id: 'BODY',
        attributes: {
          ID: 'BODY',
          FontName: 'Body',
          PDFFontName: 'Helvetica',
          PDFEncoding: 'Cp1252',
        },
      },
      ...extraFonts,
    ],
  };
  const table = newTable(prefix + '_Paper', 'Paper');
  table.fields = [
    { ...newField('KEY', 'Key'), type: 'VARCHAR', size: 8, nullable: false },
    ...['AMOUNT', 'LONG', 'PHOTO', 'CODE'].map((id): ReturnType<typeof newField> => ({
      ...newField(id, id),
      type: 'VARCHAR',
      size: 60,
      attributes: id === 'PHOTO' ? { TypeOptions: 'IMAGE' } : {},
    })),
  ];
  table.keys = [{ type: 'PK', fields: ['KEY'] }];
  const report = newFunction(prefix + '_Report', table, 'XF290');
  report.name = 'Native report';
  report.attributes = Object.fromEntries(
    Object.entries(reference.attributes).filter(([name]) => !['ID', 'Name'].includes(name)),
  );
  report.phrases = reference.phrases.map((phrase, i) => ({
    id: 'phrase' + i,
    attributes: {
      ...phrase,
      Order: String(i + 1),
      Value: phrase.Value.replaceAll('NATIVE_PAPER.', table.id + '.'),
    },
  }));
  const form = newFunction(prefix + '_Form', table, 'XF200');
  document.tables = [table];
  document.functions = [report, form];
  const definition = route(document, imported),
    live = definition.documents[0]!;
  const values: Record<string, string> = { KEY: 'one' };
  for (const [name, value] of Object.entries(reference.displays))
    if (value !== undefined) values[name.split('.')[1]!] = value;
  return {
    definition,
    document: live,
    table: live.tables[0]!,
    report: report.id,
    form: form.id,
    values,
  };
}
export function o09ExcelModel(imported: boolean) {
  const reference = capture.binary.excelOutputs[0]!,
    prefix = imported ? 'ImportedSheet' : 'AuthoredSheet',
    document = newDocument('runtime', prefix, 'O09 actual XLSX comparison');
  const table = newTable(prefix + '_Rows', 'Rows');
  table.fields = reference.columns.map((spec) => ({
    ...newField(spec.id, spec.caption),
    type: spec.type,
    size: spec.size,
    scale: spec.scale,
    nullable: spec.id !== 'ID',
  }));
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const target = newFunction(prefix + '_Export', table, 'XF100');
  target.name = 'Native export';
  target.attributes.OrderBy = table.id + '.ID(D)';
  target.buttons = [{ caption: 'Excel', action: 'OUTPUT', number: '6', position: 4 }];
  target.columns.forEach((column, i) => {
    column.visible = reference.columns[i]!.visible;
    column.options = 'WIDTH(150)';
  });
  const form = newFunction(prefix + '_Form', table, 'XF200');
  const root = newFunction(prefix + '_Root', table, 'XF000');
  root.scripts = [
    {
      id: 'execute',
      name: 'execute',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `instance.callFunction('${target.id}'); instance.returnMap.put('SURVIVES','yes');`,
    },
  ];
  document.tables = [table];
  document.functions = [root, target, form];
  const definition = route(document, imported),
    live = definition.documents[0]!;
  return {
    definition,
    document: live,
    table: live.tables[0]!,
    root: root.id,
    target: target.id,
    form: form.id,
    rows: reference.databaseRows,
  };
}
