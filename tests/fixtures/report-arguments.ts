import { newFunction } from '@xtea/model';
import { reportTransactionFixture, type TransactionReportKind } from './report-transactions';
import { reportRule } from './report-pdf';

/** R30 content-only report Map contracts; no runtime dispatch depends on these IDs. */
export function reportArgumentsFixture(
  invocation: 'instance' | 'session' = 'instance',
  outcome = 'zero',
  prefix = 'ReportArguments',
  kind: TransactionReportKind = 'XF290',
) {
  const f = reportTransactionFixture(prefix, false, kind);
  const child = newFunction(prefix + '_MapChild', f.table, 'XF000');
  child.table = '';
  child.scripts = [
    reportRule(
      'child',
      'execute',
      '',
      `
    var p=instance.parmMap, object=p.get('OBJECT'), nested=p.get('NESTED');
    ${f.wait('Report child Map wait')}
    if(object!==p.get('OBJECT') || nested!==p.get('NESTED') || nested.get('OBJECT')!==object) throw Error('child held identity');
    object.value=3;nested.put('ZERO',0);p.remove('REMOVE_ME');p.put('CHILD_NULL',null);
    var r=new p.constructor({RETURN_CODE:0,RETURN_MESSAGE:'',ZERO:0,EMPTY:'',NULL_VALUE:null,OBJECT:object,NESTED:nested});
    instance.returnMap=r;
  `,
    ),
  ];
  f.document.functions.push(child);
  f.table.scripts = [
    reportRule(
      'before',
      'BR',
      '',
      `
      var p=instance.parmMap, r=instance.returnMap, object=p.get('OBJECT'), nested=p.get('NESTED');
      instance.setVariant('p',p);instance.setVariant('object',object);instance.setVariant('nested',nested);
      if(r===p || r.get('RETURN_CODE')!=='00' || r.get('OBJECT')!==object || r.get('NESTED')!==nested) throw Error('report shallow start copy');
      if(!p.containsKey('INITIAL_MESSAGE') || p.get('INITIAL_MESSAGE')!==null || p.get('INSTANCE_MODE')!==0 || p.get('DISABLED_BUTTON_LIST')!=='' || p.get('DISABLED_TAB_LIST')!==null) throw Error('report reserved argument consumption');
      object.value=2;p.put('BR_ZERO',0);r.remove('REMOVE_RETURN');
      ${f.note('REPORT')}
      session.setAttribute('reportMap','pending');
      ${f.wait('Report BR Map wait')}
      if(p!==instance.parmMap || r!==instance.returnMap || object!==p.get('OBJECT') || object.value!==2) throw Error('report BR wait identity');
    `,
    ),
    reportRule(
      'after',
      'AR',
      'AR()',
      `
      var p=instance.getVariant('p'), object=instance.getVariant('object'), nested=instance.getVariant('nested'), old=instance.returnMap;
      ${invocation === 'instance' ? `instance.callFunction('${child.id}');var childMap=instance.returnMap;` : `var childMap=session.executeFunction('${child.id}',p);`}
      if(p!==instance.parmMap || object!==p.get('OBJECT') || object.value!==3 || nested!==p.get('NESTED') || nested.get('ZERO')!==0 || p.containsKey('REMOVE_ME')) throw Error('report child argument identity');
      ${invocation === 'instance' ? "if(instance.returnMap===old || instance.returnMap.containsKey('REMOVE_RETURN')) throw Error('report child replacement');" : "if(instance.returnMap!==old || old.get('RETURN_CODE')!=='00') throw Error('report Session adoption');"}
      var r=instance.returnMap, view=r.keySet();
      r.put('ZERO',0);r.put('EMPTY','');r.put('NULL_VALUE',null);r.put('RETURN_MESSAGE','');r.remove('REMOVE_RETURN');
      p.put('FINAL_RETURN',r);
      ${f.wait('Report AR Map wait')}
      if(r!==instance.returnMap || p!==instance.parmMap || object!==p.get('OBJECT') || view.contains('REMOVE_RETURN')) throw Error('report AR wait identity');
      ${outcome === 'replace' ? "var replacement=new p.constructor({RETURN_CODE:0,RETURN_MESSAGE:'',OBJECT:object,NESTED:nested,ZERO:0,EMPTY:'',NULL_VALUE:null});instance.returnMap=replacement;p.put('FINAL_RETURN',replacement);" : outcome === 'missing' ? "r.remove('RETURN_CODE');" : outcome === 'null' ? "r.put('RETURN_CODE',null);" : outcome === 'object' ? "r.put('RETURN_CODE',{});" : outcome === 'invalidMap99' ? "instance.returnMap={RETURN_CODE:'99'};" : outcome === 'string99' ? "r.put('RETURN_CODE','99');" : outcome === 'long99' ? "r.put('RETURN_CODE',p.get('LONG99'));" : outcome === 'emptyCode' ? "r.put('RETURN_CODE','');" : outcome === 'cancel' ? "instance.cancelWithMessage('report cancelled');" : outcome === 'error' ? "throw Error('report Map failure');" : "r.put('RETURN_CODE',0);"}
      ${outcome === 'nullMessage' ? "r.put('RETURN_MESSAGE',null);" : outcome === 'absentMessage' ? "r.remove('RETURN_MESSAGE');" : outcome === 'zeroMessage' ? "r.put('RETURN_MESSAGE',0);" : ''}
      ${
        outcome.startsWith('late')
          ? `
        var accessor={};Object.defineProperty(accessor,'value',{enumerable:true,get:function(){
          session.setAttribute('reportAccessor','ran');
          ${outcome === 'lateMissing' ? "instance.returnMap.remove('RETURN_CODE');" : outcome === 'lateNull' ? "instance.returnMap.put('RETURN_CODE',null);" : outcome === 'lateMap' ? "instance.returnMap={RETURN_CODE:'99'};" : outcome === 'late99' ? "instance.returnMap.put('RETURN_CODE','99');" : outcome === 'lateReplace' ? "var replacement=new p.constructor({RETURN_CODE:0,RETURN_MESSAGE:'',OBJECT:object,NESTED:nested,ZERO:0,EMPTY:'',NULL_VALUE:null});instance.returnMap=replacement;p.put('FINAL_RETURN',replacement);" : "instance.returnMap.remove('NULL_VALUE');instance.returnMap.put('LATE_OBJECT',object);"}
          return 0;
        }});p.put('ACCESSOR',accessor);
      `
          : ''
      }
    `,
    ),
  ];
  if (outcome === 'outputError') f.report.phrases![0]!.attributes.FontID = 'missing-font';
  f.root.scripts = [
    reportRule(
      'root',
      'execute',
      '',
      `
    var p=instance.parmMap, object=p.get('OBJECT'), old=instance.returnMap, keys=p.keySet();
    var nested=new p.constructor({OBJECT:object});p.put('NESTED',nested);
    ${invocation === 'instance' ? `instance.callFunction('${f.report.id}');var result=instance.returnMap;` : `var result=session.executeFunction('${f.report.id}',p);`}
    if(p!==instance.parmMap || p.get('OBJECT')!==object || object.value!==3 || keys.contains('REMOVE_ME') || p.get('NESTED')!==nested || nested.get('OBJECT')!==object || nested.get('ZERO')!==0) throw Error('root argument corruption');
    ${invocation === 'instance' ? "if(result===old || result.containsKey('REMOVE_RETURN')) throw Error('root replacement');" : "if(instance.returnMap!==old || !old.containsKey('REMOVE_RETURN') || old.get('RETURN_CODE')!=='00') throw Error('root Session adoption');instance.returnMap.put('CHILD_RESULT',result);"}
    if(p.get('FINAL_RETURN')!==result) throw Error('report return alias');
    var resultKeys=result.keySet();result.put('ALIAS_ZERO',0);
    if(p.get('FINAL_RETURN').get('ALIAS_ZERO')!==0 || !resultKeys.contains('ALIAS_ZERO')) throw Error('report live returned view');
    result.remove('ALIAS_ZERO');
    if(p.get('FINAL_RETURN').containsKey('ALIAS_ZERO') || resultKeys.contains('ALIAS_ZERO')) throw Error('report returned delete');
    instance.returnMap.put('PARENT_OK',true);
    ${f.wait('Parent after report Maps')}
  `,
    ),
  ];
  return { ...f, child };
}

