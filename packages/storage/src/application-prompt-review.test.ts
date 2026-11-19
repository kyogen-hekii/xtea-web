import { expect, test, vi } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  newFunction,
  newTable,
  type AggregateDialog,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { exhaustQuickJSHeap } from '../../../tests/fixtures/quickjs-exhaustion';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { ownerCollisionFixture } from '../../../tests/fixtures/owner-collision';
import { ProjectStore } from './index';
import { RuleExecution } from './application-rule-execution';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';
import { applicationRecord } from './application-runtime';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const script = (text: string): ModelScript => ({
  id: 'prompt',
  name: '',
  event: 'execute',
  phase: '',
  attributes: {},
  text,
});
function batch(state: ExecutionState): BatchDialog {
  if (state.pending?.dialog.kind !== 'batch') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}
function aggregate(state: ExecutionState): AggregateDialog {
  if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
  return state.pending.dialog;
}
function replies(store: ProjectStore, id: string) {
  return (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
}
type BatchClose = { api: 'instance' | 'session'; path: 'filter' | 'field' | 'cell' | 'error' };

async function batchSetup(child: (functionId: string) => string, close?: BatchClose) {
  const f = batchGroupingFixture('ReviewBatch');
  f.batch.scripts = [];
  const parent = close ? newFunction('BatchCloseParent', f.table, 'XF000') : undefined;
  if (parent && close) {
    f.batch.scripts = [
      {
        ...script(`
      const p=instance.parmMap, alias=p.get('ALIAS');
      alias.note='live';p.remove('DELETE');p.put('NEW',alias);
      instance.returnMap.put('LIVE',alias);
      ${close.path === 'error' ? "throw Error('batch read error');" : ''}
    `),
        event: 'AR',
        phase: 'AR()',
      },
    ];
    parent.scripts = [
      script(`
      const p=instance.parmMap, alias=new Date(42);alias.note='entry';
      p.put('ALIAS',alias);p.put('DELETE','entry');
      ${close.api === 'instance' ? `instance.callFunction('${f.batch.id}');const result=instance.returnMap;` : `const result=session.executeFunction('${f.batch.id}',p);`}
      if(p!==instance.parmMap || p.containsKey('DELETE') || p.get('NEW')!==alias || result.get('LIVE')!==alias || alias.note!=='live' || result.get('RETURN_TO')!=='MENU') throw Error('incoherent batch close');
      instance.returnMap.put('CLOSE_OK',true);
    `),
    ];
    f.document.functions.push(parent);
  }
  f.follow.scripts = [script(child(f.batch.id))];
  const mappings = (source: string) =>
    `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_PUT(${source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`;
  f.batch.columns.find((field) => field.source === f.table.id + '.NOTE')!.options = mappings(
    f.table.id + '.NOTE',
  );
  f.batch.batchFields!.find((field) => field.source === f.header.id + '.COMMENT')!.options =
    mappings(f.header.id + '.COMMENT');
  if (close?.path === 'filter')
    f.batch.filters.push({
      source: f.table.id + '.NOTE',
      caption: 'Note',
      visible: true,
      options: mappings(f.table.id + '.NOTE'),
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-review-')));
  const id = store.create({ name: 'Review' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  await start(f.seed.id);
  const reply = replies(store, id);
  // Exercise the real XF110 read error as its ordinary owner; nested XF000 read
  // exceptions still follow the separate childError contract.
  let state = await start(
    close?.path === 'error' ? f.batch.id : (parent?.id ?? f.batch.id),
    close?.path === 'error' ? { ALIAS: { note: 'entry' }, DELETE: 'entry' } : { RETURN_TO: 'Kept' },
  );
  state = await reply(state, {
    action: 'batchQuery',
    query: { search: '', direction: 'asc', offset: 0 },
  });
  if (close?.path === 'error' || close?.path === 'filter')
    return {
      ...f,
      store,
      id,
      reply,
      state,
      record: (_key: Record<string, string | null>) => {
        throw Error('Not an edit-stage fixture');
      },
    };
  const row = batch(state).page!.records.find((row) => row.key.ID === '1')!;
  state = await reply(state, {
    action: 'batchButton',
    source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
    selections: [{ key: row.key, revision: row.revision }],
  });
  const record = (key: typeof row.key) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
      return applicationRecord(db, f.edit.id, key);
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, reply, state, record };
}

for (const api of ['instance', 'session'] as const)
  for (const path of ['filter', 'field', 'cell'] as const)
    test(`RV-11 XF110 ${path} closes with matching live arguments and graph via ${api}`, async () => {
      const f = await batchSetup(() => "instance.returnMap.put('RETURN_TO','MENU');", {
        api,
        path,
      });
      try {
        const row = batch(f.state).rows[0];
        const done = await f.reply(f.state, {
          action:
            path === 'filter'
              ? 'batchPrompt'
              : path === 'field'
                ? 'batchFieldPrompt'
                : 'batchCellPrompt',
          source: path === 'field' ? f.header.id + '.COMMENT' : f.table.id + '.NOTE',
          selection: path === 'cell' && row ? { key: row.key, revision: row.revision } : undefined,
        });
        expect(done.status, done.error).toBe('completed');
        expect(done.result?.CLOSE_OK).toBe(true);
        expect(done.commits).toBe(0);
      } finally {
        await f.store.closeExecutions();
      }
    });

test('RV-11 XF110 read error captures its live return before closing the VM', async () => {
  const f = await batchSetup(() => '', { api: 'instance', path: 'error' });
  try {
    expect(f.state.status, f.state.error).toBe('completed');
    expect(f.state.result).toMatchObject({ RETURN_CODE: '99', LIVE: { note: 'live' } });
    expect(f.state.logs.join('\n')).toContain('batch read error');
    expect(f.state.commits).toBe(0);
  } finally {
    await f.store.closeExecutions();
  }
});

test.each([
  ['instance', 'first', 'business'],
  ['session', 'first', 'absent'],
  ['instance', 'again', 'absent'],
  ['session', 'again', 'business'],
  ['session', 'first', 'resource'],
] as const)(
  'RV-11 XF110 %s %s read failure returns to its XF200 caller (%s)',
  async (api, timing, ending) => {
    const f = batchGroupingFixture('BatchReadError');
    const audit = newTable('BatchReadAudit', 'Read writes');
    audit.fields = [{ ...newField('ID', 'ID'), size: 20, nullable: false }];
    audit.keys = [{ type: 'PK', fields: ['ID'] }];
    f.document.tables.push(audit);
    // Force the explicit browser query path, including a separate refresh.
    f.batch.scripts = [
      {
        ...script(`
      (()=>{
      if(String(${f.table.id}_ID.value)!=='1') return;
      const p=instance.parmMap, r=instance.returnMap, shared=p.get('SHARED');
      const search=(instance.getVariant('search')||0)+1;instance.setVariant('search',search);
      const write=instance.createTableOperator('Insert','${audit.id}');write.addValue('ID','read-'+search);write.execute();
      if(search<${timing === 'first' ? 1 : 2}) return;
      p.remove('DROP');r.remove('DROP');p.put('ARG_ALIAS',shared);r.put('RET_ALIAS',shared);
      shared.note='failed read';
      ${ending === 'absent' ? "r.remove('RETURN_MESSAGE');" : "r.put('RETURN_MESSAGE','business message');"}
      ${ending === 'resource' ? `function recurse(){return 1+recurse();}recurse();` : `throw Error('XF110 read diagnostic');`}
      })();
    `),
        event: 'AR',
        phase: 'AR()',
      },
    ];
    f.edit.scripts = [
      {
        ...script(`
      function write(id){const op=instance.createTableOperator('Insert','${audit.id}');op.addValue('ID',id);op.execute();}
      write('checkpoint');instance.commit();write('parent tail');
      const p=instance.parmMap, shared={note:'entry'};
      p.put('SHARED',shared);p.put('DROP','entry');p.put('RETURN_MESSAGE','entry');
      let result;
      try {
        ${api === 'instance' ? `instance.callFunction('${f.batch.id}');result=instance.returnMap;` : `result=session.executeFunction('${f.batch.id}',p);`}
      } catch(error) {instance.commit();throw error;}
      if(result.get('RETURN_CODE')!=='99'||p.containsKey('DROP')||result.containsKey('DROP')||p.get('ARG_ALIAS')!==shared||result.get('RET_ALIAS')!==shared||shared.note!=='failed read') throw Error('incoherent failed read graph');
      if(${ending === 'absent' ? "result.containsKey('RETURN_MESSAGE')" : "result.get('RETURN_MESSAGE')!=='business message'"}) throw Error('incorrect business message');
      session.setAttribute('readResult','received');
    `),
        event: 'AR',
        phase: 'AR()',
      },
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-batch-read-error-')));
    const id = store.create({ name: 'Review' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const start = (functionId: string, parameters = {}) =>
      store.startExecution(
        id,
        functionId,
        { requestId: randomUUID(), definitionRevision: 1, parameters },
        'owner',
      );
    const reply = replies(store, id);
    const snapshot = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        return {
          rows: db
            .prepare(
              'SELECT ID FROM ' +
                quote(physicalTable(db, f.document.id, audit.id)) +
                ' ORDER BY ID',
            )
            .all()
            .map((row) => row.ID),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        };
      } finally {
        db.close();
      }
    };
    try {
      await start(f.seed.id);
      let state = await start(f.edit.id, { TENANT: '2026', ID: '1', INSTANCE_MODE: 'EDIT' });
      expect(batch(state).functionId).toBe(f.batch.id);
      const checkpoint = snapshot();
      expect(checkpoint.rows).toEqual(['checkpoint']);
      if (timing === 'again') {
        state = await reply(state, {
          action: 'batchQuery',
          query: { search: '', direction: 'asc', offset: 0 },
        });
        expect(batch(state).page!.records.length).toBeGreaterThan(0);
        expect(snapshot()).toEqual(checkpoint);
      }
      const waiting = state;
      const input = {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          offset: 0,
          refresh: timing === 'again' ? 'repeat' : undefined,
        },
      } as const;
      state = await reply(state, input);
      expect(state.commits).toBe(1);
      expect(snapshot()).toEqual(checkpoint);
      expect(await reply(waiting, input)).toEqual(state);
      if (ending === 'resource') {
        expect(state.status).toBe('failed');
        expect(state.error).toMatch(/stack overflow/i);
        expect(state.result).toBeUndefined();
      } else {
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending?.dialog).toMatchObject({ kind: 'record', functionId: f.edit.id });
        expect(state.logs.join('\n')).toContain('XF110 read diagnostic');
        state = await reply(state, { cancel: true });
        expect(state.status, state.error).toBe('completed');
        expect(store.activeApplication(id, 'owner').session.attributes.readResult).toBe('received');
        expect(snapshot()).toEqual(checkpoint);
      }
    } finally {
      await store.closeExecutions();
    }
  },
);

for (const api of ['instance', 'session'] as const)
  for (const outcome of ['heap', 'snapshot', 'ordinary'] as const)
    test(`RV23 ordinary-script XF110 ${outcome} failure through ${api} preserves terminal origin`, async () => {
      const f = batchGroupingFixture('FailedRead');
      f.batch.scripts = [
        {
          ...script(`
        instance.createTableOperator("update ${f.table.id} set NOTE='child tail' where ID=1").execute();
        instance.returnMap.put('RETURN_MESSAGE','business read result');
        ${outcome === 'heap' ? exhaustQuickJSHeap : outcome === 'snapshot' ? "instance.parmMap.put('BAD',undefined);throw Error('read failed');" : "throw Error('out of memory');"}
      `),
          event: 'AR',
          phase: 'AR()',
        },
      ];
      f.root.scripts = [
        script(`
        try {
          ${api === 'instance' ? `instance.callFunction('${f.batch.id}');var r=instance.returnMap;` : `var r=session.executeFunction('${f.batch.id}',instance.parmMap);`}
          if(r.get('RETURN_CODE')!=='99' || r.get('RETURN_MESSAGE')!=='business read result') throw Error('expected ordinary Map99 with business message');
          instance.returnMap.put('SAW_BUSINESS',true);
        } catch(error) { try { instance.commit(); } catch (_) {} }
        ${outcome === 'ordinary' ? `instance.createTableOperator("update ${f.table.id} set NOTE='parent later' where ID=1").execute();` : ''}
        instance.commit();
      `),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-read-terminal-')));
      const id = store.create({ name: 'Read failure origin' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      const start = (functionId: string) =>
        store.startExecution(
          id,
          functionId,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
      const raw = () => {
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          return [
            physicalTable(db, f.document.id, f.table.id),
            'xtea_app_history',
            'xtea_app_versions',
          ].map((table) => db.prepare('SELECT * FROM ' + quote(table) + ' ORDER BY rowid').all());
        } finally {
          db.close();
        }
      };
      try {
        expect((await start(f.seed.id)).status).toBe('completed');
        const before = raw();
        const waiting = await start(f.root.id);
        const done = await replies(store, id)(waiting, {
          action: 'batchQuery',
          query: { search: '', direction: 'asc', offset: 0 },
        });
        if (outcome === 'ordinary') {
          expect(done, done.error).toMatchObject({
            status: 'completed',
            commits: 1,
            result: { SAW_BUSINESS: true },
          });
          expect(done.logs.join('\n')).toContain('out of memory');
          const after = raw();
          expect(after[0]).toEqual(
            before[0]!.map((row) => (row.ID === 1 ? { ...row, NOTE: 'parent later' } : row)),
          );
          expect(after[1]).toHaveLength(before[1]!.length + 1);
          expect(after[2]).not.toEqual(before[2]);
        } else {
          expect(done).toMatchObject({
            status: 'failed',
            commits: 0,
            error: expect.stringMatching(
              outcome === 'heap' ? /out of memory/i : /Call wire|Map value cannot be serialized/,
            ),
          });
          expect(raw()).toEqual(before);
        }
      } finally {
        await store.closeExecutions();
      }
    });

for (const caller of ['batch-field', 'batch-cell'] as const)
  for (const route of ['', 'self', 'MENU', 'Ancestor'])
    test(`RV-R28-02 ${caller}: route ${JSON.stringify(route)} changes only source-defined caller RETURN_TO`, async () => {
      const f = await batchSetup(
        (id) =>
          `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('VALUE','ignored');instance.returnMap.put('RETURN_TO',${JSON.stringify(route === 'self' ? id : route)});`,
      );
      let state = f.state;
      const row = batch(state).rows[0]!;
      state = await f.reply(state, {
        action: caller === 'batch-field' ? 'batchFieldPrompt' : 'batchCellPrompt',
        source: caller === 'batch-field' ? f.header.id + '.COMMENT' : f.table.id + '.NOTE',
        selection: caller === 'batch-cell' ? { key: row.key, revision: row.revision } : undefined,
        edits: [
          {
            key: row.key,
            revision: row.revision,
            values: { [f.table.id + '.NOTE']: 'parent draft' },
          },
        ],
        batchValues: { [f.header.id + '.COMMENT']: 'batch draft' },
      });
      if (route === '' || route === 'self') {
        expect(batch(state).stage).toBe('edit');
        expect(batch(state).rows[0]!.values[f.table.id + '.NOTE']).toBe('parent draft');
        expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe('batch draft');
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        state = await f.reply(state, { cancel: true });
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('21');
      if (route === 'self') expect(state.result).not.toHaveProperty('RETURN_TO');
      else expect(state.result!.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : 'Kept');
    });

for (const rowPrompt of [false, true])
  for (const route of ['', 'self', 'MENU', 'Ancestor'])
    test(`RV-R28-02 XF310 ${rowPrompt ? 'detail' : 'header'}: route ${JSON.stringify(route)} uses caller map`, async () => {
      const f = retainedPromptFixture('ReviewAggregate');
      f.picker.scripts = [
        script(
          `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('VALUE','ignored');instance.returnMap.put('RETURN_TO',${JSON.stringify(route === 'self' ? f.aggregate.id : route)});`,
        ),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-route-')));
      const id = store.create({ name: 'Routes' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.doc.id);
      store.writeApplicationRecord(id, 'ReviewAggregate_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'A', TITLE: 'before header' },
      });
      store.writeApplicationRecord(id, 'ReviewAggregate_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row', COST: '1.25' },
      });
      let state = await store.startExecution(
        id,
        f.aggregate.id,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: { TENANT: '2026', CODE: 'A', RETURN_TO: 'Kept' },
        },
        'owner',
      );
      const snapshot = aggregate(state).snapshot;
      const reply = replies(store, id);
      state = await reply(state, {
        action: 'prompt',
        source: rowPrompt ? f.detail.id + '.LABEL' : f.header.id + '.TITLE',
        aggregatePromptRow: rowPrompt ? 0 : undefined,
        aggregate: {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          offerRevision: snapshot.offerRevision,
          header: { TITLE: 'header draft' },
          rows: snapshot.rows.map((row) => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: { LABEL: 'row draft' },
          })),
        },
      });
      if (route === '' || route === 'self') {
        expect(aggregate(state).input!.header.TITLE).toBe('header draft');
        expect(aggregate(state).input!.rows[0]!.values.LABEL).toBe('row draft');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        state = await reply(state, { cancel: true });
      }
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('21');
      if (route === 'self') expect(state.result).not.toHaveProperty('RETURN_TO');
      else expect(state.result!.RETURN_TO).toBe(route === 'MENU' ? 'MENU' : 'Kept');
    });

test.each(['00', '10', '20', '21', '99'])(
  'RV-R28-03 XF110 cell: GET code %s and subsequent UPDATE never save unsuccessful returns',
  async (code) => {
    const f = await batchSetup(
      (id) =>
        `instance.returnMap.put('RETURN_CODE',${JSON.stringify(code)});instance.returnMap.put('RETURN_TO','${id}');instance.returnMap.put('VALUE','child replacement');`,
    );
    let state = f.state;
    const row = batch(state).rows[0]!;
    const original = f.record(row.key);
    state = await f.reply(state, {
      action: 'batchCellPrompt',
      source: f.table.id + '.NOTE',
      selection: { key: row.key, revision: row.revision },
      edits: [
        {
          key: row.key,
          revision: row.revision,
          values: { [f.table.id + '.NOTE']: 'parent draft', [f.table.id + '.COUNT']: '9' },
        },
      ],
      batchValues: { [f.header.id + '.COMMENT']: 'batch draft' },
    });
    const expected = code === '00' ? 'child replacement' : 'parent draft';
    expect(batch(state).rows[0]!.values[f.table.id + '.NOTE']).toBe(expected);
    expect(batch(state).rows[0]!.values[f.table.id + '.COUNT']).toBe('9');
    expect(batch(state).batch!.values[f.header.id + '.COMMENT']).toBe('batch draft');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
    expect(f.record(row.key)).toEqual(original);
    state = await f.reply(state, {
      action: 'batchButton',
      source: batch(state).buttons.find((button) => button.action === 'UPDATE')!.id,
      batchFollowUp: false,
    });
    expect(state.status, JSON.stringify(state)).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
    const saved = f.store.applicationRecord(f.id, f.edit.id, row.key, 'owner');
    expect(saved.values[f.table.id + '.NOTE']).toBe(expected);
    expect(saved.values[f.table.id + '.COUNT']).toBe('9');
  },
);

for (const kind of ['references', 'header-primary', 'detail-primary', 'noncollision'] as const)
  test(`RV-R28-04 XF310 ${kind}: header overlays PUT only; independently owned row/current/old state survives`, async () => {
    const f = ownerCollisionFixture(
      kind === 'noncollision' ? 'references' : kind,
      'PromptCollision',
    );
    if (kind === 'noncollision') {
      f.header.references[0]!.alias = 'headerLookup';
      f.fn.fields.find((field) => field.source === 'lookup.NUMBER')!.source = 'headerLookup.NUMBER';
    }
    const headerNumber = kind === 'noncollision' ? 'headerLookup.NUMBER' : f.alias + '.NUMBER';
    const rowNumber = f.alias + '.NUMBER';
    const child = newFunction('CollisionPicker', f.header, 'XF000');
    child.table = '';
    child.scripts = [
      script(`
      var d=session.getInputDialog();d.setMessage(JSON.stringify({number:instance.parmMap.get('NUMBER'),header:instance.parmMap.get('HEADER'),row:instance.parmMap.get('ROW')}));d.request('Collision child');
      instance.returnMap.put('VALUE','selected');
    `),
    ];
    f.document.functions.push(child);
    f.fn.details[0]!.columns.find((field) => field.source === f.detail.id + '.LABEL')!.options =
      `PROMPT_CALL(${child.id}),PROMPT_CALL_TO_PUT(${rowNumber};${f.header.id}.TITLE;${f.detail.id}.LABEL),PROMPT_CALL_TO_PUT_TO(NUMBER;HEADER;ROW),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${f.detail.id}.LABEL)`;
    f.fn.details[0]!.scripts.push({
      ...script(
        `if(${f.detail.id}_LABEL.getOldValue()!=='before row')throw Error('detail oldValue changed');if(${headerNumber.replace('.', '_')}.getOldValue()!==10)throw Error('header oldValue changed');`,
      ),
      event: 'AU',
    });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-collision-')));
    const id = store.create({ name: kind }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const [CODE, NUMBER] of [
      ['A', '10'],
      ['B', '20'],
    ])
      store.writeApplicationRecord(id, f.prefix + '_LOOKUP_EDIT', 'create', {
        definitionRevision: 1,
        values: { CODE: CODE!, NUMBER: NUMBER! },
      });
    store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        TENANT: '2026',
        CODE: 'A',
        TITLE: 'before header',
        REF: 'A',
        ...(kind === 'header-primary' ? { NUMBER: '10' } : {}),
      },
    });
    if (kind === 'header-primary')
      store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'B', TITLE: 'other', NUMBER: '20' },
      });
    store.writeApplicationRecord(id, f.prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        YEAR: '2026',
        OWNER: 'A',
        SEQ: '1',
        LABEL: 'before row',
        REF: 'B',
        ...(kind === 'detail-primary' ? { NUMBER: '20' } : {}),
      },
    });
    let state = await store.startExecution(
      id,
      f.fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      'owner',
    );
    const snapshot = aggregate(state).snapshot;
    const reply = replies(store, id);
    const originalStates = RuleExecution.prototype.states;
    const rowStates: ReturnType<RuleExecution['states']>[] = [];
    const headerStates: ReturnType<RuleExecution['states']>[] = [];
    const statesSpy = vi.spyOn(RuleExecution.prototype, 'states').mockImplementation(function (
      this: RuleExecution,
      ...args
    ) {
      const states = originalStates.apply(this, args);
      if (states[f.detail.id + '_SEQ']) rowStates.push(structuredClone(states));
      else if (states[f.header.id + '_TITLE']) headerStates.push(structuredClone(states));
      return states;
    });
    try {
      state = await reply(state, {
        action: 'prompt',
        source: f.detail.id + '.LABEL',
        aggregatePromptRow: 0,
        aggregate: {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          offerRevision: snapshot.offerRevision,
          header: { TITLE: 'header draft' },
          rows: snapshot.rows.map((row) => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: { LABEL: 'row draft' },
          })),
        },
      });
      expect(state.pending!.dialog.kind).toBe('input');
      const sent = JSON.parse(state.pending!.dialog.message!);
      expect(sent).toEqual({
        number: kind === 'noncollision' ? '20.00' : kind === 'header-primary' ? '10' : '10.00',
        header: 'header draft',
        row: 'row draft',
      });
      expect(store.executionState(id, state.id, 'owner')).toEqual(state);
      state = await reply(state, {});
      const offer = aggregate(state);
      expect(Number(offer.snapshot.header.values[headerNumber])).toBe(10);
      expect(Number(offer.snapshot.rows[0]!.values[rowNumber])).toBe(20);
      expect(offer.input!.rows[0]!.values.LABEL).toBe('selected');
      const detailState = rowStates.at(-1)![rowNumber.replace('.', '_')]!;
      const headerState = headerStates.at(-1)![headerNumber.replace('.', '_')]!;
      expect(Number(detailState.value)).toBe(20);
      expect(Number(detailState.oldValue)).toBe(20);
      expect(Number(headerState.value)).toBe(10);
      expect(Number(headerState.oldValue)).toBe(10);
      state = await reply(state, { action: 'save', aggregate: offer.input });
      expect(state.status, JSON.stringify(state)).toBe('completed');
      expect(state.result!.RETURN_CODE).toBe('20');
    } finally {
      statesSpy.mockRestore();
      if (state.status === 'waiting') await store.cancelExecution(id, state.id, 'owner');
    }
  });

