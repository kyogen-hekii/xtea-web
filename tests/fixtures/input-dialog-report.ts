import { newField, newFunction, newTable, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportFixture, reportRule } from './report-pdf';

// XF290 has BR plus AR BR()/BR(alias)/AR(alias)/AR(); AS() is not a report phase.
export const inputReportPhases = ['BR', 'BR()', 'BR(party)', 'AR(party)', 'AR()'] as const;
export type InputReportPhase = (typeof inputReportPhases)[number];

/** Content-only probes in the real report read owner and common prompt/checkpoint stack. */
export function inputDialogReportFixture(
  alternate = false,
  preview = false,
  nativeImport = alternate,
) {
  const f = reportFixture(alternate ? 'CalendarInputReport' : 'DocumentInputReport');
  if (alternate) {
    f.table.fields.unshift({ ...newField('DAY', 'Day'), type: 'DATE', nullable: false });
    f.table.keys = [{ type: 'PK', fields: ['DAY', 'KEY'] }];
    f.report.attributes.KeyFields = 'DAY;KEY';
    f.edit.fields.unshift({
      source: f.table.id + '.DAY',
      caption: 'Day',
      options: '',
      visible: true,
    });
  }
  const key: Record<string, string> = alternate
    ? { DAY: '2026-10-19', KEY: 'one' }
    : { KEY: 'one' };
  const effects = newTable(alternate ? 'CalendarInputEffects' : 'DocumentInputEffects', 'Effects');
  effects.fields = [
    { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
    { ...newField('TEXT', 'Text'), size: 80 },
  ];
  effects.keys = [{ type: 'PK', fields: ['ID'] }];
  const note = (id: number, text: string) => `
    var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('ID',${id});op.setValueOf('TEXT',${JSON.stringify(text)});op.execute();
    session.setAttribute('ReportInput${id}',${JSON.stringify(text)});
  `;
  const nested = newFunction('ReportNestedInput', effects, 'XF000');
  nested.table = '';
  nested.scripts = [
    reportRule(
      'nested',
      'execute',
      '',
      `
    var d=session.getInputDialog();var code=d.addField('Nested value','ALPHA');code.setSize(40);code.setValue(instance.parmMap.get('CODE'));
    if(d.request('Report nested input')===0)instance.returnMap.put('CODE',code.getValue());
  `,
    ),
  ];
  const prompt = newFunction('ReportInputPrompt', effects, 'XF000');
  prompt.table = '';
  prompt.scripts = [
    reportRule(
      'prompt',
      'execute',
      '',
      `
    var code=instance.parmMap.get('CODE');
    if(instance.parmMap.get('AMOUNT')!==2.25 || instance.parmMap.get('FLAG')!==false || instance.parmMap.get('EMPTY')!=='' || instance.parmMap.get('DATE')!=='2024-02-29' || instance.parmMap.get('CHOICE').tag!=='original')throw Error('typed report PUT lost');
    if(['commit','rollback','normal99','explode'].includes(code)) {${note(100, 'prompt')}}
    var d=session.getInputDialog();var field=d.addField('Prompt value','ALPHA',0,'code');field.setSize(40);field.setValue(code);
    field.setPrompter('${nested.id}','code','CODE','CODE','code');
    var token={field};instance.setVariant('promptToken',token);
    var status=d.request('Report input prompt');
    if(instance.getVariant('promptToken')!==token || token.field!==field)throw Error('prompt VM replay');
    if(code==='explode')throw Error('report input prompt exploded');
    if(code==='commit')instance.commit();if(code==='rollback')instance.rollback();
    if(code==='normal99') {instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('CODE','forbidden GET');}
    else if(status===0) {
      instance.returnMap.put('CODE',field.getValue());instance.returnMap.put('AMOUNT',0);instance.returnMap.put('FLAG',false);instance.returnMap.put('EMPTY','');
      instance.returnMap.put('LOCKED','returned');instance.returnMap.put('CHOICE',{tag:'original'});
    }
  `,
    ),
  ];
  f.table.scripts = inputReportPhases.map((phase, index) =>
    reportRule(
      'input' + index,
      phase === 'BR' ? 'BR' : 'AR',
      phase === 'BR' ? '' : phase,
      `
    var field=${f.table.id}_TITLE;var alias=party_LABEL;var old=field.oldValue;
    if(${index}===0) {instance.setVariant('reportField',field);instance.setVariant('reportAlias',alias);}
    if(instance.getVariant('reportField')!==field || instance.getVariant('reportAlias')!==alias)throw Error('report field replaced');
    var token={phase:${JSON.stringify(phase)}};instance.setVariant('reportWait',token);
    ${note(10 + index, phase)}
    var d=session.getInputDialog();var list=d.getFieldList();
    var code=d.addField('Report code','ALPHA',0,'code');code.setSize(40);code.setValue('draft');code.setComment('Retained report field');
    var amount=d.addField('Report amount','NUMERIC',0,'amount');amount.setSize(8);amount.setDecimal(2);amount.setValue(2.25);
    var date=d.addField('Report date','DATE',1,'date');date.setValue('20240229');
    var choice=d.addField('Report choice','LISTBOX',1,'choice');var item={tag:'original'};choice.addItem('Original',item);choice.addItem('False',false);
    var flag=d.addField('Report flag','CHECKBOX',1,'flag');flag.setValue(false);
    var empty=d.addField('Report empty','ALPHA',1,'empty');empty.setValue('');
    var locked=d.addField('Report locked','ALPHA',-1,'locked');locked.setEditable(false);locked.setValue('trusted');
    var disabled=d.addField('Report disabled','ALPHA',1);disabled.setEditable(false);disabled.setValue('fixed');
    code.setPrompter('${prompt.id}','code;amount;flag;empty;date;choice','CODE;AMOUNT;FLAG;EMPTY;DATE;CHOICE','CODE;AMOUNT;FLAG;EMPTY;LOCKED;CHOICE','code;amount;flag;empty;locked;choice');
    d.setWidth(700);d.setMessageHeight(75);d.setMessage('Report ${phase} wait');
    var status=d.request('Report ${phase} input');
    if(list.get(0)!==code || choice.getValue()!==item || instance.getVariant('reportWait')!==token || field!==${f.table.id}_TITLE || field.oldValue!==old || alias!==party_LABEL)throw Error('report input or VM replay');
    if(status!==0)throw Error('Report input declined ${phase}');
    if(code.getValue()==='reject')throw Error('Report input rejected ${phase}');
    instance.returnMap.put('INPUT${index}',{code:code.getValue(),amount:amount.getValue(),date:date.getValue(),flag:flag.getValue(),empty:empty.getValue(),locked:locked.getValue()});
    ${note(20 + index, 'after ' + phase)}
  `,
    ),
  );
  f.report.phrases = [
    {
      ...f.report.phrases![1]!,
      attributes: {
        ...f.report.phrases![1]!.attributes,
        Value: `&DataSource(${f.table.id}.TITLE)&Text( / )&DataSource(party.LABEL)`,
      },
    },
  ];
  const parameters = Object.entries(key)
    .map(([key, value]) => `instance.parmMap.put(${JSON.stringify(key)},${JSON.stringify(value)});`)
    .join('');
  f.root.scripts = [
    reportRule(
      'owner',
      'execute',
      '',
      `
    var token={owner:true};instance.setVariant('reportOwner',token);${note(1, 'parent')}
    ${parameters}var result=session.executeFunction('${f.report.id}',instance.parmMap);
    if(instance.getVariant('reportOwner')!==token)throw Error('report parent VM replay');
    for(var i=0;i<5;i++)instance.returnMap.put('INPUT'+i,result.get('INPUT'+i));
    instance.returnMap.put('CHILD_CODE',result.get('RETURN_CODE'));instance.returnMap.put('OWNER','retained');
    ${note(2, 'tail')}
    var d=session.getInputDialog();d.addField('Caller value','ALPHA').setValue('tail');d.request('Caller after input report');
    instance.commit();instance.returnMap.put('RETURN_MESSAGE','Report input complete');
  `,
    ),
  ];
  if (preview) {
    effects.scripts = [
      reportRule(
        'preview',
        'BC',
        'BR()',
        `
      if(${effects.id}_ID.value===200) {${parameters}session.executeFunction('${f.report.id}',instance.parmMap);}
    `,
      ),
    ];
    f.root.scripts = [
      reportRule(
        'check',
        'execute',
        '',
        `
      var e=instance.createTableEvaluator('${effects.id}');e.setValueOf('${effects.id}_ID',200);e.setValueOf('${effects.id}_TEXT','preview');
      if(e.insert(true)!==0)throw Error('preview count');instance.commit();instance.returnMap.put('RETURN_MESSAGE','Report preview complete');
    `,
      ),
    ];
  }
  f.document.tables.push(effects);
  f.document.functions.push(prompt, nested);
  let definition: ApplicationDefinition = f.definition;
  if (nativeImport) {
    const imported = importLegacyFiles({
      name: 'Native date report inputs',
      files: [
        {
          name: 'input-report.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      imported.bundle,
      Object.fromEntries(imported.sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
    // Runtime-only export omits table scripts/references; install through canonical editing.
    for (const table of f.document.tables) {
      const target = definition.documents[0]!.tables.find((t) => t.id === table.id)!;
      target.scripts = structuredClone(table.scripts);
      target.references = structuredClone(table.references);
    }
  }
  const document = definition.documents[0]!;
  return {
    definition,
    document,
    key,
    preview,
    table: document.tables.find((t) => t.id === f.table.id)!,
    effects: document.tables.find((t) => t.id === effects.id)!,
    report: document.functions.find((fn) => fn.id === f.report.id)!,
    edit: document.functions.find((fn) => fn.id === f.edit.id)!,
    root: document.functions.find((fn) => fn.id === f.root.id)!,
    partyEdit: f.lookup.id.replace('_Party', '_PartyEdit'),
  };
}
