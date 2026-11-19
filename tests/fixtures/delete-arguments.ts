import { newField, newFunction } from '@xtea/model';
import { aggregateNumberingDeleteFixture } from './aggregate-numbering-delete';
import { headerRule } from './header-execution';

/** R30 content-only DELETE Map probe; BD/AD order/checkpoints remain owned elsewhere. */
export function deleteArgumentsFixture(
  invocation: 'instance' | 'session' = 'instance',
  outcome = 'zero',
  returnTo?: string,
) {
  const f = aggregateNumberingDeleteFixture();
  const snapshotEpoch = ['snapshotEpoch', 'snapshotValueOnly'].includes(outcome);
  const terminalCode = [
    'late99',
    'snapshot99',
    'lateLong99',
    'snapshotLong99',
    'lateFloat99',
    'snapshotFloat99',
    'snapshotCodeAccessor',
    'snapshotReplacementFloat99',
  ].includes(outcome);
  f.header.fields.push({ ...newField('FLOAT_CODE', 'Floating code'), type: 'DECIMAL', scale: 1 });
  for (const fn of f.document.functions.filter((fn) => fn.table === f.header.id))
    fn.fields.push(
      newFunction('fields', f.header, 'XF200').fields.find(
        (field) => field.source === f.header.id + '.FLOAT_CODE',
      )!,
    );
  const child = newFunction('DeleteMapChild', f.header, 'XF000');
  child.table = '';
  child.scripts = [
    headerRule(
      `
    var p=instance.parmMap, object=p.get('OBJECT');
    var option=session.getOptionDialog();option.addOption('Continue');option.request('Child Map wait');
    if(p!==instance.parmMap || object!==p.get('OBJECT') || object.value!==2) throw Error('child identity');
    object.value=3;p.remove('REMOVE_ME');p.put('ZERO',0);p.put('EMPTY','');p.put('NULL_VALUE',null);
    var r=new instance.returnMap.constructor();r.put('OBJECT',object);r.put('ZERO',0);r.put('EMPTY','');r.put('NULL_VALUE',null);r.put('RETURN_CODE',0);r.put('RETURN_MESSAGE','');
    ${returnTo === undefined ? '' : `r.put('RETURN_TO',${JSON.stringify(returnTo)});`}
    instance.returnMap=r;
  `,
      'execute',
    ),
  ];
  f.aggregate.scripts = [
    headerRule(
      `
      var p=instance.parmMap, object=p.get('OBJECT'), r=instance.returnMap;
      instance.setVariant('heldParm',p);instance.setVariant('heldObject',object);
      object.value=2;p.put('BD_NULL',null);r.remove('REMOVE_RETURN');r.put('BD_ZERO',0);
      var option=session.getOptionDialog();option.addOption('Continue');option.request('BD Map wait');
      if(p!==instance.parmMap || object!==p.get('OBJECT') || r!==instance.returnMap || r.containsKey('REMOVE_RETURN')) throw Error('BD identity/deletion');
    `,
      'BD',
    ),
    headerRule(
      `
      var p=instance.getVariant('heldParm'), object=instance.getVariant('heldObject'), old=instance.returnMap;
      instance.callFunction('${child.id}');
      if(p!==instance.parmMap || object!==p.get('OBJECT') || object.value!==3 || p.containsKey('REMOVE_ME') || instance.returnMap===old || instance.returnMap.containsKey('BD_ZERO')) throw Error('AD child transfer');
      var r=instance.returnMap, view=r.keySet();
      var option=session.getOptionDialog();option.addOption('Continue');option.request('AD Map wait');
      if(p!==instance.parmMap || r!==instance.returnMap || view.contains('BD_ZERO')) throw Error('AD wait identity');
      r.put('AD_EMPTY','');r.put('AD_NULL',null);
      ${
        ['extraProxyStorage', 'transferHasInstance'].includes(outcome)
          ? `
        for(const carrier of [ScriptMap,LongBox,DecimalBox,NativeByteArray,XFByteArray,NativeBlob,NativeClob,ScriptField])
          Object.defineProperty(carrier,Symbol.hasInstance,{value(){instance.setProcessLog('hasInstance ran');throw Error('hasInstance ran');}});
      `
          : ''
      }
      ${
        outcome === 'transferDateSetter'
          ? `
        const when=new Date(42);when.note='internal';
        r.put('DATE_TEST',{when,invalid:new Date(NaN)});
        const setterError=new Error('array setter ran');
        Object.defineProperty(Array.prototype,'0',{set(){throw setterError;},configurable:true});
      `
          : ''
      }
      ${['extraProxyStorage', 'transferIterator'].includes(outcome) ? "Array.prototype[Symbol.iterator]=()=>{instance.setProcessLog('iterator ran');throw Error('iterator ran');};" : ''}
      ${outcome === 'proxyStorage' ? "p.data=new Proxy(p.data,{ownKeys(){instance.setProcessLog('trap ran');throw Error('trap ran');}});" : outcome === 'extraProxyStorage' ? "p.extra=new Proxy(p.extra,{get(){instance.setProcessLog('trap ran');throw Error('trap ran');}});" : ''}
      ${outcome === 'missing' ? "r.remove('RETURN_CODE');" : outcome === 'null' ? "r.put('RETURN_CODE',null);" : outcome === 'object' ? "r.put('RETURN_CODE',{});" : outcome === 'string99' ? "r.put('RETURN_CODE','99');" : outcome === 'numeric99' ? "r.put('RETURN_CODE',99);" : outcome === 'long99' ? "r.put('RETURN_CODE',p.get('LONG99'));" : outcome === 'float99' ? `r.put('RETURN_CODE',${f.header.id}_FLOAT_CODE.value);` : outcome === 'invalidMap' ? 'instance.returnMap={};' : outcome === 'invalidMap99' ? "session.setAttribute('DELETE_PENDING','discard');instance.returnMap={RETURN_CODE:'99',RETURN_MESSAGE:''};" : outcome === 'cancel' ? "instance.cancelWithMessage('delete cancelled');" : outcome === 'error' ? "throw Error('delete script error');" : ''}
      ${
        [
          'lateMissing',
          'lateNull',
          'lateKeys',
          'late99',
          'snapshot99',
          'lateLong99',
          'snapshotLong99',
          'lateFloat99',
          'snapshotFloat99',
          'snapshotCodeAccessor',
          'snapshotReplacementFloat99',
          'snapshotMissing',
          'snapshotNull',
          'snapshotInvalidMap99',
          'snapshotKeys',
          'snapshotEpoch',
          'snapshotValueOnly',
        ].includes(outcome)
          ? `
        session.setAttribute('DELETE_PENDING','pending');
        ${terminalCode ? "p.put('FINAL_RETURN',r);" : ''}
        var reads=0, codeReads=0, accessor={};
        Object.defineProperty(accessor,'value',{enumerable:true,get:function(){
          if(instance.returnMap.get('RETURN_CODE')==='30' && ++reads>=${outcome.startsWith('snapshot') ? 3 : 2}) {
            ${['lateMissing', 'snapshotMissing'].includes(outcome) ? "instance.returnMap.remove('RETURN_CODE');" : ['lateNull', 'snapshotNull'].includes(outcome) ? "instance.returnMap.put('RETURN_CODE',null);" : ['late99', 'snapshot99'].includes(outcome) ? "instance.returnMap.put('RETURN_CODE','99');" : ['lateLong99', 'snapshotLong99'].includes(outcome) ? "instance.returnMap.put('RETURN_CODE',p.get('LONG99'));" : ['lateFloat99', 'snapshotFloat99'].includes(outcome) ? `instance.returnMap.put('RETURN_CODE',${f.header.id}_FLOAT_CODE.value);` : outcome === 'snapshotCodeAccessor' ? `Object.defineProperty(r.data,'RETURN_CODE',{enumerable:true,configurable:true,get:function(){r.put('CODE_READS',++codeReads);return ${f.header.id}_FLOAT_CODE.value;}});` : outcome === 'snapshotReplacementFloat99' ? `var replacement=new r.constructor(r);replacement.put('RETURN_CODE',${f.header.id}_FLOAT_CODE.value);instance.returnMap=replacement;p.put('FINAL_RETURN',replacement);` : outcome === 'snapshotInvalidMap99' ? "instance.returnMap={RETURN_CODE:'99',RETURN_MESSAGE:''};" : snapshotEpoch ? `${outcome === 'snapshotEpoch' ? "p.get('EPOCH_MAP').put('TEMP',1);p.get('EPOCH_MAP').remove('TEMP');" : ''}p.get('EPOCH_MAP').put('KEEP',1);` : "instance.returnMap.remove('AD_NULL');instance.returnMap.put('LATE_OBJECT',object);instance.returnMap.put('LATE_MAP',new r.constructor({OBJECT:object,ZERO:0,EMPTY:'',NULL_VALUE:null}));"}
          }
          return 0;
        }});
        p.put('ACCESSOR',accessor);
      `
          : ''
      }
    `,
      'AD',
    ),
  ];
  f.aggregate.scripts.forEach((script, index) => {
    script.id = 'delete-map-' + index;
  });
  const root = newFunction('DeleteMapRoot', f.header, 'XF000');
  root.table = '';
  root.scripts = [
    headerRule(
      `
    var p=instance.parmMap, object=p.get('OBJECT'), old=instance.returnMap;
    ${snapshotEpoch ? "var epochMap=new p.constructor({KEEP:0});p.put('EPOCH_MAP',epochMap);var epochIterators=[epochMap.keySet(),epochMap.values(),epochMap.entrySet()].map(view=>view.iterator());" : ''}
    ${invocation === 'instance' ? `instance.callFunction('${f.aggregate.id}');var result=instance.returnMap;` : `var result=session.executeFunction('${f.aggregate.id}',p);`}
    if(p!==instance.parmMap || object!==p.get('OBJECT') || object.value!==3 || p.containsKey('REMOVE_ME') || p.get('BD_NULL')!==null) throw Error('parent argument corruption');
    ${invocation === 'instance' ? "if(result===old || result.containsKey('REMOVE_RETURN')) throw Error('parent replacement');" : "if(instance.returnMap!==old || !old.containsKey('REMOVE_RETURN') || old.get('RETURN_CODE')!=='00') throw Error('parent return corruption');instance.returnMap.put('CHILD_RESULT',result);"}
    ${
      snapshotEpoch
        ? `
    if(p.get('EPOCH_MAP')!==epochMap || epochMap.get('KEEP')!==1) throw Error('snapshot Map identity/value');
    epochIterators.forEach(iterator=> {
      var invalid=false;
      try { iterator.next(); } catch(error) { if(!String(error).includes('ConcurrentModificationException')) throw error;invalid=true; }
      if(invalid!==${outcome === 'snapshotEpoch'}) throw Error('snapshot structural epoch/value-only iterator');
    });
    `
        : ''
    }
    ${['lateKeys', 'snapshotKeys'].includes(outcome) ? "if(result.get('LATE_OBJECT')!==object || result.get('LATE_MAP').get('OBJECT')!==object || result.containsKey('AD_NULL')) throw Error('final snapshot aliases/keys');" : ''}
    ${
      terminalCode
        ? `
    var alias=p.get('FINAL_RETURN');
    if(alias.get('RETURN_CODE')!==result.get('RETURN_CODE')) throw Error('final code alias');
    alias.put('RETURN_MESSAGE','after return');
    if(result.get('RETURN_MESSAGE')!=='after return') throw Error('returned Map alias put');
    result.put('ALIAS_PROBE',object);
    if(alias.get('ALIAS_PROBE')!==object) throw Error('returned Map result put');
    alias.remove('ALIAS_PROBE');
    if(result.containsKey('ALIAS_PROBE')) throw Error('returned Map alias remove');
    result.remove('RETURN_MESSAGE');
    if(alias.containsKey('RETURN_MESSAGE')) throw Error('returned Map result remove');
    alias.put('RETURN_MESSAGE','');
    if(alias!==result) throw Error('returned Map identity');
    ${invocation === 'session' ? "if(instance.returnMap!==old || old.containsKey('AD_EMPTY') || old.containsKey('FINAL_RETURN')) throw Error('Session returnMap adoption');" : ''}
    `
        : ''
    }
    instance.returnMap.put('PARENT_OK',true);
  `,
      'execute',
    ),
  ];
  f.document.functions.push(root, child);
  f.document.menus = [{ id: 'DeleteMaps', name: 'Delete Maps', functions: [root.id] }];
  return { ...f, root, child };
}

export const deleteArgumentParameters = {
  LONG99: { $xteaLong: '99' },
  OBJECT: { value: 1 },
  REMOVE_ME: '',
  REMOVE_RETURN: 0,
  ZERO: 0,
  EMPTY: '',
  NULL_VALUE: null,
};