function probeRoutingSlots(table: Parameters<typeof newFunction>[1], selection = false) {
  table.fields.push({
    ...newField('REPLAY_AMOUNT', 'Replay amount'),
    type: 'DECIMAL',
    size: 12,
    scale: 2,
  });
  table.scripts.push(
    {
      ...script(`
      if(!instance.getVariant('ORIGINAL_SQL')) {
        const ev=instance.createTableEvaluator('${table.id}');
        ev.addKeyValue('REPLAY_AMOUNT >','0.1');
        const sql=ev.getSQLToSelect(), map=instance.returnMap;
        instance.setVariant('ORIGINAL_SQL',sql);
        map.put('SQL_UNCHANGED',sql);
        map.put('SQL_REPLACED',sql);map.put('SQL_REPLACED',String(sql));
        map.put('SQL_DELETED',sql);map.remove('SQL_DELETED');
      }
    `),
      id: 'replay-before-route',
      event: 'AR',
    },
    {
      ...script(`
      const sql=instance.getVariant('ORIGINAL_SQL'), map=instance.returnMap;
      if(${selection ? "!map.containsKey('RETURN_TO')" : 'true'}) {
        if(map.get('SQL_UNCHANGED')!==sql || map.get('SQL_REPLACED')!==String(sql) || map.containsKey('SQL_DELETED'))
          throw Error('Host routing changed unowned SQL slots');
        if(instance.createTableOperator(map.get('SQL_UNCHANGED')).execute()!==0) throw Error('Wrong diagnostic result');
        map.put('REPLAY_CHECKED',true);
      }
    `),
      id: 'replay-after-route',
      event: selection ? 'AR' : 'AU',
    },
  );
}

