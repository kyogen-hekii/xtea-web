import { newDetail, newField, newFunction, newTable } from '@xtea/model';
import { retainedPromptFixture } from './prompt-exchange';
import { reportFixture, reportRule } from './report-pdf';
import { batchGroupingFixture } from './batch-grouping';

/** Real report owner, separate primary table, compound-key screen callers and typed InputDialog. */
export function reportPromptFixture(prefix = 'ReportPrompt', type: 'XF290' | 'XF390' = 'XF290') {
  const f = retainedPromptFixture(prefix);
  const output = reportFixture(prefix + 'Output');
  const { report, table, edit } = output;
  f.doc.editorSystem = output.document.editorSystem;
  f.doc.tables.push(...output.document.tables);
  f.doc.functions.push(report, edit);
  report.name = 'Prompt PDF';
  report.type = type;
  const lines = newTable(prefix + '_PrintLines', 'Report lines');
  lines.fields = [
    { ...newField('OWNER', 'Owner'), nullable: false },
    { ...newField('SEQ', 'Sequence'), type: 'INTEGER', nullable: false },
    newField('TEXT', 'Report detail'),
  ];
  lines.keys = [{ type: 'PK', fields: ['OWNER', 'SEQ'] }];
  const lineEdit = newFunction(prefix + '_PrintLineEdit', lines, 'XF200');
  if (type === 'XF390') {
    const block = newDetail('lines', table, lines);
    block.headerFields = ['KEY'];
    block.keyFields = ['OWNER', 'SEQ'];
    block.attributes = { FontID: 'BODY', FontSize: '10', OrderBy: lines.id + '.SEQ(A)' };
    block.columns = [{ source: lines.id + '.TEXT', caption: 'Detail', options: '', visible: true }];
    report.details = [block];
    report.headerKeys = ['KEY'];
    f.doc.tables.push(lines);
    f.doc.functions.push(lineEdit);
  }
  report.phrases = [
    {
      ...report.phrases![1]!,
      attributes: { ...report.phrases![1]!.attributes, Value: `&DataSource(${table.id}.TITLE)` },
    },
  ];
  table.scripts = [
    reportRule(
      'exchange',
      'AR',
      'AR()',
      `
    var input=instance.parmMap.get('INPUT');
    if(instance.parmMap.get('KEY')!=='A')throw Error('report PUT key lost');
    if(input==='explode')throw Error('recoverable report prompt');
    if(instance.parmMap.containsKey('N') && (instance.parmMap.get('N')!==0 || instance.parmMap.get('E')!=='' || instance.parmMap.get('F')!==false))throw Error('typed PUT lost');
    var d=session.getInputDialog();d.setMessage('Report received '+input+' / '+instance.parmMap.get('RETURN_TO'));
    var chosen=d.addField('Report value','ALPHA',0,'chosen');chosen.setSize(80);chosen.setValue(input);
    var year=d.addField('Year','ALPHA',-1,'year');year.setValue('2026');
    chosen.setPrompter('${prefix}_SELECT','year','${f.header.id}.TENANT','${f.header.id}.TITLE','chosen');
    var result=d.request('Report exchange');
    instance.returnMap.put('VALUE',chosen.getValue());instance.returnMap.put('ZERO',0);instance.returnMap.put('EMPTY','');instance.returnMap.put('NULL',null);
    instance.returnMap.put('KEY_REPLY',input==='protected'?'B':'A');
    if(result===-1)instance.cancelWithMessage('report cancelled');
    else if(input==='code99')instance.returnMap.put('RETURN_CODE','99');
    else if(input==='code10')instance.returnMap.put('RETURN_CODE','10');
    if(String(input).indexOf('route:')===0)instance.returnMap.put('RETURN_TO',String(input).substring(6));
  `,
    ),
  ];
  const options = (source: string, key: string, get: string, to: string) =>
    `PROMPT_CALL(${report.id}),PROMPT_CALL_TO_PUT(${source};${key}),PROMPT_CALL_TO_PUT_TO(INPUT;KEY),PROMPT_CALL_TO_GET(${get}),PROMPT_CALL_TO_GET_TO(${to})`;
  const record = f.doc.functions.find((fn) => fn.id === prefix + '_PROJECT_EDIT')!;
  record.fields.find((field) => field.source === f.header.id + '.TITLE')!.options = options(
    f.header.id + '.TITLE',
    f.header.id + '.CODE',
    'VALUE;NULL;KEY_REPLY',
    `${f.header.id}.TITLE;${f.header.id}.TENANT;${f.header.id}.CODE`,
  );
  f.aggregate.fields.find((field) => field.source === f.header.id + '.TITLE')!.options =
    record.fields.find((field) => field.source === f.header.id + '.TITLE')!.options;
  f.aggregate.details[0]!.columns.find(
    (field) => field.source === f.detail.id + '.LABEL',
  )!.options = options(
    f.detail.id + '.LABEL',
    f.header.id + '.CODE',
    'VALUE;ZERO;KEY_REPLY;NULL',
    `${f.detail.id}.LABEL;${f.detail.id}.COST;${f.detail.id}.OWNER;${f.detail.id}.YEAR`,
  );
  f.batch.filters[1]!.options = options(
    f.header.id + '.TITLE',
    f.header.id + '.CODE',
    'VALUE;KEY_REPLY',
    `${f.header.id}.TITLE;${f.header.id}.CODE`,
  );
  f.batch.filters.push({
    source: f.header.id + '.CODE',
    caption: 'Key',
    options: 'NON_EDITABLE,VALUE(A)',
    visible: true,
  });
  const list = f.doc.functions.find((fn) => fn.id === prefix + '_SELECT')!;
  // Keep the nested list separate from the prompt-calling list.
  const filter = structuredClone(list);
  filter.id = prefix + '_FILTER';
  filter.name = 'Report filter';
  filter.filters = structuredClone(f.batch.filters);
  filter.attributes.InitialListing = 'T';
  f.doc.functions.push(filter);
  const header = f.doc.functions.find((fn) => fn.type === 'XF300')!;
  header.details[0]!.filters = [
    {
      source: f.detail.id + '.LABEL',
      caption: 'Report filter',
      options: options(
        f.detail.id + '.LABEL',
        f.detail.id + '.OWNER',
        'VALUE',
        f.detail.id + '.LABEL',
      ),
      visible: true,
    },
    {
      source: f.detail.id + '.OWNER',
      caption: 'Key',
      options: 'NON_EDITABLE,VALUE(A)',
      visible: true,
    },
  ];
  const input = newFunction(prefix + '_INPUT', f.header, 'XF000');
  input.table = '';
  input.name = 'Report input';
  input.scripts = [
    reportRule(
      'input',
      'execute',
      '',
      `
    var d=session.getInputDialog();
    var value=d.addField('Value','ALPHA',0,'value');value.setSize(80);value.setValue('draft');
    var key=d.addField('Key','ALPHA',-1,'key');key.setValue('A');
    var n=d.addField('Number','NUMERIC',0,'number');n.setValue(0);
    var e=d.addField('Empty','ALPHA',0,'empty');e.setValue('');
    var flag=d.addField('Flag','CHECKBOX',0,'flag');flag.setValue(false);
    var note=d.addField('Note','ALPHA',0,'note');note.setValue('keep null');note.setEditable(false);
    var file=d.addField('File','ALPHA',0,'file');file.setSize(100);file.setEditable(false);
    value.setPrompter('${report.id}','value;key;number;empty;flag','INPUT;KEY;N;E;F','VALUE;ZERO;EMPTY;NULL;FILE_NAME','value;number;empty;note;file');
    value.marker=73;instance.setVariant('field',value);
    var accepted=d.request('Report parent');
    if(value!==instance.getVariant('field') || value.marker!==73)throw Error('parent field replaced');
    instance.returnMap.put('VALUES',{value:value.getValue(),number:n.getValue(),empty:e.getValue(),flag:flag.getValue(),note:note.getValue(),file:file.getValue(),accepted:accepted});
  `,
    ),
  ];
  f.doc.functions.push(input);
  return {
    ...f,
    output,
    report,
    reportTable: table,
    reportEdit: edit,
    lines,
    lineEdit,
    record,
    filter,
    headerCaller: header,
    input,
  };
}

