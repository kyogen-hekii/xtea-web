import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction, type ExecutionState } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { BorrowedXf000Execution, ScriptExecution } from './application-execution';
import { testApplicationWorkspacePort } from '../../../tests/fixtures/application-workspace-test-port';
import { ApplicationTransactionCoordinator } from './application-transaction-coordinator';
import { bindSession, newRuntimeSession } from './application-session';
import { classifyTableOperatorConstruction } from './application-table-operator';
import { OwnerClose } from './application-owner-close';
import { inspectPdf } from '../../../tests/fixtures/pdf-inspection';
import { StorageError } from './errors';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import {
  reportTransactionFixture,
  transactionReportKinds,
  type TransactionReportKind,
} from '../../../tests/fixtures/report-transactions';

type Checkpoint = 'none' | 'parent' | 'report';
function setup(
  kind: TransactionReportKind,
  api: 'instance' | 'session',
  checkpoint: Checkpoint,
  ending = 'commit',
  refusal = '',
  configure?: (f: ReturnType<typeof reportTransactionFixture>) => void,
) {
  const f = reportTransactionFixture('CaughtMap' + kind.replaceAll('-', ''), false, kind);
  const child = newFunction('ChecklistChild', f.lookup, 'XF000');
  child.table = '';
  child.scripts = [
    reportRule(
      'child',
      'execute',
      '',
      `
    ${f.note('CHILD_PENDING')}session.setAttribute('childPending',true);
    instance.parmMap.get('OBJECT').value=2;
    var d=session.getCheckListDialog();d.addRow('A','Alpha',true);
    if(d.request('Decline child')!==0)throw Error('cancelled checklist child');
  `,
    ),
  ];
  f.document.functions.push(child);
  f.table.scripts = [
    reportRule(
      'report',
      'AR',
      'AR()',
      refusal === 'invalidMap'
        ? "instance.returnMap={RETURN_CODE:'99'};throw Error('invalid terminal Map');"
        : refusal === 'vm'
          ? 'function recurse(){return recurse()}recurse();'
          : `
    ${checkpoint === 'report' ? `${f.note('REPORT_KEEP')}session.setAttribute('reportKeep',true);instance.commit();` : ''}
    ${f.note('REPORT_PENDING')}session.setAttribute('reportPending',true);
    instance.callFunction('${child.id}');
    if(session.getCheckListDialog().getListSelected()==='')throw Error('parent selection empty');
  `,
    ),
  ];
  f.root.scripts = [
    reportRule(
      'caller',
      'execute',
      '',
      `
    var p=instance.parmMap, object=p.get('OBJECT'), old=instance.returnMap, caught=false, returned;
    instance.returnMap.put('CALLER_ONLY',true);
    ${checkpoint === 'parent' ? `${f.note('KEEP')}session.setAttribute('keep',true);instance.commit();` : ''}
    ${f.note('ROOT_PENDING')}session.setAttribute('rootPending',true);
    try {
      ${api === 'instance' ? `instance.callFunction('${f.report.id}');returned=instance.returnMap;` : `returned=session.executeFunction('${f.report.id}',p);`}
    } catch(e) {caught=true;instance.returnMap.put('CAUGHT',true);instance.setStatusMessage('caught: '+e.message);}
    if(!caught){
      if(returned.get('RETURN_CODE')!=='99' || returned.get('RETURN_MESSAGE')!=null)throw Error('not the native error Map');
      if(p!==instance.parmMap || p.get('OBJECT')!==object || object.value!==2 || returned.get('OBJECT')!==object)throw Error('returned graph lost alias');
      if(${api === 'instance' ? 'instance.returnMap===old || instance.returnMap.containsKey("CALLER_ONLY")' : 'instance.returnMap!==old || !instance.returnMap.containsKey("CALLER_ONLY")'})throw Error('caller Map adoption');
      instance.returnMap.put('CHILD_CODE',returned.get('RETURN_CODE'));instance.returnMap.put('ALIAS_OK',true);
    }
    ${f.note('AFTER')}session.setAttribute('after',true);instance.returnMap.put('AFTER_RAN',true);
    ${ending === 'commit' ? 'instance.commit();' : ''}
    ${f.wait('Caller continued')}
    ${ending === 'rollback' ? 'instance.rollback();' : ''}
  `,
    ),
  ];
  configure?.(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-report99-')));
  const id = store.create({ name: kind }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.prefix + '_Edit', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', KEY: 'one', TITLE: 'report' },
  });
  if (f.detailTable)
    store.writeApplicationRecord(id, f.prefix + '_OutputEdit', 'create', {
      definitionRevision: 1,
      values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'detail' },
    });
  const parameters = { TENANT: '2026', KEY: 'one', OBJECT: { value: 1 } };
  const start = (fn = f.root.id) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (s: ExecutionState, cancel = false) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel,
        values: {},
        ...(s.pending!.dialog.kind === 'checklist' ? { checked: [] } : { choice: 0 }),
      },
      'owner',
    );
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        tables: f.document.tables.map((t) =>
          db
            .prepare(
              'SELECT * FROM ' + quote(physicalTable(db, f.document.id, t.id)) + ' ORDER BY 1',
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
  return { ...f, store, id, parameters, start, reply, raw };
}

// XF290:145–161,315–369; XF390:188–201,493–542; XF000:471–497,538–544,616–627.
for (const kind of transactionReportKinds) {
  for (const api of ['instance', 'session'] as const)
    for (const checkpoint of ['none', 'parent', 'report'] as const)
      test(`RV06 ${kind}/${api}/${checkpoint}: cancelled checklist -> caught report99 -> caller commit and continuation`, async () => {
        const f = setup(kind, api, checkpoint);
        const before = f.raw();
        const child = await f.start();
        expect(child.pending?.dialog.title, child.error).toBe('Decline child');
        const caller = await f.reply(child, true);
        expect(await f.reply(child, true)).toEqual(caller);
        expect(caller.pending?.dialog.title, caller.error).toBe('Caller continued');
        expect(caller.logs.join('\n')).toContain('cancelled checklist child');
        expect(caller.logs.join('\n')).toContain('parent selection empty');
        const expected =
          checkpoint === 'parent'
            ? ['AFTER', 'KEEP']
            : checkpoint === 'report'
              ? ['AFTER', 'REPORT_KEEP', 'ROOT_PENDING']
              : ['AFTER'];
        const kept = f.raw();
        expect(kept.tables[1]!.map((r) => r.CODE)).toEqual(expected);
        expect(kept.history.slice(0, before.history.length)).toEqual(before.history);
        expect(kept.versions.slice(0, before.versions.length)).toEqual(before.versions);
        expect(kept.history.length - before.history.length).toBe(expected.length);
        expect(kept.versions.length - before.versions.length).toBe(expected.length);
        expect(f.store.executionState(f.id, caller.id, 'owner')).toEqual(caller);
        const done = await f.reply(caller);
        expect(await f.reply(caller)).toEqual(done);
        expect(done.status, done.error).toBe('completed');
        expect(done.result).toMatchObject({
          RETURN_CODE: api === 'instance' ? '99' : '00',
          CHILD_CODE: '99',
          AFTER_RAN: true,
          ALIAS_OK: true,
        });
        expect(done.result).not.toHaveProperty('CAUGHT');
        expect(done.outputs ?? []).toEqual([]);
        expect(done.commits).toBe(checkpoint === 'none' ? 1 : 2);
        expect(f.raw()).toEqual(kept);
        expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
          rootPending: 'true',
          reportPending: 'true',
          childPending: 'true',
          after: 'true',
          ...(checkpoint === 'parent'
            ? { keep: 'true' }
            : checkpoint === 'report'
              ? { reportKeep: 'true' }
              : {}),
        });
      });

  test(`RV06 ${kind}: caller rollback after caught report99 preserves only the prior checkpoint`, async () => {
    const f = setup(kind, 'instance', 'parent', 'rollback');
    const child = await f.start();
    const caller = await f.reply(child, true);
    expect(caller.pending?.dialog.title, caller.error).toBe('Caller continued');
    const kept = f.raw();
    expect(kept.tables[1]!.map((r) => r.CODE)).toEqual(['KEEP']);
    const done = await f.reply(caller);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({ RETURN_CODE: '99', AFTER_RAN: true, ALIAS_OK: true });
    expect(done.result).not.toHaveProperty('CAUGHT');
    expect(done.commits).toBe(1);
    expect(f.raw()).toEqual(kept);
    expect(f.store.activeApplication(f.id, 'owner').session.attributes).toEqual({
      keep: 'true',
      rootPending: 'true',
      reportPending: 'true',
      childPending: 'true',
      after: 'true',
    });
  });

  test(`RV06 ${kind}: direct caught report error retains native99 with separate error presentation and no PDF`, async () => {
    const f = setup(kind, 'instance', 'none');
    const before = f.raw();
    const child = await f.start(f.report.id);
    const done = await f.reply(child, true);
    expect(done.status).toBe('failed');
    expect(done.error).toContain('parent selection empty');
    expect(done.result).toMatchObject({ RETURN_CODE: '99', OBJECT: { value: 2 } });
    expect(done.result).not.toHaveProperty('RETURN_MESSAGE');
    expect(done.logs.join('\n')).toContain('parent selection empty');
    expect(done.commits).toBe(0);
    expect(done.outputs ?? []).toEqual([]);
    expect(f.raw()).toEqual(before);
  });

  for (const refusal of ['invalidMap', 'vm'])
    test(`RV06 ${kind}/${refusal}: genuine terminal refusal still poisons a caught call and blocks later commit`, async () => {
      const f = setup(kind, 'instance', 'parent', 'commit', refusal);
      const before = f.raw();
      const done = await f.start();
      expect(done.status).toBe('failed');
      expect(done.error).toMatch(refusal === 'vm' ? /stack overflow/ : /returnMap must be a Map/);
      expect(done.commits).toBe(1);
      const kept = f.raw();
      expect(kept.tables[1]!.map((r) => r.CODE)).toEqual(['KEEP']);
      expect(kept.history.length - before.history.length).toBe(1);
      expect(kept.versions.length - before.versions.length).toBe(1);
      expect(done.outputs ?? []).toEqual([]);
    });

  test(`RV06 ${kind}: authorization refusal is not converted into a report99`, async () => {
    const f = setup(kind, 'instance', 'parent');
    const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    let execution!: ScriptExecution;
    execution = new ScriptExecution(
      db,
      f.document,
      newRuntimeSession(db, f.document, 1),
      f.root.id,
      f.parameters,
      () => {},
      () => {},
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      () => {
        if (execution.authorizationFrames().at(-1)?.functionId === f.report.id)
          throw Error('denied report dispatch');
      },
    );
    const done = await execution.start();
    expect(done.status).toBe('failed');
    expect(done.error).toContain('denied report dispatch');
    expect(done.commits).toBe(1);
    expect(f.raw().tables[1]!.map((r) => r.CODE)).toEqual(['KEEP']);
    expect(done.outputs ?? []).toEqual([]);
  });
}