/** Move the nested Map exercise into a real detail row, after native FILE_NAME
 * assignment. Both source-shaped legacy and modern definitions use this model. */
export function configureReportDetailArguments(
  f: ReturnType<typeof reportArgumentsFixture>,
  outcome = 'zero',
) {
  if (!f.detailTable) throw Error('XF390 detail table required');
  const after = f.table.scripts.pop()!;
  f.detailTable.scripts = [
    reportRule(
      'detailBefore',
      'BR',
      '',
      `
      var p=instance.parmMap, r=instance.returnMap, keys=r.keySet();
      if(!/^report-.*\\.pdf$/.test(r.get('FILE_NAME')))throw Error('XF390 name timing');
      instance.setVariant('detailReturn',r);instance.setVariant('detailKeys',keys);
      ${f.wait('Report detail BR Map wait')}
      if(p!==instance.parmMap || r!==instance.returnMap || !keys.contains('FILE_NAME'))throw Error('detail BR held Maps');
    `,
    ),
    {
      ...after,
      text:
        after.text +
        `
      var before=instance.getVariant('detailReturn'), beforeKeys=instance.getVariant('detailKeys');
      if(!beforeKeys.contains('FILE_NAME') || !before.containsKey('FILE_NAME'))throw Error('detached old return view');
      ${outcome === 'removeFileName' ? "instance.returnMap.remove('FILE_NAME');" : outcome === 'nullFileName' ? "instance.returnMap.put('FILE_NAME',null);" : outcome === 'zeroFileName' ? "instance.returnMap.put('FILE_NAME',0);" : outcome === 'emptyFileName' ? "instance.returnMap.put('FILE_NAME','');" : ''}
    `,
    },
  ];
}

