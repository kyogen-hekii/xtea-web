import { headerRule } from './header-execution';
import type { retainedArgumentsFixture } from './retained-arguments';

export const cancellationPaths = ['main', 'sublist', 'aggregateRead', 'aggregateWrite'] as const;
export const cancellationTails = [
  'keep',
  'zero',
  '99',
  'missing',
  'null',
  'replacement',
  'child-zero',
  'child-99',
  'repeat',
] as const;
export type CancellationPath = (typeof cancellationPaths)[number];
export type CancellationTail = (typeof cancellationTails)[number];

/** Source: XF110:779–784, XF110_SubList:973–982, XF310:1086–1091.
 * Cancellation mutates the current Map during the API call, except in SubList.
 * Later script writes/replacement/callFunction adoption are not close-time resets. */
export function cancellationMapTiming(
  m: ReturnType<typeof retainedArgumentsFixture>,
  path: CancellationPath,
  tail: CancellationTail,
) {
  const screen = path === 'main' || path === 'sublist' ? m.batch : m.aggregate;
  const immediateCode = path === 'main' ? '01' : path === 'sublist' ? 0 : '21';
  const finalCode =
    tail === 'keep' || tail === 'repeat'
      ? immediateCode
      : tail === '99' || tail === 'child-99'
        ? '99'
        : tail === 'missing'
          ? undefined
          : tail === 'null'
            ? null
            : 0;
  const later = tail.startsWith('child-')
    ? `instance.callFunction('${m.child.id}');`
    : tail === 'replacement'
      ? "instance.returnMap=new instance.returnMap.constructor({RETURN_CODE:0,RETURN_MESSAGE:'replacement return'});"
      : tail === 'missing'
        ? "instance.returnMap.remove('RETURN_CODE');"
        : tail === 'keep'
          ? ''
          : `instance.returnMap.put('RETURN_CODE',${tail === 'repeat' || tail === 'zero' ? '0' : JSON.stringify(finalCode)});${tail === 'repeat' ? "instance.cancelWithMessage('second diagnostic');" : ''}`;
  const script = `
    if(${path === 'aggregateWrite' ? `${m.aggregate.table}_TITLE.value==='cancel-draft' && ` : ''}!instance.getVariant('timing-cancelled')) {
      instance.setVariant('timing-cancelled',true);
      var held=new instance.returnMap.constructor({RETURN_CODE:0,RETURN_MESSAGE:'existing return'});
      instance.returnMap=held;
      var entry=held.entrySet().iterator().next();
      var pause=session.getOptionDialog();pause.addOption('Continue');pause.request('Cancellation pause');
      instance.cancelWithMessage('timing diagnostic');
      instance.parmMap.put('SEEN',held.get('RETURN_CODE'));
      instance.parmMap.put('VIEW_SEEN',entry.getValue());
      instance.parmMap.put('SAME_MAP',instance.returnMap===held);
      ${later}
      instance.returnMap.put('SEEN',instance.parmMap.get('SEEN'));
      instance.returnMap.put('VIEW_SEEN',instance.parmMap.get('VIEW_SEEN'));
      instance.returnMap.put('SAME_MAP',instance.parmMap.get('SAME_MAP'));
    }
  `;
  m.batch.scripts = [];
  m.aggregate.scripts = [];
  screen.scripts = [
    headerRule(script, path === 'sublist' || path === 'aggregateWrite' ? 'BU' : 'AR', 'AR()'),
  ];
  m.child.scripts = [
    headerRule(
      `var pause=session.getOptionDialog();pause.addOption('Continue');pause.request('After cancellation child');instance.returnMap=new instance.returnMap.constructor({RETURN_CODE:${tail === 'child-99' ? "'99'" : '0'},RETURN_MESSAGE:'child return'});`,
      'execute',
    ),
  ];
  m.root.scripts = [
    headerRule(
      `
      session.setAttribute('parent-pending','pending');
      var op=instance.createTableOperator('Update','${m.headerEdit.table}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','parent pending');op.execute();
      instance.callFunction('${screen.id}');
      instance.returnMap.put('PARENT_STATE','retained');
      if(instance.returnMap.get('RETURN_CODE')!=='99') instance.commit();
    `,
      'execute',
    ),
  ];
  // The XF310 UPDATE handler stamps 20 for its ordinary cancel close, while
  // the API-time Map still shows 21 and deliberate later tails are preserved.
  const closeCode = path === 'aggregateWrite' && finalCode === '21' ? '20' : finalCode;
  return { immediateCode, finalCode: closeCode };
}
