import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { utimesSync } from 'node:fs';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { newField } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { OperationalJournal, operationalSegmentKiB } from './operational-journal';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { routeConfiguredOutput } from './configured-output-folder';
import { readWorkspaceFile } from './workspace-files';

const retention = { logDays: 1, segmentKiB: 8, outputSeconds: 25 };

test('configured output is opt-in and no-clobber; native paths and traversal never create a copy', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-output-configuration-'));
  const store = new ProjectStore(root);
  try {
    const id = store.create({ name: 'Output folder' }).id;
    const main = join(root, id, 'data.sqlite3');
    const bytes = Buffer.from('artifact');
    for (const folder of ['C:/Desktop', 'native-reports', 'xtea://project/../reports'])
      expect(() =>
        routeConfiguredOutput(main, folder, 'run', 'output', 'out.pdf', bytes),
      ).toThrow();
    expect(
      routeConfiguredOutput(main, undefined, 'run', 'output', 'out.pdf', bytes),
    ).toBeUndefined();
    expect(store.workspaceFiles(id).files).toEqual([]);
    const saved = routeConfiguredOutput(
      main,
      'xtea://project/export',
      'run',
      'output',
      'out.pdf',
      bytes,
    )!;
    expect(saved.path).toBe('export/run/output/out.pdf');
    expect(() =>
      routeConfiguredOutput(
        main,
        'xtea://project/export',
        'run',
        'output',
        'OUT.pdf',
        Buffer.from('replacement'),
      ),
    ).toThrow('存在');
    expect(Buffer.from(readWorkspaceFile(main, saved.path).bytes)).toEqual(bytes);
  } finally {
    await store.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test('retains XLSX in the owner namespace and reclaims only aged staging files from dead writers', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-output-lifetime-'));
  try {
    const id = randomUUID();
    const project = join(root, id);
    mkdirSync(project);
    const journal = new OperationalJournal(project, id);
    const run = randomUUID(),
      output = randomUUID();
    journal.retainOutput(
      'owner',
      { run, output, name: 'Output.xlsx', expiresAt: Date.now() + 60_000 },
      Buffer.from('test-xlsx'),
    );
    const next = new OperationalJournal(project, id);
    expect(next.downloads('owner', { run, output })[0]?.bytes?.toString()).toBe('test-xlsx');
    expect(next.downloads('owner', { run, output }, true)).toEqual([]);
    const dead = spawnSync(process.execPath, ['-e', '']);
    expect(dead.status).toBe(0);
    const dir = join(project, '.execution-history');
    const orphan = join(dir, `.stage-${dead.pid}-${randomUUID()}`);
    const live = join(dir, `.stage-${process.pid}-${randomUUID()}`);
    const unrecognized = join(dir, randomUUID() + '.output-staging');
    const malformed = join(dir, `.stage-${dead.pid}-${'-'.repeat(36)}`);
    const old = new Date(Date.now() - 2 * 86_400_000);
    for (const file of [orphan, live, unrecognized, malformed]) {
      writeFileSync(file, 'staging');
      utimesSync(file, old, old);
    }
    next.sweep();
    expect(existsSync(orphan)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(unrecognized)).toBe(true);
    expect(existsSync(malformed)).toBe(true);
    const policy = { ...retention, segmentKiB: 256 };
    expect(operationalSegmentKiB(policy, '22000') * 1024).toBe(22000);
    expect(operationalSegmentKiB(policy, '200') * 1024).toBe(8192);
    expect(operationalSegmentKiB(policy, '0')).toBe(256);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a live store removes expired output without a request and cancels the periodic timer on close', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-output-periodic-'));
  vi.useFakeTimers();
  const store = new ProjectStore(root);
  try {
    const id = store.create({ name: 'Periodic output' }).id;
    store.configureOperationalRetention(id, retention);
    const path = join(root, id, '.execution-history');
    store.retainExecutionOutput(id, randomUUID(), 'owner', 'Output.xlsx', Buffer.from('bytes'));
    const file = readdirSync(path).find((item) => item.endsWith('.retained'))!;
    const unrelated = join(path, '.stage-unknown');
    writeFileSync(unrelated, 'leave alone');
    await vi.advanceTimersByTimeAsync(26_000);
    expect(existsSync(join(path, file))).toBe(true);
    await vi.advanceTimersByTimeAsync(274_002); // Periodic pass and its project turn.
    expect(existsSync(join(path, file))).toBe(false);
    expect(existsSync(unrelated)).toBe(true);
    const count = vi.getTimerCount();
    await store.closeExecutions();
    expect(vi.getTimerCount()).toBe(count - 1);
  } finally {
    await store.closeExecutions();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
  }
});

