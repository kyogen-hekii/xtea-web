import { newField, newFunction, newTable, type ApplicationDefinition } from '@xtea/model';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { headerDetailReportFixture } from './header-detail-report';
import { reportRule } from './report-pdf';

export type CheckListHeaderReportMode = 'ordinary' | 'checkpoint' | 'rollback' | 'check';
export const checkListHeaderReportStages = [
  'H:BR',
  'H:BR()',
  'H:BR(party)',
  'H:AR(party)',
  'H:child',
  'H:AR()',
  'H:repeat',
  'L:BR',
  'L:BR()',
  'L:BR(unit)',
  'L:AR(unit)',
  'L:child',
  'L:AR()',
  'L:repeat',
  'N:BR',
  'N:BR()',
  'N:AR()',
] as const;
export type CheckListHeaderReportStage = (typeof checkListHeaderReportStages)[number];
export const checkListHeaderReportTitle = (stage: string) => 'Output checklist ' + stage;
export const checkListHeaderReportCode = (stage: string) => stage.replace(/[^a-zA-Z0-9]/g, '_');
export const checkListHeaderReportPrefix = [
  'PARENT',
  ...checkListHeaderReportStages.slice(0, 12).map(checkListHeaderReportCode),
];

/** Actual XF390 header/row/reference events. All behavior is editable definition content. */
export function checkListHeaderReportFixture(
  alternate = false,
  mode: CheckListHeaderReportMode = 'ordinary',
) {
  const prefix = alternate ? 'CompoundDispatchChecks' : 'ReceiptChecks';
  const f = headerDetailReportFixture(prefix, alternate, 1);
  if (alternate) f.lines.fields.push(newField('UNRELATED', 'Unrelated payload'));
  const key: Record<string, string> = alternate ? { TENANT: 'north', KEY: 'one' } : { KEY: 'one' };
  const effects = newTable(prefix + '_Effects', 'Checklist effects');
  effects.fields = [newField('CODE', 'Code')];
  effects.keys = [{ type: 'PK', fields: ['CODE'] }];
  f.document.tables.push(effects);
  const note = (code: string) => `
    var op=instance.createTableOperator('Insert','${effects.id}');op.setValueOf('CODE','${code}');op.execute();
    session.setAttribute('check${code}','pending');
  `;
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
  const probe = newFunction(prefix + '_Probe', f.table, 'XF000');
  probe.table = '';
  probe.scripts = [
    reportRule(
      'probe',
      'execute',
      '',
      `
    var d=session.getCheckListDialog();instance.returnMap.put('SELECTED',d.getListSelected());instance.returnMap.put('COUNT',d.getRowCount());
  `,
    ),
  ];
  f.document.functions.push(seed, probe);
  const choices = (stage: string) => `
    ${note(checkListHeaderReportCode(stage))}
    ${stage.endsWith(':child') || stage === 'caller' ? '' : `instance.getVariant('checkTrace').push('${stage}');`}
    var d=session.getCheckListDialog();
    if(d!==session.getCheckListDialog())throw Error('session dialog identity');
    d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();d.setWidth(620);
    var answer=d.request('${checkListHeaderReportTitle(stage)}'),selected=d.getListSelected();
    if(d.getRowCount()!==2 || (answer===0 ? selected!=='A;B' : selected!==''))throw Error('checklist result/order');
    if(instance.parmMap.get('STOP')==='${stage}') {
      if(instance.parmMap.get('OUTCOME')==='decline' && answer===-1)throw Error('checklist declined: ${stage}');
      if(instance.parmMap.get('OUTCOME')==='failure')throw Error('checklist failure: ${stage}');
      if(instance.parmMap.get('OUTCOME')==='native')instance.cancelWithMessage('');
    }
  `;
  const children = new Map<string, string>();
  for (const label of ['H', 'L']) {
    const child = newFunction(prefix + '_Child' + label, f.table, 'XF000');
    child.table = '';
    child.scripts = [
      reportRule(
        'child',
        'execute',
        '',
        `
      var shared=session.getCheckListDialog();
      if(shared.getRowCount()!==2 || shared.getListSelected()!=='A;B')throw Error('child session state');
      ${choices(label + ':child')}
      instance.returnMap.put('${label}_CHILD',selected);
    `,
      ),
    ];
    f.document.functions.push(child);
    children.set(label, child.id);
  }
  f.table.scripts = [];
  for (const [table, owner, label, textField] of [
    [f.table, f.report, 'H', 'TITLE'],
    [f.lines, f.first, 'L', 'TEXT'],
    [f.notes, f.second, 'N', 'MEMO'],
  ] as const) {
    table.scripts = [];
    owner.scripts = [];
    const field = table.id + '_' + textField;
    const alias = label === 'H' ? 'party' : 'unit';
    const phases =
      label === 'N'
        ? ['BR', 'BR()', 'AR()']
        : ['BR', 'BR()', 'BR(' + alias + ')', 'AR(' + alias + ')', 'AR()'];
    for (const [i, phase] of phases.entries()) {
      const stage = label + ':' + phase;
      const stable = `if(held!==${field} || held.value!==original || held.oldValue!==old || instance.getVariant('check${label}Live')!==live)throw Error('retained field/oldValue/variant: ${stage}');`;
      const body = `
        ${
          phase === 'BR'
            ? `
          ${label === 'H' ? "instance.setVariant('checkTrace',[]);" : ''}
          var primary=${field},cell={token:'${label}'};instance.setVariant('check${label}Live',cell);
        `
            : ''
        }
        if(primary!==${field})throw Error('column replaced between phases');
        var held=${field},original=held.value,old=held.oldValue,live=instance.getVariant('check${label}Live');
        ${label !== 'H' ? "if(!instance.returnMap.get('FILE_NAME'))throw Error('output name not stamped before detail');" : ''}
        ${phase === 'AR(' + alias + ')' ? `if(${alias}_LABEL.value!=='Reference party')throw Error('reference binding');` : ''}
        ${
          phase === 'AR()' && label !== 'N'
            ? `
          instance.getVariant('checkTrace').push('${label}:child');
          // XF000.java:349–357,579–627 returns99 rather than throwing. This
          // synthetic owner-failure probe explicitly rejects that child result;
          // unhandled native99 continuation is covered by RTF native-core tests.
          var heldMap=instance.returnMap,childResult=session.executeFunction('${children.get(label)}',instance.parmMap);${stable}
          if(childResult.get('RETURN_CODE')==='99' && instance.parmMap.get('STOP')==='${label}:child' && ['decline','failure'].indexOf(instance.parmMap.get('OUTCOME'))>=0)
            throw Error('checklist '+(instance.parmMap.get('OUTCOME')==='decline'?'declined':'failure')+': ${label}:child');
          if(heldMap!==instance.returnMap)throw Error('session child replaced caller Map');
          if(session.getCheckListDialog().getListSelected()!=='A;B')throw Error('child result not shared');
          ${label === 'L' ? (mode === 'checkpoint' ? 'instance.commit();' : mode === 'rollback' ? 'instance.rollback();' : '') : ''}
        `
            : ''
        }
        ${choices(stage)}${stable}
        ${phase === 'AR()' && label !== 'N' ? choices(label + ':repeat') + stable : ''}
        ${phase === 'AR()' ? `${field}.value='${label} selected '+selected;` : ''}
        ${label === 'N' && phase === 'AR()' ? "instance.returnMap.put('TRACE',instance.getVariant('checkTrace').join('|'));" : ''}
      `;
      // Both table and function/block rule targets use the same retained continuation.
      (i % 2 ? owner : table).scripts.push(
        reportRule(
          'check-' + label + '-' + i,
          phase === 'BR' ? 'BR' : 'AR',
          phase === 'BR' ? '' : phase,
          body,
        ),
      );
    }
  }
  f.root.scripts = [
    reportRule(
      'caller',
      'execute',
      '',
      `
    ${note('PARENT')}
    instance.callFunction('${f.report.id}');
    if(session.getCheckListDialog().getListSelected()!=='A;B')throw Error('caller session result');
    ${choices('caller')}
    instance.rollback();instance.returnMap.put('RETURN_MESSAGE','Header report checklist complete');
  `,
    ),
  ];
  if (mode === 'check') {
    effects.scripts = [
      reportRule(
        'preview',
        'BC',
        'BR()',
        `
      if(${effects.id}_CODE.value==='CHECK')instance.callFunction('${f.report.id}');
    `,
      ),
    ];
    f.root.scripts = [
      reportRule(
        'check-caller',
        'execute',
        '',
        `
      var e=instance.createTableEvaluator('${effects.id}');e.setValueOf('${effects.id}_CODE','CHECK');
      if(e.insert(true)!==0)throw Error('CHECK count');instance.commit();
      instance.returnMap.put('CHECK',0);instance.returnMap.put('RETURN_MESSAGE','Header report checklist complete');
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
          name: 'checklist-output.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
    definition.documents[0]!.editorSystem = structuredClone(f.document.editorSystem);
    for (const table of f.document.tables) {
      const imported = definition.documents[0]!.tables.find((t) => t.id === table.id)!;
      imported.scripts = structuredClone(table.scripts);
      imported.references = structuredClone(table.references);
    }
  }
  const document = definition.documents[0]!;
  const report = document.functions.find((fn) => fn.id === f.report.id)!;
  return {
    ...f,
    definition,
    document,
    prefix,
    mode,
    key,
    effects,
    seed,
    probe,
    report,
    table: document.tables.find((t) => t.id === f.table.id)!,
    lines: document.tables.find((t) => t.id === f.lines.id)!,
    notes: document.tables.find((t) => t.id === f.notes.id)!,
    first: report.details[0]!,
    second: report.details[1]!,
    root: document.functions.find((fn) => fn.id === f.root.id)!,
  };
}
