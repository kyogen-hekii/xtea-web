import { newFunction } from '@xtea/model';
import { reportRule } from './report-pdf';
import { reportTransactionFixture, type TransactionReportKind } from './report-transactions';

export type NativeOwnerReportEnding = 'missingCode' | 'invalidMap' | 'vm' | 'ordinary';

/** Imported/authored report content behind a real XF200 CALL, not a platform test hook. */
export function nativeOwnerTerminalFixture(
  kind: TransactionReportKind,
  api: 'instance' | 'session' = 'instance',
  ending: NativeOwnerReportEnding = 'missingCode',
) {
  const f = reportTransactionFixture('NativeOwner' + kind.replaceAll('-', ''), false, kind);
  const owner = newFunction(f.prefix + '_Owner', f.lookup, 'XF200');
  owner.name = 'Native record owner';
  owner.buttons = [
    { caption: 'Run nested report', action: `CALL(${f.report.id})`, position: 0 },
    { caption: 'Close owner', action: 'EXIT', position: 1 },
  ];
  f.document.functions.push(owner);
  f.table.scripts = [
    reportRule(
      'report-ending',
      'AR',
      'AR()',
      `
      ${f.note('REPORT_PENDING')}session.setAttribute('reportPending','discard');
      ${ending === 'missingCode' ? "instance.returnMap.remove('RETURN_CODE');" : ending === 'invalidMap' ? 'instance.returnMap={};' : ending === 'vm' ? 'function recurse(){return recurse()}recurse();' : "var ordinary=Error('RETURN_CODE must be a non-null scalar');ordinary.name='TerminalHostError';throw ordinary;"}
    `,
    ),
  ];
  f.root.scripts = [
    reportRule(
      'outer',
      'execute',
      '',
      `
      ${f.note('KEEP')}session.setAttribute('keep','kept');instance.commit();
      ${f.note('ROOT_PENDING')}session.setAttribute('rootPending','discard');
      instance.parmMap.put('CODE','SCREEN');
      ${api === 'instance' ? `instance.callFunction('${owner.id}');` : `session.executeFunction('${owner.id}',instance.parmMap);`}
      ${f.note('AFTER')}session.setAttribute('after','kept');instance.commit();
      instance.returnMap.put('AFTER_RAN',true);
    `,
    ),
  ];
  const seeds: { functionId: string; values: Record<string, string> }[] = [
    { functionId: f.prefix + '_Edit', values: { TENANT: '2026', KEY: 'one', TITLE: 'Report row' } },
    { functionId: owner.id, values: { CODE: 'SCREEN', LABEL: 'Existing owner row' } },
    ...(f.detailTable
      ? [
          {
            functionId: f.prefix + '_OutputEdit',
            values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'Detail row' },
          },
        ]
      : []),
  ];
  const parameters = { TENANT: '2026', KEY: 'one' };
  return { ...f, owner, seeds, parameters, api, ending };
}
