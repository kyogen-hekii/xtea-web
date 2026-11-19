import { newFunction, type ModelScript } from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '../../packages/legacy-import/src/index';
import {
  aggregateNumberingDeleteFixture,
  aggregateNumberingDeleteXml,
} from './aggregate-numbering-delete';
import { headerAddMapCase, headerExecutionFixture } from './header-execution';

export const keyRule = (text: string, event = 'BR'): ModelScript => ({
  id: 'key-owner-' + event,
  name: 'key owner',
  event,
  phase: '',
  text,
  attributes: {},
});
export type KeyInvocation = 'instance' | 'session' | 'session-separate';
export type KeyEnding = 'confirmed' | 'cancel' | 'retry-cancel' | 'failure';

/** Same runtime for Web composite keys and an imported native date-key definition. */
export function aggregateKeyInputFixture(native = false) {
  const f = aggregateNumberingDeleteFixture(native);
  if (native) {
    const { bundle, sources } = importLegacyFiles({
      name: 'key-owner',
      files: [
        {
          name: 'keys.xeaf',
          base64: Buffer.from(aggregateNumberingDeleteXml()).toString('base64'),
        },
      ],
    });
    f.definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
    f.document = f.definition.documents[0]!;
    f.aggregate = f.document.functions.find((fn) => fn.type === 'XF310')!;
    f.header = f.document.tables.find((t) => t.id === f.aggregate.table)!;
    f.line = f.document.tables.find((t) => t.id === f.aggregate.details[0]!.table)!;
  }
  const root = newFunction('KeyOwner', f.header, 'XF000');
  root.name = 'キー所有権の呼出';
  f.document.functions.unshift(root);
  f.document.menus = [{ id: 'keys', name: 'キー入力', functions: [root.id, f.aggregate.id] }];
  return { ...f, root };
}

/** Executable assertions shared by unit/browser: identity, epochs, aliases, RETURN semantics. */
export function keyOwnerCase(
  f: ReturnType<typeof aggregateKeyInputFixture>,
  invocation: KeyInvocation,
  ending: KeyEnding = 'confirmed',
  complete = false,
) {
  const keys = Object.keys(f.key);
  const partial = keys.length > 1 ? { [keys[1]!]: f.key[keys[1]!] } : {};
  const initial = complete ? f.key : partial;
  const puts = Object.entries(initial)
    .map(([id, value]) => `p.put('${id}',${JSON.stringify(value)});`)
    .join('');
  const expectedReturn =
    ending === 'confirmed'
      ? f.key
      : ending === 'retry-cancel' || ending === 'failure'
        ? f.otherKey
        : initial;
  const returnChecks = Object.entries(expectedReturn)
    .map(
      ([id, value]) =>
        `if(returned.get('${id}')!==${JSON.stringify(value)})throw Error('RETURN key ${id}');`,
    )
    .join('');
  rootScript();
  function rootScript() {
    f.root.scripts = [
      keyRule(
        `
      var owner=instance.parmMap,p=${invocation === 'session-separate' ? 'new owner.constructor()' : 'owner'},held={count:1};
      p.put('KEEP','caller');p.put('HELD',held);p.put('ALIAS',held);${puts}
      var it=p.keySet().iterator();
      var failed;
      try { ${invocation === 'instance' ? `instance.callFunction('${f.aggregate.id}');var returned=instance.returnMap;` : `var returned=session.executeFunction('${f.aggregate.id}',p);`} } catch(error) { failed=error; }
      if(owner!==instance.parmMap || ${invocation === 'session-separate' ? 'owner.size()!==0 ||' : ''} p.size()!==${3 + Object.keys(initial).length} || p.get('KEEP')!=='caller' || p.get('HELD')!==held || p.get('ALIAS')!==held)throw Error('caller Map overwritten');
      ${keys.map((id) => `if(p.${Object.hasOwn(initial, id) ? `get('${id}')!==${JSON.stringify(initial[id])}` : `containsKey('${id}')`})throw Error('caller key changed');`).join('')}
      while(it.hasNext())it.next();
      if(failed)throw failed; // Native owners return their current Map99, not a thrown invocation.
      if(held.count!==${ending === 'cancel' ? 1 : 2})throw Error('shared graph change lost');
      if(returned.get('KEEP')!=='caller' || returned.get('HELD')!==held || returned.get('ALIAS')!==held)throw Error('RETURN arguments lost');
      ${returnChecks}
      if(returned.get('RETURN_CODE')!=='${ending === 'confirmed' ? '21' : ending === 'failure' ? '99' : '01'}')throw Error('RETURN code '+returned.get('RETURN_CODE'));
      ${ending === 'failure' ? "instance.setProcessLog('FAILURE_MAP_OK');" : ''}
      instance.returnMap.put('MAP_OK',true);instance.returnMap.put('RETURN_MESSAGE','Caller Map preserved');
    `,
        'execute',
      ),
    ];
  }
  f.aggregate.scripts = [
    keyRule(`
    ${complete ? '' : `if(instance.parmMap.containsKey('KEEP') || instance.parmMap.size()!==${keys.length})throw Error('dialog Map not key-only');`}
    if(instance.getVariant('owned')) {
      if(instance.parmMap!==instance.getVariant('owned'))throw Error('dialog Map replaced on retry');
      var invalidated=false;try{instance.getVariant('iterator').next();}catch(e){if(!String(e).includes('ConcurrentModification'))throw e;invalidated=true;}
      if(!invalidated)throw Error('dialog Map not cleared on retry');
    }
    instance.setVariant('owned',instance.parmMap);instance.setVariant('iterator',instance.parmMap.keySet().iterator());
    instance.returnMap.get('HELD').count=2;
    ${ending === 'failure' ? "throw Error('key BR failed');" : ''}
  `),
  ];
}

