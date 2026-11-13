import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';

for (const api of ['instance', 'session'] as const)
  for (const mode of ['replace-error', 'replace-status', 'overflow', 'overflow-retain'] as const)
    test(`RV09 ${api}/${mode}: runtime log mutations never relabel ordinary status or erase exception history`, async () => {
      const f = reportTransactionFixture('LogIdentity', false, 'XF290');
      const child = newFunction('LogChild', f.lookup, 'XF000');
      child.table = '';
      child.scripts = [reportRule('failure', 'execute', '', "throw Error('捕捉した子の例外');")];
      f.document.functions.push(child);
      const before =
        mode === 'overflow-retain'
          ? "for(var i=0;i<10;i++)instance.setStatusMessage('前の通常通知'+i);"
          : '';
      const after =
        mode === 'replace-error'
          ? "instance.setStatusMessage('正常な通知',true);"
          : mode === 'replace-status'
            ? "instance.setStatusMessage('消える通常通知',true);instance.setStatusMessage('正常な通知',true);"
            : mode === 'overflow'
              ? "for(var i=0;i<205;i++)instance.setStatusMessage('正常な通知'+i);"
              : "for(var i=0;i<195;i++)instance.setStatusMessage('正常な通知'+i);instance.setStatusMessage('最後の正常な通知',true);";
      f.root.scripts = [
        reportRule(
          'root',
          'execute',
          '',
          `${before}${api === 'instance' ? `instance.callFunction('${child.id}');` : `session.executeFunction('${child.id}',instance.parmMap);`}${after}${f.wait('After log mutation')}`,
        ),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-log-identity-'))),
        id = store.create({ name: mode }).id;
      try {
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
        let state = await store.startExecution(
          id,
          f.root.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending?.dialog.messageSeverity).toBe('error');
        expect(state.pending?.dialog.message).toContain('捕捉した子の例外');
        const diagnostic = state.errorDiagnostics!.find((message) =>
          message.includes('捕捉した子の例外'),
        )!;
        expect(diagnostic).toBeTruthy();
        for (const index of state.errorLogIndices ?? []) {
          expect(index).toBeGreaterThanOrEqual(0);
          expect(index).toBeLessThan(state.logs.length);
          expect(state.logs[index]).toBe(diagnostic);
          expect(state.logs[index]).not.toContain('正常な通知');
        }
        if (mode === 'overflow') {
          expect(state.logs).toHaveLength(200);
          expect(state.logs[0]).toBe('正常な通知5');
          expect(state.errorLogIndices ?? []).toEqual([]);
        } else {
          expect(state.logs).toContain(diagnostic);
          expect(state.errorLogIndices).toEqual([mode === 'overflow-retain' ? 4 : 0]);
        }
        if (mode === 'replace-status') expect(state.logs).not.toContain('消える通常通知');
        expect(store.executionState(id, state.id, 'owner')).toEqual(state);
        const input = { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 };
        state = await store.replyExecution(id, state.id, input, 'owner');
        expect(await store.replyExecution(id, state.id, input, 'owner')).toEqual(state);
        expect(state.status, state.error).toBe('completed');
        expect(state.result?.RETURN_CODE).toBe(api === 'instance' ? '99' : '00');
        expect(state.errorDiagnostics).toContain(diagnostic);
        for (const index of state.errorLogIndices ?? []) expect(state.logs[index]).toBe(diagnostic);
      } finally {
        await store.closeExecutions();
      }
    });

for (const api of ['instance', 'session'] as const)
  for (const mode of ['replace', 'overflow'] as const)
    test(`RV09 retained-console ${api}/${mode}: status cannot relabel a caught exception after console disposal`, async () => {
      const f = reportTransactionFixture('RetainedLogIdentity', false, 'XF290');
      const consoleChild = newFunction('ConsoleChild', f.lookup, 'XF000');
      consoleChild.table = '';
      consoleChild.attributes.TimerOption = 'CONSOLE';
      consoleChild.scripts = [
        reportRule('console', 'execute', '', "instance.setStatusMessage('console ordinary');"),
      ];
      const child = newFunction('LogChild', f.lookup, 'XF000');
      child.table = '';
      child.scripts = [reportRule('failure', 'execute', '', "throw Error('捕捉した子の例外');")];
      f.document.functions.push(consoleChild, child);
      f.root.scripts = [
        reportRule(
          'root',
          'execute',
          '',
          `
        instance.callFunction('${consoleChild.id}');
        ${api === 'instance' ? `instance.callFunction('${child.id}');` : `session.executeFunction('${child.id}',instance.parmMap);`}
        ${mode === 'replace' ? "instance.setStatusMessage('正常な通知',true);instance.setStatusMessage('最終の正常な通知',true);" : "for(var i=0;i<205;i++)instance.setStatusMessage('正常な通知'+i);"}
        ${f.wait('After retained log mutation')}
      `,
        ),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-retained-log-'))),
        id = store.create({ name: mode }).id;
      try {
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
        let state = await store.startExecution(
          id,
          f.root.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
          'owner',
        );
        for (const choice of [0, 1]) {
          expect(state.pending?.dialog.kind).toBe('timerConsole');
          const input = { stepId: state.pending!.stepId, cancel: false, values: {}, choice };
          state = await store.replyExecution(id, state.id, input, 'owner');
          expect(await store.replyExecution(id, state.id, input, 'owner')).toEqual(state);
        }
        expect(state.pending?.dialog.title).toBe('After retained log mutation');
        expect(state.pending?.dialog.messageSeverity).toBe('error');
        const diagnostic = state.errorDiagnostics!.find((message) =>
          message.includes('捕捉した子の例外'),
        )!;
        expect(diagnostic).toBeTruthy();
        for (const index of state.errorLogIndices ?? []) expect(state.logs[index]).toBe(diagnostic);
        if (mode === 'replace') {
          expect(state.logs).toContain(diagnostic);
          expect(state.logs).toContain('最終の正常な通知');
          expect(state.logs).not.toContain('正常な通知');
          expect(state.errorLogIndices).toHaveLength(1);
        } else {
          expect(state.logs).toHaveLength(200);
          expect(state.logs[0]).toMatch(/lines omitted/);
          expect(state.logs.at(-1)).toBe('正常な通知204');
          expect(state.errorLogIndices ?? []).toEqual([]);
        }
        state = await store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
          'owner',
        );
        expect(state.status, state.error).toBe('completed');
        expect(state.errorDiagnostics).toContain(diagnostic);
      } finally {
        await store.closeExecutions();
      }
    });
