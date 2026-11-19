import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BatchDialog, ExecutionState, ExecutionReply, ModelScript } from '@xtea/model';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';
import { DatabaseSync } from 'node:sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

for (const decline of [false, true])
  test(`XF110 batch-table BC/AC and generated-record child checklist use the common continuation (decline=${decline})`, async () => {
    const f = batchGroupingFixture(decline ? 'DeclinedGroups' : 'CheckedGroups');
    const choices = (title: string) => `
      var held=${f.header.id}_COMMENT;
      var d=session.getCheckListDialog();d.clear();d.addRow('G','Group',true);
      if(d.request('${title}')!==0) throw Error('group checklist declined');
      if(held!==${f.header.id}_COMMENT) throw Error('batch field identity');
      if(d.getListSelected()!=='G') throw Error('group selection');`;
    const script = (event: string, phase: string, text: string): ModelScript => ({
      id: event,
      name: event,
      event,
      phase,
      text,
      attributes: {},
    });
    f.header.scripts = [
      script(
        'BC',
        'AR()',
        `if(${f.header.id}_COMMENT.value==='') ${f.header.id}_COMMENT.value='initial';
        else if(${f.header.id}_COMMENT.value==='draft') {${choices('Batch before insert')}}`,
      ),
      script('AC', '', choices('Batch after insert')),
    ];
    f.follow.scripts[0]!.text = `
      var key=instance.parmMap.get('ID');
      var d=session.getCheckListDialog();d.addRow('G','Group',true);
      if(d.request('Generated batch child')!==0) throw Error('follow declined');
      if(key!=='100' || instance.parmMap.get('ID')!==key) throw Error('generated key lost');`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-group-checks-')));
    const id = store.create({ name: f.document.id }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const start = (fn: string) =>
      store.startExecution(
        id,
        fn,
        {
          requestId: randomUUID(),
          definitionRevision: 1,
          parameters: {},
        },
        'owner',
      );
    const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
      store.replyExecution(
        id,
        s.id,
        { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      );
    const batch = (s: ExecutionState) => {
      expect(s.pending?.dialog.kind, s.error).toBe('batch');
      return s.pending!.dialog as BatchDialog;
    };
    const snapshot = () => {
      // A raw read-only observer must not run numbering recovery while this owner
      // holds pending AUTO_NUMBER reservations and its writer savepoint.
      const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
      try {
        return {
          rows: [f.table, f.header].map((table) =>
            db
              .prepare(
                'SELECT * FROM ' +
                  quote(physicalTable(db, f.document.id, table.id)) +
                  ' ORDER BY rowid',
              )
              .all(),
          ),
          // S16 reservations intentionally survive rollback; business history/versions do not.
          history: db
            .prepare(
              "SELECT * FROM xtea_app_history WHERE operation <> 'number-reservation' ORDER BY rowid",
            )
            .all(),
          versions: db
            .prepare('SELECT * FROM xtea_app_versions WHERE table_id <> ? ORDER BY rowid')
            .all(f.numbers.id),
        };
      } finally {
        db.close();
      }
    };
    await start(f.seed.id);
    let s = await start(f.batch.id);
    s = await reply(s, {
      action: 'batchQuery',
      query: { search: '', offset: 0, direction: 'asc' },
    });
    s = await reply(s, {
      action: 'batchButton',
      source: batch(s).buttons.find((b) => b.action === 'NEXT')!.id,
      selections: batch(s)
        .page!.records.filter((row) => row.key.ID !== '3')
        .map(({ key, revision }) => ({ key, revision })),
    });
    const before = snapshot();
    const send = (s: ExecutionState, check: boolean) =>
      reply(s, {
        action: check ? 'batchCheck' : 'batchButton',
        ...(!check ? { source: batch(s).buttons.find((b) => b.action === 'UPDATE')!.id } : {}),
        batchValues: { [f.header.id + '.COMMENT']: 'draft' },
        batchFollowUp: true,
      });
    const answer = async (s: ExecutionState, title: string, cancel = false) => {
      expect(s.pending?.dialog.title, s.error).toBe(title);
      expect(store.executionState(id, s.id, 'owner')).toEqual(s);
      expect(snapshot()).toEqual(before);
      const next = await reply(s, { checked: cancel ? [] : ['G'], cancel });
      expect(await reply(s, { checked: cancel ? [] : ['G'], cancel })).toEqual(next);
      return next;
    };
    s = await answer(await send(s, true), 'Batch before insert');
    expect(batch(s).batch!.values[f.header.id + '.COMMENT']).toBe('draft');
    expect(snapshot()).toEqual(before);
    s = await answer(await send(s, false), 'Batch before insert');
    s = await answer(s, 'Batch after insert', decline);
    if (decline) {
      expect(s.status, s.error).toBe('completed');
      expect(s.result?.RETURN_CODE).toBe('99');
      expect(s.result).not.toHaveProperty('RETURN_MESSAGE');
      expect(s.errorDiagnostics).toEqual([
        'ルールの実行を取り消しました: AC [AC/]: group checklist declined',
      ]);
      expect(s.pending).toBeUndefined();
      expect(s.commits).toBe(1); // successful CHECK only
      expect(snapshot()).toEqual(before);
    } else {
      s = await answer(s, 'Generated batch child');
      expect(s.status, s.error).toBe('completed');
      expect(s.result?.RETURN_CODE).toBe('20');
      // Native BatchRecordFunction ignores the child's return map; the script
      // itself checked its held generated key and selection after the wait.
      const after = snapshot();
      expect(after.rows[1]).toHaveLength(1);
      expect(after.rows[0]!.filter((row) => row.BATCH_ID !== null)).toHaveLength(2);
      expect(after.history.length - before.history.length).toBe(3);
    }
  });