test('startup defers journal recovery but the first history read reconciles dead writers once', async () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-journal-recovery-'));
  const seed = new ProjectStore(root);
  let reopened: ProjectStore | undefined;
  try {
    const id = seed.create({ name: 'Recovery' }).id;
    const project = join(root, id);
    const journal = new OperationalJournal(project, id);
    const executionId = randomUUID();
    const dead = spawnSync(process.execPath, ['-e', '']);
    expect(dead.status).toBe(0);
    const base = {
      actor: 'local:test',
      sessionId: 's',
      documentId: 'd',
      functionId: 'f',
      revision: 1,
      startedAt: new Date().toISOString(),
      outcome: 'running' as const,
    };
    journal.append({ ...base, executionId: randomUUID() }, 8);
    writeFileSync(
      join(project, '.execution-history', `${Date.now()}-${randomUUID()}.jsonl`),
      JSON.stringify({ ...base, executionId, v: 1, project: id, part: 0, writerPid: dead.pid }) +
        '\n',
    );
    const sessionId = randomUUID();
    writeFileSync(
      join(project, '.execution-history', `${Date.now()}-${randomUUID()}.jsonl`),
      JSON.stringify({
        ...base,
        sessionId,
        sessionEvent: 'ACT',
        executionId: '',
        v: 1,
        project: id,
        part: 0,
        writerPid: dead.pid,
      }) + '\n',
    );
    await seed.closeExecutions();
    reopened = new ProjectStore(root);
    expect(journal.list().entries.some(({ record }) => record.outcome === 'interrupted')).toBe(
      false,
    );
    const entries = reopened.operationalHistory(id).entries.map((entry) => entry.record);
    expect(reopened.operationalHistory(id).entries.map((entry) => entry.record)).toEqual(entries);
    expect(
      entries.filter((entry) => entry.outcome === 'interrupted' && !entry.sessionEvent),
    ).toMatchObject([{ executionId }]);
    expect(
      entries.filter((entry) => entry.sessionId === sessionId && entry.sessionEvent === 'ERR'),
    ).toMatchObject([
      {
        outcome: 'interrupted',
        error: 'セッションのプロセスが停止しました。終了スクリプトは再実行されません。',
      },
    ]);
    expect(entries.every((entry) => !Object.hasOwn(entry, 'writerPid'))).toBe(true);
  } finally {
    await seed.closeExecutions();
    await reopened?.closeExecutions();
    rmSync(root, { recursive: true, force: true });
  }
});