// RV07: first dispatch and the parent's commit are allowed. Only the report's
// later host operation is denied, once: a wrongly resumed caller would be allowed.
for (const kind of transactionReportKinds)
  for (const api of ['instance', 'session'] as const) {
    for (const phase of ['commit', 'databaseCommit', 'presentation'] as const)
      for (const handling of ['escape', 'reportCatch', 'reportReplace', 'parentCatch'] as const)
        test(`RV07 ${kind}/${api}/${phase}/${handling}: terminal host origin survives the report VM and keeps only the earlier commit`, async () => {
          const f = setup(kind, api, 'parent', 'commit', '', (f) => {
            const operation =
              phase !== 'presentation'
                ? 'instance.commit();'
                : "session.getInputDialog().request('Forbidden report input');";
            f.table.scripts = [
              reportRule(
                'denied-AR',
                'AR',
                'AR()',
                `
              ${f.note('REPORT_PENDING')}session.setAttribute('reportPending','discard');
              ${handling === 'reportCatch' ? `try{${operation}}catch(e){instance.returnMap.put('GUEST_CAUGHT',true);}` : handling === 'reportReplace' ? `try{${operation}}catch(e){throw Error('different guest failure');}` : operation}
              instance.returnMap.put('RETURN_CODE','00');
            `,
              ),
            ];
            const call =
              api === 'instance'
                ? `instance.callFunction('${f.report.id}');`
                : `session.executeFunction('${f.report.id}',instance.parmMap);`;
            f.root.scripts = [
              reportRule(
                'caller',
                'execute',
                '',
                `
              ${f.note('KEEP')}session.setAttribute('keep','kept');instance.commit();
              ${f.note('ROOT_PENDING')}session.setAttribute('rootPending','discard');
              ${handling === 'parentCatch' ? `try{${call}}catch(e){instance.returnMap.put('PARENT_CAUGHT',true);}` : call}
              ${f.note('AFTER')}session.setAttribute('after','forbidden');instance.commit();
            `,
              ),
            ];
          });
          const before = f.raw();
          const db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
          const denial = new StorageError('report permission denied', 401, 'permission');
          let execution!: ScriptExecution,
            denials = 0,
            laterCommits = 0,
            reportCommitChecks = 0,
            published: unknown;
          execution = new ScriptExecution(
            db,
            f.document,
            newRuntimeSession(db, f.document, 1),
            f.root.id,
            f.parameters,
            (session) => {
              published = structuredClone(session.attributes);
            },
            () => {},
            undefined,
            undefined,
            undefined,
            false,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            (at) => {
              if (denials && at === 'commit') laterCommits++;
              if (
                !denials &&
                at === (phase === 'databaseCommit' ? 'commit' : phase) &&
                execution.authorizationFrames().at(-1)?.functionId === f.report.id
              ) {
                // Also deny in SQLite's trusted commit barrier after the public
                // commit precheck was allowed; this crosses the same VM boundary.
                if (phase === 'databaseCommit' && ++reportCommitChecks < 2) return;
                denials++;
                expect(execution.state.commits).toBe(1);
                throw denial;
              }
            },
          );
          const done = await execution.start();
          expect(done.status).toBe('failed');
          expect(done.error).toBe(denial.message);
          expect(done.result).toBeUndefined();
          expect(done.pending).toBeUndefined();
          expect(done.commits).toBe(1);
          expect(denials).toBe(1);
          expect(laterCommits).toBe(0);
          const after = f.raw();
          expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['KEEP']);
          expect(after.tables.filter((_, index) => index !== 1)).toEqual(
            before.tables.filter((_, index) => index !== 1),
          );
          expect(after.history.slice(0, before.history.length)).toEqual(before.history);
          expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
          expect(after.history.length).toBe(before.history.length + 1);
          expect(after.versions.length).toBe(before.versions.length + 1);
          expect(published).toEqual({
            keep: 'kept',
            rootPending: 'discard',
            reportPending: 'discard',
          });
          expect(done.outputs ?? []).toEqual([]);
        });

    test(`RV07 ${kind}/${api}: ordinary guest Error with identical denial text still returns report99 and permits caller commit`, async () => {
      const f = setup(kind, api, 'parent', 'commit', '', (f) => {
        f.table.scripts = [
          reportRule(
            'ordinary-AR',
            'AR',
            'AR()',
            `${f.note('REPORT_PENDING')}var forged=Error('report permission denied');forged.name='RuleVMError';throw forged;`,
          ),
        ];
        f.root.scripts = [
          reportRule(
            'caller',
            'execute',
            '',
            `
          ${f.note('KEEP')}instance.commit();
          ${api === 'instance' ? `instance.callFunction('${f.report.id}');` : `session.executeFunction('${f.report.id}',instance.parmMap);`}
          ${f.note('AFTER')}instance.commit();
        `,
          ),
        ];
      });
      const done = await f.start();
      expect(done.status, done.error).toBe('completed');
      expect(done.result!.RETURN_CODE).toBe(api === 'instance' ? '99' : '00');
      expect(done.commits).toBe(2);
      expect(done.logs.join('\n')).toContain('report permission denied');
      expect(f.raw().tables[1]!.map((row) => row.CODE)).toEqual(['AFTER', 'KEEP']);
      expect(done.outputs ?? []).toEqual([]);
    });
  }

