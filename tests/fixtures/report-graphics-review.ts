import { newField, newFunction } from '@xtea/model';
import { reportGraphicsFixture, reportBarcodeCases } from './report-graphics';

/** Review regression content, not production dispatch. Labels are inserted by the
 * caller and remain uncommitted until the report closes. SQL stores A; final AR uses Z. */
export function reportGraphicsReviewFixture() {
  const f = reportGraphicsFixture();
  f.table.fields.push(
    ...['YES', 'NO'].map((id) => ({
      ...newField(id, id),
      attributes: { TypeOptions: 'BOOLEAN(Y;N)' },
    })),
  );
  f.document.functions.push(newFunction('Review_Edit', f.table, 'XF200'));
  const base = f.report.phrases![2]!;
  const phrase = (id: string, value: string, block = 'PARAGRAPH') => ({
    id,
    attributes: {
      ...base.attributes,
      Value: value,
      Block: block,
      FontID: 'BODY',
      FontStyle: 'NORMAL',
    },
  });
  f.report.phrases = [
    phrase(
      'reviewHeader',
      '&Text(H)&Line(12;20;200;20)&Rect(220;20;260;40)&Barcode(Graphics_Document.TITLE;EAN8)&Image(mark.png;0;0;20;10)',
      'HEADER',
    ),
    phrase(
      'reviewDate',
      '&Text(DATE=)&Date()&Text(|TIME=)&DateTime()&Text(|FIELD=)&DataSource(Graphics_Document.DAY)',
    ),
    phrase(
      'reviewBoolean',
      '&Text(YES=)&DataSource(Graphics_Document.YES)&Text(|NO=)&DataSource(Graphics_Document.NO)',
    ),
    ...reportBarcodeCases.map(([type], i) =>
      phrase('reviewBarcode' + i, `&Barcode(Graphics_Document.BAR${i};${type})`),
    ),
    phrase('reviewImage', '&DataSourceImage(Graphics_Document.PHOTO;0;0;20;10)'),
    phrase('reviewGeometry', '&Line(30;50;180;50)&Rect(300;50;320;70)&Text(Body geometry)'),
    phrase('reviewPages', '&Text(' + 'Repeated body '.repeat(1200) + ')'),
  ];
  const label = (id: string, code: string, text: string) => `
    var label=instance.createTableOperator('Insert','Labels');
    label.setValueOf('IDUSERKUBUN','${id}'); label.setValueOf('KBUSERKUBUN','${code}');
    label.setValueOf('TXUSERKUBUN','${text}'); label.setValueOf('SQLIST','1'); label.execute();`;
  let labels = '';
  for (const [i, [, value]] of reportBarcodeCases.entries()) {
    f.table.fields.find((field) => field.id === 'BAR' + i)!.attributes.TypeOptions =
      `KUBUN(BARS${i})`;
    labels += label('BARS' + i, 'A', 'not-the-final-label') + label('BARS' + i, 'Z', value);
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      `row.setValueOf('BAR${i}','${value}');`,
      `row.setValueOf('BAR${i}','A');`,
    );
  }
  f.table.fields.find((field) => field.id === 'PHOTO')!.attributes.TypeOptions =
    'IMAGE,KUBUN(PICTURES)';
  labels += label('PICTURES', 'A', 'missing-before-AR.png') + label('PICTURES', 'Z', 'mark.png');
  f.root.scripts[0]!.text =
    labels +
    f.root.scripts[0]!.text.replace(
      "row.setValueOf('PHOTO','mark.png');",
      "row.setValueOf('PHOTO','A'); row.setValueOf('YES','Y'); row.setValueOf('NO','N');",
    );
  f.table.scripts.find((script) => script.id === 'after')!.text += `
    ${reportBarcodeCases.map((_, i) => `Graphics_Document_BAR${i}.setValue('Z');`).join('\n')}
    Graphics_Document_PHOTO.setValue('Z');`;
  return f;
}