test.each([false, true])(
  'persists linked outcomes without replaying parked frames (workspace: %s)',
  async (workspace) => {
    const path = mkdtempSync(join(tmpdir(), 'xtea-operations-'));
    const store = new ProjectStore(path);
    if (workspace) store.enableSessionWorkspaceRoots();
    try {
      const project = store.create({ name: 'Operations' }).id;
      const f = executionFixture('Phases');
      f.root.scripts[0]!.text = `// xtea:cooperative
      session.startProgress('Parent work', 2); session.incrementProgress();
      var sum=0; for(var i=0;i<40000;i++) { sum+=i; }
      if(sum!==799980000) throw Error('incorrect cooperative loop result');
      instance.setStatusMessage('old'); instance.setStatusMessage('new',true);
      instance.callFunction('${f.child.id}'); session.endProgress();
      instance.setProcessLog('parent done');
    `;
      f.child.scripts[0]!.text = `
      session.startProgress('Child work', 3); session.incrementProgress(); session.incrementProgress();
      var d=session.getOptionDialog(); d.addOption('Continue'); d.request('Child pause');
      session.incrementProgress(); instance.setProcessLog('child done');
    `;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
      const state = await store.startExecution(project, f.root.id, input);
      expect(state.status, state.error).toBe('waiting');
      expect(state.progress).toMatchObject([
        { functionId: f.root.id, value: 1, max: 2 },
        { functionId: f.child.id, value: 2, max: 3 },
      ]);
      expect((await store.startExecution(project, f.root.id, input)).progress).toEqual(
        state.progress,
      );
      const reply = { stepId: state.pending!.stepId, choice: 0, cancel: false, values: {} };
      const done = await store.replyExecution(project, state.id, reply);
      expect(done.status, done.error).toBe('completed');
      expect(done.progress).toBeUndefined();
      await store.replyExecution(project, state.id, reply);
      await store.closeExecutions();
      const reopened = new ProjectStore(path);
      const rows = reopened.operationalHistory(project).entries.map(({ record }) => record);
      expect(rows.filter((row) => !row.sessionEvent)).toHaveLength(4);
      const activation = rows.find((row) => row.sessionEvent === 'ACT')!;
      expect(activation.executionId).toBe('');
      expect(rows.filter((row) => row.sessionEvent === 'ERR')).toMatchObject([
        { executionId: '', sessionId: activation.sessionId, outcome: 'failed' },
      ]);
      const parent = rows.find((row) => row.frameId && row.functionId === f.root.id)!;
      const child = rows.find((row) => row.functionId === f.child.id)!;
      expect(parent).toMatchObject({
        executionId: state.id,
        revision: 1,
        lines: [
          { kind: 'status', text: 'new' },
          { kind: 'process', text: 'parent done' },
        ],
      });
      expect(child).toMatchObject({
        executionId: state.id,
        sessionId: parent.sessionId,
        parentFrameId: parent.frameId,
        outcome: 'completed',
        lines: [{ kind: 'process', text: 'child done' }],
      });
      const other = reopened.create({ name: 'Other' }).id;
      expect(reopened.operationalHistory(other).entries).toEqual([]);
    } finally {
      await store.closeExecutions();
      rmSync(path, { recursive: true, force: true });
    }
  },
);

test('records direct rule and LoginScript activity and a refused start without exposing request arguments', async () => {
  const path = mkdtempSync(join(tmpdir(), 'xtea-direct-activity-'));
  const store = new ProjectStore(path);
  store.enableSessionWorkspaceRoots();
  try {
    const f = executionFixture('DirectActivity');
    const edit = f.document.functions.find((fn) => fn.type === 'XF200')!;
    f.document.scripts = [
      {
        id: 'login',
        name: 'login',
        event: 'LoginScript',
        phase: '',
        attributes: {},
        text: `session.startProgress(session.status, 2); session.incrementProgress(); session.endProgress(); session.setAttribute('phase', session.status);`,
      },
    ];
    const project = store.create({ name: 'Direct activity' }).id;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const session = store.activeApplication(project).session;
    expect(session.attributes.phase).toBe('ACT');
    store.writeApplicationRecord(project, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: '42', COUNT: '1' },
    });
    expect(() =>
      store.startExecution(project, f.root.id, {
        requestId: randomUUID(),
        definitionRevision: 99,
        parameters: { secret: 'do-not-log-me' },
      }),
    ).toThrow();
    expect(await store.endApplicationSession(project)).toEqual({ ended: true });
    const records = store.operationalHistory(project).entries.map(({ record }) => record);
    expect(records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: session.id,
          phase: 'login-start',
          outcome: 'completed',
        }),
        expect.objectContaining({
          sessionId: session.id,
          phase: 'login-end',
          outcome: 'completed',
        }),
        expect.objectContaining({
          sessionId: session.id,
          phase: 'direct',
          functionId: edit.id,
          outcome: 'completed',
        }),
        expect.objectContaining({
          sessionId: session.id,
          phase: 'admission',
          functionId: f.root.id,
          outcome: 'rejected',
        }),
      ]),
    );
    expect(JSON.stringify(records)).not.toContain('do-not-log-me');
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});

