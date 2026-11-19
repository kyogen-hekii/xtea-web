import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  newTable,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionReply,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';
import {
  aggregateNumberingDeleteFixture,
  aggregateNumberingDeleteXml,
} from '../../../tests/fixtures/aggregate-numbering-delete';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const script = (text: string, event = 'execute', phase = ''): ModelScript => ({
  id: randomUUID(),
  name: '',
  attributes: {},
  text,
  event,
  phase,
});
const note = (id: number) =>
  `var op=instance.createTableOperator('Insert','Journal');op.setValueOf('ID','${id}');op.setValueOf('TEXT','note ${id}');op.execute();`;
const wait = (title: string) =>
  `var d=session.getOptionDialog();d.addOption('Continue');d.request('${title}');`;

function setup(
  imported = false,
  configure: (f: ReturnType<typeof aggregateNumberingDeleteFixture>) => void = () => {},
  rootText = "instance.callFunction('Aggregate');",
) {
  const f = aggregateNumberingDeleteFixture(imported);
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'delete boundaries',
      files: [
        {
          name: 'Calendar.xeaf',
          base64: Buffer.from(aggregateNumberingDeleteXml()).toString('base64'),
        },
      ],
    });
    f.definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
    );
    f.document = f.definition.documents[0]!;
    f.header = f.document.tables.find((table) => table.id === f.header.id)!;
    f.line = f.document.tables.find((table) => table.id === f.line.id)!;
    f.aggregate = f.document.functions.find((fn) => fn.type === 'XF310')!;
    f.line.references[0]!.enforce = true;
  }
  const journal = newTable('Journal', 'Journal');
  journal.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('TEXT', 'TEXT')];
  journal.keys = [{ type: 'PK', fields: ['ID'] }];
  f.document.tables.push(journal);
  const root = newFunction('TransactionRoot', journal, 'XF000');
  root.table = '';
  root.scripts = [script(rootText)];
  f.document.functions.push(root, newFunction('JournalEdit', journal, 'XF200'));
  configure(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 's09-delete-')));
  const id = store.create({ name: f.document.name }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
    definitionRevision: 1,
    values: { ...f.key, TITLE: 'original' },
  });
  store.writeApplicationRecord(id, 'LineEdit', 'create', {
    definitionRevision: 1,
    values: { ...f.rowLinks(f.key), TEXT: 'original line' },
  });
  const start = (functionId = root.id, owner = 'owner') =>
    store.startExecution(
      id,
      functionId,
      { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
      owner,
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>, owner = 'owner') =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, values: {}, cancel: false, ...input },
      owner,
    );
  const raw = () => {
    // Never inspect the suspended run's own connection: these are externally visible checkpoints.
    // A raw read-only observer must not try to replay a pending numbering journal
    // while the suspended owner still holds its writer lock.
    const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
    try {
      return {
        tables: f.document.tables.map((table) =>
          db
            .prepare(
              'SELECT * FROM ' +
                quote(physicalTable(db, f.document.id, table.id)) +
                ' ORDER BY 1,2',
            )
            .all(),
        ),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const session = (owner = 'owner') => store.activeApplication(id, owner).session.attributes;
  const dialog = (state: ExecutionState) => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.kind).toBe('aggregate');
    return state.pending!.dialog as AggregateDialog;
  };
  const input = (state: ExecutionState): AggregateWrite => {
    const snapshot = dialog(state).snapshot;
    return {
      definitionRevision: 1,
      revision: snapshot.revision,
      offerRevision: snapshot.offerRevision,
      key: snapshot.header.key,
      header: {},
      rows: snapshot.rows.map((row) => ({
        operation: 'delete',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
  };
  const confirm = async (state: ExecutionState) => {
    const confirmation = await reply(state, { action: 'delete', aggregate: input(state) });
    expect(confirmation.pending!.dialog.title).toBe('見出し削除の確認');
    return reply(confirmation, { choice: 0 });
  };
  return { ...f, store, id, start, reply, raw, session, dialog, input, confirm };
}

for (const imported of [false, true])
  test(`DELETE ${imported ? 'imported date keys' : 'Web composite keys'} is a shared checkpoint; parent cancellation/error cannot undo rows, audit, revisions or session`, async () => {
    for (const fail of [false, true]) {
      const f = setup(
        imported,
        (f) => f.aggregate.scripts.push(script("session.setAttribute('deleted','kept');", 'AD')),
        `${note(1)}session.setAttribute('parent','kept');instance.callFunction('Aggregate');${note(2)}session.setAttribute('pending','discard');${fail ? "throw Error('parent after delete');" : wait('Parent after delete')}`,
      );
      const before = f.raw();
      const state = await f.start();
      expect(f.raw()).toEqual(before);
      const returned = await f.confirm(state);
      if (fail) {
        expect(returned.status).toBe('completed');
        expect(returned.result?.RETURN_CODE).toBe('99');
        expect(returned.logs.join('\n')).toContain('parent after delete');
      } else expect(returned.pending!.dialog.title).toBe('Parent after delete');
      expect(returned.commits).toBe(1);
      const checkpoint = f.raw();
      expect(checkpoint.tables).toMatchObject([[], [], [{ ID: '1', TEXT: 'note 1' }]]);
      expect(checkpoint.history.length).toBe(before.history.length + 3);
      expect(checkpoint.versions.length).toBe(before.versions.length + 1);
      expect(checkpoint.versions).not.toEqual(before.versions);
      expect(f.session()).toMatchObject({ parent: 'kept', deleted: 'kept' });
      expect(f.session().pending).toBe(fail ? 'discard' : undefined);
      if (!fail) {
        await f.store.cancelExecution(f.id, returned.id, 'owner');
        expect(f.raw()).toEqual(checkpoint);
      }
    }
  });

for (const phase of ['confirmation', 'detail-BD', 'header-BD', 'header-AD'] as const)
  test(`DELETE cancellation during ${phase} restores all uncommitted effects, not a previous explicit checkpoint`, async () => {
    const f = setup(
      false,
      (f) => {
        const text = `${note(3)}session.setAttribute('rule','discard');${wait('Delete rule wait')}`;
        if (phase === 'detail-BD') f.aggregate.details[0]!.scripts.push(script(text, 'BD', 'BR()'));
        if (phase === 'header-BD') f.aggregate.scripts.push(script(text, 'BD'));
        if (phase === 'header-AD') f.aggregate.scripts.push(script(text, 'AD'));
      },
      `${note(1)}session.setAttribute('checkpoint','kept');instance.commit();${note(2)}session.setAttribute('parent','discard');instance.callFunction('Aggregate');`,
    );
    const state = await f.start();
    const checkpoint = f.raw();
    expect(checkpoint.tables[2]).toMatchObject([{ ID: '1' }]);
    const confirmation = await f.reply(state, { action: 'delete', aggregate: f.input(state) });
    const suspended =
      phase === 'confirmation' ? confirmation : await f.reply(confirmation, { choice: 0 });
    if (phase !== 'confirmation') expect(suspended.pending!.dialog.title).toBe('Delete rule wait');
    expect(f.raw()).toEqual(checkpoint);
    await f.store.cancelExecution(f.id, suspended.id, 'owner');
    expect(f.raw()).toEqual(checkpoint);
    expect(f.session()).toMatchObject({ checkpoint: 'kept' });
    expect(f.session().parent).toBe('discard');
    expect(f.session().rule).toBe(phase === 'confirmation' ? undefined : 'discard');
  });

function expectClosedFault(state: ExecutionState, diagnostic: string, commits: number) {
  expect(state.status, state.error).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.pending).toBeUndefined();
  expect(state.logs.join('\n')).toContain(diagnostic);
  expect(state.commits).toBe(commits);
}

for (const operation of ['commit', 'rollback'] as const)
  test(`DELETE explicit ${operation} before header persistence; late error closes and keeps the actual shared boundary`, async () => {
    const f = setup(
      false,
      (f) =>
        f.aggregate.scripts.push(
          script(
            `if(!instance.getVariant('once')){instance.setVariant('once',true);${note(3)}session.setAttribute('rule','kept');instance.${operation}();${note(4)}session.setAttribute('pending','discard');throw Error('delete after checkpoint');}`,
            'BD',
          ),
        ),
      `${note(1)}session.setAttribute('checkpoint','kept');instance.commit();${note(2)}session.setAttribute('parent','kept');instance.callFunction('Aggregate');`,
    );
    const state = await f.start();
    const before = f.raw();
    const failed = await f.confirm(state);
    expectClosedFault(failed, 'delete after checkpoint', operation === 'commit' ? 2 : 1);
    const checkpoint = f.raw();
    expect(checkpoint.tables[0]).toEqual(before.tables[0]);
    if (operation === 'commit') {
      expect(checkpoint.tables[1]).toEqual([]); // the child checkpoint published queued detail deletion too
      expect(checkpoint.tables[2]).toMatchObject([
        { ID: '1', TEXT: 'note 1' },
        { ID: '2', TEXT: 'note 2' },
        { ID: '3', TEXT: 'note 3' },
      ]);
      expect(checkpoint.history.slice(0, before.history.length)).toEqual(before.history);
      expect(checkpoint.history.slice(before.history.length).map((row) => row.operation)).toEqual([
        'operator-insert',
        'delete',
        'operator-insert',
      ]);
      expect(checkpoint.versions.slice(before.versions.length)).toMatchObject([
        { table_id: 'Journal', record_key: '["2"]' },
        { table_id: 'Journal', record_key: '["3"]' },
      ]);
      expect(f.session()).toMatchObject({ checkpoint: 'kept', parent: 'kept', rule: 'kept' });
    } else expect(checkpoint).toEqual(before);
    // Session.java:3289–3291,4297–4299: JDBC rollback does not undo attributes.
    expect(f.session()).toEqual({
      checkpoint: 'kept',
      parent: 'kept',
      rule: 'kept',
      pending: 'discard',
    });
    expect(f.raw()).toEqual(checkpoint);
  });

test('DELETE child SAVE commits earlier parent and detail writes; later AD exception closes and preserves only that checkpoint', async () => {
  const f = setup(
    false,
    (f) => {
      f.aggregate.scripts.push(
        script(
          `instance.callFunction('JournalEdit');${note(4)}session.setAttribute('pending','discard');throw Error('after child SAVE');`,
          'AD',
        ),
      );
      f.document.functions
        .find((fn) => fn.id === 'JournalEdit')!
        .scripts.push(script("session.setAttribute('child','kept');", 'AC'));
    },
    `${note(1)}session.setAttribute('parent','kept');instance.callFunction('Aggregate');`,
  );
  const before = f.raw();
  const state = await f.start();
  const child = await f.confirm(state);
  expect(child.pending!.dialog.kind).toBe('record');
  expect(f.raw()).toEqual(before);
  const failed = await f.reply(child, {
    action: 'save',
    values: { 'Journal.ID': '2', 'Journal.TEXT': 'child saved' },
  });
  expectClosedFault(failed, 'after child SAVE', 1);
  expect(
    await f.reply(child, {
      action: 'save',
      values: { 'Journal.ID': '2', 'Journal.TEXT': 'child saved' },
    }),
  ).toEqual(failed);
  const checkpoint = f.raw();
  expect(checkpoint.tables).toMatchObject([
    [],
    [],
    [
      { ID: '1', TEXT: 'note 1' },
      { ID: '2', TEXT: 'child saved' },
    ],
  ]);
  expect(checkpoint.history.slice(0, before.history.length)).toEqual(before.history);
  expect(checkpoint.history.slice(before.history.length).map((row) => row.operation)).toEqual([
    'operator-insert',
    'delete',
    'delete',
    'create',
  ]);
  expect(checkpoint.versions.slice(before.versions.length)).toMatchObject([
    { table_id: 'Journal', record_key: '["1"]' },
    { table_id: 'Journal', record_key: '["2"]' },
  ]);
  expect(f.session()).toEqual({ parent: 'kept', child: 'kept', pending: 'discard' });
  expect(f.raw()).toEqual(checkpoint);
});

for (const childCommit of [false, true])
  for (const recoveryFailure of [undefined, 'commit', 'rollback', 'exception', 'fatal'] as const)
    test(`${recoveryFailure ? 'RV-S09-DELETE-02' : 'RV-S09-DELETE-01'} header BD veto rolls back shared pending parent/rule work${childCommit ? ' after child checkpoint' : ''}${recoveryFailure ? ` despite recovery getter ${recoveryFailure}` : ''}`, async () => {
      const f = setup(
        false,
        (f) => {
          const child = newFunction('VetoCheckpoint', f.header, 'XF000');
          child.table = '';
          child.scripts = [
            script(
              `${note(4)}session.setAttribute('child','kept');instance.commit();${note(5)}session.setAttribute('childPending','discard');`,
            ),
          ];
          f.document.functions.push(child);
          f.aggregate.scripts.push(
            script(
              `if(!instance.getVariant('vetoed')){instance.setVariant('vetoed',true);${note(3)}session.setAttribute('rule','kept');${childCommit ? `instance.callFunction('VetoCheckpoint');${note(6)}session.setAttribute('afterChild','discard');` : ''}${f.header.id}_TITLE.setError('header BD veto');${
                recoveryFailure
                  ? // Header BD result collection/validation reads this cell three
                    // times. The fourth read is deleteAsync's recovery serializer.
                    `var recoveryReads=0;Object.defineProperty(${f.header.id}_TITLE,'warning',{get:function(){if(++recoveryReads===4){${note(7)}session.setAttribute('recoveryPending','discard');${
                      recoveryFailure === 'fatal'
                        ? 'while(true){}'
                        : recoveryFailure === 'exception'
                          ? "throw Error('recovery getter exception');"
                          : `instance.${recoveryFailure}();`
                    }}return 'recovery reads '+recoveryReads;},set:function(){}});`
                  : ''
              }}`,
              'BD',
            ),
          );
          f.aggregate.scripts.push(script("session.setAttribute('deleted','kept');", 'AD'));
        },
        `${note(1)}session.setAttribute('checkpoint','kept');instance.commit();${note(2)}session.setAttribute('parent','kept');instance.callFunction('Aggregate');`,
      );
      const state = await f.start();
      const before = f.raw();
      const failed = await f.confirm(state);
      if (recoveryFailure === 'fatal') {
        expect(failed.status).toBe('failed');
        expect(failed.error).toContain('実行時間が上限');
        expect(failed.pending).toBeUndefined();
      } else
        expect(f.dialog(failed).message).toContain(
          recoveryFailure === 'exception'
            ? 'recovery getter exception'
            : recoveryFailure
              ? '失敗回復中'
              : 'header BD veto',
        );
      expect(failed.commits).toBe(childCommit ? 2 : 1);
      const checkpoint = f.raw();
      if (childCommit) {
        expect(checkpoint.tables[0]).toEqual(before.tables[0]);
        expect(checkpoint.tables[1]).toEqual([]);
        expect(checkpoint.tables[2]).toMatchObject([
          { ID: '1' },
          { ID: '2' },
          { ID: '3' },
          { ID: '4' },
        ]);
        expect(checkpoint.history.length).toBe(before.history.length + 4);
        expect(checkpoint.versions.length).toBe(before.versions.length + 3);
        expect(f.session()).toMatchObject({
          checkpoint: 'kept',
          parent: 'kept',
          rule: 'kept',
          child: 'kept',
        });
      } else {
        expect(checkpoint).toEqual(before);
        expect(f.session()).toEqual({
          checkpoint: 'kept',
          ...(recoveryFailure === 'fatal'
            ? { parent: 'kept', rule: 'kept', recoveryPending: 'discard' }
            : {}),
        });
      }
      expect(f.session().childPending).toBe(
        recoveryFailure === 'fatal' && childCommit ? 'discard' : undefined,
      );
      expect(f.session().afterChild).toBe(
        recoveryFailure === 'fatal' && childCommit ? 'discard' : undefined,
      );
      expect(f.session().recoveryPending).toBe(recoveryFailure === 'fatal' ? 'discard' : undefined);
      // Resource exhaustion invalidates the VM; never downgrade it to a retry.
      if (recoveryFailure === 'fatal') return;
      let retry = failed;
      if (childCommit) {
        retry = await f.confirm(failed);
        expect(f.dialog(retry).message).toContain('別の画面');
        expect(f.raw()).toEqual(checkpoint);
        retry = await f.reply(retry, { action: 'aggregateReload' });
      }
      const done = await f.confirm(retry);
      expect(done.status, done.error).toBe('completed');
      expect(done.result!.RETURN_CODE).toBe('30');
      expect(done.commits).toBe(childCommit ? 3 : 2);
      const after = f.raw();
      expect(after.tables[0]).toEqual([]);
      expect(after.tables[1]).toEqual([]);
      expect(after.tables[2]).toEqual(checkpoint.tables[2]);
      expect(after.history.slice(0, checkpoint.history.length)).toEqual(checkpoint.history);
      expect(after.history.length).toBe(checkpoint.history.length + (childCommit ? 1 : 2));
      expect(after.versions.filter((row) => row.table_id === 'Journal')).toEqual(
        checkpoint.versions.filter((row) => row.table_id === 'Journal'),
      );
      expect(f.session()).toEqual({
        parent: 'kept',
        rule: 'kept',
        ...(childCommit ? { child: 'kept', childPending: 'discard', afterChild: 'discard' } : {}),
        ...(recoveryFailure ? { recoveryPending: 'discard' } : {}),
        checkpoint: 'kept',
        deleted: 'kept',
      });
    });

for (const checkOnly of [false, true])
  for (const recoveryFailure of [false, true])
    test(`${recoveryFailure ? 'RV-S09-DELETE-02' : 'RV-S09-DELETE-01'} header BD veto under Evaluator ${checkOnly ? 'CHECK' : 'write'}${recoveryFailure ? ' with throwing recovery getter' : ''} retains atomic/parent ownership through corrected retry`, async () => {
      const f = setup(
        false,
        (f) => {
          f.document.tables
            .find((table) => table.id === 'Journal')!
            .scripts.push(script("instance.callFunction('Aggregate');", 'BC', 'BR()'));
          f.aggregate.scripts.push(
            script(
              `if(!instance.getVariant('vetoed')){instance.setVariant('vetoed',true);${note(3)}session.setAttribute('vetoPending','discard');${f.header.id}_TITLE.setError('atomic header veto');${
                recoveryFailure
                  ? `var recoveryReads=0;Object.defineProperty(${f.header.id}_TITLE,'warning',{get:function(){if(++recoveryReads===4){${note(7)}session.setAttribute('recoveryPending','discard');instance.commit();}return 'atomic recovery reads '+recoveryReads;},set:function(){}});`
                  : ''
              }}`,
              'BD',
            ),
          );
          f.aggregate.scripts.push(script("session.setAttribute('deleted','kept');", 'AD'));
        },
        `${note(1)}session.setAttribute('checkpoint','kept');instance.commit();${note(2)}session.setAttribute('parent','kept');var e=instance.createTableEvaluator('Journal');e.setValueOf('Journal_ID','6');e.setValueOf('Journal_TEXT','atomic parent');if(e.insert(${checkOnly})!==${checkOnly ? 0 : 1})throw Error('insert failed');instance.commit();${wait('Atomic parent after veto')}`,
      );
      const state = await f.start();
      const before = f.raw();
      const failed = await f.confirm(state);
      expect(f.dialog(failed).message).toContain(
        recoveryFailure ? '失敗回復中' : 'atomic header veto',
      );
      expect(f.raw()).toEqual(before);
      expect(f.session()).toEqual({ checkpoint: 'kept' });
      const done = await f.confirm(failed);
      expect(done.pending!.dialog.title, done.error).toBe('Atomic parent after veto');
      const checkpoint = f.raw();
      if (checkOnly) {
        expect(checkpoint.tables[0]).toEqual(before.tables[0]);
        expect(checkpoint.tables[1]).toEqual(before.tables[1]);
        expect(checkpoint.tables[2]).toMatchObject([{ ID: '1' }, { ID: '2' }]);
        expect(checkpoint.history.length).toBe(before.history.length + 1);
        expect(f.session()).toEqual({
          checkpoint: 'kept',
          parent: 'kept',
          deleted: 'kept',
          vetoPending: 'discard',
          ...(recoveryFailure ? { recoveryPending: 'discard' } : {}),
        });
      } else {
        expect(checkpoint.tables).toMatchObject([[], [], [{ ID: '1' }, { ID: '2' }, { ID: '6' }]]);
        expect(checkpoint.history.length).toBe(before.history.length + 4);
        expect(f.session()).toEqual({
          checkpoint: 'kept',
          parent: 'kept',
          deleted: 'kept',
          vetoPending: 'discard',
          ...(recoveryFailure ? { recoveryPending: 'discard' } : {}),
        });
      }
      expect(checkpoint.versions.filter((row) => row.table_id === 'Journal')).toHaveLength(
        checkOnly ? 2 : 3,
      );
      await f.store.cancelExecution(f.id, done.id, 'owner');
      expect(f.raw()).toEqual(checkpoint);
      expect(f.session().vetoPending).toBe('discard');
    });

for (const phase of ['detail-BD', 'header-AD'] as const)
  test(`RV-S09-DELETE-01 ${phase} field error: queued BD refusal stays open, header AD commits`, async () => {
    const f = setup(
      false,
      (f) => {
        const text = `if(!instance.getVariant('vetoed')){instance.setVariant('vetoed',true);${note(3)}session.setAttribute('vetoPending','discard');${phase === 'detail-BD' ? f.line.id + '_TEXT' : f.header.id + '_TITLE'}.setError('attempt veto');}`;
        if (phase === 'detail-BD') f.aggregate.details[0]!.scripts.push(script(text, 'BD', 'BR()'));
        else f.aggregate.scripts.push(script(text, 'AD'));
      },
      `${note(1)}session.setAttribute('checkpoint','kept');instance.commit();${note(2)}session.setAttribute('parent','kept');instance.callFunction('Aggregate');`,
    );
    const state = await f.start();
    const before = f.raw();
    let done = await f.confirm(state);
    if (phase === 'detail-BD') {
      expect(f.dialog(done).message).toContain('attempt veto');
      expect(f.raw()).toEqual(before);
      done = await f.confirm(done);
    }
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_CODE).toBe('30');
    expect(done.commits).toBe(2);
    expect(done.pending).toBeUndefined();
    const after = f.raw();
    expect(after.tables).toMatchObject([
      [],
      [],
      [
        { ID: '1', TEXT: 'note 1' },
        { ID: '2', TEXT: 'note 2' },
        ...(phase === 'header-AD' ? [{ ID: '3', TEXT: 'note 3' }] : []),
      ],
    ]);
    expect(after.history.slice(0, before.history.length)).toEqual(before.history);
    expect(after.history.slice(before.history.length).map((row) => row.operation)).toEqual([
      'operator-insert',
      'delete',
      'delete',
      ...(phase === 'header-AD' ? ['operator-insert'] : []),
    ]);
    expect(after.versions.slice(before.versions.length)).toMatchObject([
      { table_id: 'Journal', record_key: '["2"]' },
      ...(phase === 'header-AD' ? [{ table_id: 'Journal', record_key: '["3"]' }] : []),
    ]);
    expect(f.session()).toEqual({ checkpoint: 'kept', parent: 'kept', vetoPending: 'discard' });
  });

test('DELETE header AD field error commits its tail; a thrown AD error closes and rolls it back', async () => {
  for (const veto of [true, false]) {
    const f = setup(false, (f) =>
      f.aggregate.scripts.push(
        script(
          `if(!instance.getVariant('attempt')){instance.setVariant('attempt',true);${note(2)}session.setAttribute('pending','discard');${veto ? `${f.header.id}_TITLE.setError('delete veto');` : "throw Error('delete exception');"}}`,
          'AD',
        ),
      ),
    );
    const state = await f.start();
    const before = f.raw();
    const done = await f.confirm(state);
    if (!veto) {
      expectClosedFault(done, 'delete exception', 0);
      expect(f.raw()).toEqual(before);
      expect(f.session()).toEqual({ pending: 'discard' });
      continue;
    }
    expect(done.status, done.error).toBe('completed');
    expect(done.result!.RETURN_CODE).toBe('30');
    expect(done.commits).toBe(1);
    expect(done.pending).toBeUndefined();
    const after = f.raw();
    expect(after.tables).toMatchObject([[], [], [{ ID: '2', TEXT: 'note 2' }]]);
    expect(after.history.slice(0, before.history.length)).toEqual(before.history);
    expect(after.history.slice(before.history.length).map((row) => row.operation)).toEqual([
      'delete',
      'delete',
      'operator-insert',
    ]);
    expect(after.versions.slice(before.versions.length)).toMatchObject([
      { table_id: 'Journal', record_key: '["2"]' },
    ]);
    expect(f.session().pending).toBe('discard');
  }
});

test('DELETE child normal 99 rolls back shared pending work but cannot undo its explicit commit', async () => {
  for (const commit of [false, true]) {
    const f = setup(
      false,
      (f) => {
        const child = newFunction('ErrorChild', f.header, 'XF000');
        child.table = '';
        child.scripts = [
          script(
            `${note(3)}session.setAttribute('child','kept');${commit ? 'instance.commit();' : ''}${note(4)}session.setAttribute('pending','discard');instance.returnMap.put('RETURN_CODE','99');`,
          ),
        ];
        f.document.functions.push(child);
        f.aggregate.scripts.push(
          script(
            `instance.callFunction('ErrorChild');if(instance.returnMap.get('RETURN_CODE')!=='99')throw Error('lost 99');${f.header.id}_TITLE.setError('child 99 veto');`,
            'BD',
          ),
        );
      },
      `${note(1)}session.setAttribute('checkpoint','kept');instance.commit();${note(2)}session.setAttribute('parent','kept');instance.callFunction('Aggregate');`,
    );
    const state = await f.start();
    const before = f.raw();
    const failed = await f.confirm(state);
    expect(f.dialog(failed).message).toContain('child 99 veto');
    const checkpoint = f.raw();
    if (commit) {
      expect(checkpoint.tables[1]).toEqual([]);
      expect(checkpoint.tables[2]).toMatchObject([{ ID: '1' }, { ID: '2' }, { ID: '3' }]);
      expect(checkpoint.history.length).toBe(before.history.length + 3);
      expect(f.session()).toMatchObject({ parent: 'kept', child: 'kept' });
    } else {
      expect(checkpoint).toEqual(before);
      expect(f.session().parent).toBeUndefined();
      expect(f.session().child).toBeUndefined();
    }
    expect(f.session().pending).toBeUndefined();
    await f.store.cancelExecution(f.id, failed.id, 'owner');
    expect(f.raw()).toEqual(checkpoint);
  }
});

test('DELETE late failure closes and restores business checkpoints without returning independently journaled numbers', async () => {
  const numbers = numberingFixture('DeleteNumbers').numbers;
  const f = setup(false, (f) => {
    f.document.tables.push(numbers);
    f.document.attributes.NumberingTable = numbers.id;
    f.document.functions.push(newFunction('Control', numbers, 'XF200'));
    f.aggregate.scripts.push(
      script(
        `${note(2)}session.setAttribute('number',session.getNextNumber('PLAIN'));throw Error('delete number failure');`,
        'AD',
      ),
    );
  });
  f.store.writeApplicationRecord(f.id, 'Control', 'create', {
    definitionRevision: 1,
    values: { IDNUMBER: 'PLAIN', NRCURRENT: '8', NRNUMDIGIT: '4', TXPREFIX: 'P', FGWITHCD: 'F' },
  });
  const journal = () => {
    const db = new DatabaseSync(join(f.store.root, f.id, 'data.sqlite3.numbers'), {
      readOnly: true,
    });
    try {
      return db.prepare('SELECT * FROM events ORDER BY sequence').all();
    } finally {
      db.close();
    }
  };
  const state = await f.start();
  const before = f.raw();
  const reservations = journal();
  const failed = await f.confirm(state);
  expectClosedFault(failed, 'delete number failure', 0);
  expect(f.session()).toEqual({ number: 'P0008' });
  expect(journal().slice(0, reservations.length)).toEqual(reservations);
  expect(journal().length).toBe(reservations.length + 1);
  const reserved = journal();
  const recovered = f.raw();
  expect(recovered.tables.slice(0, 3)).toEqual(before.tables.slice(0, 3));
  expect(recovered.history.filter((row) => row.operation !== 'number-reservation')).toEqual(
    before.history,
  );
  expect(recovered.history.filter((row) => row.operation === 'number-reservation')).toHaveLength(1);
  expect(recovered.versions.filter((row) => row.table_id !== numbers.id)).toEqual(
    before.versions.filter((row) => row.table_id !== numbers.id),
  );
  expect(journal()).toEqual(reserved);
  expect(
    f.store.applicationRecord(f.id, 'Control', { IDNUMBER: 'PLAIN' }).values[
      numbers.id + '.NRCURRENT'
    ],
  ).toBe('9');
});

test('DELETE called inside an Evaluator retains atomic ownership across confirmation/rule waits; CHECK and cancellation cannot publish a child delete', async () => {
  for (const mode of ['check', 'cancel', 'commit'] as const) {
    const f = setup(
      false,
      (f) => {
        f.document.tables
          .find((table) => table.id === 'Journal')!
          .scripts.push(script("instance.callFunction('Aggregate');", 'BC', 'BR()'));
        f.aggregate.scripts.push(
          script(`session.setAttribute('deleted','kept');${wait('Atomic delete wait')}`, 'AD'),
        );
      },
      `var e=instance.createTableEvaluator('Journal');e.setValueOf('Journal_ID','1');e.setValueOf('Journal_TEXT','atomic parent');if(e.insert(${mode === 'check'})!==${mode === 'check' ? 0 : 1})throw Error('insert failed');${mode === 'commit' ? 'instance.commit();' : ''}${wait('Atomic parent wait')}`,
    );
    const before = f.raw();
    const state = await f.start();
    const suspended = await f.confirm(state);
    expect(suspended.pending!.dialog.title).toBe('Atomic delete wait');
    expect(f.raw()).toEqual(before);
    const returned = await f.reply(suspended, { choice: 0 });
    expect(returned.status, returned.error).toBe('waiting');
    expect(returned.pending!.dialog.title).toBe('Atomic parent wait');
    expect(returned.commits).toBe(mode === 'commit' ? 1 : 0);
    const checkpoint = f.raw();
    if (mode === 'commit') {
      expect(checkpoint.tables).toMatchObject([[], [], [{ ID: '1', TEXT: 'atomic parent' }]]);
      expect(checkpoint.history.length).toBe(before.history.length + 3);
      expect(f.session().deleted).toBe('kept');
    } else {
      expect(checkpoint).toEqual(before);
      expect(f.session().deleted).toBeUndefined();
    }
    await f.store.cancelExecution(f.id, returned.id, 'owner');
    expect(f.raw()).toEqual(checkpoint);
  }
});

test('DELETE owner/reply isolation and concurrent parked changes reject phantom/header/row revisions without losing other committed work', async () => {
  for (const conflict of ['phantom', 'header', 'row'] as const) {
    const f = setup();
    const state = await f.start('Aggregate');
    const request = f.input(state);
    expect(() => f.reply(state, { action: 'delete', aggregate: request }, 'other')).toThrow();
    if (conflict === 'phantom')
      f.store.writeApplicationRecord(
        f.id,
        'LineEdit',
        'create',
        { definitionRevision: 1, values: { ...f.rowLinks(f.key), TEXT: 'committed phantom' } },
        'other',
      );
    else {
      const functionId = conflict === 'header' ? 'HeaderEdit' : 'LineEdit';
      const key = conflict === 'header' ? request.key : request.rows[0]!.key!;
      const record = f.store.applicationRecord(f.id, functionId, key);
      f.store.writeApplicationRecord(
        f.id,
        functionId,
        'update',
        {
          definitionRevision: 1,
          key,
          revision: record.revision,
          values: conflict === 'header' ? { TITLE: 'committed header' } : { TEXT: 'committed row' },
        },
        'other',
      );
    }
    const checkpoint = f.raw();
    const confirmation = await f.reply(state, { action: 'delete', aggregate: request });
    expect(() => f.store.cancelExecution(f.id, state.id, 'other')).toThrow();
    const failed = await f.reply(confirmation, { choice: 0 });
    expect(f.dialog(failed).message).toContain('別の画面');
    expect(await f.reply(confirmation, { choice: 0 })).toEqual(failed);
    await expect(
      Promise.resolve().then(() => f.reply(confirmation, { choice: 1 })),
    ).rejects.toThrow();
    expect(f.raw()).toEqual(checkpoint);
    await f.store.cancelExecution(f.id, failed.id, 'owner');
    expect(f.raw()).toEqual(checkpoint);
    expect(f.session('other')).toEqual({});
  }
});
