import { newDetail, newField, newFunction, newTable } from '@xtea/model';
import { reportFixture } from './report-pdf';

/** Two structurally distinct applications; names are fixture content, never platform dispatch. */
export function headerDetailReportFixture(prefix = 'Dispatch', alternate = false, count = 75) {
  const f = reportFixture(prefix);
  f.report.type = 'XF390';
  f.report.attributes = {
    PageSize: 'A6',
    Direction: 'NORMAL',
    Margins: '18;18;20;20',
    WithPageNumber: 'T',
  };
  if (alternate) {
    f.table.fields.unshift({ ...newField('TENANT', 'Tenant'), nullable: false });
    f.table.keys = [{ type: 'PK', fields: ['TENANT', 'KEY'] }];
    f.report.headerKeys = ['TENANT', 'KEY'];
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "row.setValueOf('KEY'",
      "row.setValueOf('TENANT','north'); row.setValueOf('KEY'",
    ).replace(
      "instance.parmMap.put('KEY'",
      "instance.parmMap.put('TENANT','north'); instance.parmMap.put('KEY'",
    );
    f.edit.fields.unshift({
      source: f.table.id + '.TENANT',
      caption: 'Tenant',
      visible: true,
      options: '',
    });
  }
  const lines = newTable(prefix + '_Lines', 'Lines');
  lines.fields = [
    newField('OWNER', 'Owner'),
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
    newField('TEXT', 'Description'),
    { ...newField('QTY', 'Quantity'), type: 'BIGINT', size: 19 },
    { ...newField('PRICE', 'Price'), type: 'DECIMAL', size: 12, scale: 2 },
    newField('LOOKUP', 'Lookup'),
    { ...newField('ACTIVE', 'Active'), type: 'INTEGER' },
  ];
  if (alternate) lines.fields.unshift(newField('ORG', 'Organization'));
  lines.keys = [{ type: 'PK', fields: [...(alternate ? ['ORG'] : []), 'OWNER', 'SEQ'] }];
  lines.references = [
    {
      id: 'display',
      target: f.lookup.id,
      alias: 'unit',
      fields: [lines.id + '.LOOKUP'],
      targetFields: ['CODE'],
      displayFields: ['LABEL'],
      enforce: false,
      attributes: { Optional: 'T' },
    },
  ];
  const notes = newTable(prefix + '_Notes', 'Notes');
  notes.fields = [
    newField('PARENT', 'Parent'),
    { ...newField('N', 'Number'), type: 'INTEGER', nullable: false },
    newField('MEMO', 'Memo'),
  ];
  notes.keys = [{ type: 'PK', fields: ['PARENT', 'N'] }];
  const first = newDetail('lines', f.table, lines);
  first.name = 'Ordered items';
  first.headerFields = alternate ? ['TENANT', 'KEY'] : ['KEY'];
  first.keyFields = alternate ? ['ORG', 'OWNER', 'SEQ'] : ['OWNER', 'SEQ'];
  first.attributes = {
    FontID: 'BODY',
    FontSize: '8',
    FontStyle: 'NORMAL',
    CaptionFontSize: '12',
    CaptionFontStyle: 'BOLD',
    RowNoWidth: '7',
    FixedWhere: 'ACTIVE=1',
    OrderBy: 'unit.LABEL(A);' + lines.id + '.SEQ(D)',
  };
  first.columns = [
    {
      source: lines.id + '.TEXT',
      caption: 'Description',
      options: '',
      visible: true,
      attributes: { Width: '29', Alignment: 'LEFT' },
    },
    {
      source: 'unit.LABEL',
      caption: 'Unit',
      options: '',
      visible: true,
      attributes: { Width: '20', Alignment: 'LEFT' },
    },
    {
      source: lines.id + '.QTY',
      caption: 'Quantity',
      options: 'WITH_TOTAL,EDIT_CODE(a0)',
      visible: true,
      attributes: { Width: '27', Alignment: 'RIGHT' },
    },
    {
      source: lines.id + '.PRICE',
      caption: 'Price',
      options: 'WITH_TOTAL,EDIT_CODE(a0)',
      visible: true,
      attributes: { Width: '17', Alignment: 'RIGHT' },
    },
  ];
  const second = newDetail('notes', f.table, notes);
  second.name = 'Independent notes';
  second.headerFields = ['KEY'];
  second.keyFields = ['PARENT', 'N'];
  second.columns = [
    {
      source: notes.id + '.MEMO',
      caption: 'Memo',
      options: '',
      visible: true,
      attributes: { Width: '70', Alignment: 'LEFT' },
    },
  ];
  second.attributes = { FontID: 'BODY', FontSize: '10', FontStyle: 'ITALIC' };
  f.report.details = [first, second];
  f.report.phrases!.push({
    id: 'footer',
    attributes: {
      Block: 'FOOTER',
      Value: '&Text(END OF REPORT)',
      FontID: 'BODY',
      FontSize: '10',
      FontStyle: 'UNDERLINE',
      Alignment: 'RIGHT',
      SpacingAfter: '8',
    },
  });
  f.document.tables.push(lines, notes);
  f.document.functions.push(
    newFunction(prefix + '_LinesList', lines, 'XF100'),
    newFunction(prefix + '_NotesList', notes, 'XF100'),
  );
  const insert = `
    for(var i=1;i<=${count};i++) {
      var line=instance.createTableOperator('Insert','${lines.id}');
      ${alternate ? "line.setValueOf('ORG','north');" : ''}
      line.setValueOf('OWNER','one');line.setValueOf('SEQ',i);line.setValueOf('TEXT','Item '+i);
      line.setValueOf('QTY',i===1?'9007199254740993':'1');line.setValueOf('PRICE','1.25');line.setValueOf('LOOKUP','P');line.setValueOf('ACTIVE',1);line.execute();
    }
    var excluded=instance.createTableOperator('Insert','${lines.id}');
    ${alternate ? "excluded.setValueOf('ORG','north');" : ''}
    excluded.setValueOf('OWNER','one');excluded.setValueOf('SEQ',999);excluded.setValueOf('TEXT','EXCLUDED');excluded.setValueOf('QTY','1');excluded.setValueOf('PRICE','1');excluded.setValueOf('ACTIVE',0);excluded.execute();
    var unrelated=instance.createTableOperator('Insert','${notes.id}');unrelated.setValueOf('PARENT','other');unrelated.setValueOf('N',1);unrelated.setValueOf('MEMO','WRONG PARENT');unrelated.execute();
    var note=instance.createTableOperator('Insert','${notes.id}');note.setValueOf('PARENT','one');note.setValueOf('N',1);note.setValueOf('MEMO','Selected note');note.execute();
  `;
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    `instance.callFunction('${f.report.id}')`,
    insert + `instance.callFunction('${f.report.id}')`,
  );
  return { ...f, lines, notes, first, second, count };
}