/** XF390 has no PromptCallField UI. Its real detail rule may request an InputDialog prompter.
 * Native cancelWithMessage here sets01 after PDF creation began; unlike a header cancellation,
 * it does not suppress the PDF. InputDialog non99 GET and field00-only GET still differ. */
export function detailReportPromptFixture(prefix = 'DetailReportPrompt') {
  const f = reportPromptFixture(prefix, 'XF390');
  f.lines.scripts = [
    reportRule(
      'detailExchange',
      'AR',
      'AR()',
      `
    if(!/^report-.*\\.pdf$/.test(String(instance.returnMap.get('FILE_NAME'))))throw Error('FILE_NAME must precede detail rules');
    var header=instance.getVariant('header');
    var detail=${f.lines.id}_TEXT;detail.marker=91;instance.setVariant('detail',detail);
    ${f.reportTable.scripts[0]!.text}
    if(header!==instance.getVariant('header') || header.marker!==73 || header.getOldValue()!=='Actual report bytes')throw Error('report header lifetime lost');
    if(detail!==instance.getVariant('detail') || detail.marker!==91 || detail.getOldValue()!=='Independent report detail')throw Error('report detail lifetime lost');
    instance.returnMap.put('DETAIL',detail.getValue());
  `,
    ),
  ];
  f.reportTable.scripts = [
    reportRule(
      'headerLifetime',
      'AR',
      'AR()',
      `
    ${f.reportTable.id}_TITLE.marker=73;instance.setVariant('header',${f.reportTable.id}_TITLE);
  `,
    ),
  ];
  return f;
}

/** XF110 owns two additional component callers in its edit stage. */
export function groupedReportPromptFixture(
  prefix = 'GroupedReport',
  type: 'XF290' | 'XF390' = 'XF290',
) {
  const f = reportPromptFixture(prefix, type);
  const group = batchGroupingFixture(prefix + 'Group');
  group.batch.scripts = [];
  f.doc.tables.push(...group.document.tables);
  f.doc.functions.push(...group.document.functions);
  f.doc.attributes.NumberingTable = group.numbers.id;
  // Both component scopes own TENANT=2026. The report has an independent single-key table.
  f.reportTable.scripts[0]!.text = f.reportTable.scripts[0]!.text.replace(
    "get('KEY')!=='A'",
    "get('KEY')!=='2026'",
  );
  const options = (source: string, key: string) =>
    `PROMPT_CALL(${f.report.id}),PROMPT_CALL_TO_PUT(${source};${key}),PROMPT_CALL_TO_PUT_TO(INPUT;KEY),PROMPT_CALL_TO_GET(VALUE;NULL),PROMPT_CALL_TO_GET_TO(${source};${key})`;
  group.batch.columns.find((field) => field.source === group.table.id + '.NOTE')!.options = options(
    group.table.id + '.NOTE',
    group.table.id + '.TENANT',
  );
  group.batch.batchFields!.find((field) => field.source === group.header.id + '.COMMENT')!.options =
    options(group.header.id + '.COMMENT', group.header.id + '.TENANT');
  return { ...f, group };
}
