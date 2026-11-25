import { newFunction } from '@xtea/model';
import { executionFixture } from './execution';

export function workspaceSessionEndFixture(prefix = 'W5', failClose = false) {
  const f = executionFixture(prefix);
  const table = f.table.id;
  f.document.scripts = [
    {
      id: 'lifecycle',
      name: 'Lifecycle',
      event: 'LoginScript',
      phase: '',
      attributes: {},
      text: `
    if (session.getStatus() === 'ACT') {
      var w5Binding = { identity: session.getSessionID() };
      session.setAttribute('startup', 'ACT');
    } else {
      var phase = session.getStatus();
      if (!w5Binding || w5Binding.identity !== session.getSessionID()) throw Error('lost startup binding');
      var pending = session.createTableOperator('Select','${table}'); pending.addKeyValue('ID',1);
      var seen = pending.next() ? pending.getValueOf('NOTE') : 'empty';
      var marker = session.createTableOperator('Insert','${table}');
      marker.setValueOf('ID',phase==='ERR'?99:100); marker.setValueOf('COUNT',1);
      marker.setValueOf('NOTE',phase+':'+seen+':'+w5Binding.identity);
      if(marker.execute()!==1) throw Error('closing marker not written');
      ${failClose ? "throw Error('private closing script failure');" : ''}
    }
  `,
    },
  ];
  f.root.scripts[0]!.text = `
    var ext = instance.parmMap.get('MODE') === 'external';
    var insert = (ext ? session : instance).createTableOperator('Insert','${table}');
    insert.setValueOf('ID',1); insert.setValueOf('COUNT',1); insert.setValueOf('NOTE',ext?'external':'A');
    if(insert.execute()!==1) throw Error('could not write A');
  `;
  f.child.scripts[0]!.text =
    "instance.returnMap.put('RETURN_CODE','00'); instance.returnMap.put('CHILD_OK','yes');";
  const list = newFunction(prefix + '_Batch', f.table, 'XF110');
  list.attributes.InitialListing = 'T';
  list.scripts = [
    {
      id: 'intermediate',
      name: 'Intermediate',
      event: 'BR',
      phase: 'BR()',
      attributes: {},
      text: `
    instance.setErrorAndCloseFunction();
    if(instance.returnMap.get('RETURN_CODE')!=='99') throw Error('expected real close99');
    instance.callFunction('${f.child.id}');
    if(instance.returnMap.get('RETURN_CODE')!=='00') throw Error('expected child00');
  `,
    },
  ];
  f.document.functions.push(list);
  f.document.menus[0]!.functions.push(list.id);
  return { ...f, list };
}
