import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newFunction,
  type AggregateDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { ProjectStore } from './index';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { numberingFixture } from '../../../tests/fixtures/numbering';

function setup(
  change: (f: ReturnType<typeof reportTransactionFixture>) => void = () => {},
  imported = false,
) {
  const f = reportTransactionFixture(imported ? 'ImportedCheckpoint' : 'WebCheckpoint', imported);
  change(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-tx-')));
  const id = store.create({ name: f.prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const [fn, values] of [
    [f.prefix + '_Edit', { TENANT: '2026', KEY: 'one', TITLE: 'before' }],
    [f.prefix + 'Parent_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before' }],
    [f.prefix + 'Parent_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' }],
  ] as const)
    store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
  const start = (functionId = f.root.id, owner = 'owner') =>
    store.startExecution(
      id,
      functionId,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: { TENANT: '2026', KEY: 'one', CODE: 'A' },
      },
      owner,
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>, owner = 'owner') =>
    store.replyExecution(
      id,
      state.id,
      {
        stepId: state.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      owner,
    );
  const raw = () => {
    const db = new DatabaseSync(join(store.root, id, 'data.sqlite3'), { readOnly: true });
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1,2',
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
  const input = (state: ExecutionState, title: string) => {
    const snapshot = (state.pending!.dialog as AggregateDialog).snapshot;
    return {
      definitionRevision: 1,
      key: snapshot.header.key,
      revision: snapshot.revision,
      header: { TITLE: title },
      rows: snapshot.rows.map((r) => ({
        operation: 'update' as const,
        key: r.key,
        revision: r.revision,
        values: {},
      })),
    };
  };
  return { ...f, store, id, start, reply, raw, session, input };
}

for (const imported of [false, true])
  test(`XF290 ${imported ? 'imported/Web-edited' : 'Web'} compound keys: uncommitted reads, report close checkpoint, wait/replay/ownership and parent cancellation`, async () => {
    const f = setup((f) => {
      f.root.scripts[0]!.text = `${f.pending}var u=instance.createTableOperator('Update','${f.table.id}');u.addKeyValue('TENANT','2026');u.addKeyValue('KEY','one');u.setValueOf('TITLE','caller uncommitted');u.execute();${f.call}${f.note('LATER')}session.setAttribute('later','discard');${f.wait('Parent after report')}`;
      const other = newFunction(f.prefix + '_OtherOwner', f.table, 'XF000');
      other.table = '';
      other.scripts = [
        reportRule(
          'other',
          'execute',
          '',
          `var u=instance.createTableOperator('Update','${f.table.id}');u.addKeyValue('TENANT','2026');u.addKeyValue('KEY','one');u.setValueOf('TITLE','other committed');u.execute();session.setAttribute('other','isolated');instance.commit();`,
        ),
      ];
      f.document.functions.push(other);
      f.table.scripts = [
        reportRule(
          'read',
          'AR',
          'AR()',
          `if(${f.table.id}_TITLE.value!=='caller uncommitted')throw Error('report did not read caller writes');${f.note('REPORT')}session.setAttribute('report','kept');${f.wait('Report before close')}`,
        ),
      ];
    }, imported);
    const before = f.raw();
    const waiting = await f.start();
    expect(waiting.pending!.dialog.title).toBe('Report before close');
    expect(f.raw()).toEqual(before);
    expect(f.session().report).toBeUndefined();
    expect(() => f.reply(waiting, { choice: 0 }, 'intruder')).toThrow();
    expect(() => f.store.cancelExecution(f.id, waiting.id, 'intruder')).toThrow();
    const other = f.store.create({ name: 'foreign' }).id;
    expect(() => f.store.executionState(other, waiting.id, 'owner')).toThrow();
    const parent = await f.reply(waiting, { choice: 0 });
    expect(parent.status, JSON.stringify(parent)).toBe('waiting');
    expect(parent.pending!.dialog.title).toBe('Parent after report');
    expect(parent.commits).toBe(1);
    expect(await f.reply(waiting, { choice: 0 })).toEqual(parent);
    expect(() => f.reply(waiting, { cancel: true })).toThrow();
    const checkpoint = f.raw();
    expect(checkpoint.tables[0]![0]!.TITLE).toBe('caller uncommitted');
    expect(checkpoint.tables[1]).toMatchObject([{ CODE: 'PARENT' }, { CODE: 'REPORT' }]);
    expect(checkpoint.history.length).toBe(before.history.length + 3);
    expect(checkpoint.versions.length).toBe(before.versions.length + 2);
    expect(f.session()).toMatchObject({ parent: 'pending', report: 'kept' });
    expect(() =>
      f.store.startExecution(
        f.id,
        f.root.id,
        { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
        'intruder',
      ),
    ).toThrow();
    expect(f.session().later).toBeUndefined();
    expect(() => f.store.executionOutput(f.id, parent.id, 'unknown', 'owner')).toThrow();
    await f.store.cancelExecution(f.id, parent.id, 'owner');
    expect(f.raw()).toEqual(checkpoint);
    expect(f.session().later).toBeUndefined();
    expect(f.session('intruder').report).toBeUndefined();
    const second = await f.start(f.prefix + '_OtherOwner', 'intruder');
    expect(second.status, second.error).toBe('completed');
    const laterCommit = f.raw();
    expect(laterCommit.tables[0]![0]!.TITLE).toBe('other committed');
    expect(f.session('intruder').other).toBe('isolated');
    expect(f.session().other).toBeUndefined();
    await f.store.cancelExecution(f.id, parent.id, 'owner');
    expect(f.raw()).toEqual(laterCommit);
  });

for (const mode of ['missing', 'cancel'] as const)
  test(`XF290 ${mode} ordinary close/01 commits prior shared business/audit/revision/session, but produces no PDF`, async () => {
    const f = setup((f) => {
      f.root.scripts[0]!.text = `${f.pending}${mode === 'missing' ? "instance.parmMap.put('KEY','absent');instance.callFunction('" + f.report.id + "');" : f.call}`;
      f.table.scripts = [
        reportRule(
          'before',
          'BR',
          '',
          `${f.note('BR')}session.setAttribute('read','kept');${mode === 'cancel' ? "instance.cancelWithMessage('No PDF');" : ''}`,
        ),
      ];
    });
    const before = f.raw();
    const done = await f.start();
    expect(done.status, done.error).toBe('completed');
    expect(done.result!.RETURN_CODE).toBe('01');
    expect(done.commits).toBe(1);
    expect(done.outputs).toEqual([]);
    const after = f.raw();
    expect(after.tables[1]).toMatchObject([{ CODE: 'BR' }, { CODE: 'PARENT' }]);
    expect(after.history.length).toBe(before.history.length + 2);
    expect(after.versions.length).toBe(before.versions.length + 2);
    expect(f.session()).toMatchObject({ parent: 'pending', read: 'kept' });
  });

test('XF290 explicit shared rollback removes caller and BR writes/session; ordinary close commits only later AR effects', async () => {
  const f = setup((f) => {
    f.root.scripts[0]!.text = `${f.note('KEPT')}session.setAttribute('checkpoint','kept');instance.commit();${f.pending}${f.call}`;
    f.table.scripts = [
      reportRule(
        'rollback',
        'BR',
        '',
        `${f.note('BEFORE_ROLLBACK')}session.setAttribute('pending','discard');instance.rollback();`,
      ),
      reportRule('after', 'AR', 'AR()', `${f.note('AFTER')}session.setAttribute('after','kept');`),
    ];
  });
  const before = f.raw();
  const done = await f.start();
  expect(done.status, done.error).toBe('completed');
  expect(done.commits).toBe(2);
  expect(done.outputs).toHaveLength(1);
  const after = f.raw();
  expect(after.tables[1]).toMatchObject([{ CODE: 'AFTER' }, { CODE: 'KEPT' }]);
  expect(after.history.length).toBe(before.history.length + 2);
  expect(after.versions.length).toBe(before.versions.length + 2);
  expect(f.session()).toMatchObject({ checkpoint: 'kept', after: 'kept' });
  expect(f.session().parent).toBeUndefined();
  expect(f.session().pending).toBeUndefined();
});

for (const caller of ['XF200', 'XF310'] as const)
  for (const phase of ['rule', 'finalization'] as const)
    test(`RV-S09-REPORT-01: ${caller} handles normal report 99 at ${phase} and saves prior pending work without shared rollback`, async () => {
      const f = setup((f) => {
        const parent =
          caller === 'XF310'
            ? f.parent
            : f.document.functions.find((fn) => fn.id === f.prefix + 'Parent_PROJECT_EDIT')!;
        f.root.scripts[0]!.text = `${f.note('KEPT')}session.setAttribute('checkpoint','kept');instance.commit();${f.pending}instance.parmMap.put('INSTANCE_MODE','EDIT');instance.callFunction('${parent.id}');`;
        parent.scripts.push(
          reportRule(
            'handle99',
            'BU',
            caller === 'XF310' ? 'AR()' : '',
            `if(${f.prefix}Parent_PROJECT_TITLE.value==='handled'){
          ${f.note('PARENT_BEFORE')}session.setAttribute('beforeReport','retained');${f.call}
          if(instance.returnMap.get('RETURN_CODE')!=='99')throw Error('expected normal report 99');
          instance.returnMap.put('RETURN_CODE','00');session.setAttribute('handled99','yes');${f.wait('Handled report 99')}
        }`,
          ),
        );
        f.table.scripts = [
          reportRule(
            'normal99',
            'AR',
            'AR()',
            `${f.note('REPORT_ONLY')}session.setAttribute('reportOnly','discard');
          ${phase === 'rule' ? "instance.returnMap.put('RETURN_CODE','99');" : "var payload={};Object.defineProperty(payload,'value',{enumerable:true,get:function(){instance.returnMap.put('RETURN_CODE','99');return 'serialized';}});instance.parmMap.put('PAYLOAD',payload);"}
        `,
          ),
        ];
      });
      const before = f.raw();
      const parent = await f.start();
      const checkpoint = f.raw();
      expect(checkpoint.tables[1]).toMatchObject([{ CODE: 'KEPT' }]);
      expect(checkpoint.history.length).toBe(before.history.length + 1);
      expect(checkpoint.versions.length).toBe(before.versions.length + 1);
      const save: Partial<ExecutionReply> =
        caller === 'XF310'
          ? { action: 'save', aggregate: f.input(parent, 'handled') }
          : { action: 'save', values: { [f.prefix + 'Parent_PROJECT.TITLE']: 'handled' } };
      const handled = await f.reply(parent, save);
      expect(handled.status, JSON.stringify(handled)).toBe('waiting');
      expect(handled.pending!.dialog.title, JSON.stringify(handled)).toBe('Handled report 99');
      expect(handled.commits).toBe(1);
      expect(f.raw()).toEqual(checkpoint);
      expect(f.session()).toMatchObject({ checkpoint: 'kept' });
      expect(f.session().parent).toBeUndefined();
      const done = await f.reply(handled, { choice: 0 });
      expect(done.status, done.error).toBe('completed');
      expect(done.commits).toBe(2);
      // RV-R28-05: an ordinary 99 still renders; only the report's commit is suppressed.
      expect(done.outputs).toHaveLength(1);
      expect(
        (
          await inspectPdf(
            f.store.executionOutput(f.id, done.id, done.outputs![0]!.id, 'owner').bytes,
          )
        ).text,
      ).toContain('before');
      const after = f.raw();
      expect(after.tables[1]).toMatchObject([
        { CODE: 'KEPT' },
        { CODE: 'PARENT' },
        { CODE: 'PARENT_BEFORE' },
      ]);
      expect(after.tables[2]![0]!.TITLE).toBe('handled');
      expect(after.history.length).toBe(checkpoint.history.length + (caller === 'XF310' ? 4 : 3));
      expect(after.versions.length).toBe(checkpoint.versions.length + 2);
      expect(f.session()).toMatchObject({
        checkpoint: 'kept',
        parent: 'pending',
        beforeReport: 'retained',
        handled99: 'yes',
      });
      expect(f.session().reportOnly).toBeUndefined();
      expect(await f.reply(handled, { choice: 0 })).toEqual(done);
      expect(f.raw()).toEqual(after);
    });

for (const mode of ['error', 'commitError', 'output', '99'] as const)
  test(`XF290 ${mode}: ${mode === '99' ? 'parent rejection is attempt-local' : 'error performs shared rollback'}, held retry preserves real checkpoints`, async () => {
    const f = setup((f) => {
      f.root.scripts[0]!.text = `${f.pending}instance.callFunction('${f.parent.id}');`;
      f.parent.scripts.push(
        reportRule(
          'call',
          'BU',
          'AR()',
          `if(${f.prefix}Parent_PROJECT_TITLE.value!=='before'){instance.parmMap.put('MODE',${f.prefix}Parent_PROJECT_TITLE.value);${f.call}if(instance.returnMap.get('RETURN_CODE')==='99')throw Error('report 99');}`,
        ),
      );
      f.table.scripts = [
        reportRule(
          'effect',
          'AR',
          'AR()',
          `if(instance.parmMap.get('MODE')==='fail'){
      ${f.note('REPORT')}session.setAttribute('report','${mode === 'commitError' ? 'kept' : 'discard'}');
      ${mode === 'commitError' ? 'instance.commit();' + f.note('POST_COMMIT') + "session.setAttribute('pending','discard');" : ''}
      ${mode === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : mode === 'output' ? `${f.table.id}_TITLE.setValue('unsupported glyph 日');` : "throw Error('report failed');"}
    }`,
        ),
      ];
    });
    const before = f.raw();
    const parent = await f.start();
    expect(parent.pending?.dialog.kind, JSON.stringify(parent)).toBe('aggregate');
    const failed = await f.reply(parent, { action: 'save', aggregate: f.input(parent, 'fail') });
    expect(failed.status, failed.error).toBe('waiting');
    expect(failed.pending!.dialog.kind).toBe('aggregate');
    const checkpoint = f.raw();
    if (mode === 'commitError') {
      expect(checkpoint.tables[1]).toMatchObject([{ CODE: 'PARENT' }, { CODE: 'REPORT' }]);
      expect(checkpoint.history.length).toBe(before.history.length + 2);
      expect(checkpoint.versions.length).toBe(before.versions.length + 2);
      expect(f.session()).toMatchObject({ parent: 'pending', report: 'kept' });
    } else {
      expect(checkpoint).toEqual(before);
      expect(f.session().parent).toBeUndefined();
      expect(f.session().report).toBeUndefined();
    }
    expect(f.session().pending).toBeUndefined();
    const saved = await f.reply(failed, {
      action: 'save',
      aggregate: f.input(failed, 'corrected'),
    });
    expect(saved.status, saved.error).toBe('completed');
    expect(saved.outputs).toHaveLength(1);
    expect(
      (
        await inspectPdf(
          f.store.executionOutput(f.id, saved.id, saved.outputs![0]!.id, 'owner').bytes,
        )
      ).text,
    ).toContain('before');
    const after = f.raw();
    if (mode === '99') {
      // The parent deliberately rejects a normal return, so only its failed
      // attempt is discarded. Earlier root work must survive for corrected SAVE.
      expect(after.tables[1]).toMatchObject([{ CODE: 'PARENT' }]);
      expect(after.history.length).toBe(checkpoint.history.length + 3);
      expect(f.session().parent).toBe('pending');
    } else {
      expect(after.tables[1]).toEqual(checkpoint.tables[1]);
      expect(after.history.length).toBe(checkpoint.history.length + 2);
    }
    expect(after.versions).not.toEqual(checkpoint.versions);
    expect(f.session().pending).toBeUndefined();
  });

for (const save of [false, true])
  test(`XF290 nested ${save ? 'XF200 SAVE' : 'XF000 explicit commit'} survives report error and whole-parent cancellation after a wait`, async () => {
    const f = setup((f) => {
      const child = newFunction(f.prefix + '_CheckpointChild', f.lookup, 'XF000');
      child.table = '';
      child.scripts = [
        reportRule(
          'checkpoint',
          'execute',
          '',
          `${f.note('CHILD')}session.setAttribute('child','kept');instance.commit();`,
        ),
      ];
      f.document.functions.push(child);
      f.table.scripts = [
        reportRule(
          'nested',
          'AR',
          'AR()',
          `${f.note('REPORT')}session.setAttribute('report','kept');${save ? "instance.parmMap.remove('CODE');" : ''}instance.callFunction('${save ? f.prefix + '_PartyEdit' : child.id}');${f.note('AFTER_CHILD')}session.setAttribute('pending','discard');${f.wait('After report child')}throw Error('after child commit');`,
        ),
      ];
    });
    const before = f.raw();
    let state = await f.start();
    if (save) {
      expect(state.pending!.dialog.kind).toBe('record');
      expect(f.raw()).toEqual(before);
      state = await f.reply(state, {
        action: 'save',
        values: { [f.lookup.id + '.CODE']: 'CHILD', [f.lookup.id + '.LABEL']: 'saved' },
      });
    }
    expect(state.pending!.dialog.title).toBe('After report child');
    const checkpoint = f.raw();
    expect(checkpoint.tables[1]).toMatchObject([
      { CODE: 'CHILD' },
      { CODE: 'PARENT' },
      { CODE: 'REPORT' },
    ]);
    expect(checkpoint.history.length).toBe(before.history.length + 3);
    expect(checkpoint.versions.length).toBe(before.versions.length + 3);
    expect(f.session()).toMatchObject({ parent: 'pending', report: 'kept' });
    const done = save
      ? await f.store.cancelExecution(f.id, state.id, 'owner')
      : await f.reply(state, { choice: 0 });
    expect(done.status).toBe(save ? 'cancelled' : 'failed');
    expect(f.raw()).toEqual(checkpoint);
    expect(f.session().pending).toBeUndefined();
    expect(done.outputs ?? []).toEqual([]);
  });

for (const operation of ['commit', 'rollback', 'close', 'normal99'] as const)
  test(`XF310 CHECK owns report ${operation} across a wait; no checkpoint or session escape`, async () => {
    const f = setup((f) => {
      f.root.scripts[0]!.text = `${f.pending}instance.callFunction('${f.parent.id}');`;
      f.parent.scripts.push(
        reportRule(
          'call',
          'BU',
          'AR()',
          `if(${f.prefix}Parent_PROJECT_TITLE.value!=='before'){${f.call}${operation === 'normal99' ? "instance.returnMap.put('RETURN_CODE','00');" : ''}}`,
        ),
      );
      f.table.scripts = [
        reportRule(
          'effect',
          'AR',
          'AR()',
          `${f.note('REPORT')}session.setAttribute('report','discard');${f.wait('Report CHECK')}${operation === 'normal99' ? "instance.returnMap.put('RETURN_CODE','99');" : operation === 'close' ? '' : 'instance.' + operation + '();'}`,
        ),
      ];
    });
    const before = f.raw();
    const parent = await f.start();
    expect(parent.pending?.dialog.kind, JSON.stringify(parent)).toBe('aggregate');
    const report = await f.reply(parent, {
      action: 'check',
      aggregate: f.input(parent, 'checked'),
    });
    expect(report.pending!.dialog.title).toBe('Report CHECK');
    expect(f.raw()).toEqual(before);
    const checked = await f.reply(report, { choice: 0 });
    expect(checked.pending!.dialog.kind).toBe('aggregate');
    expect(checked.commits).toBe(0);
    expect(f.raw()).toEqual(before);
    expect(f.session().report).toBeUndefined();
    if (operation === 'normal99') {
      // The preview must discard staged PDF bytes, even when a later SAVE commits.
      const saved = await f.reply(checked, {
        action: 'save',
        aggregate: f.input(checked, 'before'),
      });
      expect(saved.status, JSON.stringify(saved)).toBe('completed');
      expect(saved.outputs).toEqual([]);
    } else {
      await f.store.cancelExecution(f.id, checked.id, 'owner');
      expect(f.raw()).toEqual(before);
      expect(f.session().parent).toBeUndefined();
    }
  });

test('XF290 ordinary suspended cancellation publishes no business/history/revision/session effects', async () => {
  const f = setup((f) => {
    f.table.scripts = [
      reportRule(
        'wait',
        'AR',
        'AR()',
        `${f.note('REPORT')}session.setAttribute('report','discard');${f.wait('Before report close')}`,
      ),
    ];
  });
  const before = f.raw();
  const waiting = await f.start();
  expect(waiting.pending!.dialog.title).toBe('Before report close');
  expect(f.raw()).toEqual(before);
  const done = await f.store.cancelExecution(f.id, waiting.id, 'owner');
  expect(done.status).toBe('cancelled');
  expect(done.commits).toBe(0);
  expect(f.raw()).toEqual(before);
  expect(f.session().parent).toBeUndefined();
  expect(f.session().report).toBeUndefined();
});

test('XF290 report error rolls back business/session but never returns or double-audits an independently reserved number', async () => {
  const numbers = numberingFixture('ReportNumbers').numbers;
  const f = setup((f) => {
    f.document.tables.push(numbers);
    f.document.attributes.NumberingTable = numbers.id;
    f.document.functions.push(newFunction('NumberControlEdit', numbers, 'XF200'));
    f.table.scripts = [
      reportRule(
        'reserve',
        'AR',
        'AR()',
        `session.setAttribute('number',session.getNextNumber('PLAIN'));${f.wait('Reserved report number')}throw Error('after report reservation');`,
      ),
    ];
  });
  f.store.writeApplicationRecord(f.id, 'NumberControlEdit', 'create', {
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
  const before = f.raw();
  const beforeJournal = journal();
  const waiting = await f.start();
  expect(waiting.pending!.dialog.title).toBe('Reserved report number');
  expect(f.raw()).toEqual(before);
  const reserved = journal();
  expect(reserved.length).toBe(beforeJournal.length + 1);
  const failed = await f.reply(waiting, { choice: 0 });
  expect(failed.status).toBe('failed');
  expect(failed.error).toContain('after report reservation');
  expect(journal()).toEqual(reserved);
  const after = f.raw();
  expect(after.tables.slice(0, -1)).toEqual(before.tables.slice(0, -1));
  expect(after.tables.at(-1)![0]!.NRCURRENT).toBe(9);
  expect(after.history.length).toBe(before.history.length + 1);
  expect(after.versions.at(-1)).not.toEqual(before.versions.at(-1));
  expect(f.session().number).toBeUndefined();
  expect(f.session().parent).toBeUndefined();
  expect(await f.reply(waiting, { choice: 0 })).toEqual(failed);
  expect(f.raw()).toEqual(after);
  expect(journal()).toEqual(reserved);
});
