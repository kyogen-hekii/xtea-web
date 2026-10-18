import { newField, newFunction, newTable } from '@xtea/model';
import { reportFixture, reportRule } from './report-pdf';

/** Real XF290 owner, arbitrary schema, and no application-ID runtime dispatch. */
export function evaluatorReportFixture(prefix = 'ReportEvaluator') {
  const f = reportFixture(prefix);
  const work = newTable(prefix + '_Work', 'Evaluator work');
  work.fields = [
    { ...newField('CODE', 'Code'), nullable: false },
    { ...newField('QTY', 'Quantity'), type: 'INTEGER', nullable: false },
    { ...newField('REF', 'Party'), nullable: false },
  ];
  work.keys = [{ type: 'PK', fields: ['CODE'] }];
  work.references = [
    {
      id: 'party',
      target: f.lookup.id,
      alias: 'workParty',
      fields: [work.id + '.REF'],
      targetFields: ['CODE'],
      displayFields: ['LABEL'],
      enforce: true,
      attributes: {},
    },
  ];
  const child = newFunction(prefix + '_Child', work, 'XF000');
  child.table = '';
  child.scripts = [
    reportRule(
      'child',
      'execute',
      '',
      `
    for(var action of ['commit','rollback']) {
      var denied=false;try { instance[action](); } catch(e) { denied=e.message.includes('TableEvaluator'); }
      if(!denied) throw Error('child destroyed evaluator boundary');
    }
    var nested=instance.createTableEvaluator('${work.id}');
    nested.setValueOf('${work.id}_CODE','CHILD');nested.setValueOf('${work.id}_QTY',30);nested.setValueOf('${work.id}_REF','P');
    if(nested.insert()!==1) throw Error('child insert');
    session.setAttribute('ReportEvaluatorChild','pending');
    if(instance.parmMap.get('WAIT')) {
      var option=session.getOptionDialog();option.addOption('Resume report evaluator');
      if(option.request('Report evaluator wait')!==0) throw Error('child cancelled');
    }
  `,
    ),
  ];
  work.scripts = [
    reportRule(
      'nested',
      'BC',
      'BR()',
      `
      if(${work.id}_CODE.value==='OUTER') {
        var inner=instance.createTableEvaluator('${work.id}');
        inner.setValueOf('${work.id}_CODE','INNER');inner.setValueOf('${work.id}_QTY',20);inner.setValueOf('${work.id}_REF','P');
        if(inner.insert()!==1) throw Error('inner insert');
        if(${work.id}_CODE.value!=='OUTER') throw Error('nested evaluator lost binding');
        instance.callFunction('${child.id}');
        if(${work.id}_CODE.value!=='OUTER') throw Error('child lost evaluator binding');
      }
      if(${work.id}_CODE.value==='CHILD') {
        session.setAttribute('ReportEvaluatorAttempt','pending');
        if(instance.parmMap.get('MODE')==='quota') for(var i=0;i<10001;i++) session.getToday();
        if(instance.parmMap.get('MODE')==='interrupt') while(true) {}
      }
    `,
    ),
    reportRule(
      'late',
      'AC',
      '',
      `
      if(${work.id}_CODE.value==='OUTER' && ['lateFailure','uncaught'].includes(instance.parmMap.get('MODE')))
        throw Error('report evaluator late failure');
    `,
    ),
  ];
  const w = work.id;
  f.table.scripts.push(
    reportRule(
      'evaluator',
      'AR',
      'AR()',
      `
    // Table rules also run for read-only lists; this fixture's business action belongs to its report.
    if(instance.getFunctionID()==='${f.report.id}') {
    var mode=instance.parmMap.get('MODE') || 'save';
    var callerField=${f.table.id}_KEY, callerReference=party_LABEL;
    var shadow=instance.createTableEvaluator('${f.table.id}');
    shadow.setValueOf('${f.table.id}_KEY','shadow');
    shadow.evalScript('same-table binding', "if(${f.table.id}_KEY.value!=='shadow') throw Error('shadow binding');");
    if(${f.table.id}_KEY!==callerField || party_LABEL!==callerReference) throw Error('report binding lost');
    if(!shadow.getFieldOf('${f.table.id}_COMPUTED').isVirtualField()) throw Error('virtual metadata');
    shadow.getFieldOf('${f.table.id}_KEY').setWarning('caller-local warning');
    if(shadow.getFieldOf('${f.table.id}_KEY').getWarning()!=='caller-local warning' || callerField.getWarning()) throw Error('warning isolation');
    var parent=instance.createTableEvaluator('${f.lookup.id}');parent.addKeyValue('CODE','PARENT');
    if(parent.select()!==(instance.parmMap.get('PARENT')?1:0)) throw Error('report cannot see parent writes');
    var invalid=instance.createTableEvaluator('${w}');
    invalid.setValueOf('${w}_QTY',1);invalid.setValueOf('${w}_REF','P');
    if(invalid.insert(true)!==0 || !invalid.getFieldOf('${w}_CODE').isError()) throw Error('required validation');
    invalid.setValueOf('${w}_CODE','INVALID');invalid.setValueOf('${w}_REF','missing');
    if(invalid.insert()!==0 || !invalid.getFieldOf('${w}_REF').isError()) throw Error('reference validation');
    if(mode==='crud') {
      var probe=instance.createTableEvaluator('${w}');
      probe.setValueOf('${w}_CODE','PROBE');probe.setValueOf('${w}_QTY',4);probe.setValueOf('${w}_REF','P');
      if(probe.insert(true)!==0 || probe.insert()!==1) throw Error('insert/checkOnly');
      var duplicate=instance.createTableEvaluator('${w}');
      duplicate.setValueOf('${w}_CODE','PROBE');duplicate.setValueOf('${w}_QTY',5);duplicate.setValueOf('${w}_REF','P');
      if(duplicate.insert(true)!==0 || !duplicate.getFieldOf('${w}_CODE').isError()) throw Error('duplicate');
      var read=instance.createTableEvaluator('${w}');read.addKeyValue('CODE','PROBE');
      if(!read.next() || read.getValueOf('workParty_LABEL')!=='Reference party') throw Error('read/reference');
      if(read.getFieldOf('${w}_QTY').getOldValue()!==4) throw Error('oldValue');
      var stale=instance.createTableEvaluator('${w}');stale.addKeyValue('CODE','PROBE');stale.next();
      read.setValueOf('${w}_QTY',8);
      if(read.update(true)!==0 || read.update()!==1) throw Error('update/checkOnly');
      stale.setValueOf('${w}_QTY',99);
      var conflict=false;try { stale.update(); } catch(e) { conflict=e.message.includes('取得後にデータが変更'); }
      if(!conflict) throw Error('stale evaluator was not rejected');
      var fresh=instance.createTableEvaluator('${w}');fresh.addKeyValue('CODE','PROBE');
      if(!fresh.next() || fresh.getValueOf('${w}_QTY')!==8 || fresh.delete(true)!==0 || fresh.delete()!==1) throw Error('delete/checkOnly');
      fresh.clear();if(fresh.next()) throw Error('deleted row');
    }
    var ev=instance.createTableEvaluator('${w}');
    if(ev.getInstance()!==instance || ev.getSession()!==session) throw Error('caller context');
    ev.setValueOf('${w}_CODE','OUTER');ev.setValueOf('${w}_QTY',10);ev.setValueOf('${w}_REF','P');
    var count=-1;
    try { count=ev.insert(mode==='preview'); } catch(error) {
      if(mode!=='lateFailure') throw error;
      if(error.message!=='report evaluator late failure') throw error;
    }
    if(count!==(mode==='preview'?0:mode==='lateFailure'?-1:1)) throw Error('unexpected evaluator count');
    if(${f.table.id}_KEY!==callerField || party_LABEL!==callerReference || typeof globalThis.${w}_CODE!=='undefined')
      throw Error('report binding not restored after wait/failure');
    instance.returnMap.put('COUNT',count);
    ${f.table.id}_TITLE.setValue('Evaluator '+mode);
    }
  `,
    ),
  );
  // Keep the original pending record/reference inserts: the report must see them.
  f.root.scripts[0]!.text =
    f.root.scripts[0]!.text.replace(
      `instance.parmMap.put('KEY','one');`,
      `var parent=instance.createTableOperator('Insert','${f.lookup.id}');
     parent.setValueOf('CODE','PARENT');parent.setValueOf('LABEL','pending parent');parent.execute();
     instance.parmMap.put('PARENT',true);instance.parmMap.put('KEY','one');`,
    ) +
    `
    var visible=instance.createTableEvaluator('${w}');
    var expected=['preview','lateFailure'].includes(instance.parmMap.get('MODE'))?0:3;
    if(visible.select()!==expected) throw Error('parent cannot see report evaluator writes');
  `;
  const workEdit = newFunction(prefix + '_WorkEdit', work, 'XF200');
  f.document.tables.push(work);
  f.document.functions.push(child, workEdit, newFunction(prefix + '_WorkList', work, 'XF100'));
  return { ...f, work, child, workEdit };
}
