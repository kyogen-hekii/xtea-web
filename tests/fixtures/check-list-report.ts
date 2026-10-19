import { newField, newFunction, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { reportFixture, reportRule } from './report-pdf';

export const checkListReportStages = [
  'BR',
  'BR()',
  'BR(party)',
  'AR(party)',
  'child',
  'AR()',
] as const;
export type CheckListReportStage = (typeof checkListReportStages)[number];
export type CheckListReportMode = 'ordinary' | 'checkpoint' | 'rollback' | 'check';
export const checkListReportTitle = (stage: string) => 'Report checklist ' + stage;

/** Actual XF290 read events, using the shared session dialog and checkpoint owner. */
export function checkListReportFixture(alternate = false, mode: CheckListReportMode = 'ordinary') {
  const prefix = alternate ? 'CompoundCheckReport' : 'CheckReport';
  const f = reportFixture(prefix);
  if (alternate) {
    f.table.fields.unshift({ ...newField('TENANT', 'Tenant'), nullable: false });
    f.table.fields.push({ ...newField('EXTRA', 'Extra payload'), size: 64 });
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
  const child = newFunction(prefix + '_Child', f.lookup, 'XF000');
  child.table = '';
  const probe = newFunction(prefix + '_Probe', f.lookup, 'XF000');
  probe.table = '';
  probe.scripts = [
    reportRule(
      'probe',
      'execute',
      '',
      `var d=session.getCheckListDialog();instance.returnMap.put('SELECTED',d.getListSelected());instance.returnMap.put('COUNT',d.getRowCount());`,
    ),
  ];
  f.document.functions.push(child, probe);
  f.report.phrases = [
    {
      ...f.report.phrases![1]!,
      attributes: {
        ...f.report.phrases![1]!.attributes,
        Value: `&DataSource(${f.table.id}.TITLE)&Text( / )&DataSource(party.LABEL)`,
      },
    },
  ];
  const note = (code: string) =>
    `var op=instance.createTableOperator('Insert','${f.lookup.id}');op.setValueOf('CODE','${code}');op.setValueOf('LABEL','${code}');op.execute();`;
  const choices = (stage: string) => `
    var d=session.getCheckListDialog();
    if(d!==session.getCheckListDialog())throw Error('dialog identity');
    d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();d.setWidth(620);
    var before=d.getRowCount();
    var answer=d.request('${checkListReportTitle(stage)}');
    var selected=d.getListSelected();
    if(d.getRowCount()!==2 || (answer===0 ? selected!=='A;B' : selected!==''))throw Error('checklist result/order');
    if(instance.parmMap.get('STOP')==='${stage}') {
      if(instance.parmMap.get('OUTCOME')==='decline' && answer===-1)throw Error('checklist declined: ${stage}');
      if(instance.parmMap.get('OUTCOME')==='failure')throw Error('checklist failure: ${stage}');
    }
    instance.returnMap.put('${stage}',selected);
  `;
  child.scripts = [
    reportRule(
      'child',
      'execute',
      '',
      `
    ${note('CHILD')}session.setAttribute('checkChild','pending');
    var shared=session.getCheckListDialog();
    if(shared.getRowCount()!==2 || shared.getListSelected()!=='A;B')throw Error('child did not share checklist');
    ${choices('child')}
  `,
    ),
  ];
  const stable = `if(instance.getVariant('field')!==${f.table.id}_TITLE || instance.getVariant('live').token!==37)throw Error('report binding/variant lost');`;
  f.table.scripts = checkListReportStages
    .filter((stage) => stage !== 'child')
    .map((stage, i) =>
      reportRule(
        'check-' + i,
        stage === 'BR' ? 'BR' : 'AR',
        stage === 'BR' ? '' : stage,
        `
      ${stage === 'BR' ? `instance.setVariant('field',${f.table.id}_TITLE);instance.setVariant('live',{token:37});` : ''}
      ${stable}
      var held=${f.table.id}_TITLE,old=held.oldValue,live=instance.getVariant('live');
      instance.setVariant('trace',(instance.getVariant('trace')||'')+'${stage}|');
      ${
        stage === 'AR()'
          ? `instance.callFunction('${child.id}');${stable}
        if(session.getCheckListDialog().getListSelected()!=='A;B')throw Error('parent did not share child result');
        ${mode === 'checkpoint' ? 'instance.commit();' : mode === 'rollback' ? 'instance.rollback();' : ''}`
          : ''
      }
      ${note('EVENT_' + i)}session.setAttribute('check' + ${i},'pending');
      ${choices(stage)}
      if(held!==${f.table.id}_TITLE || held.oldValue!==old || live!==instance.getVariant('live'))throw Error('suspended report state lost');
      ${stage === 'AR(party)' ? "if(party_LABEL.value!=='Reference party')throw Error('reference binding');" : ''}
      ${stage === 'AR()' ? `instance.returnMap.put('TRACE',instance.getVariant('trace'));` : ''}
    `,
      ),
    );
  f.root.scripts = [
    reportRule(
      'caller',
      'execute',
      '',
      `
    ${note('PARENT')}session.setAttribute('checkParent','pending');
    instance.callFunction('${f.report.id}');
    ${note('CALLER_AFTER')}session.setAttribute('checkCallerAfter','pending');
    ${choices('caller')}
    instance.rollback();instance.returnMap.put('RETURN_MESSAGE','Report checklist complete');
  `,
    ),
  ];
  if (mode === 'check') {
    f.lookup.scripts = [
      reportRule(
        'preview',
        'BC',
        'BR()',
        `if(${f.lookup.id}_CODE.value==='CHECK')instance.callFunction('${f.report.id}');`,
      ),
    ];
    f.root.scripts = [
      reportRule(
        'check-caller',
        'execute',
        '',
        `
      var e=instance.createTableEvaluator('${f.lookup.id}');e.setValueOf('${f.lookup.id}_CODE','CHECK');e.setValueOf('${f.lookup.id}_LABEL','preview');
      if(e.insert(true)!==0)throw Error('check count');instance.commit();
      instance.returnMap.put('CHECK',0);instance.returnMap.put('RETURN_MESSAGE','Report checklist complete');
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
          name: 'checklist-report.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
    // Function export omits Web table scripts/references; edit the canonical imported model normally.
    for (const table of f.document.tables) {
      const imported = definition.documents[0]!.tables.find((t) => t.id === table.id)!;
      imported.scripts = structuredClone(table.scripts);
      imported.references = structuredClone(table.references);
    }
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
    probe: document.functions.find((fn) => fn.id === probe.id)!,
  };
}
