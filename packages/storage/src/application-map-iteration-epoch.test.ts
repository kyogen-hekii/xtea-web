import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateApplication } from '@xtea/model';
import { mapIterationEpochFixture } from '../../../tests/fixtures/map-iteration-epoch';
import { ProjectStore } from './index';
import { getQuickJS } from 'quickjs-emscripten';
import { guestIntrinsics, scriptHostEnvironment } from './application-script-environment';
import { headerRule } from '../../../tests/fixtures/header-execution';

async function probe(source: string) {
  const vm = (await getQuickJS()).newContext();
  try {
    const result = vm.evalCode(
      guestIntrinsics +
        'const __adapterRefusal=undefined, __refuseGuestTransport=detail=>{throw Error(detail);};' +
        scriptHostEnvironment('EpochProbe', []) +
        source,
    );
    if (result.error) {
      const error = vm.dump(result.error);
      result.error.dispose();
      throw new Error(JSON.stringify(error));
    }
    result.value.dispose();
  } finally {
    vm.dispose();
  }
}

for (const invocation of ['instance', 'session'] as const)
  for (const scope of ['root', 'nested', 'returned'] as const)
    for (const mutation of ['add-remove', 'remove-reinsert', 'clear-repopulate', 'values'] as const)
      for (const nestedCall of [false, true])
        test(`RV-12 ${invocation}/${scope}/${mutation}/${nestedCall ? 'nested' : 'direct'} preserves structural epochs and value-only iterators across round trips`, async () => {
          const f = mapIterationEpochFixture(invocation, scope, mutation, nestedCall);
          expect(validateApplication(f.definition)).toEqual([]);
          const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r30-map-epochs-')));
          const id = store.create({ name: 'Map iterator epochs' }).id;
          store.saveApplication(id, 0, f.definition);
          store.applyApplication(id, 1, f.document.id);
          let state = await store.startExecution(
            id,
            f.root.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
            'owner',
          );
          let rounds = 0;
          while (state.status === 'waiting' && rounds < 2) {
            expect(state.pending!.dialog.title).toBe('Iterator epoch wait');
            expect(store.executionState(id, state.id, 'owner')).toEqual(state);
            const waiting = state;
            const reply = { stepId: waiting.pending!.stepId, values: {}, cancel: false, choice: 0 };
            state = await store.replyExecution(id, state.id, reply, 'owner');
            expect(await store.replyExecution(id, state.id, reply, 'owner')).toEqual(state);
            rounds++;
          }
          expect(state.status, state.error).toBe('completed');
          expect(rounds).toBe(2);
          const result = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
          expect(result).toMatchObject({
            RETURN_CODE: '00',
            KEEP: 2,
            ROUND_TRIP: 2,
            ITERATORS_OK: true,
          });
          expect(state.result!.PARENT_OK).toBe(true);
          expect(state.commits).toBe(0);
          expect(JSON.stringify(state.result)).not.toMatch(/\$ref|MapId|mapEpoch|nodes/);
        });

test('RV-12 duplicate and older graph restores cannot replay or rewind Map epochs and iterator history', async () => {
  await probe(`
    const p=instance.parmMap, nested=new p.constructor({KEEP:0});p.put('KEEP',0);p.put('NESTED',nested);
    const old=__exportGraph(p,instance.returnMap), oldIterators=[p,nested].map(map=>map.keySet().iterator());
    for(const map of [p,nested]) { map.put('TEMP',1);map.remove('TEMP');map.put('KEEP',1); }
    const current=__snapshotMaps(()=>({parmMap:p,returnMap:instance.returnMap}));
    const stable=[p,nested].map(map=>map.keySet().iterator()), epochs=[p.version,nested.version];
    for(let i=0;i<2;i++) {
      __restoreGraph(current.graph);
      if(__restoreMapObject(current.parameters,current.graph,'parameters')!==p) throw Error('root identity changed');
    }
    __restoreGraph(old);
    if(p.version!==epochs[0] || nested.version!==epochs[1] || p.get('NESTED')!==nested) throw Error('epoch replay/rewind or nested identity');
    stable.forEach(iterator=>iterator.next());
    oldIterators.forEach(iterator=> {
      let invalid=false;
      try { iterator.next(); } catch(error) { if(!String(error).includes('ConcurrentModificationException')) throw error;invalid=true; }
      if(!invalid) throw Error('old iterator revived');
    });
  `);
});

for (const capture of ['export', 'snapshot'] as const)
  test(`RV-12 ${capture} captures nested Map epochs after later-node getters finish`, async () => {
    await probe(`
      const p=instance.parmMap, nested=new p.constructor({KEEP:0}), accessor={};
      p.put('NESTED',nested);p.put('ACCESSOR',accessor);
      Object.defineProperty(accessor,'value',{enumerable:true,get() { nested.put('TEMP',1);nested.remove('TEMP');return 0; }});
      const before=nested.version;
      const graph=${capture === 'export' ? '__exportGraph(p,instance.returnMap)' : '__snapshotMaps(()=>({parmMap:p,returnMap:instance.returnMap})).graph'};
      if(nested.version<=before || graph.nodes[__objectIds.get(nested)].v.mapEpoch!==nested.version) throw Error('getter epoch was captured too early');
    `);
  });

for (const invocation of ['instance', 'session'] as const)
  test(`RV-12 ${invocation} empty clear changes the epoch; an absent remove and a second restore do not`, async () => {
    const f = mapIterationEpochFixture(invocation, 'nested', 'values');
    f.leaf.scripts = [
      headerRule(
        "var p=instance.parmMap, map=p.get('EMPTY_MAP');if(p.get('SECOND_PASS')) map.remove('absent');else map.clear();",
        'execute',
      ),
    ];
    const call =
      invocation === 'instance'
        ? `instance.callFunction('${f.leaf.id}');`
        : `session.executeFunction('${f.leaf.id}',p);if(instance.returnMap!==old) throw Error('Session adopted returnMap');`;
    f.root.scripts = [
      headerRule(
        `
      var p=instance.parmMap, old=instance.returnMap, empty=new p.constructor();
      p.put('EMPTY_MAP',empty);p.put('SECOND_PASS',false);var stale=empty.keySet().iterator();
      ${call}
      var invalid=false;
      try { stale.next(); } catch(error) { if(!String(error).includes('ConcurrentModificationException')) throw error;invalid=true; }
      if(!invalid || p.get('EMPTY_MAP')!==empty) throw Error('empty clear epoch/identity');
      var stable=empty.values().iterator();p.put('SECOND_PASS',true);
      ${call}
      try { stable.next();throw Error('empty iterator returned a value'); } catch(error) { if(!String(error).includes('NoSuchElementException')) throw error; }
      instance.returnMap.put('ITERATORS_OK',true);
    `,
        'execute',
      ),
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r30-empty-map-epoch-')));
    const id = store.create({ name: 'Empty Map epoch' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ RETURN_CODE: '00', ITERATORS_OK: true });
  });