for (const handling of ['escape', 'swallow', 'replace', 'rethrow', 'retry'] as const)
  test(`RV07 XF000/${handling}: synchronous guest handling cannot erase denied host commit origin`, async () => {
    const f = setup('XF290', 'instance', 'parent', 'commit', '', (f) => {
      const operation = 'instance.commit();';
      const caught =
        handling === 'replace'
          ? "throw Error('guest replacement');"
          : handling === 'rethrow'
            ? 'throw e;'
            : '';
      f.root.scripts = [
        reportRule(
          'caller',
          'execute',
          '',
          `
        ${f.note('KEEP')}session.setAttribute('keep','kept');instance.commit();
        ${f.note('ROOT_PENDING')}
        ${handling === 'escape' ? operation : `try{${operation}}catch(e){${caught}}`}
        ${handling === 'retry' ? `try{${operation}}catch(e){}` : ''}
        ${f.note('AFTER')}session.setAttribute('after','forbidden');instance.commit();
      `,
        ),
      ];
    });
    const before = f.raw(),
      db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
    const denial = new StorageError('root permission denied', 401, 'permission');
    let execution!: ScriptExecution,
      denials = 0,
      laterCommits = 0,
      published: unknown;
    execution = new ScriptExecution(
      db,
      f.document,
      newRuntimeSession(db, f.document, 1),
      f.root.id,
      f.parameters,
      (session) => {
        published = structuredClone(session.attributes);
      },
      () => {},
      undefined,
      undefined,
      undefined,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      (at) => {
        if (denials && at === 'commit') laterCommits++;
        if (!denials && at === 'commit' && execution.state.commits === 1) {
          denials++;
          throw denial;
        }
      },
    );
    const done = await execution.start();
    expect(done.status).toBe('failed');
    expect(done.error).toBe(denial.message);
    expect(done.result).toBeUndefined();
    expect(done.pending).toBeUndefined();
    expect(done.commits).toBe(1);
    expect(denials).toBe(1);
    expect(laterCommits).toBe(0);
    const after = f.raw();
    expect(after.tables[1]!.map((row) => row.CODE)).toEqual(['KEEP']);
    expect(after.tables.filter((_, index) => index !== 1)).toEqual(
      before.tables.filter((_, index) => index !== 1),
    );
    expect(after.history.slice(0, before.history.length)).toEqual(before.history);
    expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
    expect(after.history.length).toBe(before.history.length + 1);
    expect(after.versions.length).toBe(before.versions.length + 1);
    expect(published).toEqual({ keep: 'kept' });
    expect(done.outputs ?? []).toEqual([]);
  });

