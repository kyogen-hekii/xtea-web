import {
  newDocument,
  newField,
  newFunction,
  newTable,
  type ApplicationDefinition,
  type ModelField,
} from '@xtea/model';
import { reportRule } from './report-pdf';

/** Structurally independent from reference-editor.ts: mixed types, composite primary
 * record identity, three-part lookup and a hidden prerequisite with two branches. */
export function calibrationReferencesFixture(): ApplicationDefinition {
  const doc = newDocument('runtime', 'Calibration', 'Calibration references');
  const field = (id: string, type: string, size: number, scale = 0): ModelField => ({
    ...newField(id, id),
    type,
    size,
    scale,
    nullable: false,
  });
  const sample = newTable('Reading', 'Reading');
  sample.fields = [
    field('RUN', 'DATE', 10),
    field('SLOT', 'INTEGER', 6),
    field('PROBE', 'INTEGER', 6),
    field('GAIN', 'DECIMAL', 6, 2),
  ];
  sample.keys = [{ type: 'PK', fields: ['RUN', 'SLOT'] }];
  const calibration = newTable('Calibration', 'Calibration');
  calibration.fields = [
    field('VALID', 'DATE', 10),
    field('CODE', 'INTEGER', 6),
    field('FACTOR', 'DECIMAL', 6, 2),
    field('UNIT', 'INTEGER', 6),
    field('LAB', 'VARCHAR', 12),
    field('CEILING', 'DECIMAL', 8, 2),
  ];
  calibration.keys = [{ type: 'PK', fields: ['VALID', 'CODE', 'FACTOR'] }];
  const unit = newTable('Unit', 'Unit');
  unit.fields = [field('ID', 'INTEGER', 6), field('NAME', 'VARCHAR', 30)];
  unit.keys = [{ type: 'PK', fields: ['ID'] }];
  const certificate = newTable('Certificate', 'Certificate');
  certificate.fields = [
    field('ISSUED', 'DATE', 10),
    field('LAB', 'VARCHAR', 12),
    field('LABEL', 'VARCHAR', 40),
  ];
  certificate.keys = [{ type: 'PK', fields: ['ISSUED', 'LAB'] }];
  doc.tables = [sample, calibration, unit, certificate];
  doc.functions = doc.tables.map((table) => newFunction(table.id + '_Edit', table, 'XF200'));
  doc.editorSystem = {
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
    ],
  };
  const report = newFunction('Calibration_PDF', sample, 'XF290');
  report.fields = [];
  report.phrases = [
    {
      id: 'result',
      attributes: {
        Order: '0010',
        Block: 'PARAGRAPH',
        FontSize: '12',
        FontID: 'BODY',
        Value: '&DataSource(alpha.NAME)&Text( / )&DataSource(beta.LABEL)',
      },
    },
  ];
  report.scripts = [
    reportRule('BR', 'BR', '', "instance.setVariant('trace','BR|');"),
    ...[
      'BR()',
      'BR(zcal)',
      'AR(zcal)',
      'BR(alpha)',
      'AR(alpha)',
      'BR(beta)',
      'AR(beta)',
      'AR()',
    ].map((phase) =>
      reportRule(
        phase,
        'AR',
        phase,
        `instance.setVariant('trace',instance.getVariant('trace')+'${phase}|');`,
      ),
    ),
  ];
  report.scripts.at(-1)!.text += "instance.returnMap.put('EVENTS',instance.getVariant('trace'));";
  const root = newFunction('Calibration_Run', sample, 'XF000');
  root.table = '';
  root.scripts = [
    reportRule(
      'execute',
      'execute',
      '',
      "instance.parmMap.put('RUN','2026-10-01');instance.parmMap.put('SLOT','2');instance.callFunction('Calibration_PDF');",
    ),
  ];
  doc.functions.push(root, report);
  return { formatVersion: 2, documents: [doc], mappings: [] };
}
