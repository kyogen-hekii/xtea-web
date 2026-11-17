import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BatchDialog, ExecutionReply, ExecutionState, ScriptParameters } from '@xtea/model';
import { retainedArgumentsFixture } from '../../../tests/fixtures/retained-arguments';
import {
  cancellationMapTiming,
  cancellationPaths,
  cancellationTails,
} from '../../../tests/fixtures/cancellation-map-timing';
import { headerRule } from '../../../tests/fixtures/header-execution';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

async function setup(configure: (m: ReturnType<typeof retainedArgumentsFixture>) => void) {
  const m = retainedArgumentsFixture('ResumeReview');
  configure(m);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-argument-resume-review-')));
  const id = store.create({ name: 'R30-RV-04/05/06/07' }).id;
  store.saveApplication(id, 0, m.definition);
  store.applyApplication(id, 1, m.document.id);
  const start = (functionId: string, parameters: ScriptParameters = {}) =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  expect((await start(m.seed.id)).status).toBe('completed');
  store.writeApplicationRecord(id, m.headerEdit.id, 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'original' },
  });
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  const snapshot = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        rows: m.document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, m.document.id, table.id)) +
                ' ORDER BY rowid',
            )
            .all(),
        ),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        attributes: structuredClone(store.activeApplication(id, 'owner').session.attributes),
      };
    } finally {
      db.close();
    }
  };
  return { ...m, store, id, start, reply, snapshot };
}

for (const adoption of [false, true])
  for (const code of ['zero', '99', 'missing', 'null'] as const)
    test(`RV-04 SubList cancellation preserves ${adoption ? 'adopted' : 'assigned'} ${code} code and conditional parent checkpoint`, async () => {
      const f = await setup((m) => {
        const setCode =
          code === 'missing'
            ? "instance.returnMap.remove('RETURN_CODE');"
            : `instance.returnMap.put('RETURN_CODE',${code === 'zero' ? '0' : code === 'null' ? 'null' : "'99'"});`;
        m.child.scripts = [headerRule(setCode, 'execute')];
        m.batch.scripts = [
          headerRule(
            `${adoption ? `instance.callFunction('${m.child.id}');` : setCode}instance.returnMap.put('RETURN_MESSAGE','existing return');instance.cancelWithMessage('SubList diagnostic');`,
            'BU',
          ),
        ];
        m.batch.scripts[0]!.phase = 'AR()';
        m.root.scripts = [
          headerRule(
            `
          session.setAttribute('parent-pending','pending');
          var op=instance.createTableOperator('Update','${m.headerEdit.table}');op.addKeyValue('TENANT',2026);op.addKeyValue('CODE','A');op.setValueOf('TITLE','parent pending');op.execute();
          instance.callFunction('${m.batch.id}');
          if(instance.returnMap.get('RETURN_CODE')!=='99') instance.commit();
        `,
            'execute',
          ),
        ];
      });
      const before = f.snapshot();
      let state = await f.start(f.root.id);
      expect(state.status, state.error).toBe('waiting');
      state = await f.reply(state, {
        action: 'batchQuery',
        query: { search: '', offset: 0, direction: 'asc', filters: '{}', refresh: randomUUID() },
      });
      const d = state.pending!.dialog as BatchDialog;
      const row = d.page!.records[0]!;
      const request: Partial<ExecutionReply> = {
        action: 'batchButton',
        source: d.buttons.find((b) => b.action === 'NEXT')!.id,
        selections: [{ key: row.key, revision: row.revision }],
      };
      const result = await f.reply(state, request);
      if (code === 'missing' || code === 'null') {
        expect(result.status).toBe('failed');
        expect(result.error).toContain('RETURN_CODE');
        expect(result.commits).toBe(0);
        expect(f.snapshot()).toEqual({
          ...before,
          attributes: { ...before.attributes, 'parent-pending': 'pending' },
        });
      } else {
        expect(result.status, result.error).toBe('completed');
        expect(result.result?.RETURN_CODE).toBe(code === 'zero' ? 0 : '99');
        expect(result.result?.RETURN_MESSAGE).toBe('existing return');
        expect(result.logs).toContain('SubList diagnostic');
        expect(result.commits).toBe(code === 'zero' ? 1 : 0);
        if (code === '99')
          expect(f.snapshot()).toEqual({
            ...before,
            attributes: { ...before.attributes, 'parent-pending': 'pending' },
          });
        else {
          const after = f.snapshot();
          expect(after.rows).not.toEqual(before.rows);
          expect(after.versions).not.toEqual(before.versions);
          expect(after.history.length).toBe(before.history.length + 1);
          expect(after.attributes['parent-pending']).toBe('pending');
        }
      }
      const after = f.snapshot();
      expect(await f.reply(state, request)).toEqual(result);
      expect(f.snapshot()).toEqual(after);
    });

