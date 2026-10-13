import { newFunction } from '@xtea/model';
import { headerRule } from './header-execution';
import { retainedArgumentsFixture } from './retained-arguments';

export type ReturnIdentityMode = 'fresh' | 'existing' | 'parameters';
export type ReturnIdentityType = 'XF000' | 'XF100' | 'XF110' | 'XF200' | 'XF300' | 'XF310';

/** Shared graph-export/restore probes, without platform dispatch by fixture IDs. */
export function returnMapIdentityFixture(
  type: ReturnIdentityType,
  invocation: 'instance' | 'session',
  mode: ReturnIdentityMode,
) {
  const f = retainedArgumentsFixture('ReturnIdentity');
  for (const fn of f.document.functions) if (fn !== f.seed) fn.scripts = [];
  const target =
    type === 'XF000'
      ? f.child
      : type === 'XF110'
        ? f.batch
        : f.document.functions.find((fn) => fn.type === type && fn.table === f.headerEdit.table)!;
  target.scripts = [
    headerRule(
      `
    if(!instance.getVariant('identityReady')) {
      instance.setVariant('identityReady',true);
      var p=instance.parmMap;
      var r=${mode === 'fresh' ? 'new p.constructor()' : mode === 'existing' ? "p.get('HELD')" : 'p'};
      r.put('RETURN_CODE',0);r.put('RETURN_MESSAGE','child');r.put('RETURN_TO','${f.root.id}');
      r.put('ZERO',0);r.put('EMPTY','');r.put('NULL_VALUE',null);r.put('ROUND_TRIP',false);
      instance.returnMap=r;
      ${mode === 'parameters' ? '' : "p.put('RETURN_ALIAS',r);"}
    }
  `,
      type === 'XF000' ? 'execute' : type === 'XF100' ? 'BR' : 'AR',
    ),
  ];
  const echo = newFunction('ReturnIdentity_Echo', f.document.tables[0]!, 'XF000');
  echo.table = '';
  echo.scripts = [
    headerRule(
      "instance.returnMap=instance.parmMap.containsKey('RETURNED') ? instance.parmMap.get('RETURNED') : instance.parmMap;instance.returnMap.put('ROUND_TRIP',true);",
      'execute',
    ),
  ];
  f.document.functions.push(echo);
  f.root.scripts = [
    headerRule(
      `
    var p=instance.parmMap, old=instance.returnMap, held=new p.constructor({SENTINEL:'held'}), object={value:1};
    p.put('HELD',held);p.put('OBJECT',object);
    ${invocation === 'instance' ? `instance.callFunction('${target.id}');var result=instance.returnMap;` : `var result=session.executeFunction('${target.id}',p);`}
    var alias=${mode === 'parameters' ? 'p' : "p.get('RETURN_ALIAS')"};
    if(alias!==result || ${mode === 'existing' ? 'result!==held' : mode === 'parameters' ? 'result!==p' : 'result===held'}) throw Error('returned Map identity');
    if(instance.parmMap!==p || p.get('OBJECT')!==object) throw Error('argument identity');
    ${invocation === 'session' ? "if(instance.returnMap!==old || old.containsKey('RETURN_ALIAS') || old.containsKey('ZERO')) throw Error('Session adopted returnMap');" : "if(instance.returnMap!==result || instance.returnMap===old) throw Error('instance adoption');"}
    ${invocation === 'instance' ? "if(result.containsKey('RETURN_TO')) throw Error('aliased self route retained');" : `if(result.get('RETURN_TO')!=='${f.root.id}') throw Error('Session routed returnMap');`}
    alias.put('RETURN_MESSAGE','after return');
    if(result.get('RETURN_MESSAGE')!=='after return') throw Error('alias put');
    result.put('MUTATION_PROBE',object);
    if(alias.get('MUTATION_PROBE')!==object) throw Error('result put');
    alias.remove('MUTATION_PROBE');
    if(result.containsKey('MUTATION_PROBE')) throw Error('alias remove');
    result.remove('RETURN_MESSAGE');
    if(alias.containsKey('RETURN_MESSAGE')) throw Error('result remove');
    alias.put('RETURN_MESSAGE','before echo');var iterator=alias.keySet().iterator();
    var echoed=session.executeFunction('${echo.id}',${mode === 'parameters' ? 'p' : 'new p.constructor({RETURNED:result})'});
    iterator.next();
    if(echoed!==result || alias!==echoed || !result.get('ROUND_TRIP')) throw Error('round-trip Map identity');
    if(instance.returnMap!==${invocation === 'session' ? 'old' : 'result'}) throw Error('echo adopted returnMap');
    result.put('RETURN_MESSAGE','identity checked');result.put('IDENTITY_OK',true);
    ${invocation === 'session' ? "old.put('CHILD_RESULT',result);" : ''}
    instance.returnMap.put('PARENT_OK',true);
  `,
      'execute',
    ),
  ];
  return { ...f, target, echo };
}
