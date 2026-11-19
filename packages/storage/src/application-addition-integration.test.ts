import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { newFunction, type AggregateDialog, type ExecutionState } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

for (const nested of [false, true])
  test(`integrated ${nested ? 'common child' : 'ordinary'} additions share async BC waits, retained SQL, accepted versions and the atomic SAVE`, async () => {
    const f = rowAdditionFixture(nested ? 'NestedAddition' : 'OrdinaryAddition');
    f.detail.scripts.push({
      id: 'BC',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: `if(!instance.getVariant('BCWait')) { instance.setVariant('BCWait',true); const d=session.getOptionDialog();d.addOption('OK');d.request('BC wait'); var op=instance.createTableOperator('Insert','${f.dictionary.id}');op.setValueOf('STATE','Z');op.setValueOf('DESCRIPTION','admitted BC');op.execute(); } if(${f.header.id}_TITLE.getOldValue()!=='before')throw Error('old header lost');${f.header.id}_TITLE.value='calculated';`,
    });
    const root = newFunction('AdditionRoot', f.header, 'XF000');
    root.table = '';
    root.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `instance.callFunction('${f.edit.id}');`,
      },
    ];
    f.document.functions.push(root);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-addition-glue-')));
    const id = store.create({ name: 'Addition glue' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    store.writeApplicationRecord(id, f.dictionary.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { STATE: 'Y', DESCRIPTION: 'enabled' },
    });
    for (const values of f.candidates)
      store.writeApplicationRecord(id, f.source.id + '_CRUD', 'create', {
        definitionRevision: 1,
        values,
      });
    let state = await store.startExecution(
      id,
      nested ? root.id : f.edit.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
      'owner',
    );
    const reply = async (input: object) =>
      (state = await store.replyExecution(
        id,
        state.id,
        { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
        'owner',
      ));
    const dialog = (): AggregateDialog => {
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
      return dialog;
    };
    const revision = dialog().snapshot.revision;
    const draft = { header: { ...f.key, TITLE: 'draft' }, rows: [] };
    await reply({
      action: 'aggregateAddition',
      aggregateAddition: { key: f.key, revision, action: 'list', draft, query: { offset: 0 } },
    });
    const addition = dialog().snapshot.rowAddition!;
    await reply({
      action: 'aggregateAddition',
      aggregateAddition: {
        key: f.key,
        revision,
        action: 'select',
        offerId: addition.offerId,
        selections: addition
          .candidates!.slice(0, 1)
          .map(({ key, revision }) => ({ key, revision })),
      },
    });
    expect(state.pending!.dialog.kind).toBe('option');
    expect(store.executionState(id, state.id, 'owner')).toEqual(state);
    await reply({ choice: 0 });
    const selected = dialog().snapshot.rowAddition!;
    expect(selected.draft!.header.TITLE).toBe('calculated');
    expect(selected.added![0]!.version).toBe(0);
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
    expect(db.prepare('SELECT * FROM ' + table(f.detail.id)).all()).toHaveLength(0);
    expect(
      db.prepare('SELECT * FROM ' + table(f.dictionary.id) + " WHERE STATE='Z'").all(),
    ).toHaveLength(0);
    const row = selected.added![0]!;
    await reply({
      action: 'aggregateRow',
      aggregate: {
        ...dialog().input!,
        header: selected.draft!.header,
        rows: selected.draft!.rows.map((draft) => ({
          ...draft,
          values: { ...draft.values, LABEL: 'edited' },
        })),
      },
      row: {
        rowId: row.rowId,
        version: 1,
        values: { ...row.values, LABEL: 'edited' },
        header: selected.draft!.header,
      },
    });
    expect(dialog().snapshot.rowAddition!.added![0]!.version).toBe(1);
    expect(
      db.prepare('SELECT * FROM ' + table(f.dictionary.id) + " WHERE STATE='Z'").all(),
    ).toHaveLength(0);
    await reply({ action: 'check', aggregate: dialog().input });
    expect(dialog().message).toContain('まだ保存していません');
    expect(
      db.prepare('SELECT * FROM ' + table(f.dictionary.id) + " WHERE STATE='Z'").all(),
    ).toHaveLength(0);
    await reply({ action: 'save', aggregate: dialog().input });
    expect(state.status, state.error).toBe('completed');
    expect(state.result!.RETURN_CODE).toBe('20');
    expect(db.prepare('SELECT LABEL FROM ' + table(f.detail.id)).get()!.LABEL).toBe('edited');
    expect(
      db.prepare('SELECT * FROM ' + table(f.dictionary.id) + " WHERE STATE='Z'").all(),
    ).toMatchObject([{ STATE: 'Z', DESCRIPTION: 'admitted BC' }]);
    expect(
      db.prepare("SELECT * FROM xtea_app_history WHERE operation='operator-insert'").all(),
    ).toHaveLength(1);
    expect(
      db.prepare('SELECT * FROM xtea_app_versions WHERE table_id=?').all(f.dictionary.id),
    ).toHaveLength(2);
    db.close();
  });