for (const path of cancellationPaths) {
  // Combined R29 closure guards and R30 live-Map timing cover every tail,
  // including malformed codes and child rollback during aggregate writes.
  const tails = cancellationTails;
  for (const tail of tails)
    test(`RV-07 ${path} cancellation mutates the live Map at API time and preserves ${tail} tail across waits/replay/conditional commit`, async () => {
      let contract!: ReturnType<typeof cancellationMapTiming>;
      const f = await setup((m) => {
        contract = cancellationMapTiming(m, path, tail);
      });
      const before = f.snapshot();
      let state = await f.start(f.root.id, { TENANT: 2026, CODE: 'A' });
      expect(state.status, state.error).toBe('waiting');
      if (path === 'main' || path === 'sublist') {
        state = await f.reply(state, {
          action: 'batchQuery',
          query: { search: '', offset: 0, direction: 'asc', filters: '{}', refresh: randomUUID() },
        });
        if (path === 'sublist') {
          const d = state.pending!.dialog as BatchDialog;
          const row = d.page!.records[0]!;
          state = await f.reply(state, {
            action: 'batchButton',
            source: d.buttons.find((b) => b.action === 'NEXT')!.id,
            selections: [{ key: row.key, revision: row.revision }],
          });
        }
      } else if (path === 'aggregateWrite') {
        if (state.pending!.dialog.kind !== 'aggregate') throw Error('aggregate expected');
        const s = state.pending!.dialog.snapshot;
        state = await f.reply(state, {
          action: 'save',
          aggregate: {
            definitionRevision: s.definitionRevision,
            key: s.header.key,
            revision: s.revision,
            offerRevision: s.offerRevision,
            header: { TITLE: 'cancel-draft' },
            rows: [],
          },
        });
      }
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending!.dialog.title, state.pending!.dialog.message).toBe('Cancellation pause');
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      const paused = state;
      state = await f.reply(paused, { choice: 0 });
      expect(await f.reply(paused, { choice: 0 })).toEqual(state);
      if (tail.startsWith('child-')) {
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending!.dialog.title).toBe('After cancellation child');
        expect(f.snapshot()).toEqual(before);
        const child = state;
        state = await f.reply(child, { choice: 0 });
        const after = f.snapshot();
        expect(await f.reply(child, { choice: 0 })).toEqual(state);
        expect(f.snapshot()).toEqual(after);
      }
      if (tail === 'missing' || tail === 'null') {
        expect(state.status).toBe('failed');
        expect(state.error).toContain('RETURN_CODE');
        expect(state.commits).toBe(0);
        expect(f.snapshot()).toEqual({
          ...before,
          attributes: { ...before.attributes, 'parent-pending': 'pending' },
        });
      } else {
        expect(state.status, state.error).toBe('completed');
        // Check the final code independently of the immediate observation: a delayed
        // close-time write can break either, even when the other happens to match.
        expect(state.result?.RETURN_CODE).toBe(contract.finalCode);
        expect(state.result).toMatchObject({
          SEEN: contract.immediateCode,
          VIEW_SEEN: contract.immediateCode,
          SAME_MAP: true,
          PARENT_STATE: 'retained',
          RETURN_MESSAGE: tail.startsWith('child-')
            ? 'child return'
            : tail === 'replacement'
              ? 'replacement return'
              : 'existing return',
        });
        expect(state.logs).toContain(tail === 'repeat' ? 'second diagnostic' : 'timing diagnostic');
        expect(state.commits).toBe(contract.finalCode === '99' ? 0 : 1);
        const after = f.snapshot();
        if (contract.finalCode === '99')
          expect(after).toEqual({
            ...before,
            attributes: { ...before.attributes, 'parent-pending': 'pending' },
          });
        else {
          expect(after.rows).not.toEqual(before.rows);
          expect(after.versions).not.toEqual(before.versions);
          expect(after.history.length).toBe(before.history.length + 1);
          expect(after.attributes['parent-pending']).toBe('pending');
        }
      }
    });
}

