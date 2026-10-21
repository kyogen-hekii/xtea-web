import { newFunction } from '@xtea/model';
import { reportTransactionFixture, type TransactionReportKind } from './report-transactions';
import { reportRule } from './report-pdf';

export type ReportChildEnding = 'save' | 'cancel' | '99' | 'error' | 'committed-error' | 'rollback';
export type ReportParentEnding = 'success' | 'cancel' | '99' | 'error';

/** Definition-driven report lifetime probe, shared by storage and ordinary browser entry. */
export function reportCallLifetimeFixture(
  prefix = 'ReportLifetime',
  ending: ReportChildEnding = 'save',
  parentEnding: ReportParentEnding = 'success',
  imported = false,
  target = '',
  checklist = false,
  kind: TransactionReportKind = 'XF290',
) {
  const f = reportTransactionFixture(prefix, imported, kind);
  const child = newFunction(prefix + '_Child', f.lookup, 'XF000');
  child.table = '';
  const grandchild = f.document.functions.find((fn) => fn.id === prefix + '_PartyEdit')!;
  grandchild.name = 'Lifetime saved child';
  const wait = (title: string) => `session.getInputDialog().request('${title}');`;
  child.scripts = [
    reportRule(
      'child',
      'execute',
      '',
      `
    ${f.note('CHILD_BEFORE')}session.setAttribute('childBefore','pending');
    ${
      ending === 'save' || ending === 'cancel'
        ? `
      instance.parmMap.remove('CODE');instance.parmMap.remove('INSTANCE_MODE');
      instance.callFunction('${grandchild.id}');
    `
        : `
      ${wait('Lifetime child wait')}
      ${ending === 'committed-error' ? 'instance.commit();' + f.note('CHILD_AFTER') + "session.setAttribute('childAfter','discard');" : ''}
      ${ending === 'rollback' ? 'instance.rollback();' : ''}
      ${ending === 'error' || ending === 'committed-error' ? "throw Error('lifetime child failure');" : ''}
      instance.returnMap.put('RETURN_CODE','${ending === '99' || ending === 'rollback' ? '99' : '00'}');
    `
    }
    ${target ? `instance.returnMap.put('RETURN_TO','${target}');` : ''}
  `,
    ),
  ];
  const field = f.table.id + '_TITLE';
  const identity = `
    if(held!==${field} || held!==instance.getVariant('field') || held.marker!==73 || token!==instance.getVariant('token'))throw Error('report VM/field/variant replaced');
    if(held.value!=='retained draft' || held.oldValue!=='retained draft')throw Error('report current/oldValue replaced');
    if(instance.getVariant('turns')!==1)throw Error('report replayed');
  `;
  f.report.name = 'Lifetime report';
  f.report.scripts = [
    reportRule(
      'keys',
      'BR',
      '',
      `
      // Ordinary menu launch has no picker; these defaults are application content.
      if(!${f.table.id}_TENANT.value)${f.table.id}_TENANT.value='2026';
      if(!${f.table.id}_KEY.value)${f.table.id}_KEY.value='one';
    `,
    ),
    reportRule(
      'lifetime',
      'AR',
      'AR()',
      `
      var turns=(instance.getVariant('turns')||0)+1;instance.setVariant('turns',turns);
      var held=${field};held.marker=73;held.value='retained draft';
      var token={marker:91};instance.setVariant('token',token);instance.setVariant('field',held);
      ${f.note('REPORT_BEFORE')}session.setAttribute('reportBefore','pending');
      var input=session.getInputDialog();var answer=input.addField('Lifetime answer','ALPHA');answer.setSize(40);
      input.request('Report lifetime input');
      ${identity}
      var failure='';
      try { instance.callFunction('${child.id}'); } catch(e) { failure=String(e);instance.setStatusMessage(failure); }
      ${identity}
      var childCode=instance.returnMap.get('RETURN_CODE');
      ${
        checklist
          ? `
        var checks=session.getCheckListDialog();checks.clear();checks.addRow('one','One',true);checks.addRow('two','Two');
        checks.request('Report lifetime continuation');instance.returnMap.put('CHECKS',checks.getListSelected());
      `
          : wait('Report lifetime continuation')
      }
      ${identity}
      ${f.note('REPORT_TAIL')}session.setAttribute('reportTail','pending');
      instance.returnMap.put('TURNS',turns);instance.returnMap.put('HELD',held.value);
      instance.returnMap.put('ANSWER',answer.getValue());instance.returnMap.put('CHILD_CODE',childCode);
      instance.returnMap.put('CHILD_FAILURE',failure);
      instance.returnMap.put('RETURN_CODE','${parentEnding === '99' ? '99' : '00'}');
      ${parentEnding === 'cancel' ? "instance.cancelWithMessage('report parent cancelled');" : ''}
      ${parentEnding === 'error' ? "throw Error('lifetime report failure');" : ''}
    `,
    ),
  ];
  f.root.scripts = [
    reportRule(
      'caller',
      'execute',
      '',
      `
    var token={caller:1};instance.setVariant('caller',token);
    ${f.note('CALLER_BEFORE')}session.setAttribute('callerBefore','pending');
    instance.parmMap.put('TENANT','2026');instance.parmMap.put('KEY','one');
    instance.callFunction('${f.report.id}');
    if(token!==instance.getVariant('caller'))throw Error('caller VM replaced');
    ${target ? '' : f.note('CALLER_TAIL') + "session.setAttribute('callerTail','discard');"}
    // The application translates dialog cancellation into an ordinary caller99.
    if(session.getInputDialog().request('Caller after report')===-1)instance.returnMap.put('RETURN_CODE','99');
  `,
    ),
  ];
  const record = f.document.functions.find((fn) => fn.id === prefix + '_Edit')!;
  record.name = 'Lifetime record caller';
  record.buttons = [
    { caption: 'Edit', action: 'EDIT', number: '2', position: 0 },
    { caption: 'Call lifetime report', action: `CALL(${f.report.id})`, number: '3', position: 1 },
    { caption: 'Close', action: 'EXIT', number: '10', position: 2 },
  ];
  record.scripts = [
    reportRule(
      'reads',
      'AR',
      'BR()',
      `
    var reads=(instance.getVariant('reads')||0)+1;instance.setVariant('reads',reads);
    if(reads!==1)throw Error('ordinary CALL unexpectedly reread parent');
    instance.setVariant('parentField',${field});
  `,
    ),
    reportRule(
      'check',
      'BU',
      'BR()',
      `
    if(instance.getVariant('parentField')!==${field} || ${field}.oldValue!=='before')throw Error('record owner replaced');
  `,
    ),
  ];
  if (f.detailTable) {
    // Two modern blocks over the same table must retain independent bindings.
    // The old root-Column format has exactly one normalized block.
    if (kind === 'XF390-modern') {
      const again = structuredClone(f.report.details[0]!);
      again.id = 'again';
      again.name = 'Again';
      // This is a new canonical block, not a second owner of imported native nodes.
      delete again.sourceNodeId;
      for (const column of again.columns) delete column.sourceNodeId;
      f.report.details.push(again);
    }
    const detailChild = newFunction(prefix + '_DetailChild', f.lookup, 'XF000');
    detailChild.table = '';
    detailChild.scripts = [reportRule('wait', 'execute', '', wait('Detail child wait'))];
    f.document.functions.push(detailChild);
    const cell = f.detailTable.id + '_TEXT';
    const retained = `
      if(localTurns!==1 || localToken!==instance.getVariant('blockToken') || localCell!==${cell} || localCell.marker!==81)throw Error('detail VM/field/variant replaced or replayed');
      if(localCell.value!=='retained row' || localCell.oldValue!=='retained row')throw Error('detail value/oldValue replaced');
      if(${field}!==instance.getVariant('field') || ${field}.value!=='retained draft')throw Error('inherited header field replaced');
    `;
    f.detailTable.scripts = [
      reportRule(
        'block-lifetime',
        'AR',
        'AR()',
        `
      if(typeof turns!=='undefined' || typeof held!=='undefined')throw Error('header script scope leaked');
      var localTurns=typeof localTurns==='undefined'?1:localTurns+1;
      var localCell=${cell};localCell.marker=81;localCell.value='retained row';
      var localToken={block:1};instance.setVariant('blockToken',localToken);
      ${wait('Detail lifetime input')}
      ${retained}
      session.executeFunction('${detailChild.id}',instance.parmMap);
      ${retained}
      var blocks=(instance.getVariant('blocks')||0)+1;instance.setVariant('blocks',blocks);
      instance.returnMap.put('BLOCKS',blocks);localCell.value='retained row '+blocks;
    `,
      ),
    ];
  }
  f.document.functions.push(child);
  f.document.menus = [{ id: 'MAIN', name: 'Main', functions: [f.report.id, f.root.id, record.id] }];
  return { ...f, child, grandchild, record, ending, parentEnding };
}
