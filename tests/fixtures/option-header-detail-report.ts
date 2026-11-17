import { newField, newFunction, newTable, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFixture } from './header-detail-report';
import { reportRule } from './report-pdf';

export type OptionHeaderReportMode = 'ordinary' | 'checkpoint' | 'rollback' | 'check';
export const optionHeaderReportStages = [
  'H:first',
  'H:second',
  'H:nested',
  'H:third',
  'L:first',
  'L:second',
  'L:nested',
  'L:third',
  'N:fresh',
] as const;
export type OptionHeaderReportStage = (typeof optionHeaderReportStages)[number];
export const optionHeaderReportTitles = [
  'Header choices',
  'Header choices',
  'Header child choices',
  'Header after child',
  'Line choices',
  'Line choices',
  'Line child choices',
  'Line after child',
  'Independent note choices',
];
export const optionHeaderReportWidths = [62, 62, 360, 620, 62, 62, 360, 620, 62];
export const optionHeaderReportCounts = [3, 4, 2, 4, 3, 4, 2, 4, 2];

/** Content-only OptionDialog probes in actual XF390 header and independent block owners. */
export function optionHeaderReportFixture(
  alternate = false,
  mode: OptionHeaderReportMode = 'ordinary',
) {
  const prefix = alternate ? 'CompoundDispatchOptions' : 'ReceiptOptions';
  const f = headerDetailReportFixture(prefix, alternate, 1);
  if (alternate) f.lines.fields.push(newField('UNRELATED', 'Unrelated payload'));
  const key: Record<string, string> = alternate ? { TENANT: 'north', KEY: 'one' } : { KEY: 'one' };
  const effects = newTable(prefix + '_Effects', 'Option effects');
  effects.fields = [newField('CODE', 'Code')];
  effects.keys = [{ type: 'PK', fields: ['CODE'] }];
  f.document.tables.push(effects);
  const note = (code: string) =>
    `var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('CODE','${code}');op.execute();`;
  const answer = (variable: string, title: string, stage: string) => `
    var ${variable}=d.request('${title}');
    if(instance.parmMap.get('STOP')==='${stage}') {
      if(instance.parmMap.get('OUTCOME')==='decline' && ${variable}===-1)throw Error('option declined: ${stage}');
      if(instance.parmMap.get('OUTCOME')==='failure')throw Error('option failure: ${stage}');
    }
  `;
  // Seed through the normal runtime, before installing the read-only report invocation.
  const seed = newFunction(prefix + '_Seed', f.table, 'XF000');
  seed.table = '';
  seed.scripts = [
    reportRule(
      'seed',
      'execute',
      '',
      f.root.scripts[0]!.text.replace(
        `instance.callFunction('${f.report.id}')`,
        'instance.commit()',
      ),
    ),
  ];
  f.document.functions.push(seed);
  f.table.scripts = [];
  const probe = (label: 'H' | 'L', field: string, title: string) => {
    const child = newFunction(prefix + '_Child' + label, f.table, 'XF000');
    child.table = '';
    child.scripts = [
      reportRule(
        'child-options',
        'execute',
        '',
        `
      ${note(label + '_CHILD')}session.setAttribute('option${label}Child','pending');
      var d=session.getOptionDialog();
      if(d.getRowCount()!==0 || d.getOptionAt(0)!=='')throw Error('child not fresh');
      d.addOption('Same');d.addOption('Same');d.setWidth(360);
      ${answer('nested', title + ' child choices', label + ':nested')}
      instance.returnMap.put('${label}_NESTED',nested);
    `,
      ),
    ];
    f.document.functions.push(child);
    return `
      ${note(label + '_BEFORE')}session.setAttribute('option${label}','pending');
      var held=${field};var original=held.value;var live={token:'${label}'};
      instance.setVariant('option${label}Live',live);
      var d=session.getOptionDialog();var other=session.getOptionDialog();
      if(d===other || d.getRowCount()!==0 || d.getOptionAt(0)!=='')throw Error('not fresh');
      d.addOption('Same');d.addOption('Same');d.addOption('Tail');
      if(d.getRowCount()!==3 || d.getOptionAt(1)!=='Same' || other.getRowCount()!==0)throw Error('ordered independent options');
      for(var invalid of [-1,3,99])if(d.getOptionAt(invalid)!=='')throw Error('invalid index');
      if(d.getOptionAt(0.5)!=='Same' || d.getOptionAt('length')!=='Same')throw Error('native index coercion');
      ${answer('first', title + ' choices', label + ':first')}
      ${note(label + '_AFTER')}
      d.addOption('Long retained option '.repeat(20));
      ${answer('second', title + ' choices', label + ':second')}
      d.setWidth(620);
      instance.callFunction('${child.id}');var nested=instance.returnMap.get('${label}_NESTED');
       // XF000.java:349–357,579–627 returns99. Explicit owner rejection keeps
       // this synthetic failure probe about report rollback, not Web call throws.
       if(instance.returnMap.get('RETURN_CODE')==='99' && instance.parmMap.get('STOP')==='${label}:nested' && ['decline','failure'].indexOf(instance.parmMap.get('OUTCOME'))>=0)
         throw Error('option '+(instance.parmMap.get('OUTCOME')==='decline'?'declined':'failure')+': ${label}:nested');
      if(held!==${field} || held.value!==original || instance.getVariant('option${label}Live')!==live || d.getRowCount()!==4 || d.getOptionAt(1)!=='Same')throw Error('dialog owner state lost');
      ${label === 'L' ? (mode === 'checkpoint' ? 'instance.commit();' : mode === 'rollback' ? 'instance.rollback();' : '') : ''}
      ${note(label + '_TAIL')}session.setAttribute('option${label}Tail','pending');
      ${answer('third', title + ' after child', label + ':third')}
      live.answers={FIRST:first,SECOND:second,NESTED:nested,THIRD:third,COUNT:d.getRowCount()};
    `;
  };
  f.report.scripts = [
    reportRule('header-options', 'AR', 'AR()', probe('H', f.table.id + '_TITLE', 'Header')),
  ];
  f.first.scripts = [
    reportRule('line-options', 'AR', 'AR()', probe('L', f.lines.id + '_TEXT', 'Line')),
  ];
  f.notes.scripts = [
    reportRule(
      'note-options',
      'AR',
      'AR()',
      `
    ${note('N_BEFORE')}var d=session.getOptionDialog();
    if(d.getRowCount()!==0 || d.getOptionAt(0)!=='')throw Error('block not fresh');
    d.addOption('Same');d.addOption('Same');
    ${answer('fresh', 'Independent note choices', 'N:fresh')}
    instance.returnMap.put('N_FRESH',fresh);
    // Native instance.callFunction adopts the child's Map; do not assume earlier header return keys survive a later detail call.
    for(var label of ['H','L'])for(var key of Object.keys(instance.getVariant('option'+label+'Live').answers))
      instance.returnMap.put(label+'_'+key,instance.getVariant('option'+label+'Live').answers[key]);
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
    var d=session.getOptionDialog();d.addOption('Finish');d.request('Caller after header report');
    instance.commit();instance.returnMap.put('RETURN_MESSAGE','Header report options completed');
  `,
    ),
  ];
  if (mode === 'check') {
    effects.scripts = [
      reportRule(
        'preview-options',
        'BC',
        'BR()',
        `
      if(${effects.id}_CODE.value==='CHECK')instance.callFunction('${f.report.id}');
    `,
      ),
    ];
    f.root.scripts = [
      reportRule(
        'preview',
        'execute',
        '',
        `
      var evaluator=instance.createTableEvaluator('${effects.id}');evaluator.setValueOf('${effects.id}_CODE','CHECK');
      var count=evaluator.insert(true);if(count!==0)throw Error('CHECK count');
      instance.returnMap.put('CHECK',count);instance.commit();
      instance.returnMap.put('RETURN_MESSAGE','Header report options completed');
    `,
      ),
    ];
  }
  let definition: ApplicationDefinition = f.definition;
  if (alternate) {
    const { bundle, sources } = importLegacyFiles({
      name: prefix,
      files: [
        {
          name: 'header-options.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
    // Native function-scoped export omits Web-created table scripts; ordinary canonical editing installs these probes.
    for (const table of f.document.tables)
      definition.documents[0]!.tables.find((t) => t.id === table.id)!.scripts = structuredClone(
        table.scripts,
      );
  }
  return { ...f, definition, document: definition.documents[0]!, prefix, mode, key, effects, seed };
}