test('RV-05 Java Map value equality reaches defaults, nested Maps and live entry/value/key views without changing opaque/boxed types', async () => {
  const f = await setup((m) => {
    m.root.scripts = [
      headerRule(
        `
      function check(v,label) { if(!v) throw Error('RV-05 '+label); }
      var a=new instance.parmMap.constructor({n:0,empty:'',nil:null});
      var b=a.clone(), m=new a.constructor({x:a});
      check(a!==b && m.get('x')===a,'identity');
      check(m.containsValue(b),'containsValue');
      check(m.remove('x',b) && m.isEmpty(),'conditional remove');
      m.put('x',a);check(m.replace('x',b,'replaced'),'conditional replace');
      m.put('x',a);var other=new a.constructor({x:b});
      check(m.equals(other) && m.hashCode()===other.hashCode(),'nested equals/hash');
      var entry=other.entrySet().iterator().next();
      check(m.entrySet().contains(entry) && m.entrySet().iterator().next().equals(entry),'entries');
      check(m.entrySet().remove(entry) && m.isEmpty(),'entry remove');
      m.put('x',a);m.put('y',b);var values=m.values();
      check(values.contains(b) && values.removeAll([b]) && values.isEmpty(),'value removeAll');
      m.put('x',a);m.put('y',new a.constructor({n:1}));
      check(values.retainAll([b]) && m.size()===1 && m.get('x')===a,'retainAll');
      m.clear();m.put(a,'key');m.put(b,'updated');
      check(m.size()===1 && m.get(b)==='updated' && m.keySet().toArray()[0]===a,'Map key equality retains key');
      m.clear();var obj={n:0,equals:function(){return true;}};
      m.put('object',obj);check(!m.containsValue({n:0}) && !m.containsValue(a) && m.get('object')===obj,'opaque identity');
      var longs=new a.constructor({n:instance.parmMap.get('A')});
      var equalLongs=new a.constructor({n:instance.parmMap.get('B')});
      check(longs.equals(equalLongs) && !longs.equals(new a.constructor({n:0})),'Long/Double');
      check(!new a.constructor({n:0}).equals(new a.constructor({n:-0})),'signed zero');
      check(new a.constructor({n:NaN}).equals(new a.constructor({n:NaN})),'NaN');
      instance.parmMap.put('HELD',a);instance.parmMap.put('EQUAL',b);
      var held=a;instance.callFunction('${m.child.id}');
      check(instance.parmMap.get('HELD')===held && held!==instance.parmMap.get('EQUAL') && held.equals(instance.parmMap.get('EQUAL')),'suspension graph identity/type');
    `,
        'execute',
      ),
    ];
    m.child.scripts = [
      headerRule(
        "var d=session.getOptionDialog();d.addOption('continue');d.request('Map equality pause');",
        'execute',
      ),
    ];
  });
  let state = await f.start(f.root.id, { A: { $xteaLong: '0' }, B: { $xteaLong: '-0' } });
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('option');
  state = await f.reply(state, { choice: 0 });
  expect(state.status, state.error).toBe('completed');
});

for (const mode of ['INQ', 'EDIT', 'ADD', 'COPY'] as const)
  for (const existing of ['absent', 'empty', 'null', 'text'] as const)
    test(`RV-06 XF200 ${mode} cancellation diagnostic does not manufacture/overwrite ${existing} return message`, async () => {
      const f = await setup((m) => {
        const setMessage =
          existing === 'absent'
            ? "instance.returnMap.remove('RETURN_MESSAGE');"
            : `instance.returnMap.put('RETURN_MESSAGE',${existing === 'null' ? 'null' : existing === 'empty' ? "''" : "'existing return'"});`;
        m.headerEdit.scripts = [
          headerRule(
            `if(instance.parmMap.get('TEST_CANCEL')) { ${setMessage}instance.cancelWithMessage('record diagnostic'); }`,
            mode === 'ADD' || mode === 'COPY' ? 'BC' : 'AR',
          ),
        ];
      });
      const before = f.snapshot();
      let state = await f.start(f.headerEdit.id, {
        TENANT: 2026,
        CODE: 'A',
        ...(mode === 'COPY' ? {} : { INSTANCE_MODE: mode }),
        TEST_CANCEL: true,
      });
      if (mode === 'COPY') {
        expect(state.status, state.error).toBe('waiting');
        state = await f.reply(state, { action: 'copy' });
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe(mode === 'INQ' ? '01' : mode === 'EDIT' ? '21' : '11');
      expect(Object.hasOwn(state.result!, 'RETURN_MESSAGE')).toBe(existing !== 'absent');
      if (existing !== 'absent')
        expect(state.result?.RETURN_MESSAGE).toBe(
          existing === 'null' ? null : existing === 'empty' ? '' : 'existing return',
        );
      expect(state.logs).toContain('record diagnostic');
      expect(state.commits).toBe(0);
      expect(f.snapshot()).toEqual(before);
    });