test('shows configured imported history without modifying control tables, and logs explicit Session end once', async () => {
  const path = mkdtempSync(join(tmpdir(), 'xtea-native-history-'));
  const store = new ProjectStore(path);
  store.enableSessionWorkspaceRoots();
  try {
    const f = executionFixture('Historic');
    f.document.attributes.SessionDetailTable = f.table.id;
    f.table.fields.push(
      ...['NRSESSION', 'SQPROGRAM', 'IDPROGRAM', 'KBPROGRAMSTATUS', 'TXERRORLOG'].map((id) =>
        newField(id, id),
      ),
    );
    const id = store.create({ name: 'Native history' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.maintenanceCommand(id, {
      document: f.document.id,
      table: f.table.id,
      definitionRevision: 1,
      operation: 'create',
      values: {
        ID: '1',
        COUNT: '1',
        NRSESSION: 'archive-1',
        SQPROGRAM: '1',
        IDPROGRAM: f.root.id,
        KBPROGRAMSTATUS: '99',
        TXERRORLOG: '/private/legacy.log',
      },
    });
    const session = store.activeApplication(id).session;
    await store.endApplicationSession(id);
    await store.endApplicationSession(id);
    const events = store
      .operationalHistory(id)
      .entries.map(({ record }) => record)
      .filter((record) => record.sessionId === session.id);
    expect(events.map((record) => record.sessionEvent).sort()).toEqual(['ACT', 'END']);
    const legacy = store.legacyOperationalHistory(id);
    expect(legacy).toMatchObject([
      {
        role: 'SessionDetailTable',
        table: f.table.id,
        rows: [{ NRSESSION: 'archive-1', IDPROGRAM: f.root.id, KBPROGRAMSTATUS: '99' }],
      },
    ]);
    expect(JSON.stringify(legacy)).not.toContain('/private/');
    for (let i = 2; i <= 101; i++) {
      store.maintenanceCommand(id, {
        document: f.document.id,
        table: f.table.id,
        definitionRevision: 1,
        operation: 'create',
        values: {
          ID: String(i),
          COUNT: '1',
          NRSESSION: 'archive-' + String(i).padStart(3, '0'),
          SQPROGRAM: '1',
          IDPROGRAM: f.root.id,
        },
      });
    }
    expect(store.legacyOperationalHistory(id)[0]).toMatchObject({ more: true });
    const second = store.legacyOperationalHistory(id, 100)[0]!;
    expect(second.rows).toHaveLength(1);
    const first = store.legacyOperationalHistoryPage(id, 'browser', 0);
    expect(first.tables[0]?.rows).toHaveLength(100);
    expect(() => store.legacyOperationalHistoryPage(id, 'another', 100, first.cursor)).toThrow(
      '表示期限',
    );
    expect(() => store.legacyOperationalHistoryPage(id, 'browser', 100)).toThrow('表示期限');
    expect(store.legacyOperationalHistoryPage(id, 'browser', 100, first.cursor).tables[0]).toEqual(
      second,
    );
    expect(store.legacyOperationalHistoryPage(id, 'browser', 0, first.cursor)).toEqual(first);
    expect(store.managedLegacyOperationalHistory(id, true)?.tables[0]?.rows).toHaveLength(101);
    expect(store.managedLegacyOperationalHistoryPage(id, false, 100)?.tables[0]).toEqual(second);
    expect(store.managedLegacyOperationalHistory(id, true)).toEqual(
      store.managedLegacyOperationalHistory(id),
    );
    store.maintenanceCommand(id, {
      document: f.document.id,
      table: f.table.id,
      definitionRevision: 1,
      operation: 'create',
      values: { ID: '102', COUNT: '1', NRSESSION: 'newest', SQPROGRAM: '1', IDPROGRAM: f.root.id },
    });
    expect(store.legacyOperationalHistoryPage(id, 'browser', 100, first.cursor).tables[0]).toEqual(
      second,
    );
    expect(store.legacyOperationalHistoryPage(id, 'browser', 0).tables[0]!.rows[0]?.NRSESSION).toBe(
      'newest',
    );
    const later = structuredClone(f.definition);
    later.documents[0]!.functions[0]!.name = 'Changed label';
    store.saveApplication(id, 1, later);
    store.applyApplication(id, 2, f.document.id);
    expect(store.operationalDefinition(id, 1, f.document.id).functions[0]?.name).toBe(f.root.name);
    expect(store.operationalDefinition(id, 2, f.document.id).functions[0]?.name).toBe(
      'Changed label',
    );
    expect(store.operationalDefinition(id, 1, f.document.id, true).functions[0]?.name).toBe(
      f.root.name,
    );
    expect(() => store.operationalDefinition(id, 2, f.document.id, true)).toThrow('移行時の定義版');
    expect(() => store.operationalDefinition(id, 1, 'unknown')).toThrow();
    expect(() => store.managedLegacyOperationalHistory(id, true)).toThrow();
    expect(
      new ProjectStore(path).managedLegacyOperationalHistoryPage(id, false, 100)?.tables[0],
    ).toEqual(second);
    expect(store.operationalDefinition(id, 1, f.document.id).tables[0]?.fields).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'NRSESSION' })]),
    );
    // Simulate a reused revision number after a restore. The managed snapshot
    // remains readable, but it must not navigate to the unrelated definition.
    const db = openDatabase(join(path, id, 'data.sqlite3'));
    try {
      db.exec(
        'UPDATE xtea_definition_versions SET definition=(SELECT definition FROM xtea_definition_versions WHERE revision=2) WHERE revision=1',
      );
    } finally {
      db.close();
    }
    expect(store.operationalDefinition(id, 1, f.document.id).functions[0]?.name).toBe(
      'Changed label',
    );
    expect(() => store.operationalDefinition(id, 1, f.document.id, true)).toThrow('移行時の定義版');
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});

