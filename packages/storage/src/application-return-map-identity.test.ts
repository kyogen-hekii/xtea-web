import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateApplication, type ExecutionState } from '@xtea/model';
import { returnMapIdentityFixture } from '../../../tests/fixtures/return-map-identity';
import { ProjectStore } from './index';
import { headerRule } from '../../../tests/fixtures/header-execution';

async function setup(f: ReturnType<typeof returnMapIdentityFixture>) {
  expect(validateApplication(f.definition)).toEqual([]);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r30-map-identity-')));
  const id = store.create({ name: 'Return Map identity' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  expect((await start(f.seed.id)).status).toBe('completed');
  store.writeApplicationRecord(id, f.headerEdit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'parent' },
  });
  const reply = (state: ExecutionState, payload: object) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...payload },
      'owner',
    );
  return { store, id, start, reply };
}

for (const type of ['XF000', 'XF100', 'XF110', 'XF200', 'XF300', 'XF310'] as const)
  for (const invocation of ['instance', 'session'] as const)
    for (const mode of ['fresh', 'existing', 'parameters'] as const)
      test(`RV-11 ${type}/${invocation}/${mode} preserves returned Map identity, bidirectional mutation and round-trip sharing`, async () => {
        const f = returnMapIdentityFixture(type, invocation, mode);
        const { store, id, start, reply } = await setup(f);
        let state = await start(f.root.id, { TENANT: 2026, CODE: 'A' });
        if (type === 'XF100')
          await store.queryExecution(id, state.id, state.pending!.stepId, {}, 'owner');
        else if (type === 'XF110') state = await reply(state, { action: 'batchQuery', query: {} });
        if (type !== 'XF000') {
          expect(state.status, state.error).toBe('waiting');
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          const waiting = state;
          state = await reply(waiting, { cancel: true });
          expect(await reply(waiting, { cancel: true })).toEqual(state);
        }
        expect(state.status, state.error).toBe('completed');
        const result = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
        expect(result).toMatchObject({
          RETURN_MESSAGE: 'identity checked',
          IDENTITY_OK: true,
          ROUND_TRIP: true,
          ZERO: 0,
          EMPTY: '',
          NULL_VALUE: null,
        });
        expect(state.result!.PARENT_OK).toBe(true);
        if (invocation === 'session') expect(state.result!.RETURN_CODE).toBe('00');
        expect(JSON.stringify(state.result)).not.toMatch(/\$ref|MapId|nodes/);
      });

for (const type of ['XF100', 'XF110'] as const)
  for (const invocation of ['instance', 'session'] as const)
    test(`RV-11 ${type}/${invocation} without a guest Map capture never reuses the caller returnMap`, async () => {
      const f = returnMapIdentityFixture(type, invocation, 'fresh');
      f.target.scripts = [];
      f.root.scripts = [
        headerRule(
          `
        var p=instance.parmMap, old=instance.returnMap;p.put('HELD_PARENT',old);
        ${invocation === 'instance' ? `instance.callFunction('${f.target.id}');var result=instance.returnMap;` : `var result=session.executeFunction('${f.target.id}',p);`}
        if(result===old || result.get('HELD_PARENT')!==old || old.containsKey('HELD_PARENT') || old.get('RETURN_CODE')!=='00') throw Error('uncaptured Map identity');
        result.remove('HELD_PARENT');p.remove('HELD_PARENT');result.put('IDENTITY_OK',true);
        ${invocation === 'session' ? "if(instance.returnMap!==old) throw Error('Session fallback adoption');old.put('CHILD_RESULT',result);" : ''}
        instance.returnMap.put('PARENT_OK',true);
      `,
          'execute',
        ),
      ];
      const { start, reply } = await setup(f);
      const waiting = await start(f.root.id, { TENANT: 2026, CODE: 'A' });
      expect(waiting.status, waiting.error).toBe('waiting');
      const state = await reply(waiting, { cancel: true });
      expect(state.status, state.error).toBe('completed');
      const result = invocation === 'instance' ? state.result! : state.result!.CHILD_RESULT;
      expect(result).toMatchObject({
        RETURN_CODE: type === 'XF100' ? '00' : '21',
        IDENTITY_OK: true,
      });
      expect(state.result!.PARENT_OK).toBe(true);
    });
