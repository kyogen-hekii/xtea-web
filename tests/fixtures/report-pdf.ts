import { newDocument, newField, newFunction, newTable, type ModelScript } from '@xtea/model';
export const reportRule = (
  id: string,
  event: string,
  phase: string,
  text: string,
): ModelScript => ({ id, name: id, event, phase, text, attributes: {} });
export function reportFixture(prefix = 'Invoice') {
  const document = newDocument('runtime', prefix, 'Report fixture');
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
    ],
  };
  const table = newTable(prefix + '_Document', 'Document');
  table.fields = [
    { ...newField('KEY', 'Key'), nullable: false },
    newField('TITLE', 'Title'),
    newField('LOOKUP', 'Lookup'),
    { ...newField('COMPUTED', 'Computed'), virtual: true, attributes: { TypeOptions: 'VIRTUAL' } },
  ];
  table.keys = [{ type: 'PK', fields: ['KEY'] }];
  const lookup = newTable(prefix + '_Party', 'Party');
  lookup.fields = [{ ...newField('CODE', 'Code'), nullable: false }, newField('LABEL', 'Label')];
  lookup.keys = [{ type: 'PK', fields: ['CODE'] }];
  table.references = [
    {
      id: 'lookup',
      target: lookup.id,
      alias: 'party',
      fields: [table.id + '.LOOKUP'],
      targetFields: ['CODE'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  const report = newFunction(prefix + '_PDF', table, 'XF290');
  report.name = 'Report';
  report.attributes = {
    PageSize: 'A5',
    Direction: 'LANDSCAPE',
    Margins: '24;24;30;30',
    WithPageNumber: 'T',
  };
  const phrase = (id: string, block: string, value: string, order: string) => ({
    id,
    attributes: {
      Block: block,
      Value: value,
      Order: order,
      FontID: 'BODY',
      FontSize: '12',
      FontStyle: 'NORMAL',
      Alignment: 'LEFT',
    },
  });
  report.phrases = [
    phrase('heading', 'HEADER', '&Text(Report title)', '10'),
    phrase(
      'body',
      'PARAGRAPH',
      `&DataSource(${table.id}.TITLE)&Text( / )&DataSource(party.LABEL)&Text( / )&DataSource(${table.id}.COMPUTED)`,
      '20',
    ),
  ];
  const root = newFunction(prefix + '_Run', table, 'XF000');
  root.table = '';
  root.name = 'Generate PDF';
  root.scripts = [
    reportRule(
      'execute',
      'execute',
      '',
      `
    var insert=instance.createTableOperator('Insert','${lookup.id}');
    insert.setValueOf('CODE','P'); insert.setValueOf('LABEL','Reference party'); insert.execute();
    var row=instance.createTableOperator('Insert','${table.id}');
    row.setValueOf('KEY','one'); row.setValueOf('TITLE','Uncommitted record'); row.setValueOf('LOOKUP','P'); row.execute();
    instance.parmMap.put('KEY','one'); instance.callFunction('${report.id}');
    instance.returnMap.put('RETURN_MESSAGE','Report ready');
  `,
    ),
  ];
  table.scripts = [
    reportRule(
      'before',
      'BR',
      '',
      `instance.setVariant('ORDER','BR'); ${table.id}_COMPUTED.setValue('computed');`,
    ),
    reportRule(
      'references',
      'AR',
      'BR()',
      `instance.setVariant('ORDER',instance.getVariant('ORDER')+'|BR()');`,
    ),
    reportRule(
      'beforeRef',
      'AR',
      'BR(party)',
      `instance.setVariant('ORDER',instance.getVariant('ORDER')+'|BR(party)');`,
    ),
    reportRule(
      'afterRef',
      'AR',
      'AR(party)',
      `instance.setVariant('ORDER',instance.getVariant('ORDER')+'|AR(party)');`,
    ),
    reportRule(
      'after',
      'AR',
      'AR()',
      `instance.returnMap.put('EVENTS',instance.getVariant('ORDER')+'|AR()');`,
    ),
  ];
  const edit = newFunction(prefix + '_Edit', table, 'XF200');
  document.tables = [table, lookup];
  document.functions = [
    root,
    report,
    edit,
    newFunction(prefix + '_List', table, 'XF100'),
    newFunction(prefix + '_PartyEdit', lookup, 'XF200'),
  ];
  document.menus = [{ id: 'MAIN', name: 'Main', functions: [root.id] }];
  return {
    definition: { formatVersion: 2 as const, documents: [document], mappings: [] },
    document,
    table,
    lookup,
    root,
    report,
    edit,
  };
}
