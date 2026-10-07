import { headerExecutionFixture, headerRule } from './header-execution';

/** Content-only contract fixture, usable with arbitrary IDs in the same binary. */
export function argumentContractsFixture(prefix = 'Arguments') {
  const m = headerExecutionFixture(prefix);
  const list = m.document.functions.find((fn) => fn.type === 'XF100')!;
  list.attributes.DetailFunction = '';
  list.attributes.ParmType = 'KEYS';
  m.root.scripts = [
    headerRule(
      `
    var parms=instance.getParmMap(), keys=parms.keySet(), oldReturn=instance.getReturnMap();
    parms.put('TENANT',2026);parms.put('CODE','A');parms.put('INITIAL_MESSAGE','Argument contract message');
    parms.put('INSTANCE_MODE','INQ');parms.put('ZERO',0);parms.put('EMPTY','');parms.put('NULL_VALUE',null);
    parms.put('REMOVE_ME','delete');parms.put('OBJECT',{value:1});
    var held=parms.get('OBJECT');
    instance.callFunction('${m.header.id}');
    if(instance.parmMap!==parms || keys.contains('INITIAL_MESSAGE') || oldReturn===instance.returnMap) throw Error('Map identity/consumption');
    if(parms.get('OBJECT')!==held || held.value!==2 || parms.containsKey('REMOVE_ME')) throw Error('shared object/map mutation');
    instance.returnMap.put('PARENT_STATE','retained');
    instance.returnMap.put('ZERO',parms.get('ZERO'));instance.returnMap.put('EMPTY',parms.get('EMPTY'));instance.returnMap.put('NULL_VALUE',parms.get('NULL_VALUE'));
    instance.returnMap.put('RETURN_MESSAGE','argument contracts completed');
  `,
      'execute',
    ),
  ];
  m.child.scripts = [
    headerRule(
      `
    instance.parmMap.get('OBJECT').value=2;
    instance.parmMap.remove('REMOVE_ME');instance.parmMap.put('CHILD_CHANGED','yes');
    instance.returnMap.put('RETURN_CODE','20');instance.returnMap.put('RETURN_MESSAGE','child message');
  `,
      'execute',
    ),
  ];
  return { ...m, list };
}
