import { newField, newFunction, newTable } from '@xtea/model';
import { reportFixture } from './report-pdf';
export const reportBarcodeCases = [
  ['EAN8', '96385074', 'EAN8'],
  ['EAN13', '4006381333931', 'EAN13'],
  ['39', 'HELLO-123', 'Code39Std'],
  ['128', 'Mixed case 123', 'Code128'],
  ['NW7', 'A12345-$:/.+B', 'Codabar'],
  ['PDF417', 'Offline data 1234567890', 'PDF417'],
] as const;
export const reportImageBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAIAAAB7QOjdAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAD0lEQVQImWP4z8Dwn4EBAAj+Af/KOtJRAAAAAElFTkSuQmCC';
export function reportGraphicsFixture() {
  const f = reportFixture('Graphics');
  f.document.attributes.DateFormat = 'jp10';
  f.document.attributes.ImageFileFolder = '<CURRENT>/pictures/';
  const choices = newTable('Labels', 'Labels');
  choices.fields = ['IDUSERKUBUN', 'KBUSERKUBUN', 'TXUSERKUBUN', 'SQLIST'].map((id) =>
    newField(id, id),
  );
  choices.keys = [{ type: 'PK', fields: ['IDUSERKUBUN', 'KBUSERKUBUN'] }];
  f.document.tables.push(choices);
  f.document.functions.push(newFunction('Labels_Edit', choices, 'XF200'));
  f.document.attributes.UserVariantsTable = choices.id;
  const variants = newTable('Variants', 'Variants');
  variants.fields = ['IDVARIANT', 'TXTYPE', 'TXVALUE'].map((id) => newField(id, id));
  variants.keys = [{ type: 'PK', fields: ['IDVARIANT'] }];
  f.document.tables.push(variants);
  f.document.attributes.VariantsTable = variants.id;
  f.table.fields.push(
    { ...newField('DAY', 'Date'), type: 'DATE' },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 20, scale: 2 },
    { ...newField('LONG', 'Exact integer'), type: 'BIGINT', size: 19 },
    { ...newField('STATE', 'Label'), attributes: { TypeOptions: 'KUBUN(STATUS)' } },
    { ...newField('PHOTO', 'Image'), attributes: { TypeOptions: 'IMAGE' } },
    ...reportBarcodeCases.map((_, i) => newField('BAR' + i, 'Barcode ' + i)),
  );
  f.report.attributes.PageSize = 'A4';
  f.report.attributes.Direction = 'NORMAL';
  const base = f.report.phrases![1]!;
  const phrase = (id: string, value: string, style = 'NORMAL', fontId = 'BODY') => ({
    id,
    attributes: { ...base.attributes, Value: value, FontStyle: style, FontID: fontId },
  });
  f.report.phrases = [
    {
      ...f.report.phrases![0]!,
      attributes: {
        ...f.report.phrases![0]!.attributes,
        Value: '&Text(Graphics)&Barcode(Graphics_Document.BAR0;EAN8)',
      },
    },
    phrase('japanese', '&DataSource(Graphics_Document.STATE)', 'BOLDITALIC', 'JP'),
    phrase(
      'data',
      '&DataSource(Graphics_Document.DAY)&Text( / )&DataSource(Graphics_Document.AMOUNT;a1)&Text( / )&DataSource(Graphics_Document.LONG;a1)',
      'BOLD',
    ),
    phrase('clock', '&Date(en00)&Text( / )&DateTime(en00)&Text( / )&SystemVariant(MARK)', 'ITALIC'),
    phrase(
      'geometry',
      '&Line(12;20;200;20)&Rect(220;20;260;40)&Text(Anchor)&Image(mark.png;4;-3;40;20)&DataSourceImage(Graphics_Document.PHOTO;-2;5;20;10)',
      'UNDERLINE',
    ),
    ...reportBarcodeCases.map(([type], i) =>
      phrase(
        'barcode' + i,
        `&Barcode(Graphics_Document.BAR${i}${type === 'NW7' ? '' : ';' + type})`,
      ),
    ),
  ];
  f.document.editorSystem!.printFonts.push({
    id: 'JP',
    attributes: { ID: 'JP', PDFFontName: 'fonts/japanese.ttf', PDFEncoding: 'Identity-H' },
  });
  // All rows are uncommitted until XF290 closes; KUBUN must use this connection too.
  f.root.scripts[0]!.text =
    `
    var labels=instance.createTableOperator('Insert','Labels');
    labels.setValueOf('IDUSERKUBUN','STATUS'); labels.setValueOf('KBUSERKUBUN','A');
    labels.setValueOf('TXUSERKUBUN','日本語'); labels.setValueOf('SQLIST','1'); labels.execute();
    var variant=instance.createTableOperator('Insert','Variants');
    variant.setValueOf('IDVARIANT','MARK'); variant.setValueOf('TXTYPE','STRING');
    variant.setValueOf('TXVALUE','Runtime marker'); variant.execute();
  ` +
    f.root.scripts[0]!.text.replace(
      'row.execute();',
      `
    row.setValueOf('DAY','2026-10-01'); row.setValueOf('AMOUNT','1.00');
    row.setValueOf('LONG','9007199254740993'); row.setValueOf('STATE','A'); row.setValueOf('PHOTO','mark.png');
    ${reportBarcodeCases.map(([, value], i) => `row.setValueOf('BAR${i}','${value}');`).join('\n')}
    row.execute();`,
    );
  f.table.scripts.find((script) => script.id === 'after')!.text +=
    `Graphics_Document_AMOUNT.setValue('-1234.56');`;
  return f;
}
