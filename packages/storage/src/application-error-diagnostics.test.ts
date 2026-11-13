import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newFunction } from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';

// XF000579–627 / XF290148–161 / XF390188–201: a native exception popup
// is separate from Map99, including Session calls which do not adopt that Map.
for (const kind of ['XF000', 'XF290', 'XF390-modern', 'XF390-legacy'] as const)
  for (const api of ['instance', 'session'] as const)
    for (const exception of [false, true])
      test(`caught diagnostic ${kind}/${api}/exception=${exception}: trusted severity, exact continuation and once-only dialog delivery`, async () => {
        const f = reportTransactionFixture(
          'ErrorCue' + kind.replaceAll('-', ''),
          false,
          kind === 'XF000' ? 'XF290' : kind,
        );
        const message = 'Same text 99: diagnostic origin';
        const body = exception
          ? `throw Error(${JSON.stringify(message)});`
          : `instance.returnMap.put('RETURN_CODE','99');instance.returnMap.put('RETURN_MESSAGE',${JSON.stringify(message)});`;
        let target = f.report;
        if (kind === 'XF000') {
          target = newFunction('DiagnosticChild', f.lookup, 'XF000');
          target.table = '';
          target.scripts = [reportRule('child', 'execute', '', body)];
          f.document.functions.push(target);
        } else f.table.scripts = [reportRule('error', 'AR', 'AR()', body)];
        f.root.scripts = [
          reportRule(
            'caller',
            'execute',
            '',
            `
          ${f.note('BEFORE')}instance.commit();
          ${api === 'instance' ? `instance.callFunction('${target.id}');var returned=instance.returnMap;` : `var returned=session.executeFunction('${target.id}',instance.parmMap);`}
          instance.returnMap.put('CHILD_CODE',returned.get('RETURN_CODE'));
          ${f.note('AFTER')}instance.commit();${f.wait('After child')}${f.wait('Clean followup')}
        `,
          ),
        ];
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-error-cue-')));
        const id = store.create({ name: 'Error cue' }).id;
        try {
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
          let state = await store.startExecution(
            id,
            f.root.id,
            {
              requestId: randomUUID(),
              definitionRevision: 1,
              parameters: { TENANT: '2026', KEY: 'one' },
            },
            'owner',
          );
          expect(state.status, state.error).toBe('waiting');
          expect(state.pending?.dialog.title).toBe('After child');
          expect(state.pending?.dialog.messageSeverity).toBe(exception ? 'error' : undefined);
          if (exception) {
            expect(state.pending?.dialog.message).toContain(message);
            expect(state.errorDiagnostics?.some((line) => line.includes(message))).toBe(true);
            expect(state.errorLogIndices?.length).toBeGreaterThan(0);
            for (const index of state.errorLogIndices ?? [])
              expect(state.logs[index]).toContain(message);
          } else {
            expect(state.errorDiagnostics).toBeUndefined();
            expect(state.errorLogIndices ?? []).toEqual([]);
          }
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          const sent = { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 };
          state = await store.replyExecution(id, state.id, sent, 'owner');
          expect(await store.replyExecution(id, state.id, sent, 'owner')).toEqual(state);
          expect(state.pending?.dialog.title).toBe('Clean followup');
          expect(state.pending?.dialog.messageSeverity).toBeUndefined();
          expect(state.pending?.dialog.message).not.toContain(message);
          state = await store.replyExecution(
            id,
            state.id,
            { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 },
            'owner',
          );
          expect(state.status, state.error).toBe('completed');
          expect(state.result?.CHILD_CODE).toBe('99');
          expect(state.result?.RETURN_CODE).toBe(api === 'instance' ? '99' : '00');
          expect(state.commits).toBeGreaterThanOrEqual(2);
          const db = openDatabase(join(store.root, id, 'data.sqlite3'));
          try {
            expect(
              db
                .prepare(
                  'SELECT rtrim(CODE) AS code FROM ' +
                    quote(physicalTable(db, f.document.id, f.lookup.id)) +
                    ' ORDER BY CODE',
                )
                .all(),
            ).toEqual([{ code: 'AFTER' }, { code: 'BEFORE' }]);
          } finally {
            db.close();
          }
        } finally {
          await store.closeExecutions();
        }
      });
