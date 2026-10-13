import { newFunction } from '@xtea/model';
import { argumentContractsFixture } from './argument-contracts';
import { headerRule } from './header-execution';

export type EpochScope = 'root' | 'nested' | 'returned';
export type EpochMutation = 'add-remove' | 'remove-reinsert' | 'clear-repopulate' | 'values';

const iteratorChecks = `
  function capture(maps) { return maps.map(m=>[m.keySet(),m.values(),m.entrySet()].map(view=>view.iterator())); }
  function check(groups,changed,label) {
    groups.forEach((group,index)=>group.forEach(iterator=> {
      var invalid=false;
      try { iterator.next(); } catch(error) {
        if(!String(error).includes('ConcurrentModificationException')) throw error;
        invalid=true;
      }
      if(invalid!==(index===changed)) throw Error(label+' structural epoch lost or value-only iterator invalidated: '+index);
    }));
  }
`;

/** Balanced structural edits must survive shared VM graph round trips, not just key-set diffs. */
export function mapIterationEpochFixture(
  invocation: 'instance' | 'session',
  scope: EpochScope,
  mutation: EpochMutation,
  nestedCall = false,
) {
  const f = argumentContractsFixture('IteratorEpoch');
  f.root.table = '';
  f.child.table = '';
  const leaf = newFunction('IteratorEpoch_Leaf', f.table, 'XF000');
  leaf.table = '';
  const index = ['root', 'nested', 'returned'].indexOf(scope);
  const changed = mutation === 'values' ? -1 : index;
  const invoke = (id: string) =>
    invocation === 'instance'
      ? `instance.callFunction('${id}');var result=instance.returnMap;`
      : `var result=session.executeFunction('${id}',p);if(instance.returnMap!==old) throw Error('Session adopted returnMap');`;
  leaf.scripts = [
    headerRule(
      `
    var p=instance.parmMap, second=p.get('SECOND_PASS'), maps=[p,p.get('NESTED'),p.get('HELD_RETURN')];
    if(maps[1]!==p.get('ALIAS')) throw Error('nested Map alias');
    var option=session.getOptionDialog();option.addOption('Continue');option.request('Iterator epoch wait');
    if(!second) {
      var map=maps[${index}];
      ${mutation === 'add-remove' ? "map.put('TEMP',1);map.remove('TEMP');" : mutation === 'remove-reinsert' ? "var keep=map.remove('KEEP');map.put('KEEP',keep);" : mutation === 'clear-repopulate' ? 'var copy=new map.constructor(map);map.clear();map.putAll(copy);' : ''}
    }
    maps.forEach(map=>map.put('KEEP',second?2:1));
    var returned=maps[2];returned.put('ROUND_TRIP',returned.get('ROUND_TRIP')+1);returned.put('ITERATORS_OK',true);
    instance.returnMap=returned;
  `,
      'execute',
    ),
  ];
  f.child.scripts = [
    headerRule(
      `
    ${iteratorChecks}
    var p=instance.parmMap, old=instance.returnMap, maps=[p,p.get('NESTED'),p.get('HELD_RETURN')], iterators=capture(maps);
    ${invoke(leaf.id)}
    check(iterators,p.get('SECOND_PASS')?-1:${changed},'middle');
    if(instance.parmMap!==p || p.get('NESTED')!==maps[1] || p.get('ALIAS')!==maps[1] || result!==maps[2]) throw Error('middle Map identity');
    instance.returnMap=result;
  `,
      'execute',
    ),
  ];
  const target = nestedCall ? f.child : leaf;
  f.root.scripts = [
    headerRule(
      `
    ${iteratorChecks}
    var p=instance.parmMap, old=instance.returnMap, nested=new p.constructor({KEEP:0});
    var held=new p.constructor({RETURN_CODE:'00',KEEP:0,ROUND_TRIP:0,ITERATORS_OK:false,PARENT_OK:false});
    p.put('KEEP',0);p.put('SECOND_PASS',false);p.put('NESTED',nested);p.put('ALIAS',nested);p.put('HELD_RETURN',held);
    var maps=[p,nested,held], iterators=capture(maps);
    ${invoke(target.id)}
    check(iterators,${changed},'parent');
    if(instance.parmMap!==p || p.get('NESTED')!==nested || p.get('ALIAS')!==nested || result!==held) throw Error('parent Map identity');
    p.put('SECOND_PASS',true);iterators=capture(maps);
    ${invoke(target.id)}
    check(iterators,-1,'second value-only round trip');
    if(result!==held || maps.some(map=>map.get('KEEP')!==2) || held.get('ROUND_TRIP')!==2) throw Error('round-trip identity/values');
    ${invocation === 'session' ? "old.put('CHILD_RESULT',result);" : ''}
    instance.returnMap.put('PARENT_OK',true);
  `,
      'execute',
    ),
  ];
  f.document.functions.push(leaf);
  f.document.menus = [{ id: 'IteratorEpoch', name: 'Iterator epochs', functions: [f.root.id] }];
  return { ...f, leaf };
}
