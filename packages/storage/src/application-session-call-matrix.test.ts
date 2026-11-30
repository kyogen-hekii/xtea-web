import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { newFunction } from '@xtea/model';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { ProjectStore } from './index';

const types = ['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310', 'XF390'] as const;
const cases = [false, true].flatMap((workspace) => types.map((type) => [workspace, type] as const));

test.each(cases)(
  'Session call matrix workspace=%s %s: omitted, null, registered Map',
  async (workspace, type) => {
    const prefix = 'Call' + type;
    const f = reportTransactionFixture(prefix, false, type === 'XF390' ? 'XF390-modern' : 'XF290');
    const detailHeader = f.document.tables.find((table) => table.id === f.parent.table)!;
    const overview = f.document.functions.find((fn) => fn.type === 'XF300')!;
    const record = f.document.functions.find(
      (fn) => fn.type === 'XF200' && fn.table === detailHeader.id,
    )!;
    const child = newFunction(prefix + '_Child', detailHeader, 'XF000');
    child.table = '';
    child.scripts = [
      reportRule(
        'child',
        'execute',
        '',
        `
    if(instance.parmMap.isEmpty()) instance.returnMap.put('EMPTY_ARGUMENTS',true);
    else {instance.parmMap.put('CHILD_WRITE',1);instance.returnMap.put('NIL',null);}
  `,
      ),
    ];
    const list = newFunction(prefix + '_MatrixList', detailHeader, 'XF100');
    const batch = newFunction(prefix + '_Batch', detailHeader, 'XF110');
    f.document.functions.push(child, list, batch);
    const callee = {
      XF000: child,
      XF100: list,
      XF110: batch,
      XF200: record,
      XF290: f.report,
      XF300: overview,
      XF310: f.parent,
      XF390: f.report,
    }[type];
    const explicit = { TENANT: '2026', KEY: 'one', CODE: 'A', INSTANCE_MODE: 'INQ' };
    if (type === 'XF290' || type === 'XF390') {
      f.table.scripts = [
        reportRule(
          'entry',
          'BR',
          '',
          `
      if(instance.parmMap.isEmpty()) instance.returnMap.put('EMPTY_ARGUMENTS',true);
      ${f.table.id}_TENANT.setValue('2026');${f.table.id}_KEY.setValue('one');
    `,
        ),
      ];
    }
    f.root.scripts[0]!.text = `
    const caller=instance.parmMap, original=instance.returnMap;
    const token={marker:'same guest object'};
    const argument=new caller.constructor(${JSON.stringify(explicit)});argument.put('TOKEN',token);
    const first=session.executeFunction('${callee.id}');
    const second=session.executeFunction('${callee.id}',null);
    const third=session.executeFunction('${callee.id}',argument);
    if(instance.returnMap!==original || instance.parmMap!==caller || !caller.get('CALLER_ONLY')) throw Error('caller ownership');
    if(first===second || first===third || second===third || third===original || third===argument) throw Error('distinct returns');
    if(first.containsKey('TOKEN') || second.containsKey('TOKEN') || first.containsKey('CALLER_ONLY') || second.containsKey('CALLER_ONLY')) throw Error('arguments leaked');
    if(third.get('TOKEN')!==token || argument.get('TOKEN')!==token) throw Error('explicit alias lost');
    ${['XF000', 'XF290', 'XF390'].includes(type) ? "if(!first.get('EMPTY_ARGUMENTS')||!second.get('EMPTY_ARGUMENTS')) throw Error('not empty arguments');" : ''}
    ${type === 'XF000' ? "if(argument.get('CHILD_WRITE')!==1 || !third.containsKey('NIL') || third.get('NIL')!==null) throw Error('child mutations');" : ''}
    original.put('CODES',[first.get('RETURN_CODE'),second.get('RETURN_CODE'),third.get('RETURN_CODE')]);
  `;
    const dir = mkdtempSync(join(tmpdir(), 'xtea-session-matrix-'));
    const store = new ProjectStore(dir);
    if (workspace) store.enableSessionWorkspaceRoots();
    try {
      const project = store.create({ name: prefix }).id;
      store.saveApplication(project, 0, f.definition);
      store.applyApplication(project, 1, f.document.id);
      store.writeApplicationRecord(project, record.id, 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: 'A', TITLE: 'Header' },
      });
      const reportEdit = f.document.functions.find(
        (fn) => fn.type === 'XF200' && fn.table === f.table.id,
      )!;
      store.writeApplicationRecord(project, reportEdit.id, 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', KEY: 'one', TITLE: 'Report' },
      });
      let state = await store.startExecution(
        project,
        f.root.id,
        {
          definitionRevision: 1,
          requestId: randomUUID(),
          parameters: { CALLER_ONLY: true },
        },
        'owner',
      );
      const turns: string[] = [];
      while (state.pending && turns.length < 6) {
        turns.push(state.pending.dialog.kind);
        state = await store.replyExecution(
          project,
          state.id,
          { stepId: state.pending.stepId, cancel: true, values: {} },
          'owner',
        );
      }
      expect(state.status, [state.error, ...state.logs, ...turns].join('\n')).toBe('completed');
      const expected = {
        XF000: ['00', '00', '00'],
        XF100: ['00', '00', '00'],
        XF110: ['21', '21', '21'],
        XF200: ['11', '11', '00'],
        XF290: ['00', '00', '00'],
        XF300: ['01', '01', '00'],
        XF310: ['01', '01', '21'],
        XF390: ['00', '00', '00'],
      };
      expect(state.result?.CODES).toEqual(expected[type]);
      expect(state.outputs).toHaveLength(type === 'XF290' || type === 'XF390' ? 3 : 0);
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  },
  20000,
);
