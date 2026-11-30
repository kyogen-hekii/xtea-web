import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { newField } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { reportFixture } from '../../../tests/fixtures/report-pdf';
import { OperationalJournal } from './operational-journal';
import { ProjectStore } from './index';

const retention = { logDays: 1, segmentKiB: 8, outputSeconds: 25 };

test.each([false, true])(
  'persists linked outcomes without replaying parked frames (workspace: %s)',
  async (workspace) => {
    const path = mkdtempSync(join(tmpdir(), 'xtea-operations-'));
    const store = new ProjectStore(path);
    if (workspace) store.enableSessionWorkspaceRoots();
    try {
      const project = store.create({ name: 'Operations' }).id;
      const f = executionFixture('Phases');
      f.root.scripts[0]!.text = `
      session.startProgress('Parent work', 2); session.incrementProgress();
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
      expect(rows.filter((row) => row.sessionEvent)).toMatchObject([
        { sessionEvent: 'ACT', executionId: '' },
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
