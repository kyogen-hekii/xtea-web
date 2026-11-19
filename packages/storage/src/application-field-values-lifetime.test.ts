import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  newFunction,
  type AggregateDialog,
  type AggregateWrite,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { applicationRecord } from './application-runtime';
import { bindSession, newRuntimeSession } from './application-session';

for (const child of [false, true])
  test(`XF310 ${child ? 'child' : 'ordinary'} keeps header/detail identities and snapshots after a late rollback, CHECK and final save`, async () => {
    const prefix = child ? 'DifferentAggregateFields' : 'AggregateFields';
    const definition = headerDetailFixture(prefix),
      document = definition.documents[0]!;
    const header = document.tables[0]!,
      detail = document.tables[1]!;
    const fn = document.functions.find((fn) => fn.type === 'XF310')!;
    detail.fields.push({ ...newField('WIDE', 'Wide'), type: 'BIGINT', size: 20 });
    const column = { source: detail.id + '.WIDE', caption: 'Wide', options: '', visible: true };
    fn.details[0]!.columns.push(column);
    document.functions.find((fn) => fn.id === prefix + '_TASK_EDIT')!.fields.push(column);
    fn.scripts.push({
      id: 'header',
      name: 'header',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
      var held=instance.getVariant('header');
      if(held && held!==${header.id}_TITLE) throw Error('header object replaced');
      instance.setVariant('header',${header.id}_TITLE);
      if(${header.id}_TITLE.oldValue!=='before') throw Error('header baseline advanced');
    `,
    });
    fn.details[0]!.scripts.push(
      {
        id: 'row',
        name: 'row',
        event: 'BU;BD',
        phase: 'BR()',
        attributes: {},
        text: `
        var seq=${detail.id}_SEQ.value, cell=${detail.id}_WIDE, held=instance.getVariant('row'+seq);
        if(held && held!==cell) throw Error('detail object replaced');
        if(${header.id}_TITLE!==instance.getVariant('header')) throw Error('header object detached');
        instance.setVariant('row'+seq,cell);
        if(cell.oldValue!==9007199254740992) throw Error('row baseline advanced');
        if(seq===1 && cell.raw==='9007199254740993' && !cell.valueChanged) throw Error('exact Long transition missed');
      `,
      },
      {
        id: 'late',
        name: 'late',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `
        if(${detail.id}_WIDE!==instance.getVariant('row'+${detail.id}_SEQ.value)) throw Error('AU object replaced');
        if(${detail.id}_SEQ.value===2 && ${detail.id}_LABEL.value==='reject') throw Error('late rollback');
      `,
      },
    );
    const root = newFunction(prefix + '_ROOT', header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: 'call',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${fn.id}');`,
      },
    ];
    document.functions.push(root);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-aggregate-field-lifetime-')));
    const id = store.create({ name: prefix }).id;
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, document.id);
    store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    for (const seq of ['1', '2'])
      store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: {
          YEAR: '2026',
          OWNER: 'A',
          SEQ: seq,
          LABEL: 'before',
          WIDE: '9007199254740992',
          COST: '999999999999999999.12',
        },
      });
    let state = await store.startExecution(
      id,
      child ? root.id : fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      'owner',
    );
    const view = (state: ExecutionState) => {
      expect(state.status, state.error).toBe('waiting');
      expect(state.pending?.dialog.kind).toBe('aggregate');
      return state.pending!.dialog as AggregateDialog;
    };
    const original = view(state).snapshot;
    const input: AggregateWrite = {
      definitionRevision: 1,
      key: original.header.key,
      revision: original.revision,
      header: { TITLE: 'after' },
      rows: original.rows.map((row): AggregateWrite['rows'][number] => ({
        operation: 'update',
        key: row.key,
        revision: row.revision,
        values: row.key.SEQ === '1' ? { WIDE: '9007199254740993' } : { LABEL: 'reject' },
      })),
    };
    const send = (action: 'save' | 'check') =>
      store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, action, aggregate: input },
        'owner',
      );
    const closed = await send('save');
    expect(closed).toMatchObject({
      status: 'completed',
      commits: 0,
      result: { RETURN_CODE: '99' },
    });
    expect(closed.pending).toBeUndefined();
    expect(closed.logs.join('\n')).toContain('late rollback');
    expect(closed.logs.join('\n')).not.toContain('object replaced');
    expect(store.executionState(id, closed.id, 'owner')).toEqual(closed);
    state = await store.startExecution(
      id,
      child ? root.id : fn.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
      'owner',
    );
    expect(view(state).snapshot).toEqual(original);
    input.rows[1]!.values = { LABEL: 'after' };
    state = await send('check');
    expect(view(state).message).toContain('まだ保存');
    state = await send('save');
    expect(state.status, state.error).toBe('completed');
    expect(state.result?.RETURN_CODE).toBe('20');
    const after = store.applicationRecord(id, prefix + '_TASK_EDIT', {
      YEAR: '2026',
      OWNER: 'A',
      SEQ: '1',
    });
    expect(after.values[detail.id + '.WIDE']).toBe('9007199254740993');
    expect(after.values[detail.id + '.COST']).toBe('999999999999999999.12');
  });