/** After entry, nested calls keep the dialog-owned Map. XF310:1111 replaces
 * RETURN only for instance.callFunction; Session:4077–4078 merely returns it. */
export function keyNestedCase(
  f: ReturnType<typeof aggregateKeyInputFixture>,
  invocation: 'instance' | 'session',
) {
  const child = newFunction('NestedKeys', f.header, 'XF000');
  child.scripts = [
    keyRule(
      `
    var input=session.getInputDialog();input.request('nested key owner');
    instance.parmMap.put('CHILD_SHARED',true);
    instance.returnMap.put('ITEM','child RETURN');instance.returnMap.put('RETURN_CODE','21');
  `,
      'execute',
    ),
  ];
  f.document.functions.push(child);
  f.root.scripts = [
    keyRule(
      `
    var owner=instance.parmMap;owner.put('KEEP','caller');
    instance.callFunction('${f.aggregate.id}');
    if(owner!==instance.parmMap || owner.size()!==1 || owner.get('KEEP')!=='caller')throw Error('nested caller Map changed');
    if(instance.returnMap.containsKey('KEEP')!==${invocation === 'session'})throw Error('nested RETURN ownership');
    if(instance.returnMap.get('${invocation === 'instance' ? 'ITEM' : 'SESSION_ITEM'}')!=='child RETURN')throw Error('nested RETURN payload');
    instance.returnMap.put('MAP_OK',true);instance.returnMap.put('RETURN_MESSAGE','Nested Map preserved');
  `,
      'execute',
    ),
  ];
  f.aggregate.scripts = [
    keyRule(`
    var owned=instance.parmMap,it=owned.keySet().iterator();
    if(owned.containsKey('KEEP'))throw Error('borrowed nested Map');
    ${invocation === 'instance' ? `instance.callFunction('${child.id}');` : `var returned=session.executeFunction('${child.id}',owned);instance.returnMap.put('SESSION_ITEM',returned.get('ITEM'));`}
    if(owned!==instance.parmMap || !owned.get('CHILD_SHARED'))throw Error('owned Map lost on nested return');
    var invalidated=false;try{it.next();}catch(e){if(!String(e).includes('ConcurrentModification'))throw e;invalidated=true;}
    if(!invalidated)throw Error('nested Map epoch lost');
  `),
  ];
}

/** Existing XF300 ADD graph guard, now exercised with an XF310 callee. */
export function aggregateUiAddFixture() {
  const m = headerExecutionFixture('AggregateAdd');
  const inquiry = headerAddMapCase(m, 'rebound');
  const f = aggregateKeyInputFixture(true);
  m.document.tables.push(...f.document.tables);
  m.document.functions.push(
    ...f.document.functions.filter((fn) => fn.id !== f.aggregate.id && fn.id !== f.root.id),
  );
  const { id, name, scripts } = inquiry;
  Object.assign(inquiry, f.aggregate, { id, name, scripts });
  return { ...m, inquiry, childKey: f.key, childLinks: f.rowLinks(f.key) };
}