test('S08 paired XF310 header/detail/add-source guards preserve the candidate FixedWhere', async () => {
  const observations: unknown[] = [];
  for (const annotated of [false, true]) {
    const f = rowAdditionFixture('PairAddition');
    if (annotated)
      for (const table of [f.header, f.detail, f.source, f.dictionary])
        Object.assign(table.attributes, { RangeKey: ';', ActiveWhere: "STATE = 'N'" });
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's08-add-')));
    const id = store.create({ name: 'Paired additions' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    const create = (table: string, values: Record<string, string | null>) =>
      store.writeApplicationRecord(id, table + '_CRUD', 'create', {
        definitionRevision: 1,
        values,
      });
    create(f.header.id, { ...f.key, TITLE: 'before' });
    create(f.dictionary.id, { STATE: 'Y', DESCRIPTION: 'enabled' });
    for (const values of f.candidates) create(f.source.id, values);
    let state = await store.startExecution(
      id,
      f.edit.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: f.key,
      },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
    const revision = state.pending.dialog.snapshot.revision;
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending.stepId,
        cancel: false,
        values: {},
        action: 'aggregateAddition',
        aggregateAddition: {
          key: f.key,
          revision,
          action: 'list',
          draft: { header: { ...f.key, TITLE: 'before' }, rows: [] },
          query: { search: '', offset: 0, direction: 'asc' },
        },
      },
      'owner',
    );
    if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
    const candidates = state.pending.dialog.snapshot.rowAddition?.candidates ?? [];
    observations.push(candidates.map((candidate) => candidate.values));
    expect(candidates).toHaveLength(3); // Independent STATE='Y' excludes the fourth.
    await store.cancelExecution(id, state.id, 'owner');
  }
  expect(observations[1]).toEqual(observations[0]);
});

for (const failure of [false, true])
  test(`ordinary CALL_TO_ADD explicit commit/session checkpoint survives ${failure ? 'child exception' : 'normal cancel'} and parent discard`, async () => {
    const f = rowAdditionFixture('CommittedAddition');
    f.child.scripts[0]!.text = `session.setAttribute('Durable','yes');var op=instance.createTableOperator('Insert','${f.dictionary.id}');op.setValueOf('STATE','Z');op.setValueOf('DESCRIPTION','durable');op.execute();instance.commit();session.setAttribute('Transient','no');${failure ? "throw Error('after commit');" : "instance.returnMap.put('RETURN_CODE','01');"}`;
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-addition-commit-')));
    const id = store.create({ name: 'Committed addition' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    let state: ExecutionState = await store.startExecution(
      id,
      f.edit.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
      'owner',
    );
    const snapshot = state.pending!.dialog;
    if (snapshot.kind !== 'aggregate') throw Error('aggregate expected');
    state = await store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        action: 'aggregateAddition',
        aggregateAddition: {
          key: f.key,
          revision: snapshot.snapshot.revision,
          action: 'call',
          button: 0,
          draft: { header: { ...f.key, TITLE: 'unsaved' }, rows: [] },
        },
      },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    if (state.pending!.dialog.kind !== 'aggregate') throw Error('aggregate expected');
    expect(state.pending!.dialog.input!.header.TITLE).toBe('unsaved');
    // XF000:349–357,579–627 returns99 AND presents its native exception popup;
    // XF310:2368–2375 declines GET/addition, without synthesizing RETURN_MESSAGE.
    // Preserve that separate diagnostic as an error alert on the retained owner.
    if (failure) {
      expect(state.pending!.dialog.message).toContain('after commit');
      expect(state.logs.join('\n')).toContain('after commit');
    } else expect(state.pending!.dialog.message).toBe('');
    expect(state.pending!.dialog.messageSeverity).toBe(failure ? 'error' : undefined);
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    const session = store.activeApplication(id, 'owner').session;
    expect(session.attributes.Durable).toBe('yes');
    expect(session.attributes.Transient).toBe('no');
    expect(
      store.applicationList(id, f.dictionary.id + '_CRUD', { offset: 0 }, 'owner').records[0]!
        .values[f.dictionary.id + '.DESCRIPTION'],
    ).toBe('durable');
    expect(
      store.applicationList(id, f.header.id + '_CRUD', { offset: 0 }, 'owner').records[0]!.values[
        f.header.id + '.TITLE'
      ],
    ).toBe('before');
  });
