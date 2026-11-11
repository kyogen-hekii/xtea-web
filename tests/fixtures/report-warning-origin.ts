import { newField } from '@xtea/model';
import { reportFixture } from './report-pdf';

/** Two report definitions deliberately share the same image token/position. */
export function reportWarningOriginFixture() {
  const f = reportFixture('Origin');
  const secrets = [
    'https://r16-private-user:r16-private-password@r16-internal-host/photo.png?token=r16-query-secret#r16-fragment-secret',
    'C:\\r16-private-directory\\r16-private-image.png',
  ];
  f.table.fields.push({
    ...newField('PHOTO', 'Image'),
    size: 1024,
    attributes: { TypeOptions: 'IMAGE' },
  });
  f.report.name = 'Billing overview';
  f.report.phrases = [
    {
      ...f.report.phrases![1]!,
      attributes: {
        ...f.report.phrases![1]!.attributes,
        Value: `&DataSourceImage(${f.table.id}.PHOTO)&Text(First output)`,
      },
    },
  ];
  const second = structuredClone(f.report);
  second.id = 'Origin_SecondPDF';
  second.name = 'Dispatch overview';
  second.phrases![0]!.attributes.Value = `&DataSourceImage(${f.table.id}.PHOTO)&Text(Second output)`;
  f.document.functions.push(second);
  f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
    'row.execute();',
    `row.setValueOf('PHOTO',${JSON.stringify(secrets[0])});row.execute();`,
  ).replace(
    `instance.callFunction('${f.report.id}');`,
    `
    instance.callFunction('${f.report.id}');
    var image=instance.createTableOperator('Update','${f.table.id}');
    image.addKeyValue('KEY','one');image.setValueOf('PHOTO',${JSON.stringify(secrets[1])});image.execute();
    instance.callFunction('${second.id}');
  `,
  );
  return {
    ...f,
    second,
    secrets,
    origins: [f.report, second].map((fn) => ({ id: fn.id, name: fn.name })),
    listId: 'Origin_List',
  };
}