export function configureNestedReportFailure(
  f: ReturnType<typeof reportArgumentsFixture>,
  invocation: 'instance' | 'session',
) {
  f.table.scripts = [
    reportRule(
      'nestedFailure',
      'AR',
      'AR()',
      `
    var p=instance.parmMap, object=p.get('OBJECT');
    if(p.get('INNER')===true){
      ${f.note('CHILD')}session.setAttribute('childPending','discard');
      p.put('CHILD_ZERO',0);object.value=2;
      instance.returnMap=new p.constructor({RETURN_CODE:0,RETURN_MESSAGE:'',ZERO:0,EMPTY:'',NIL:null,OBJECT:object});
      ${f.wait('Nested failed report')}
      throw Error('nested report failure');
    }else{
      var old=instance.returnMap;${f.note('PARENT')}session.setAttribute('parentPending','discard');
      p.put('INNER',true);
      ${invocation === 'instance' ? `instance.callFunction('${f.report.id}');var failed=instance.returnMap;` : `var failed=session.executeFunction('${f.report.id}',p);`}
      if(p!==instance.parmMap || object!==p.get('OBJECT') || object.value!==2 || p.get('CHILD_ZERO')!==0 || failed.get('RETURN_CODE')!=='99') throw Error('failed report argument/return Map');
      ${invocation === 'session' ? "if(instance.returnMap!==old) throw Error('failed report Session adoption');" : "if(instance.returnMap===old) throw Error('failed report replacement');instance.returnMap=old;"}
      p.remove('INNER');instance.returnMap.put('FAILED_REPORT',failed);
      ${f.note('AFTER')}session.setAttribute('afterFailure','kept');
      ${f.wait('Continued report')}
    }
  `,
    ),
  ];
}

/** RV01: XF000 catches its script exception and returns99 (XF000:349–357,579–627).
 * The inner report deliberately rejects that result with its own exception.
 * Checkpoints deliberately include ancestor work, as native shared commits do. */