for (const kind of transactionReportKinds)
  for (const mode of ['primary', 'reference', 'fatal', 'evaluator', 'check'] as const)
    test(`9a private ${kind}/${mode} reader and report close`, async () => {
      const f = reportTransactionFixture('NativeReport', false, kind);
      const header = f.table.id + '_TITLE';
      f.report.phrases![0]!.attributes.Value += '&Text( / )&DataSource(party.LABEL)';
      const helper = newFunction('NativeReport_Healthy', f.table, 'XF000');
      helper.table = '';
      helper.scripts = [
        reportRule('child', 'execute', '', "instance.returnMap.put('CHILD','00');"),
      ];
      f.document.functions.push(helper);
      const commit = mode === 'evaluator' || mode === 'check';
      f.table.scripts = [
        reportRule(
          'primary',
          'BR',
          '',
          mode === 'primary'
            ? `${f.note('A')} ${header}.value='primary survives';throw Error('primary helper fault');`
            : `instance.returnMap.put('PRIMARY',true);`,
        ),
        reportRule('loaded', 'AR', 'BR()', `instance.returnMap.put('LOADED',${header}.value);`),
        reportRule(
          'referred',
          'AR',
          'AR(party)',
          commit
            ? `${f.note('P')}instance.commit();${f.note('A')}
            if(instance.createTableOperator('SELECT','NATIVE_REPORT_ABSENT')!==null || instance.returnMap.get('RETURN_CODE')!=='99') throw Error('report setter did not return null/99');
            instance.callFunction('${helper.id}');${f.note('B')}${header}.value='checkpoint survives';`
            : mode !== 'primary'
              ? `${f.note('A')}${header}.value='reference survives';party_LABEL.value='alias survives';
              instance.returnMap.put('REFERENCE',true);throw Error('reference helper fault');`
              : '',
        ),
        reportRule('tail', 'AR', 'AR()', "instance.returnMap.put('TAIL',true);"),
      ];
      // An unsupported glyph fails during the real PDF build, after the local helper returned.
      if (mode === 'fatal') f.report.phrases![0]!.attributes.Value += '&Text(漢)';
      const call =
        mode === 'evaluator'
          ? `
        var e=instance.createTableEvaluator('${f.lookup.id}');
        e.setValueOf('${f.lookup.id}_CODE','GENERATED'); e.setValueOf('${f.lookup.id}_LABEL','generated');
        var n=e.insert(); instance.returnMap.put('INSERT_RESULT',n);
        instance.returnMap.put('AFTER_EVALUATOR',true);
      `
          : f.call;
      f.root.scripts = [reportRule('root', 'execute', '', call)];
      if (mode === 'evaluator')
        f.lookup.scripts = [
          reportRule(
            'bc',
            'BC',
            'BR()',
            `
        ${f.note('ANCESTOR')} ${f.call}
        session.setAttribute('PDF_ID',instance.returnMap.get('OUTPUT_ID'));
        throw Error('outer evaluator fault');
      `,
          ),
        ];
      const dir = mkdtempSync(join(tmpdir(), 'xtea-report-owner-'));
      const store = new ProjectStore(dir);
      try {
        const projectId = store.create({ name: kind }).id;
        store.saveApplication(projectId, 0, f.definition);
        store.applyApplication(projectId, 1, f.document.id);
        store.writeApplicationRecord(projectId, f.prefix + '_Edit', 'create', {
          definitionRevision: 1,
          values: { TENANT: '2026', KEY: 'one', TITLE: 'loaded title', LOOKUP: 'REF' },
        });
        if (f.detailTable && mode !== 'primary')
          store.writeApplicationRecord(projectId, f.prefix + '_OutputEdit', 'create', {
            definitionRevision: 1,
            values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'detail survives' },
          });
        const path = join(dir, projectId, 'data.sqlite3');
        using db = openDatabase(path);
        using observer = new DatabaseSync(path, { readOnly: true });
        const physical = quote(physicalTable(db, f.document.id, f.lookup.id));
        db.prepare(`INSERT INTO ${physical}(CODE,LABEL) VALUES('REF','loaded alias')`).run();
        const image = () => ({
          rows: observer.prepare(`SELECT CODE FROM ${physical} ORDER BY CODE`).all(),
          audit: observer
            .prepare('SELECT operation,before_json,after_json FROM xtea_app_history ORDER BY rowid')
            .all(),
          versions: observer
            .prepare(
              'SELECT table_id,record_key,token FROM xtea_app_versions ORDER BY table_id,record_key',
            )
            .all(),
        });
        const before = image();
        const session = newRuntimeSession(db, f.document, 1);
        bindSession(db, session, f.document);
        const identity = {
          projectId,
          sessionId: session.id,
          definitionId: f.document.id,
          definitionRevision: 1,
        };
        const workspace = testApplicationWorkspacePort(db, identity);
        const coordinator = new ApplicationTransactionCoordinator(workspace.port, identity);
        let nestedMap: Record<string, unknown> | undefined;
        const launch = newFunction('NativeReport_PreviewRoot', f.table, 'XF000');
        launch.table = '';
        launch.scripts = [
          reportRule('root', 'execute', '', `instance.callFunction('${f.parent.id}');`),
        ];
        if (mode === 'check') f.document.functions.push(launch);
        const run = new BorrowedXf000Execution(
          {
            document: f.document,
            coordinator,
            classifyOperator: classifyTableOperatorConstruction,
            reports: true,
            authorize: () => {},
            childAdapters:
              mode === 'check'
                ? {
                    XF310: async (fn, frame, _params, _wire, register) => {
                      const close = new OwnerClose('XF310', () => {}, {
                        coordinator,
                        owner: frame.owner,
                      });
                      const { run, rules } = register(close);
                      const checked = await run({
                        isClosing: () => false,
                        validate: async (controls) => {
                          const result = await controls.callXf000(f.root.id);
                          nestedMap = result.returnMap;
                          expect(image().rows.map(({ CODE }) => CODE)).toEqual(['B', 'P', 'REF']);
                        },
                        offer: () => rules.snapshotMaps(true),
                      });
                      if (checked.kind !== 'checked') throw Error('CHECK did not complete');
                      return { ...checked.offer, normalErrorReturn: false };
                    },
                  }
                : undefined,
          },
          mode === 'evaluator' ? f.root.id : mode === 'check' ? launch.id : f.report.id,
          { TENANT: '2026', KEY: 'one' },
        );
        const outcome = await run.start();
        if (outcome.kind !== 'returned')
          throw outcome.kind === 'failed' ? outcome.error : Error('Unexpected report outcome');
        const map = outcome.result.returnMap;
        const pdfMap = nestedMap ?? map;
        if (mode === 'fatal') {
          expect(map.RETURN_CODE).toBe('99');
          expect(map).not.toHaveProperty('OUTPUT_ID');
          expect(map.FILE_NAME).toMatch(/^report-.+\.pdf$/);
          expect(run.reportOutput(String(map.FILE_NAME).slice(7, -4))).toBeUndefined();
          expect(outcome.diagnostics).toEqual([
            expect.stringContaining('reference helper fault'),
            expect.stringContaining('漢'),
          ]);
        } else {
          if (mode === 'primary') {
            expect(map.RETURN_CODE).toBe('99');
            expect(map).not.toHaveProperty('LOADED');
            expect(map).not.toHaveProperty('REFERENCE');
          }
          if (mode === 'reference')
            expect(map).toMatchObject({
              RETURN_CODE: '99',
              REFERENCE: true,
              LOADED: 'loaded title',
            });
          if (mode === 'evaluator')
            expect(map).toMatchObject({
              RETURN_CODE: '99',
              INSERT_RESULT: 0,
              AFTER_EVALUATOR: true,
            });
          if (mode === 'check')
            expect(pdfMap).toMatchObject({ RETURN_CODE: '00', CHILD: '00', TAIL: true });
          if (!commit) expect(map).not.toHaveProperty('TAIL');
          const id = String(mode === 'evaluator' ? session.attributes.PDF_ID : pdfMap.OUTPUT_ID);
          const output = run.reportOutput(id)!;
          expect(output).toMatchObject({ id, name: `report-${id}.pdf`, mime: 'application/pdf' });
          expect(pdfMap.FILE_NAME).toBe(output.name);
          const pdf = await inspectPdf(output.bytes);
          expect(pdf.text).toContain(
            mode === 'primary'
              ? 'primary survives'
              : mode === 'reference'
                ? 'reference survives'
                : 'checkpoint survives',
          );
          if (mode === 'reference') expect(pdf.text).toContain('alias survives');
          if (f.detailTable && mode !== 'primary') expect(pdf.text).toContain('detail survives');
          expect(await run.start()).toEqual(outcome);
          expect(run.reportOutput(id)?.bytes).toEqual(output.bytes);
          if (commit) {
            expect(outcome.diagnostics[0]).toContain('NATIVE_REPORT_ABSENT');
            expect(outcome.receipts[0]).toMatchObject({ reason: 'explicit', outputIds: [] });
            expect(outcome.receipts[1]).toMatchObject({
              reason: 'native-automatic',
              outputIds: [id],
            });
            expect(workspace.receipts[1]).toEqual(outcome.receipts[1]);
          }
        }
        const after = image();
        if (commit) {
          expect(after.rows.map(({ CODE }) => CODE)).toEqual(
            mode === 'evaluator' ? ['ANCESTOR', 'B', 'P', 'REF'] : ['B', 'P', 'REF'],
          );
          expect(after.audit.slice(0, before.audit.length)).toEqual(before.audit);
          expect(after.audit.slice(before.audit.length).map(({ operation }) => operation)).toEqual(
            after.rows.filter(({ CODE }) => CODE !== 'REF').map(() => 'operator-insert'),
          );
          expect(after.versions).toHaveLength(before.versions.length + after.rows.length - 1);
        } else {
          expect(after).toEqual(before);
          expect(outcome.receipts).toEqual([]);
        }
      } finally {
        await store.closeExecutions();
        rmSync(dir, { recursive: true, force: true });
      }
    });