for (const child of [false, true])
  test(`XF110 ${child ? 'child' : 'ordinary'} retains column/detail objects, exact values and old snapshots through waits, PREV/NEXT, CHECK and retry`, async () => {
    const f = batchFixture(child ? 'OtherFieldLifetime' : 'FieldLifetime');
    const t = f.table.id;
    f.batch.filters = [];
    f.batch.attributes.InitialListing = 'T';
    Object.assign(
      f.table.fields.find((field) => field.id === 'COUNT')!,
      { type: 'BIGINT', size: 20 },
    );
    f.table.fields.push({ ...newField('EXACT', 'Exact'), type: 'DECIMAL', size: 22, scale: 2 });
    f.groups.fields.push(newField('MEMO', 'Reference memo'));
    f.batch.columns.push({ source: t + '.EXACT', caption: 'Exact', visible: true, options: '' });
    f.batch.columns.push({
      source: 'category.MEMO',
      caption: 'Reference memo',
      visible: true,
      options: '',
    });
    f.seed.scripts[0]!.text += `
      var op=instance.createTableOperator('Update','${t}');op.addKeyValue('ID',1);
      op.setValueOf('COUNT','9007199254740992');op.setValueOf('EXACT','999999999999999999.12');op.execute();instance.commit();`;
    // The common caller should not rewrite the numeric baseline for this regression.
    f.root.scripts[0]!.text = `instance.setVariant('private','caller');instance.callFunction('${f.batch.id}');if(instance.getVariant('private')!=='caller') throw Error('caller leaked');`;
    f.batch.scripts = [
      {
        id: 'main',
        name: 'main',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `if(${t}_COUNT.kind==='column') {
          var key='main'+${t}_ID.value;instance.setVariant(key,${t}_COUNT);
          if(typeof ${t}_COUNT.value!=='number' || ${t}_COUNT.value+1!==Number(${t}_COUNT.raw)+1 || ${t}_COUNT.oldValue!==${t}_COUNT.value || ${t}_COUNT.valueChanged) throw Error('main column semantics');
          }`,
      },
      {
        id: 'detail',
        name: 'detail',
        event: 'BU',
        phase: 'BR()',
        attributes: {},
        text: `var id=${t}_ID.value, key='detail'+id, cell=${t}_COUNT, held=instance.getVariant(key);
          if(held && held!==cell) throw Error('detail object replaced');
          if(cell===instance.getVariant('main'+id)) throw Error('main/detail leaked');
          instance.setVariant(key,cell);
          if(typeof cell.value!=='number' || typeof cell.oldValue!=='number') throw Error('detail numeric type');
          if(id===1) {
            if(cell.oldValue!==9007199254740992) throw Error('baseline lost');
            if(cell.raw==='9007199254740993' && !cell.isValueChanged()) throw Error('adjacent Long missed');
            if(${t}_EXACT.value!==1000000000000000000 || ${t}_EXACT.isValueChanged()) throw Error('exact getter changed raw');
            if(cell.isValueChanged() && !instance.getVariant('waited')) {
              var dialog=session.getOptionDialog();dialog.addOption('Continue');
              if(dialog.request('Keep fields')!==0) cell.setError('declined');
              instance.setVariant('waited',true);
              if(instance.getVariant(key)!==cell || cell.oldValue!==9007199254740992 || !cell.valueChanged) throw Error('wait lost field');
            }
          }
          if(id===2 && cell.oldValue!==2) throw Error('row baseline leaked');
          if(id===1 && ${t}_NOTE.value==='reject') ${t}_NOTE.setError('retry this row');`,
      },
      {
        id: 'reference',
        name: 'reference',
        event: 'BU',
        phase: 'AR(category)',
        attributes: {},
        text: `var memo=category_MEMO;
          if(memo.getValue()!=='' || memo.getOldValue()!=='') throw Error('reference physical NULL lost');
          memo.setValue(null);memo.setOldValue(null);
          if(memo.getValue()!==null || memo.getOldValue()!==null) throw Error('XF110 literal old NULL differs from XF310');
          memo.setValue(' A ');memo.setOldValue('A');
          if(memo.getValue()!=='A' || memo.isValueChanged()) throw Error('literal trim');
          memo.setValue(null);`,
      },
      {
        id: 'after',
        name: 'after',
        event: 'AU',
        phase: '',
        attributes: {},
        text: `var id=${t}_ID.value;if(instance.getVariant('detail'+id)!==${t}_COUNT) throw Error('AU replaced field');
          if(id===1 && (!${t}_COUNT.valueChanged || ${t}_COUNT.oldValue!==9007199254740992)) throw Error('AU advanced old');
          instance.returnMap.put('EXACT',String(${t}_EXACT.raw));`,
      },
    ];
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-lifetime-')));
    const id = store.create({ name: 'Renamed field values' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const start = (fn: string, owner = 'owner') =>
      store.startExecution(
        id,
        fn,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        owner,
      );
    expect((await start(f.seed.id)).status).toBe('completed');
    const view = (s: ExecutionState) => {
      expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('waiting');
      expect(s.pending?.dialog.kind).toBe('batch');
      return s.pending!.dialog as BatchDialog;
    };
    const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        s.id,
        {
          stepId: s.pending!.stepId,
          cancel: false,
          values: {},
          ...input,
        },
        'owner',
      );
    const button = (s: ExecutionState, action: string, input: Partial<ExecutionReply> = {}) =>
      reply(s, {
        action: 'batchButton',
        source: view(s).buttons.find((b) => b.action === action)!.id,
        ...input,
      });
    const record = () => {
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      try {
        bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
        return applicationRecord(db, f.edit.id, { TENANT: '2026', ID: '1' });
      } finally {
        db.close();
      }
    };
    let s = await start(child ? f.root.id : f.batch.id);
    s = await button(s, 'NEXT', {
      selections: view(s)
        .page!.records.filter((r) => r.key.ID !== '3')
        .map(({ key, revision }) => ({ key, revision })),
    });
    const original = record();
    s = await button(s, 'PREV');
    s = await button(s, 'NEXT'); // Actual physical reread must rebind, not replace held fields.
    const row = view(s).rows.find((r) => r.key.ID === '1')!;
    s = await reply(s, {
      action: 'batchCheck',
      edits: [
        {
          key: row.key,
          revision: row.revision,
          values: { [t + '.COUNT']: '9007199254740993', [t + '.NOTE']: 'reject' },
        },
      ],
    });
    expect(s.pending?.dialog.kind, s.error).toBe('option');
    expect(() => store.executionState(id, s.id, 'foreign')).toThrow();
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    s = await reply(s, { choice: 0 });
    expect(view(s).message).toContain('retry this row');
    expect(record()).toEqual(original);
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
    s = await reply(s, {
      action: 'batchCheck',
      edits: [{ key: row.key, revision: row.revision, values: { [t + '.NOTE']: 'after' } }],
    });
    expect(view(s).message).toContain('全行');
    expect(record()).toEqual(original);
    // The project lock and execution owner prevent cross-user field access.
    expect(() => start(f.batch.id, 'second-owner')).toThrow('実行');
    s = await button(s, 'UPDATE');
    expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('completed');
    expect(s.result?.RETURN_CODE).toBe('20');
    expect(record().values[t + '.COUNT']).toBe('9007199254740993');
    expect(record().values[t + '.EXACT']).toBe('999999999999999999.12');
  });
