import { newField, newFunction, newTable } from '@xtea/model';
import { recordControlsFixture } from './r14-record-controls';
import { numberingFixture } from './numbering';

export function recordImagesFixture(prefix = 'Images') {
  const f = recordControlsFixture(prefix);
  f.document.attributes.ImageFileFolder = '<CURRENT>\\images';
  for (const id of ['PHOTO', 'FIXEDPHOTO', 'RULEPHOTO', 'DISABLEDPHOTO', 'HIDDENPHOTO']) {
    f.table.fields.push({
      ...newField(id, id),
      type: 'CHAR',
      size: 200,
      attributes: { TypeOptions: 'IMAGE', ...(id === 'FIXEDPHOTO' ? { NoUpdate: 'T' } : {}) },
    });
    f.form.fields.push({
      source: f.table.id + '.' + id,
      caption: id,
      visible: id !== 'HIDDENPHOTO',
      options: id === 'HIDDENPHOTO' ? 'HIDDEN' : 'WIDTH(400),ROWS(11)',
      tab: 'extra',
    });
  }
  f.table.scripts.find((script) => script.event === 'AR' && script.phase === 'BR()')!.text += `
    instance.setVariant('imageSnapshot',{field:${f.table.id}_PHOTO,old:${f.table.id}_PHOTO.oldValue});`;
  f.table.scripts.find((script) => script.event === 'BU' && script.phase === 'BR()')!.text += `
    var image=instance.getVariant('imageSnapshot');
    if(image && (image.field!==${f.table.id}_PHOTO || image.old!==${f.table.id}_PHOTO.oldValue)) throw Error('image identity/oldValue lost');
    ${f.table.id}_RULEPHOTO.setEditable(false);${f.table.id}_DISABLEDPHOTO.setEnabled(false);`;
  f.table.scripts.find((script) => script.event === 'AU')!.text += `
    var image=instance.getVariant('imageSnapshot');
    if(image && (image.field!==${f.table.id}_PHOTO || image.old!==${f.table.id}_PHOTO.oldValue)) throw Error('image save oldValue lost');`;
  return f;
}

/** Reserve independently, then retain an uncommitted parent and IMAGE record VM. */
export function addImageNumbering(f: ReturnType<typeof recordImagesFixture>) {
  const { numbers } = numberingFixture(f.table.id + '_Numbers');
  f.document.tables.push(numbers);
  f.document.attributes.NumberingTable = numbers.id;
  f.root.scripts[0]!.text =
    `instance.returnMap.put('Reserved',session.getNextNumber('PLAIN'));` + f.root.scripts[0]!.text;
  return numbers;
}

/** Uses the existing XF290 owner/common prompt exchange; no R14 prompt runtime. */
export function addImageReportPrompt(f: ReturnType<typeof recordImagesFixture>) {
  const table = newTable(f.table.id + '_Report', 'Image report');
  table.fields = [{ ...newField('KEY', 'Key'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['KEY'] }];
  table.scripts = [
    {
      id: 'reply',
      name: 'reply',
      event: 'AR',
      phase: 'BR()',
      attributes: {},
      text: `
    var choice=session.getOptionDialog();choice.addOption('Return image');choice.request('Report image confirmation');
    instance.returnMap.put('RETURN_CODE','00');instance.returnMap.put('IMAGE','second.png');`,
    },
  ];
  const report = newFunction(table.id + '_PDF', table, 'XF290');
  report.phrases = [
    {
      id: 'body',
      attributes: {
        Block: 'PARAGRAPH',
        Value: '&Text(Image report)',
        FontID: 'BODY',
        FontSize: '12',
      },
    },
  ];
  f.document.editorSystem = {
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
  f.document.tables.push(table);
  const seed = newFunction(table.id + '_Seed', table, 'XF200');
  f.document.functions.push(report, seed);
  f.form.fields.find((item) =>
    item.source.endsWith('.SEARCH'),
  )!.options = `PROMPT_CALL(${report.id}),PROMPT_CALL_TO_PUT(${f.table.id}.SEARCH),PROMPT_CALL_TO_PUT_TO(KEY),PROMPT_CALL_TO_GET(IMAGE),PROMPT_CALL_TO_GET_TO(${f.table.id}.PHOTO)`;
  return { report, seed };
}