test('preserves an in-flight report and expires only its settled download', async () => {
  const path = mkdtempSync(join(tmpdir(), 'xtea-ops-output-'));
  const store = new ProjectStore(path);
  try {
    const project = store.create({ name: 'Output retention' }).id;
    const f = reportFixture('Lifetime');
    f.root.scripts[0]!.text += `
      instance.commit();
      var d=session.getOptionDialog(); d.addOption('Finish'); d.request('Report ready');
    `;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    store.configureOperationalRetention(project, retention);
    const input = { requestId: randomUUID(), definitionRevision: 1, parameters: {} };
    const waiting = await store.startExecution(project, f.root.id, input);
    expect(waiting.status, waiting.error).toBe('waiting');
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 30_000);
    try {
      const done = await store.replyExecution(project, waiting.id, {
        stepId: waiting.pending!.stepId,
        cancel: false,
        choice: 0,
        values: {},
      });
      expect(done.status, done.error).toBe('completed');
      const outputId = done.outputs![0]!.id;
      expect(
        Buffer.from(store.executionOutput(project, done.id, outputId).bytes)
          .subarray(0, 5)
          .toString(),
      ).toBe('%PDF-');
      clock.mockReturnValue(Date.now() + 26_000);
      expect(() => store.executionOutput(project, done.id, outputId)).toThrow(
        '出力ファイルが見つかりません。',
      );
      expect((await store.startExecution(project, f.root.id, input)).status).toBe('completed');
    } finally {
      clock.mockRestore();
    }
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});