type RoutedCaller = { api: 'instance' | 'session'; prompt: 'filter' | 'field' | 'cell' };

async function replayBatchSetup(
  child: (functionId: string) => string,
  replay = false,
  filter = false,
  routedCaller?: RoutedCaller,
) {
  const f = batchGroupingFixture('ReviewBatch');
  f.batch.scripts = [];
  if (replay) probeRoutingSlots(f.table);
  const parent = routedCaller ? newFunction('BatchReplayParent', f.table, 'XF000') : undefined;
  if (parent && routedCaller) {
    f.table.fields.push({
      ...newField('REPLAY_AMOUNT', 'Replay amount'),
      type: 'DECIMAL',
      size: 12,
      scale: 2,
    });
    f.batch.scripts = [
      {
        ...script(`
      const p=instance.parmMap;
      if(!p.get('DID_MUTATE')) {
        for (const key of ['KEEP_SQL','REPLACE_SQL','DELETE_SQL'])
          if(typeof p.get(key)!=='string' || !p.get(key).includes('xtea_number_key')) throw Error('Expected child display text');
        p.put('REPLACE_SQL',p.get('REPLACE_SQL'));
        p.remove('DELETE_SQL');p.put('DID_MUTATE',true);
      }
    `),
        event: 'AR',
        phase: 'AR()',
      },
    ];
    parent.scripts = [
      script(`
      const p=instance.parmMap, ev=instance.createTableEvaluator('${f.table.id}');
      ev.addKeyValue('REPLAY_AMOUNT >','0.1'); const sql=ev.getSQLToSelect();
      for(const key of ['KEEP_SQL','REPLACE_SQL','DELETE_SQL'])p.put(key,sql);
      ${routedCaller.api === 'instance' ? `instance.callFunction('${f.batch.id}'); const result=instance.returnMap;` : `const result=session.executeFunction('${f.batch.id}',p);`}
      if(result.get('RETURN_TO')!=='MENU')throw Error('Expected prompt-routed close');
      if(!p.get('DID_MUTATE') || p.containsKey('DELETE_SQL') || p.get('REPLACE_SQL')!==String(sql) || p.get('KEEP_SQL')!==sql)
        throw Error('Prompt close did not return the live argument Map');
      if(instance.createTableOperator(p.get('KEEP_SQL')).execute()!==0)throw Error('Wrong diagnostic result');
      instance.returnMap.put('REPLAY_CHECKED',true);
    `),
    ];
    f.document.functions.push(parent);
  }
  f.follow.scripts = [script(child(f.batch.id))];
  const mappings = (source: string) =>
    `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_PUT(${source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`;
  f.batch.columns.find((field) => field.source === f.table.id + '.NOTE')!.options = mappings(
    f.table.id + '.NOTE',
  );
  f.batch.batchFields!.find((field) => field.source === f.header.id + '.COMMENT')!.options =
    mappings(f.header.id + '.COMMENT');
  if (filter || routedCaller?.prompt === 'filter')
    f.batch.filters.push({
      source: f.table.id + '.NOTE',
      caption: 'Note',
      visible: true,
      options: mappings(f.table.id + '.NOTE'),
    });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-prompt-review-')));
  const id = store.create({ name: 'Review' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  await start(f.seed.id);
  const reply = replies(store, id);
  let state = await start(parent?.id ?? f.batch.id, { RETURN_TO: 'Kept' });
  state = await reply(state, {
    action: 'batchQuery',
    query: { search: '', direction: 'asc', offset: 0 },
  });
  const row = batch(state).page!.records.find((row) => row.key.ID === '1')!;
  if (filter) state = await reply(state, { action: 'batchPrompt', source: f.table.id + '.NOTE' });
  if (routedCaller?.prompt !== 'filter')
    state = await reply(state, {
      action: 'batchButton',
      source: batch(state).buttons.find((button) => button.action === 'NEXT')!.id,
      selections: [{ key: row.key, revision: row.revision }],
    });
  const record = (key: typeof row.key) => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
      return applicationRecord(db, f.edit.id, key);
    } finally {
      db.close();
    }
  };
  return { ...f, store, id, reply, state, record };
}

