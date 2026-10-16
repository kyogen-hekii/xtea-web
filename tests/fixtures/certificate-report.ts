import { newDocument, newField, newFunction, newTable } from '@xtea/model';
import { reportRule } from './report-pdf';
/** A second application: composite non-PK processing key, no references, different
 * field schema and a two-column header rather than a renamed invoice fixture. */
export function certificateReportFixture() {
  const document = newDocument('runtime', 'Certificates', 'Certificates');
  const table = newTable('Registry', 'Registry');
  table.fields = ['SERIAL', 'OWNER', 'SUBJECT', 'VERDICT'].map((id) => ({
    ...newField(id, id),
    nullable: false,
  }));
  table.keys = [{ type: 'PK', fields: ['SERIAL'] }];
  document.editorSystem = {
    format: 1,
    subDBs: [],
    printFonts: [
      { id: 'SERIF', attributes: { PDFFontName: 'Times-Roman', PDFEncoding: 'Cp1252' } },
    ],
  };
  const report = newFunction('Certify', table, 'XF290');
  report.name = 'Certificate';
  report.attributes = {
    KeyFields: 'OWNER;SUBJECT',
    PageSize: 'LETTER',
    Direction: 'NORMAL',
    WithPageNumber: 'T',
    Margins: '30;30;40;40',
  };
  report.phrases = [
    {
      id: 'left',
      attributes: {
        Block: 'HEADER',
        Value: '&Text(Certificate)',
        FontID: 'SERIF',
        FontSize: '18',
        FontStyle: 'BOLD',
      },
    },
    {
      id: 'right',
      attributes: {
        Block: 'HEADER',
        Value: '&Date(en10)',
        FontID: 'SERIF',
        FontSize: '12',
        Alignment: 'RIGHT',
      },
    },
    {
      id: 'body',
      attributes: {
        Block: 'PARAGRAPH',
        Value:
          '&Text(Certificate for )&DataSource(Registry.OWNER)&Text(: )&DataSource(Registry.VERDICT)',
        FontID: 'SERIF',
        FontSize: '14',
        Alignment: 'CENTER',
        MarginLeft: '12',
        MarginRight: '12',
      },
    },
  ];
  const root = newFunction('IssueCertificate', table, 'XF000');
  root.table = '';
  root.name = 'Generate PDF';
  root.scripts = [
    reportRule(
      'issue',
      'execute',
      '',
      `
    var row=instance.createTableOperator('Insert','Registry');
    row.setValueOf('SERIAL','cert-001');row.setValueOf('OWNER','Robin');row.setValueOf('SUBJECT','Safety');row.setValueOf('VERDICT','Pass');row.execute();
    instance.parmMap.put('Registry.OWNER','Robin');instance.parmMap.put('SUBJECT','Safety');instance.callFunction('Certify');
  `,
    ),
  ];
  document.tables = [table];
  document.functions = [root, report, newFunction('Certificate_List', table, 'XF100')];
  document.menus = [{ id: 'CERTIFICATES', name: 'Certificates', functions: [root.id] }];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    report,
    root,
  };
}