test('records the failed nested frame without persisting its exception payload', async () => {
  const path = mkdtempSync(join(tmpdir(), 'xtea-ops-failed-'));
  const store = new ProjectStore(path);
  try {
    const project = store.create({ name: 'Failure history' }).id;
    const f = executionFixture('NestedFault');
    f.root.scripts[0]!.text = `instance.callFunction('${f.child.id}');`;
    f.child.scripts[0]!.text = `
      var read=instance.createTableOperator('Select','${f.table.id}'); read.execute();
      instance.setProcessLog('entered child'); throw new Error('private details');`;
    store.saveApplication(project, 0, f.definition);
    store.applyApplication(project, 1, f.document.id);
    const final = await store.startExecution(project, f.root.id, {
      requestId: randomUUID(),
      definitionRevision: 1,
      parameters: {},
    });
    const rows = store.operationalHistory(project).entries.map(({ record }) => record);
    const parent = rows.find((row) => row.functionId === f.root.id && row.frameId)!;
    const child = rows.find((row) => row.functionId === f.child.id)!;
    expect(child).toMatchObject({
      executionId: final.id,
      parentFrameId: parent.frameId,
      outcome: 'failed',
      lines: [
        { kind: 'process', text: `DB SELECT ${f.table.id}: executed` },
        { kind: 'process', text: 'entered child' },
      ],
    });
    expect(JSON.stringify(rows)).not.toContain('private details');
  } finally {
    await store.closeExecutions();
    rmSync(path, { recursive: true, force: true });
  }
});

test('rotates bounded sealed logs and removes only expired managed project segments on restart', async () => {
  const path = mkdtempSync(join(tmpdir(), 'xtea-segments-'));
  try {
    const store = new ProjectStore(path);
    const project = store.create({ name: 'Archive' }).id;
    const other = store.create({ name: 'Other' }).id;
    store.configureOperationalRetention(project, retention);
    const row = {
      actor: 'local:fixture',
      sessionId: 'session',
      executionId: 'run',
      documentId: 'doc',
      revision: 1,
      functionId: 'fn',
      startedAt: new Date(0).toISOString(),
      outcome: 'failed' as const,
    };
    const age = () => Date.now() - 2 * 86_400_000;
    const old = new OperationalJournal(join(path, project), project, age);
    old.append(
      {
        ...row,
        lines: Array.from({ length: 20 }, () => ({ kind: 'process', text: 'Ω'.repeat(1000) })),
      },
      8,
    );
    expect(old.list().entries.length).toBeGreaterThan(1);
    new OperationalJournal(join(path, other), other, age).append(row, 8);
    new OperationalJournal(join(path, project), project).append(row, 8);
    const hist = join(path, project, '.execution-history');
    const foreign = join(hist, `${age()}-${randomUUID()}.jsonl`);
    const staging = join(hist, `${age()}-${randomUUID()}.jsonl.staging`);
    const asset = join(path, project, 'assets', 'preview.pdf');
    const backup = join(path, project, 'backup.json');
    mkdirSync(join(path, project, 'assets'));
    for (const file of [foreign, staging, asset, backup]) writeFileSync(file, 'keep');
    const reopened = new ProjectStore(path);
    expect(reopened.operationalHistory(project).entries).toHaveLength(1);
    expect(reopened.operationalHistory(project).policy).toEqual(retention);
    expect(reopened.operationalHistory(other).entries).toHaveLength(1);
    expect(readdirSync(hist)).toHaveLength(4);
    for (const file of [foreign, staging, asset, backup]) expect(existsSync(file)).toBe(true);
    await reopened.closeExecutions();
  } finally {
    rmSync(path, { recursive: true, force: true });
  }
});