export function configureNestedReportCallFailure(
  f: ReturnType<typeof reportArgumentsFixture>,
  invocation: 'instance' | 'session',
  leafInvocation: 'instance' | 'session',
  checkpoint: 'none' | 'parent' | 'leaf' = 'none',
  outcome: 'success' | 'priorFailure' | 'priorTerminal' | 'parentError' | 'invalidMap' = 'success',
) {
  const checkpointReport = structuredClone(f.report);
  checkpointReport.id += '_Checkpoint';
  f.document.functions.push(checkpointReport);
  const prior = newFunction(f.prefix + '_PriorFailure', f.table, 'XF000');
  prior.table = '';
  prior.scripts = [
    reportRule(
      'priorFailure',
      'execute',
      '',
      outcome === 'priorTerminal'
        ? 'instance.returnMap={};' // Invalid terminal Map is not a caught script failure/valid99.
        : "throw Error('prior unrecovered function failure');",
    ),
  ];
  f.document.functions.push(prior);
  const call = (api: 'instance' | 'session', id: string) =>
    api === 'instance'
      ? `instance.callFunction('${id}');`
      : `session.executeFunction('${id}',instance.parmMap);`;
  f.child.scripts = [
    reportRule(
      'throwingFunction',
      'execute',
      '',
      `
    ${checkpoint === 'leaf' ? `${f.note('LEAF_KEPT')}session.setAttribute('checkpoint','leaf');session.executeFunction('${checkpointReport.id}',instance.parmMap);` : ''}
    ${f.note('LEAF_PENDING')}session.setAttribute('leafPending','discard');
    ${f.wait('Nested throwing function')}
    throw Error('nested valid function failure');
  `,
    ),
  ];
  f.table.scripts = [
    reportRule(
      'nestedCallFailure',
      'AR',
      'AR()',
      `
    if(instance.getFunctionID()!=='${checkpointReport.id}') {
      var p=instance.parmMap, object=p.get('OBJECT');
      if(p.get('INNER')===true) {
        ${f.note('CHILD')}session.setAttribute('childPending','discard');
        p.put('CHILD_ZERO',0);object.value=2;
        instance.returnMap=new p.constructor({RETURN_CODE:0,RETURN_MESSAGE:'',ZERO:0,EMPTY:'',NIL:null,OBJECT:object});
        ${call(leafInvocation, f.child.id)}
        throw Error('report deliberately rejects returned child99');
      } else {
        var old=instance.returnMap;
        ${checkpoint === 'parent' ? `${f.note('CHECKPOINT')}session.setAttribute('checkpoint','parent');instance.commit();` : ''}
        ${outcome === 'priorFailure' || outcome === 'priorTerminal' ? `try{${call(leafInvocation, prior.id)}}catch(error){instance.returnMap.put('PRIOR_FAILURE_CAUGHT',true);}` : ''}
        ${f.note('PARENT')}session.setAttribute('parentPending','discard');
        p.put('INNER',true);
        ${invocation === 'instance' ? `instance.callFunction('${f.report.id}');var failed=instance.returnMap;` : `var failed=session.executeFunction('${f.report.id}',p);`}
        if(p!==instance.parmMap || object!==p.get('OBJECT') || object.value!==2 || p.get('CHILD_ZERO')!==0 || failed.get('RETURN_CODE')!=='99')throw Error('recovered nested call Map');
        ${invocation === 'session' ? "if(instance.returnMap!==old)throw Error('nested call Session adoption');" : "if(instance.returnMap===old)throw Error('nested call replacement');instance.returnMap=old;"}
        p.remove('INNER');instance.returnMap.put('FAILED_REPORT',failed);
        ${f.note('AFTER')}session.setAttribute('afterFailure','kept');
        ${f.wait('Continued nested call')}
        ${outcome === 'parentError' ? "throw Error('parent unrecovered failure');" : outcome === 'invalidMap' ? "instance.returnMap={RETURN_CODE:'00'};" : checkpoint === 'parent' ? 'instance.commit();' : ''}
      }
    }
  `,
    ),
  ];
}

export const reportArgumentParameters = {
  TENANT: '2026',
  KEY: 'one',
  OBJECT: { value: 1 },
  REMOVE_ME: '',
  REMOVE_RETURN: 0,
  INSTANCE_MODE: 0,
  INITIAL_MESSAGE: null,
  DISABLED_BUTTON_LIST: '',
  DISABLED_TAB_LIST: null,
  ZERO: 0,
  EMPTY: '',
  NULL_VALUE: null,
  LONG99: { $xteaLong: '99' },
};
