import { newFunction } from '@xtea/model';
import { batchFixture } from './batch-list';
import { headerDetailFixture } from './header-detail';
import { headerRule } from './header-execution';

/** Arbitrary content, shared by storage and browser argument-contract regressions. */
export function retainedArgumentsFixture(prefix = 'RetainedArguments') {
  const batch = batchFixture(prefix);
  const detail = headerDetailFixture(prefix + 'Detail').documents[0]!;
  batch.document.tables.push(...detail.tables);
  batch.document.functions.push(...detail.functions);
  const aggregate = detail.functions.find((fn) => fn.type === 'XF310')!;
  const headerEdit = detail.functions.find((fn) => fn.id === prefix + 'Detail_PROJECT_EDIT')!;
  const aggregateRoot = newFunction(prefix + '_AggregateRoot', detail.tables[0]!, 'XF000');
  aggregateRoot.table = '';
  const child = newFunction(prefix + '_MapChild', detail.tables[0]!, 'XF000');
  child.table = '';
  child.scripts = [
    headerRule(
      `
    instance.parmMap.get('OBJECT').value=2;
    instance.parmMap.remove('REMOVE_ME');instance.parmMap.put('CHILD_ONLY',0);
    var result=new instance.returnMap.constructor();
    result.put('RETURN_CODE',0);result.put('RETURN_MESSAGE','');
    result.put('ZERO',0);result.put('EMPTY','');result.put('NULL_VALUE',null);
    instance.returnMap=result;
  `,
      'execute',
    ),
  ];
  const rootScript = (target: string) =>
    headerRule(
      `
    var p=instance.parmMap, held=p.get('OBJECT'), oldReturn=instance.returnMap;
    instance.callFunction('${target}');
    if(instance.parmMap!==p || p.get('OBJECT')!==held || held.value!==2 || p.containsKey('REMOVE_ME')) throw Error('shared argument identity');
    if(instance.returnMap===oldReturn || instance.returnMap.containsKey('REMOVE_ME')) throw Error('return replacement/deletion');
    instance.returnMap.put('PARENT_STATE','retained');
    instance.returnMap.put('ARG_HAS_MESSAGE',p.containsKey('INITIAL_MESSAGE'));
    instance.returnMap.put('ARG_MESSAGE',p.get('INITIAL_MESSAGE'));
  `,
      'execute',
    );
  batch.root.scripts = [rootScript(batch.batch.id)];
  aggregateRoot.scripts = [rootScript(aggregate.id)];
  const nestedRead = headerRule(
    `
    if(!instance.getVariant('called')) {
      if(instance.returnMap.get('RETURN_CODE')!=='21') throw Error('start code');
      instance.setVariant('called',true);
      instance.callFunction('${child.id}');
      instance.parmMap.put('INITIAL_MESSAGE','read supplied message');
    }
  `,
    'AR',
  );
  nestedRead.phase = 'AR()';
  batch.batch.scripts = [structuredClone(nestedRead)];
  aggregate.scripts = [structuredClone(nestedRead)];
  batch.document.functions.push(aggregateRoot, child);
  batch.document.menus[0]!.functions.push(aggregateRoot.id, child.id);
  return { ...batch, aggregate, aggregateRoot, child, headerEdit };
}
