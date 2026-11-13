import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

for (const commit of [false, true])
  test(`grouped follow-up explicit ${commit ? 'commit then exception' : 'rollback then normal return'} keeps common transaction semantics`, async () => {
    const f = batchGroupingFixture(commit ? 'CommitGroups' : 'RollbackGroups');
    f.follow.scripts[0]!.text = `if(instance.parmMap.get('ID')==='100') { session.setAttribute('Durable','yes'); instance.${commit ? 'commit' : 'rollback'}(); } ${commit ? "else { session.setAttribute('Transient','no');throw Error('second follow-up'); }" : ''}`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-grouped-lifetime-')));
    const id = store.create({ name: 'Group lifetime' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    await store.startExecution(
      id,
      f.seed.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    let state = await store.startExecution(
      id,
      f.batch.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const reply = async (input: object) =>
      (state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      ));
    await reply({ action: 'batchQuery', query: { offset: 0, refresh: randomUUID() } });
    const main = state.pending!.dialog;
    if (main.kind !== 'batch') throw Error('batch expected');
    await reply({
      action: 'batchButton',
      source: main.buttons.find((b) => b.action === 'NEXT')!.id,
      selections: main.page!.records.map(({ key, revision }) => ({ key, revision })),
    });
    const edit = state.pending!.dialog;
    if (edit.kind !== 'batch') throw Error('batch expected');
    await reply({
      action: 'batchButton',
      source: edit.buttons.find((b) => b.action === 'UPDATE')!.id,
      batchValues: { [f.header.id + '.COMMENT']: 'lifetime' },
    });
    expect(state.status, state.error).toBe('completed');
    // XF110_SubList:1429–1459 ignores the XF000 error Map and closes UPDATE;
    // XF110:1288–1292 supplies20. A real earlier commit is never undone.
    expect(state.result!.RETURN_CODE).toBe('20');
    expect(state.commits).toBe(commit ? 2 : 1);
    if (commit) expect(state.logs.join('\n')).toContain('second follow-up');
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
    expect(db.prepare('SELECT * FROM ' + table(f.header.id)).all()).toHaveLength(commit ? 2 : 0);
    expect(
      db
        .prepare('SELECT BATCH_ID FROM ' + table(f.table.id) + ' ORDER BY ID')
        .all()
        .map((row) => row.BATCH_ID),
    ).toEqual(commit ? [100, 100, 101] : [null, null, null]);
    expect(
      db.prepare("SELECT * FROM xtea_app_history WHERE operation IN ('create','update')").all(),
    ).toHaveLength(commit ? 5 : 0);
    expect(
      String(db.prepare('SELECT NRCURRENT FROM ' + table(f.numbers.id)).get()!.NRCURRENT),
    ).toBe('102');
    const attributes = store.activeApplication(id, 'owner').session.attributes;
    expect(attributes.Durable).toBe(commit ? 'yes' : undefined);
    expect(attributes.Transient).toBeUndefined();
    db.close();
  });
