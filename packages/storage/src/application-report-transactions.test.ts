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
import {
  reportTransactionFixture,
  transactionReportKinds,
  type TransactionReportKind,
} from '../../../tests/fixtures/report-transactions';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { numberingFixture } from '../../../tests/fixtures/numbering';

function setupReport(
  change: (f: ReturnType<typeof reportTransactionFixture>) => void = () => {},
  imported = false,
  kind: TransactionReportKind = 'XF290',
  sessionWorkspaceRoots = false,
) {
  const f = reportTransactionFixture(
    imported ? 'ImportedCheckpoint' : 'WebCheckpoint',
    imported,
    kind,
  );
  change(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-report-tx-')));
  const id = store.create({ name: f.prefix }).id;
  if (sessionWorkspaceRoots) store.enableSessionWorkspaceRoots();
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  for (const [fn, values] of [
    [f.prefix + '_Edit', { TENANT: '2026', KEY: 'one', TITLE: 'before' }],
    [f.prefix + 'Parent_PROJECT_EDIT', { TENANT: '2026', CODE: 'A', TITLE: 'before' }],
    [f.prefix + 'Parent_TASK_EDIT', { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before' }],
  ] as const)
    store.writeApplicationRecord(id, fn, 'create', { definitionRevision: 1, values });
  if (f.detailTable)
    store.writeApplicationRecord(id, f.prefix + '_OutputEdit', 'create', {
      definitionRevision: 1,
      values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'output before' },
    });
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
  const liveSession = (state: ExecutionState) => {
    const owned = (Reflect.get(store, 'executions') as Map<string, { execution: object }>).get(
      state.id,
    )!;
    return (Reflect.get(owned.execution, 'session') as { attributes: Record<string, unknown> })
      .attributes;
  };
  return { ...f, store, id, start, reply, raw, session, input, liveSession };
}

test.each(['direct', 'instance', 'session'] as const)(
  'RV-07 %s XF310 detail removal checkpoints BD without publishing its CHECK report',
  async (api) => {
    const f = setupReport((f) => {
      const detail = f.document.tables.find((table) => table.id === f.parent.details[0]!.table)!;
      detail.scripts.push(
        reportRule(
          'audit removal',
          'BD',
          '',
          `${f.note('BD')}session.setAttribute('admission','BD');instance.setVariant('removed',true);`,
        ),
      );
      f.root.scripts[0]!.text =
        api === 'instance'
          ? `instance.callFunction('${f.parent.id}');`
          : `const result=session.executeFunction('${f.parent.id}',instance.parmMap);instance.returnMap.putAll(result);`;
      f.parent.scripts.push(
        reportRule(
          'CHECK report',
          'BU',
          'AS()',
          `
        if(instance.getVariant('removed')) {
        const p=instance.parmMap;p.put('KEY','one');
        ${api === 'session' ? `const result=session.executeFunction('${f.report.id}',p);` : `instance.callFunction('${f.report.id}');const result=instance.returnMap;`}
        const name=result.get('FILE_NAME');
        if(result.get('RETURN_CODE')!=='99' || !String(name).endsWith('.pdf')) throw Error('Expected rendered report99');
        instance.returnMap.put('RETURN_CODE','00');
        instance.returnMap.put('PREVIEW_NAME',name);
        }
      `,
        ),
      );
      f.table.scripts = [
        reportRule(
          'report effects',
          'AR',
          'AR()',
          `${f.note('REPORT')}session.setAttribute('admission','report');session.setAttribute('report','discard');${f.wait('Removal CHECK report')}instance.returnMap.put('RETURN_CODE','99');`,
        ),
      ];
    });
    try {
      const before = f.raw();
      const editor = await f.start(api === 'direct' ? f.parent.id : f.root.id);
      expect(editor.pending?.dialog.kind, editor.error).toBe('aggregate');
      const input = f.input(editor, 'before');
      expect(input.rows).toHaveLength(1);
      const report = await f.reply(editor, {
        action: 'check',
        aggregate: { ...input, rows: input.rows.map((row) => ({ ...row, operation: 'delete' })) },
      });
      expect(report.pending?.dialog.title, report.error).toBe('Removal CHECK report');
      expect(f.raw()).toEqual(before);
      const checked = await f.reply(report, { choice: 0 });
      expect(checked.pending?.dialog.kind, checked.error).toBe('aggregate');
      expect(checked.commits).toBe(1);
      expect(checked.outputs ?? []).toEqual([]);
      const after = f.raw();
      expect(after.tables[1]).toMatchObject([{ CODE: 'BD' }]);
      expect(after.tables.filter((_, i) => i !== 1)).toEqual(
        before.tables.filter((_, i) => i !== 1),
      );
      expect(after.history).toHaveLength(before.history.length + 1);
      expect(after.versions).toHaveLength(before.versions.length + 1);
      expect(f.session()).toMatchObject({ admission: 'BD' });
      expect(f.session()).not.toHaveProperty('report');
      const done = await f.reply(checked, { cancel: true });
      expect(done.status, done.error).toBe('completed');
      const name = String(done.result?.PREVIEW_NAME);
      expect(name).toMatch(/^report-[0-9a-f-]+\.pdf$/);
      expect(done.outputs ?? []).toEqual([]);
      expect(() => f.store.executionOutput(f.id, done.id, name.slice(7, -4), 'owner')).toThrow();
      expect(f.raw()).toEqual(after);
      expect(f.session()).toMatchObject({ admission: 'BD' });
      expect(f.session()).not.toHaveProperty('report');
    } finally {
      await f.store.closeExecutions();
    }
  },
);

test('RV-09 XF310 ordinary detail-add BC sees the report99 Session attribute before it resumes', async () => {
  const f = setupReport((f) => {
    const detail = f.document.tables.find((table) => table.id === f.parent.details[0]!.table)!;
    detail.scripts.push(
      reportRule(
        'price class',
        'BC',
        'AR()',
        `
        if(${detail.id}_LABEL.getValue()==='manual') {
          if(session.getAttribute('priceClass')!==null) throw Error('Expected no price class before report');
          ${f.call}
          if(instance.returnMap.get('RETURN_CODE')!=='99' || !String(instance.returnMap.get('FILE_NAME')).endsWith('.pdf')) throw Error('Expected rendered report99');
          const priceClass=session.getAttribute('priceClass');
          if(priceClass!=='discount') throw Error('Lost report price class before BC resumed');
          ${detail.id}_LABEL.setValue(priceClass);
        }
      `,
      ),
    );
    f.table.scripts = [
      reportRule(
        'report99',
        'AR',
        'AR()',
        `
        ${f.note('REPORT')}
        session.setAttribute('priceClass','discount');
        ${f.wait('Detail BC report')}
        instance.returnMap.put('RETURN_CODE','99');
      `,
      ),
    ];
  });
  try {
    const before = f.raw();
    const editor = await f.start(f.parent.id);
    expect(editor.pending?.dialog.kind, editor.error).toBe('aggregate');
    const rowId = randomUUID();
    const values = { SEQ: '2', LABEL: 'manual' };
    const input = f.input(editor, 'before');
    const report = await f.reply(editor, {
      action: 'aggregateRow',
      aggregate: { ...input, rows: [...input.rows, { operation: 'create', rowId, values }] },
      row: { rowId, version: 1, values },
    });
    expect(report.pending?.dialog.title, report.error).toBe('Detail BC report');
    expect(f.raw()).toEqual(before);
    const added = await f.reply(report, { choice: 0 });
    expect(added.pending?.dialog.kind, JSON.stringify(added)).toBe('aggregate');
    const dialog = added.pending!.dialog as AggregateDialog;
    expect(dialog.previews[rowId]?.values[f.parent.details[0]!.table + '.LABEL']).toBe('discount');
    expect(f.liveSession(added).priceClass).toBe('discount');
    expect(added.commits).toBe(0);
    const done = await f.reply(added, { cancel: true });
    expect(done.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(before);
  } finally {
    await f.store.closeExecutions();
  }
});

for (const kind of transactionReportKinds) {
  const setup = (change?: Parameters<typeof setupReport>[0], imported = false) =>
    setupReport(change, imported, kind);

  for (const imported of [false, true])
    test(`${kind} ${imported ? 'imported/Web-edited' : 'Web'} compound keys: uncommitted reads, report close checkpoint, wait/replay/ownership and parent cancellation`, async () => {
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
      expect(f.session().later).toBe('discard');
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
    test(`${kind} ${mode} ordinary close/01 commits prior shared business/audit/revision/session, but produces no PDF`, async () => {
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

  test(`${kind} explicit shared rollback removes caller and BR writes/session; ordinary close commits only later AR effects`, async () => {
    const f = setup((f) => {
      f.root.scripts[0]!.text = `${f.note('KEPT')}session.setAttribute('checkpoint','kept');instance.commit();${f.pending}${f.call}`;
      f.table.scripts = [
        reportRule(
          'rollback',
          'BR',
          '',
          `${f.note('BEFORE_ROLLBACK')}session.setAttribute('pending','discard');instance.rollback();`,
        ),
        reportRule(
          'after',
          'AR',
          'AR()',
          `${f.note('AFTER')}session.setAttribute('after','kept');`,
        ),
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
    expect(f.session().parent).toBe('pending');
    expect(f.session().pending).toBe('discard');
  });

  test(`RV-FIX-1113b-browser-01 ${kind} handled99 without prior commit retains live memory across restore/cancel without early publication`, async () => {
    const f = setup((f) => {
      const assertLive = `if(session.getAttribute('parent')!=='pending' || session.getAttribute('beforeReport')!=='retained' || session.getAttribute('reportOnly')!=='discard' || session.getAttribute('report')!=='kept')throw Error('live Session memory lost across handled99');`;
      f.root.scripts[0]!.text = `${f.pending}instance.parmMap.put('TENANT','2026');instance.parmMap.put('CODE','A');instance.callFunction('${f.parent.id}');${f.note('LATER')}session.setAttribute('pending','discard');${f.wait('Parent after report')}`;
      f.parent.scripts.push(
        reportRule(
          'handle99',
          'BU',
          'AR()',
          `if(${f.prefix}Parent_PROJECT_TITLE.value==='handled'){${f.note('PARENT_BEFORE')}session.setAttribute('beforeReport','retained');${f.call}if(instance.returnMap.get('RETURN_CODE')!=='99')throw Error('expected report99');instance.returnMap.put('RETURN_CODE','00');session.setAttribute('report','kept');${assertLive}${f.wait('Handled report 99')}${assertLive}}`,
        ),
      );
      const scripts = [
        reportRule(
          'normal99',
          'AR',
          'AR()',
          `${f.note('REPORT_ONLY')}session.setAttribute('reportOnly','discard');instance.returnMap.put('RETURN_CODE','99');`,
        ),
      ];
      if (f.detailTable) {
        f.detailTable.scripts = scripts;
        f.table.scripts = [];
      } else f.table.scripts = scripts;
    });
    try {
      const before = f.raw(),
        initial = await f.start();
      expect(initial.pending?.dialog.kind, initial.error).toBe('aggregate');
      const handled = await f.reply(initial, {
        action: 'save',
        aggregate: f.input(initial, 'handled'),
      });
      expect(handled.pending?.dialog.title, handled.error).toBe('Handled report 99');
      expect(handled.commits).toBe(0);
      const live = {
        parent: 'pending',
        beforeReport: 'retained',
        reportOnly: 'discard',
        report: 'kept',
      };
      // Session.java:4289–4298 memory survives99; index.ts exposes only published checkpoints.
      expect(f.liveSession(handled)).toEqual(live);
      expect(f.session()).toEqual({});
      expect(f.raw()).toEqual(before);
      expect(f.store.executionState(f.id, handled.id, 'owner')).toEqual(handled);
      const parent = await f.reply(handled, { choice: 0 });
      expect(await f.reply(handled, { choice: 0 })).toEqual(parent);
      expect(parent.pending?.dialog.title, parent.error).toBe('Parent after report');
      expect(parent.commits).toBe(1);
      const checkpoint = f.raw();
      expect(checkpoint.tables[1]).toMatchObject([{ CODE: 'PARENT' }, { CODE: 'PARENT_BEFORE' }]);
      expect(checkpoint.history.length).toBe(before.history.length + 4);
      expect(checkpoint.versions.length).toBe(before.versions.length + 2);
      expect(f.session()).toEqual(live);
      expect(f.liveSession(parent)).toEqual({ ...live, pending: 'discard' });
      expect(f.store.executionState(f.id, parent.id, 'owner')).toEqual(parent);
      const done = await f.reply(parent, { cancel: true });
      // Option cancel returns -1. Ordinary XF000 publishes its valid Map while
      // disposing unresolved SQL; live Session memory still survives (FIX-1113c).
      expect(done.status, done.error).toBe('completed');
      expect(done.result).toBeDefined();
      expect(done.commits).toBe(1);
      expect(f.raw()).toEqual(checkpoint);
      expect(f.session()).toEqual({ ...live, pending: 'discard' });
      // This valid root close retains the report published by the parent's
      // checkpoint; only unresolved SQL is discarded, not that completed PDF.
      expect(done.outputs).toHaveLength(1);
      expect(
        (
          await inspectPdf(
            f.store.executionOutput(f.id, done.id, done.outputs![0]!.id, 'owner').bytes,
          )
        ).text,
      ).toContain(kind === 'XF290' ? 'before' : 'output before');
    } finally {
      await f.store.closeExecutions();
    }
  });

  for (const caller of ['XF200', 'XF310'] as const)
    for (const phase of ['rule', 'finalization'] as const)
      test(`RV-S09-REPORT-01 / D16(a): ${kind} ${caller} ${phase === 'rule' ? 'handles normal report 99' : 'refuses an accessor at report finalization'}`, async () => {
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
        if (phase === 'finalization') {
          expect(handled.status).toBe('failed');
          expect(handled.error).toContain('Call wire: property value');
          expect(handled.commits).toBe(1);
          expect(handled.outputs ?? []).toHaveLength(0);
          expect(f.raw()).toEqual(checkpoint);
          expect(f.session().checkpoint).toBe('kept');
          expect(f.session().handled99).toBeUndefined();
          return;
        }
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
        expect(f.session().reportOnly).toBe('discard');
        expect(await f.reply(handled, { choice: 0 })).toEqual(done);
        expect(f.raw()).toEqual(after);
      });

  for (const mode of ['error', 'commitError', 'output', '99'] as const)
    test(`${kind} ${mode}: ${mode === '99' ? 'parent rejects a normal report return' : 'report fails'}, XF310 closes and preserves only real checkpoints`, async () => {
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
      expect(failed).toMatchObject({
        status: 'completed',
        commits: mode === 'commitError' ? 1 : 0,
        result: { RETURN_CODE: '20' },
      });
      expect(failed.pending).toBeUndefined();
      expect(failed.aggregateSaved).toBeUndefined();
      expect(failed.logs.join('\n')).toContain('report 99');
      const checkpoint = f.raw();
      if (mode === 'commitError') {
        expect(checkpoint.tables[1]).toMatchObject([{ CODE: 'PARENT' }, { CODE: 'REPORT' }]);
        expect(checkpoint.history.length).toBe(before.history.length + 2);
        expect(checkpoint.versions.length).toBe(before.versions.length + 2);
        expect(f.session()).toMatchObject({ parent: 'pending', report: 'kept' });
      } else {
        expect(checkpoint).toEqual(before);
      }
      expect(checkpoint.tables[2]).toEqual(before.tables[2]);
      expect(f.session().parent).toBe('pending');
      expect(f.session().report).toBe(mode === 'commitError' ? 'kept' : 'discard');
      expect(f.session().pending).toBe(mode === 'commitError' ? 'discard' : undefined);
      expect(await f.reply(parent, { action: 'save', aggregate: f.input(parent, 'fail') })).toEqual(
        failed,
      );
      expect(f.raw()).toEqual(checkpoint);
    });

  for (const save of [false, true])
    test(`${kind} nested ${save ? 'XF200 SAVE' : 'XF000 explicit commit'} survives report error and whole-parent cancellation after a wait`, async () => {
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
      let done = save
        ? await f.store.cancelExecution(f.id, state.id, 'owner')
        : await f.reply(state, { choice: 0 });
      if (!save) {
        expect(done.pending?.dialog.title, done.error).toBe('Parent after report');
        expect(done.logs.join('\n')).toContain('after child commit');
        done = await f.store.cancelExecution(f.id, done.id, 'owner');
      }
      expect(done.status).toBe('cancelled');
      expect(f.raw()).toEqual(checkpoint);
      expect(f.session().pending).toBe('discard');
      expect(done.outputs ?? []).toEqual([]);
    });

  for (const operation of ['commit', 'rollback', 'close', 'normal99'] as const)
    test(`XF310 CHECK owns ${kind} report ${operation} across a wait; no checkpoint or session escape`, async () => {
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
        expect(f.session().parent).toBe('pending');
        expect(f.session().report).toBe('discard');
      }
    });

  test(`${kind} ordinary suspended cancellation publishes no business/history/revision/session effects`, async () => {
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
    expect(f.session().parent).toBe('pending');
    expect(f.session().report).toBe('discard');
  });

  test(`${kind} report error rolls back business/session but never returns or double-audits an independently reserved number`, async () => {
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
    const resumed = await f.reply(waiting, { choice: 0 });
    expect(resumed.pending?.dialog.title, resumed.error).toBe('Parent after report');
    expect(resumed.logs.join('\n')).toContain('after report reservation');
    const failed = await f.reply(resumed, { choice: 0 });
    expect(failed.status, failed.error).toBe('completed');
    expect(failed.result!.RETURN_CODE).toBe('99');
    expect(journal()).toEqual(reserved);
    const after = f.raw();
    expect(after.tables.slice(0, -1)).toEqual(before.tables.slice(0, -1));
    expect(after.tables.at(-1)![0]!.NRCURRENT).toBe(9);
    expect(after.history.length).toBe(before.history.length + 1);
    expect(after.versions.at(-1)).not.toEqual(before.versions.at(-1));
    expect(f.session().number).toBe('P0008');
    expect(f.session().parent).toBe('pending');
    expect(await f.reply(waiting, { choice: 0 })).toEqual(resumed);
    expect(f.raw()).toEqual(after);
    expect(journal()).toEqual(reserved);
  });

  if (kind === 'XF290')
    test('report child XF000 numbering remains durable without an active numbering preview', async () => {
      const numbers = numberingFixture('ReportChildNumbers').numbers;
      const f = setupReport(
        (f) => {
          f.document.tables.push(numbers);
          f.document.attributes.NumberingTable = numbers.id;
          f.document.functions.push(newFunction('ReportChildControl', numbers, 'XF200'));
          const child = newFunction('ReportChildNumber', f.table, 'XF000');
          child.table = '';
          child.scripts = [
            reportRule(
              'number',
              'execute',
              '',
              "session.setAttribute('childNumber',session.getNextNumber('PLAIN'));",
            ),
          ];
          f.document.functions.push(child);
          f.table.scripts = [
            reportRule(
              'reserve',
              'AR',
              'AR()',
              `instance.callFunction('${child.id}');${f.wait('After report child number')}`,
            ),
          ];
        },
        false,
        kind,
        true,
      );
      f.store.writeApplicationRecord(f.id, 'ReportChildControl', 'create', {
        definitionRevision: 1,
        values: {
          IDNUMBER: 'PLAIN',
          NRCURRENT: '8',
          NRNUMDIGIT: '4',
          TXPREFIX: 'P',
          FGWITHCD: 'F',
        },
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
      const beforeJournal = journal();
      const waiting = await f.start();
      expect(waiting.pending?.dialog.title, waiting.error).toBe('After report child number');
      const reserved = journal();
      expect(reserved.length).toBe(beforeJournal.length + 1);
      const resumed = await f.reply(waiting, { choice: 0 });
      expect(resumed.pending?.dialog.title, resumed.error).toBe('Parent after report');
      const done = await f.reply(resumed, { choice: 0 });
      expect(done.status, done.error).toBe('completed');
      expect(journal()).toEqual(reserved);
      expect(f.raw().tables.at(-1)![0]!.NRCURRENT).toBe(9);
      expect(f.session().childNumber).toBe('P0008');
    });

  if (kind === 'XF390-modern')
    for (const mode of ['close', '01', '99', 'error', 'output', 'rollback'] as const)
      test(`XF390 multiple output blocks: first-block commit then later-block ${mode}`, async () => {
        const f = setup((f) => {
          f.report.details.push({
            ...structuredClone(f.report.details[0]!),
            id: 'later',
            name: 'Later block',
          });
          f.root.scripts[0]!.text = `${f.pending}session.executeFunction('${f.report.id}',instance.parmMap);instance.commit();`;
          f.detailTable!.scripts = [
            reportRule(
              'blocks',
              'AR',
              'AR()',
              `
            var block=Number(instance.getVariant('block')||0)+1;instance.setVariant('block',block);
            if(block===1){${f.note('FIRST')}session.setAttribute('first','kept');instance.commit();}
            else {${f.note('SECOND')}session.setAttribute('second','pending');${f.wait('Later output block')}
              ${mode === '01' ? "instance.cancelWithMessage('later01');" : ''}
              ${mode === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : ''}
              ${mode === 'error' ? "throw Error('later block failed');" : ''}
              ${mode === 'output' ? `${f.table.id}_TITLE.value='unsupported glyph 日';` : ''}
              ${mode === 'rollback' ? 'instance.rollback();' : ''}
            }
          `,
            ),
          ];
        });
        const before = f.raw();
        const waiting = await f.start();
        expect(waiting.pending!.dialog.title, JSON.stringify(waiting)).toBe('Later output block');
        const checkpoint = f.raw();
        expect(checkpoint.tables[1]!.map((row) => row.CODE)).toEqual(['FIRST', 'PARENT']);
        expect(checkpoint.history.length).toBe(before.history.length + 2);
        expect(checkpoint.versions.length).toBe(before.versions.length + 2);
        expect(f.session()).toEqual({ parent: 'pending', first: 'kept' });
        const result = await f.reply(waiting, { choice: 0 });
        const fails = mode === 'error' || mode === 'output';
        // Session.executeFunction receives the caught Map99, so the caller's
        // following explicit commit still runs (XF000:538–544).
        expect(result.status, JSON.stringify(result)).toBe('completed');
        expect(result.result!.RETURN_CODE).toBe('00');
        if (fails) expect(result.logs.join('\n')).toMatch(/later block failed|font|glyph|文字/i);
        const after = f.raw();
        if (mode === 'close' || mode === '01') {
          expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['FIRST', 'PARENT', 'SECOND']);
          expect(after.history.length).toBe(checkpoint.history.length + 1);
          expect(after.versions.length).toBe(checkpoint.versions.length + 1);
          expect(f.session().second).toBe('pending');
        } else {
          expect(after).toEqual(checkpoint);
          expect(f.session().second).toBe('pending');
        }
        expect(result.outputs ?? []).toHaveLength(fails ? 0 : 1);
        if (!fails)
          expect(
            (
              await inspectPdf(
                f.store.executionOutput(f.id, result.id, result.outputs![0]!.id, 'owner').bytes,
              )
            ).text.match(/output before/g),
          ).toHaveLength(2);
      });

  if (kind !== 'XF290') {
    for (const direct of [false, true])
      for (const mode of ['close', '01', '99', 'error', 'commit-error', 'rollback'] as const)
        test(`${kind} ${direct ? 'direct' : 'common'} detail ${mode} retains only its real publication boundary`, async () => {
          const f = setup((f) => {
            f.root.scripts[0]!.text = `${f.pending}${f.call}`;
            f.detailTable!.scripts = [
              reportRule(
                'direct-boundary',
                'AR',
                'AR()',
                `${f.note('REPORT')}session.setAttribute('report','pending');
              ${mode === 'commit-error' ? 'instance.commit();' + f.note('POST') : ''}
              ${mode.includes('error') ? "throw Error('direct detail failure');" : ''}
              ${mode === '01' ? "instance.cancelWithMessage('native01');" : ''}
              ${mode === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : ''}
              ${mode === 'rollback' ? 'instance.rollback();' : ''}
            `,
              ),
            ];
          });
          const before = f.raw();
          const result = await f.start(direct ? f.report.id : f.root.id);
          expect(result.status, JSON.stringify(result)).toBe(
            mode.includes('error') && direct ? 'failed' : 'completed',
          );
          const after = f.raw();
          const committed = ['close', '01', 'commit-error'].includes(mode);
          const codes = committed ? (direct ? ['REPORT'] : ['PARENT', 'REPORT']) : [];
          expect(after.tables[1]!.map((row) => row.CODE)).toEqual(codes);
          expect(after.history.length).toBe(before.history.length + codes.length);
          expect(after.versions.length).toBe(before.versions.length + codes.length);
          expect(f.session().report).toBe('pending');
          const hasOutput =
            mode === 'close' || mode === '01' || mode === 'rollback' || (mode === '99' && direct);
          expect(result.outputs ?? []).toHaveLength(hasOutput ? 1 : 0);
          if (hasOutput)
            expect(
              (
                await inspectPdf(
                  f.store.executionOutput(f.id, result.id, result.outputs![0]!.id, 'owner').bytes,
                )
              ).text,
            ).toContain('output before');
        });

    for (const event of ['BR', 'AR'] as const) {
      for (const mode of [
        'close',
        '01',
        '99',
        'error',
        'commit-error',
        'output',
        'commit-output',
        'rollback',
      ] as const)
        test(`${kind} detail ${event} ${mode}: shared checkpoint and complete output boundary`, async () => {
          const commitsReport = mode.startsWith('commit-');
          const fails = mode.includes('error') || mode.includes('output');
          const f = setup((f) => {
            f.root.scripts[0]!.text = `${f.note('KEPT')}session.setAttribute('checkpoint','kept');instance.commit();${f.pending}${mode === '99' ? `var reportResult=session.executeFunction('${f.report.id}',instance.parmMap);if(reportResult.get('RETURN_CODE')!=='99')throw Error('expected99');` : f.call}instance.returnMap.put('RETURN_CODE','00');${f.wait('Caller after output')}instance.commit();`;
            f.detailTable!.scripts = [
              reportRule(
                'output-boundary',
                event,
                event === 'AR' ? 'AR()' : '',
                `
              ${f.note('REPORT')}session.setAttribute('report','pending');${f.wait('Output event')}
              ${commitsReport ? "session.setAttribute('report','kept');instance.commit();" + f.note('POST') + "session.setAttribute('post','discard');" : ''}
              ${mode === 'rollback' ? 'session.rollback();' + f.note('AFTER') + "session.setAttribute('after','kept');" : ''}
              ${mode === '01' ? "instance.cancelWithMessage('Detail close01');" : ''}
              ${mode === '99' ? "instance.returnMap.put('RETURN_CODE','99');" : ''}
              ${mode.includes('error') ? "throw Error('detail event failed');" : ''}
              ${mode.includes('output') ? `${f.table.id}_TITLE.setValue('unsupported glyph 日');` : ''}
            `,
              ),
            ];
          });
          const before = f.raw();
          const wait = await f.start();
          expect(wait.pending!.dialog.title, JSON.stringify(wait)).toBe('Output event');
          const initial = f.raw();
          expect(initial.tables[1]).toMatchObject([{ CODE: 'KEPT' }]);
          expect(initial.history.length).toBe(before.history.length + 1);
          expect(initial.versions.length).toBe(before.versions.length + 1);
          expect(f.session()).toEqual({ checkpoint: 'kept' });
          expect(() => f.reply(wait, { choice: 0 }, 'foreign')).toThrow();
          const result = await f.reply(wait, { choice: 0 });
          expect(await f.reply(wait, { choice: 0 })).toEqual(result);
          expect(() => f.reply(wait, { cancel: true })).toThrow();
          expect(result.status, JSON.stringify(result)).toBe('waiting');
          const checkpoint = f.raw();
          const codes =
            commitsReport || mode === 'close' || mode === '01'
              ? ['KEPT', 'PARENT', 'REPORT']
              : mode === 'rollback'
                ? ['AFTER', 'KEPT']
                : ['KEPT'];
          expect(checkpoint.tables[1]!.map((row) => row.CODE)).toEqual(codes);
          expect(checkpoint.history.length).toBe(before.history.length + codes.length);
          expect(checkpoint.versions.length).toBe(before.versions.length + codes.length);
          expect(f.session().post).toBeUndefined();
          expect(f.session().parent).toBe(
            codes.includes('PARENT') || mode === 'rollback' ? 'pending' : undefined,
          );
          expect(f.session().report).toBe(
            codes.includes('REPORT')
              ? commitsReport
                ? 'kept'
                : 'pending'
              : mode === 'rollback'
                ? 'pending'
                : undefined,
          );
          if (fails) {
            expect(result.pending?.dialog.title).toBe('Caller after output');
            expect(result.logs.join('\n')).toMatch(/detail event failed|font|glyph|文字/i);
            expect(result.outputs ?? []).toEqual([]);
            expect(result.commits).toBe(commitsReport ? 2 : 1);
            const done = await f.reply(result, { choice: 0 });
            expect(done.status, done.error).toBe('completed');
            expect(done.result!.RETURN_CODE).toBe('99');
            expect(done.commits).toBe(commitsReport ? 3 : 2);
            expect(done.outputs ?? []).toEqual([]);
            expect(f.raw()).toEqual(checkpoint);
          } else if (mode === '99') {
            // A handled ordinary99 cancels the report frame, not prior caller work.
            const done = await f.reply(result, { choice: 0 });
            expect(done.status, done.error).toBe('completed');
            expect(done.outputs).toHaveLength(1);
            expect(
              (
                await inspectPdf(
                  f.store.executionOutput(f.id, done.id, done.outputs![0]!.id, 'owner').bytes,
                )
              ).text,
            ).toContain('output before');
            const after = f.raw();
            expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['KEPT', 'PARENT']);
            expect(after.history.length).toBe(checkpoint.history.length + 1);
            expect(after.versions.length).toBe(checkpoint.versions.length + 1);
            expect(f.session().report).toBe('pending');
            expect(f.session().parent).toBe('pending');
          } else {
            // Native detail01 still renders. Outputs remain private until
            // completion; an old cancellation cannot undo its checkpoint.
            expect(result.commits).toBe(2);
            const done = await f.reply(result, { choice: 0 });
            expect(done.status, done.error).toBe('completed');
            expect(done.outputs).toHaveLength(1);
            expect(
              (
                await inspectPdf(
                  f.store.executionOutput(f.id, done.id, done.outputs![0]!.id, 'owner').bytes,
                )
              ).text,
            ).toContain('output before');
            await f.store.cancelExecution(f.id, done.id, 'owner');
            expect(f.raw()).toEqual(checkpoint);
          }
        });

      for (const operation of ['commit', 'rollback'] as const)
        for (const cancel of [false, true])
          test(`${kind} detail ${event} nested explicit ${operation}, ${cancel ? 'external cancel' : 'later error'} rebases every suspended boundary`, async () => {
            const f = setup((f) => {
              const child = newFunction('NestedCheckpoint', f.lookup, 'XF000');
              child.table = '';
              child.scripts = [
                reportRule(
                  'nested',
                  'execute',
                  '',
                  `${f.note('CHILD')}session.setAttribute('child','pending');${f.wait('Nested checkpoint')}session.${operation}();`,
                ),
              ];
              f.document.functions.push(child);
              f.detailTable!.scripts = [
                reportRule(
                  'detail',
                  event,
                  event === 'AR' ? 'AR()' : '',
                  `${f.note('REPORT')}session.setAttribute('report','pending');instance.callFunction('${child.id}');${f.note('POST')}session.setAttribute('post','discard');${f.wait('After nested checkpoint')}throw Error('after nested checkpoint');`,
                ),
              ];
            });
            const before = f.raw();
            const nested = await f.start();
            expect(nested.pending!.dialog.title).toBe('Nested checkpoint');
            expect(f.raw()).toEqual(before);
            expect(() => f.store.cancelExecution(f.id, nested.id, 'foreign')).toThrow();
            const after = await f.reply(nested, { choice: 0 });
            expect(after.pending!.dialog.title).toBe('After nested checkpoint');
            const checkpoint = f.raw();
            if (operation === 'commit') {
              expect(checkpoint.tables[1]!.map((row) => row.CODE)).toEqual([
                'CHILD',
                'PARENT',
                'REPORT',
              ]);
              expect(checkpoint.history.length).toBe(before.history.length + 3);
              expect(checkpoint.versions.length).toBe(before.versions.length + 3);
              expect(f.session()).toMatchObject({
                parent: 'pending',
                report: 'pending',
                child: 'pending',
              });
            } else {
              expect(checkpoint).toEqual(before);
              expect(f.session()).toEqual({});
            }
            expect(f.session().post).toBeUndefined();
            let done = cancel
              ? await f.store.cancelExecution(f.id, after.id, 'owner')
              : await f.reply(after, { choice: 0 });
            if (!cancel) {
              expect(done.pending?.dialog.title, done.error).toBe('Parent after report');
              expect(done.logs.join('\n')).toContain('after nested checkpoint');
              done = await f.reply(done, { choice: 0 });
              expect(done.result!.RETURN_CODE).toBe('99');
            }
            expect(done.status).toBe(cancel ? 'cancelled' : 'completed');
            expect(done.outputs ?? []).toEqual([]);
            expect(f.raw()).toEqual(checkpoint);
            expect(f.session().post).toBe('discard');
          });

      for (const operation of ['commit', 'rollback', 'close', 'error'] as const)
        test(`${kind} detail ${event} ${operation} cannot escape a waiting parent CHECK`, async () => {
          const f = setup((f) => {
            f.root.scripts[0]!.text = `${f.pending}instance.callFunction('${f.parent.id}');`;
            f.parent.scripts.push(
              reportRule(
                'report',
                'BU',
                'AR()',
                `if(${f.prefix}Parent_PROJECT_TITLE.value!=='before'){${f.call}}`,
              ),
            );
            f.detailTable!.scripts = [
              reportRule(
                'preview',
                event,
                event === 'AR' ? 'AR()' : '',
                `${f.note('REPORT')}session.setAttribute('report','discard');${f.wait('Detail CHECK')}${operation === 'close' ? '' : operation === 'error' ? "throw Error('preview error');" : 'instance.' + operation + '();'}`,
              ),
            ];
          });
          const before = f.raw();
          const parent = await f.start();
          const wait = await f.reply(parent, {
            action: 'check',
            aggregate: f.input(parent, 'checked'),
          });
          expect(wait.pending!.dialog.title, JSON.stringify(wait)).toBe('Detail CHECK');
          expect(f.raw()).toEqual(before);
          const checked = await f.reply(wait, { choice: 0 });
          expect(checked.pending!.dialog.kind).toBe('aggregate');
          expect(checked.commits).toBe(0);
          expect(checked.outputs ?? []).toEqual([]);
          expect(f.raw()).toEqual(before);
          expect(f.session()).toEqual({});
          await f.store.cancelExecution(f.id, checked.id, 'owner');
          expect(f.raw()).toEqual(before);
        });
    }
  }
}