test('RV-05 XF100 selection requery keeps the live return Map after self-routing', async () => {
  const f = batchGroupingFixture('ReviewSelection');
  probeRoutingSlots(f.table, true);
  const list = newFunction('ReviewSelectionList', f.table, 'XF100');
  const source = f.table.id + '.NOTE';
  list.filters = [
    {
      source,
      caption: 'Note',
      visible: true,
      options: `PROMPT_CALL(${f.follow.id}),PROMPT_CALL_TO_GET(VALUE),PROMPT_CALL_TO_GET_TO(${source})`,
    },
  ];
  f.follow.scripts = [
    script(
      `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_TO','${list.id}');`,
    ),
  ];
  f.document.functions.push(list);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-selection-replay-')));
  const id = store.create({ name: 'Selection replay' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string, parameters = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = replies(store, id);
  const query = () => ({
    action: 'selectionQuery' as const,
    query: { offset: 0, search: '', direction: 'asc' as const, refresh: randomUUID() },
  });
  try {
    expect((await start(f.seed.id)).status).toBe('completed');
    let state = await start(list.id, { RETURN_TO: 'Kept' });
    state = await reply(state, query());
    state = await reply(state, { action: 'selectionPrompt', source });
    state = await reply(state, query());
    const done = await reply(state, { cancel: true });
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.REPLAY_CHECKED).toBe(true);
    expect(done.result).not.toHaveProperty('RETURN_TO');
  } finally {
    await store.closeExecutions();
  }
});

test('RV-05 XF110 filter prompt routes self without rewriting diagnostic slots', async () => {
  const f = await replayBatchSetup(
    (id) => `
    instance.returnMap.put('RETURN_CODE','99');
    instance.returnMap.put('RETURN_TO','${id}');
  `,
    true,
    true,
  );
  try {
    expect(batch(f.state).stage).toBe('edit');
    const done = await f.reply(f.state, {
      action: 'batchButton',
      source: batch(f.state).buttons.find((button) => button.action === 'UPDATE')!.id,
      batchFollowUp: false,
      batchValues: { [f.header.id + '.COMMENT']: 'batch draft' },
    });
    expect(done.status, done.error ?? done.pending?.dialog.message).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '20', REPLAY_CHECKED: true });
    expect(done.result).not.toHaveProperty('RETURN_TO');
  } finally {
    await f.store.closeExecutions();
  }
});
