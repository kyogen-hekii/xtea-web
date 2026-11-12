import { newDocument, newField, newFunction, newTable, type ModelDocument } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import reference from '../../docs/inventory/driver-output-fields-1113a-reference.json';
export type OutputFieldCase = (typeof reference.binary.pdfOutputs)[number];
export function outputFieldModel(imported: boolean, item: OutputFieldCase) {
  const document = newDocument(
    'runtime',
    imported ? 'ImportedFieldOutputs' : 'AuthoredFieldOutputs',
    'Measured field output',
  );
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
      {
        id: 'JP',
        attributes: {
          ID: 'JP',
          FontName: 'Japanese',
          PDFFontName: 'fonts/jp.ttf',
          PDFEncoding: 'Identity-H',
        },
      },
    ],
  };
  const table = newTable('OUTPUT_FIELDS', 'Output fields');
  table.attributes.UpdateCounter = '*NONE';
  table.fields = item.fields.map((f) => ({
    ...newField(f.id, f.id),
    type: f.type,
    size: f.size,
    scale: f.scale,
    nullable: f.nullable,
  }));
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const report = newFunction('FIELD_REPORT', table, 'XF290');
  report.name = item.attributes.Name;
  report.attributes = { ...item.attributes };
  report.phrases = item.phrases.map((p, i) => ({
    id: 'phrase' + i,
    attributes: { ...p, Order: String(i + 1) },
  }));
  const form = newFunction('FIELD_FORM', table, 'XF200');
  document.tables = [table];
  document.functions = [form, report];
  function route(document: ModelDocument) {
    if (!imported) return { formatVersion: 2 as const, documents: [document], mappings: [] };
    const { bundle, sources } = importLegacyFiles({
      name: document.name,
      files: [
        {
          name: 'field-outputs.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(document)).toString('base64'),
        },
      ],
    });
    return applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  const definition = route(document);
  return {
    definition,
    document: definition.documents[0]!,
    form: form.id,
    report: report.id,
    table: table.id,
    values: item.values,
  };
}
