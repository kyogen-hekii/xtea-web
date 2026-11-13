import { newFunction } from '@xtea/model';
import { reportRule } from './report-pdf';
import { reportTransactionFixture, type TransactionReportKind } from './report-transactions';

export type MalformedReportCaller =
  | 'direct'
  | 'common'
  | 'record'
  | 'input'
  | 'checklist'
  | 'option'
  | 'preloaded';

/** Definition-load failures caught by native XF290/XF390.execute, not terminal VM failures. */
export function malformedReportFixture(kind: TransactionReportKind, caller: MalformedReportCaller) {
  const f = reportTransactionFixture('BadDefinition' + kind.replaceAll('-', ''), false, kind);
  if (kind === 'XF290') f.report.attributes.KeyFields = 'MISSING';
  else f.report.details = [];
  const diagnostic = kind === 'XF290' ? 'PDFの処理キーを確認' : '表ブロックは1〜10';
  f.table.scripts = [
    reportRule(
      'must-not-read',
      'AR',
      'AR()',
      "throw Error('invalid definition ran report rules');",
    ),
  ];
  const call = `instance.callFunction('${f.report.id}');`;
  const owner = newFunction(f.prefix + '_Owner', f.lookup, 'XF200');
  owner.name = 'Malformed report record caller';
  owner.buttons = [{ caption: 'Close record', action: 'EXIT' }];
  f.document.functions.push(owner);
  if (caller === 'record') f.lookup.scripts = [reportRule('owner-read', 'AR', 'AR()', call)];
  const prefix = `${f.note('KEEP')}session.setAttribute('keep','kept');instance.commit();${f.note('BEFORE')}session.setAttribute('before','discard');`;
  const after = `${f.note('AFTER')}session.setAttribute('after','kept');instance.commit();`;
  const option = (title: string) =>
    `var option=session.getOptionDialog();option.addOption('Continue');option.request('${title}');`;
  const first =
    caller === 'checklist'
      ? `var list=session.getCheckListDialog();list.addRow('A','Alpha',true);list.request('After malformed report');`
      : option('After malformed report');
  f.root.scripts = [
    reportRule(
      'caller',
      'execute',
      '',
      caller === 'input'
        ? `
    ${prefix}
    var d=session.getInputDialog();d.setMessage('Caller message');
    var code=d.addField('Code','ALPHA',0,'code');code.setSize(80);code.setValue('draft');
    var tenant=d.addField('Tenant','ALPHA',-1,'tenant');tenant.setValue('2026');
    var key=d.addField('Key','ALPHA',-1,'key');key.setValue('one');
    code.setPrompter('${f.report.id}','tenant;key','TENANT;KEY','TITLE','code');
    d.request('Malformed report input');
    instance.returnMap.put('ACCEPTED',code.getValue());
    d.setMessage('Clean followup');d.request('Clean followup');
    ${after}
  `
        : `
    ${prefix}
    ${caller === 'record' ? `instance.parmMap.put('CODE','SCREEN');instance.callFunction('${owner.id}');` : call}
    instance.returnMap.put('CHILD_CODE',instance.returnMap.get('RETURN_CODE'));
    ${after}${first}${option('Clean followup')}
  `,
    ),
  ];
  if (caller === 'preloaded')
    f.document.menus[0]!.attributes = { FunctionsToBeLoaded: f.report.id };
  const seeds: { functionId: string; values: Record<string, string> }[] = [
    {
      functionId: f.prefix + '_Edit',
      values: { TENANT: '2026', KEY: 'one', TITLE: 'Report source' },
    },
    { functionId: owner.id, values: { CODE: 'SCREEN', LABEL: 'Owner source' } },
    ...(f.detailTable
      ? [
          {
            functionId: f.prefix + '_OutputEdit',
            values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'Detail' },
          },
        ]
      : []),
  ];
  return { ...f, owner, diagnostic, caller, seeds, parameters: { TENANT: '2026', KEY: 'one' } };
}
