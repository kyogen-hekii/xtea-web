import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeQuerySchema, type ExecutionState, type ExecutionReply } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { headerRule, headerTabsFixture } from '../../../tests/fixtures/header-tabs';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

function persist(f: ReturnType<typeof executionFixture> | ReturnType<typeof headerTabsFixture>) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-check-callers-')));
  const id = store.create({ name: f.document.name }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (functionId: string, parameters: Record<string, unknown> = {}) =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { store, id, start, reply };
}

test.each([false, true])(
  'XF100 retained read rule suspends checklist with identity and transaction boundary (exception=%s)',
  async (fail) => {
    const f = executionFixture('ReadChecks');
    const list = f.document.functions.find((fn) => fn.type === 'XF100')!;
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    list.attributes.InitialReadCount = '0';
    list.scripts = [
      headerRule(
        `
    var held=${f.table.id}_NOTE;
    var marker={value:37};instance.setVariant('marker',marker);
    var op=instance.createTableOperator('Update','${f.table.id}');
    op.addKeyValue('ID',1);op.setValueOf('COUNT',9);op.execute();
    var d=session.getCheckListDialog();d.clear();d.addRow('B','Beta',true);d.addRow('A','Alpha');d.sortList();
    var answer=d.request('List rule checks');
    if(held!==${f.table.id}_NOTE || marker!==instance.getVariant('marker')) throw Error('read VM lost');
    if(instance.parmMap.get('FAIL')) throw Error('after checklist');
    ${f.table.id}_NOTE.value=answer===0?d.getListSelected():'cancel';
    instance.returnMap.put('CHECKED',${f.table.id}_NOTE.value);
    instance.commit();
  `,
        'AR',
        'AR()',
      ),
    ];
    const s = persist(f);
    s.store.writeApplicationRecord(s.id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: '1', COUNT: '1', NOTE: 'before' },
    });
    let state = await s.start(list.id, { FAIL: fail });
    state = await s.reply(state, { action: 'selectionQuery', query: executeQuerySchema.parse({}) });
    expect(state.pending?.dialog.title, state.error).toBe('List rule checks');
    expect(s.store.executionState(s.id, state.id, 'owner')).toEqual(state);
    state = await s.reply(state, { checked: ['B', 'A'] });
    if (fail) {
      // This starts XF100 directly: no parent script throws on its99. Source
      // XF100.java:1223–1230 -> :855–867 displays/logs the read exception and
      // rolls back; :815–818 closes with99, without commit (:833–837), and
      // execute returns the Map normally at :506.
      expect(state.status).toBe('completed');
      expect(state.result).toMatchObject({
        RETURN_CODE: '99',
        RETURN_MESSAGE: expect.stringContaining('after checklist'),
      });
      expect(state.logs.some((line) => line.includes('after checklist'))).toBe(true);
      expect(state.pending).toBeUndefined();
      expect(state.commits).toBe(0);
    } else {
      expect(state.pending?.dialog.kind).toBe('selection');
      if (state.pending?.dialog.kind !== 'selection') throw Error(JSON.stringify(state));
      expect(state.pending.dialog.page?.records[0]?.values[f.table.id + '.NOTE']).toBe('A;B');
      expect(state.commits).toBe(1);
      state = await s.reply(state, { cancel: true });
      expect(state.status, state.error).toBe('completed');
    }
    // Inspect storage directly, without running the interactive read rule again.
    const db = openDatabase(join(s.store.root, s.id, 'data.sqlite3'));
    try {
      expect(
        String(
          db
            .prepare(
              'SELECT COUNT FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.table.id)),
            )
            .get()!.COUNT,
        ),
      ).toBe(fail ? '1' : '9');
    } finally {
      db.close();
    }
  },
);

test.each([false, true])(
  'XF300 header and detail rules share checklist continuation and retained fields (cancel=%s)',
  async (cancel) => {
    const f = headerTabsFixture('HeaderChecks');
    f.header.scripts.push(
      headerRule(`
    var field=${f.headerTableId}_TITLE;
    var d=session.getCheckListDialog();d.clear();d.addRow('H','Header',true);
    var answer=d.request('Header choices');
    if(field!==${f.headerTableId}_TITLE || field.oldValue!=='original') throw Error('header field lost');
    instance.setVariant('headerAnswer',answer);
    instance.returnMap.put('HEADER_CHECKED',d.getListSelected());
  `),
    );
    f.details[0]!.scripts.push(
      headerRule(
        `
    var field=instance.getVariant('detailField');
    var held=${f.details[0]!.table}_LABEL;
    if(!field) instance.setVariant('detailField',held);
    var header=instance.getFieldObjectByID('${f.headerTableId}','TITLE');
    var d=session.getCheckListDialog();
    if(d.getRowCount()!==1 || instance.getVariant('headerAnswer')!==${cancel ? -1 : 0}) throw Error('session dialog lost');
    d.addRow('D','Detail',true);d.request('Detail choices');
    if(held!==${f.details[0]!.table}_LABEL || header!==instance.getFieldObjectByID('${f.headerTableId}','TITLE')) throw Error('detail/header identity lost');
    ${f.details[0]!.table}_LABEL.value=d.getListSelected();
    instance.returnMap.put('DETAIL_CHECKED',d.getListSelected());
  `,
        'AR',
        'AR()',
      ),
    );
    const s = persist(f);
    s.store.writeApplicationRecord(s.id, f.projectEditId, 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'original' },
    });
    s.store.writeApplicationRecord(s.id, f.editIds[0]!, 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' },
    });
    let state = await s.start(f.headerId, { TENANT: '2026', CODE: 'A' });
    expect(state.pending?.dialog.title, state.error).toBe('Header choices');
    state = await s.reply(state, { checked: cancel ? [] : ['H'], cancel });
    expect(state.pending?.dialog.title, state.error).toBe('Detail choices');
    expect(s.store.executionState(s.id, state.id, 'owner')).toEqual(state);
    state = await s.reply(state, { checked: ['D'] });
    expect(state.pending?.dialog.kind, state.error).toBe('header');
    if (state.pending?.dialog.kind !== 'header') throw Error(JSON.stringify(state));
    expect(state.pending.dialog.page?.records[0]?.values[f.details[0]!.table + '.LABEL']).toBe('D');
    state = await s.reply(state, { cancel: true });
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({ HEADER_CHECKED: cancel ? '' : 'H', DETAIL_CHECKED: 'D' });
  },
);
