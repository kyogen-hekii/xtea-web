import { newField, newFunction, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportFixture, reportRule } from './report-pdf';

export const optionReportStages = ['first', 'second', 'nested', 'third'] as const;
export type OptionReportStage = (typeof optionReportStages)[number];
export type OptionReportMode = 'ordinary' | 'checkpoint' | 'rollback' | 'check';
export const optionReportTitles = [
  'Report choices',
  'Report choices',
  'Nested report choices',
  'Report after child',
] as const;

/** Dialog-only probes in actual XF290 AR rules; no alternate transaction engine. */
export function optionReportFixture(alternate = false, mode: OptionReportMode = 'ordinary') {
  const prefix = alternate ? 'CompoundOptionReport' : 'OptionReport';
  const f = reportFixture(prefix);
  if (alternate) {
    f.table.fields.unshift({ ...newField('TENANT', 'Tenant'), nullable: false });
    f.table.fields.push({ ...newField('EXTRA', 'Unrelated payload'), size: 64 });
    f.table.keys = [{ type: 'PK', fields: ['TENANT', 'KEY'] }];
    f.report.attributes.KeyFields = 'TENANT;KEY';
    f.edit.fields.unshift({
      source: f.table.id + '.TENANT',
      caption: 'Tenant',
      options: '',
      visible: true,
    });
  }
  const key: Record<string, string> = alternate ? { TENANT: '2026', KEY: 'one' } : { KEY: 'one' };
  f.report.phrases = [
    {
      ...f.report.phrases![1]!,
      attributes: {
        ...f.report.phrases![1]!.attributes,
        Value: `&DataSource(${f.table.id}.TITLE)`,
      },
    },
  ];
  const child = newFunction(prefix + '_DialogChild', f.lookup, 'XF000');
  child.table = '';
  const note = (code: string) =>
    `var op=instance.createTableOperator('Insert','${f.lookup.id}');op.setValueOf('CODE','${code}');op.setValueOf('LABEL','${code}');op.execute();`;
  const answer = (variable: string, dialog: string, title: string, stage: OptionReportStage) => `
    var ${variable}=${dialog}.request('${title}');
    if(instance.parmMap.get('STOP')==='${stage}') {
      if(instance.parmMap.get('OUTCOME')==='decline' && ${variable}===-1) throw Error('option declined: ${stage}');
      if(instance.parmMap.get('OUTCOME')==='failure') throw Error('option failure: ${stage}');
    }
  `;
  child.scripts = [
    reportRule(
      'nested-option',
      'execute',
      '',
      `
    ${note('CHILD')}session.setAttribute('optionChild','pending');
    var d=session.getOptionDialog();
    if(d.getRowCount()!==0 || d.getOptionAt(0)!=='')throw Error('child not fresh');
    d.addOption('Same');d.addOption('Same');d.setWidth(360);
    ${answer('nested', 'd', optionReportTitles[2], 'nested')}
    instance.returnMap.put('NESTED',nested);
  `,
    ),
  ];
  f.document.functions.push(child);
  f.table.scripts = [
    reportRule(
      'report-options',
      'AR',
      'AR()',
      `
    ${note('REPORT_BEFORE')}session.setAttribute('optionReport','pending');
    var field=${f.table.id}_TITLE;
    var live={token:'retained'};instance.setVariant('optionLive',live);
    var d=session.getOptionDialog();
    if(d.getRowCount()!==0 || d.getOptionAt(0)!=='')throw Error('report not fresh');
    d.addOption('Same');d.addOption('Same');d.addOption('Tail');
    if(d.getRowCount()!==3 || d.getOptionAt(1)!=='Same')throw Error('duplicate order');
    for(var invalid of [-1,3,99])if(d.getOptionAt(invalid)!=='')throw Error('invalid index');
    if(d.getOptionAt(0.5)!=='Same' || d.getOptionAt('length')!=='Same')throw Error('native index coercion');
    ${answer('first', 'd', optionReportTitles[0], 'first')}
    ${note('REPORT_AFTER')}
    d.addOption('Long report option '.repeat(20));
    ${answer('second', 'd', optionReportTitles[1], 'second')}
    d.setWidth(620);
    instance.callFunction('${child.id}');
    // XF000.java:349–357,579–627 returns99. This synthetic owner-failure
    // probe explicitly rejects that result instead of relying on a Web throw.
    if(instance.returnMap.get('RETURN_CODE')==='99' && instance.parmMap.get('STOP')==='nested' && ['decline','failure'].indexOf(instance.parmMap.get('OUTCOME'))>=0)
      throw Error('option '+(instance.parmMap.get('OUTCOME')==='decline'?'declined':'failure')+': nested');
    var nested=instance.returnMap.get('NESTED');
    if(field!==${f.table.id}_TITLE || field.value!=='Option report record' || instance.getVariant('optionLive')!==live)throw Error('report dialog state lost');
    if(d.getRowCount()!==4 || d.getOptionAt(1)!=='Same')throw Error('parent options lost');
    ${mode === 'checkpoint' ? 'instance.commit();' : mode === 'rollback' ? 'instance.rollback();' : ''}
    ${note('REPORT_TAIL')}session.setAttribute('optionTail','pending');
    ${answer('third', 'd', optionReportTitles[3], 'third')}
    instance.returnMap.put('FIRST',first);instance.returnMap.put('SECOND',second);
    instance.returnMap.put('NESTED',nested);instance.returnMap.put('THIRD',third);
    instance.returnMap.put('COUNT',d.getRowCount());
  `,
    ),
  ];
  f.root.scripts = [
    reportRule(
      'caller',
      'execute',
      '',
      `
    ${note('PARENT')}session.setAttribute('optionParent','pending');
    instance.callFunction('${f.report.id}');
    ${note('CALLER_AFTER')}session.setAttribute('optionCallerAfter','pending');
    var done=session.getOptionDialog();done.addOption('Finish');done.request('Caller after report');
    instance.commit();instance.returnMap.put('RETURN_MESSAGE','Report options completed');
  `,
    ),
  ];
  if (mode === 'check') {
    f.lookup.scripts = [
      reportRule(
        'check-report',
        'BC',
        'BR()',
        `
      if(${f.lookup.id}_CODE.value==='CHECK')instance.callFunction('${f.report.id}');
    `,
      ),
    ];
    f.root.scripts = [
      reportRule(
        'preview',
        'execute',
        '',
        `
      var evaluator=instance.createTableEvaluator('${f.lookup.id}');
      evaluator.setValueOf('${f.lookup.id}_CODE','CHECK');
      evaluator.setValueOf('${f.lookup.id}_LABEL','Preview');
      var count=evaluator.insert(true);if(count!==0)throw Error('CHECK count');
      instance.returnMap.put('CHECK',count);instance.commit();
      instance.returnMap.put('RETURN_MESSAGE','Report options completed');
    `,
      ),
    ];
  }
  // Alternate content has compound keys, an extra physical field and a native
  // import round trip, then uses the same editable runtime definition as Web content.
  let definition: ApplicationDefinition = f.definition;
  if (alternate) {
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [
        {
          name: 'option-report.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
    // Function-scoped export does not carry newly Web-created table scripts.
    // Install the probe by ordinary canonical editing after importing the model.
    for (const table of f.document.tables)
      definition.documents[0]!.tables.find((t) => t.id === table.id)!.scripts = structuredClone(
        table.scripts,
      );
  }
  const document = definition.documents[0]!;
  return {
    definition,
    document,
    key,
    prefix,
    mode,
    table: document.tables.find((t) => t.id === f.table.id)!,
    effects: document.tables.find((t) => t.id === f.lookup.id)!,
    report: document.functions.find((fn) => fn.id === f.report.id)!,
    root: document.functions.find((fn) => fn.id === f.root.id)!,
    edit: document.functions.find((fn) => fn.id === f.edit.id)!,
  };
}
