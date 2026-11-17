import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as q } from './application-store';
import { reportRule } from '../../../tests/fixtures/report-pdf';
import { reportTransactionFixture } from '../../../tests/fixtures/report-transactions';

// Coordinator decision: renderer refusals are report errors, not host failures.
// Native fallback differs (Session671–682 / XF290626–632 / XFUtility1856–1891),
// but Web rolls back and returns99 like XF290315–354 / XF390493–532.
for (const kind of ['XF290', 'XF390-modern', 'XF390-legacy'] as const)
  for (const api of ['instance', 'session'] as const)
    for (const policy of ['font', 'encoding', 'coordinates', 'barcode'] as const)
      test(`render-policy ${kind}/${api}/${policy}: returns99 with an alert, caller continues and committed prefix survives`, async () => {
        const f = reportTransactionFixture('RenderPolicy' + kind.replaceAll('-', ''), false, kind);
        if (policy === 'font')
          f.document.editorSystem!.printFonts[0]!.attributes.PDFFontName = 'unavailable.ttf';
        if (policy === 'encoding')
          f.document.editorSystem!.printFonts[0]!.attributes.PDFEncoding = 'not-supported';
        if (policy === 'coordinates' || policy === 'barcode')
          f.report.phrases = [
            {
              ...f.report.phrases![0]!,
              attributes: {
                ...f.report.phrases![0]!.attributes,
                Block: 'PARAGRAPH',
                Value:
                  policy === 'coordinates'
                    ? '&Line(0;NaN;20;20)'
                    : `&Barcode(${f.table.id}.TITLE;EAN8)`,
              },
            },
          ];
        f.root.scripts = [
          reportRule(
            'root',
            'execute',
            '',
            `
          ${f.note('KEEP')}session.setAttribute('keep',true);instance.commit();
          ${f.note('PENDING')}session.setAttribute('pending',true);
          var target=instance.parmMap.get('TARGET'),returned;
          try { ${api === 'instance' ? 'instance.callFunction(target);returned=instance.returnMap;' : 'returned=session.executeFunction(target,instance.parmMap);'} }
          catch(error){instance.returnMap.put('CAUGHT',true);}
          instance.returnMap.put('CHILD_CODE',returned.get('RETURN_CODE'));
          ${f.note('AFTER')}session.setAttribute('after',true);instance.commit();
          ${f.wait('Render policy caller continues')}
        `,
          ),
        ];
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'rtf-render-policy-')));
        const id = store.create({ name: policy }).id;
        try {
          store.saveApplication(id, 0, f.definition);
          store.applyApplication(id, 1, f.document.id);
          store.writeApplicationRecord(id, f.prefix + '_Edit', 'create', {
            definitionRevision: 1,
            values: { TENANT: '2026', KEY: 'one', TITLE: 'not EAN digits' },
          });
          if (f.detailTable)
            store.writeApplicationRecord(id, f.prefix + '_OutputEdit', 'create', {
              definitionRevision: 1,
              values: { ORG: '2026', OWNER: 'one', SEQ: '1', TEXT: 'detail' },
            });
          const savedReport = structuredClone(
            store
              .application(id)
              .definition.documents[0]!.functions.find((fn) => fn.id === f.report.id),
          );
          let state = await store.startExecution(
            id,
            f.root.id,
            {
              requestId: randomUUID(),
              definitionRevision: 1,
              parameters: { TARGET: f.report.id, TENANT: '2026', KEY: 'one' },
            },
            'owner',
          );
          expect(state.status, state.error).toBe('waiting');
          expect(state.pending?.dialog.title).toBe('Render policy caller continues');
          expect(state.pending?.dialog.messageSeverity).toBe('error');
          expect(state.errorDiagnostics?.length).toBeGreaterThan(0);
          expect(state.outputs ?? []).toEqual([]);
          expect(state.commits).toBe(2);
          expect(store.executionState(id, state.id, 'owner')).toEqual(state);
          const input = { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 };
          state = await store.replyExecution(id, state.id, input, 'owner');
          expect(await store.replyExecution(id, state.id, input, 'owner')).toEqual(state);
          expect(state.status, state.error).toBe('completed');
          expect(state.result?.CHILD_CODE).toBe('99');
          expect(state.result?.RETURN_CODE).toBe(api === 'instance' ? '99' : '00');
          expect(state.result).not.toHaveProperty('CAUGHT');
          expect(store.activeApplication(id, 'owner').session.attributes).toEqual({
            keep: 'true',
            pending: 'true',
            after: 'true',
          });
          const db = openDatabase(join(store.root, id, 'data.sqlite3'));
          try {
            expect(
              db
                .prepare(
                  'SELECT rtrim(CODE) AS code FROM ' +
                    q(physicalTable(db, f.document.id, f.lookup.id)) +
                    ' ORDER BY CODE',
                )
                .all(),
            ).toEqual([{ code: 'AFTER' }, { code: 'KEEP' }]);
          } finally {
            db.close();
          }
          expect(
            store
              .application(id)
              .definition.documents[0]!.functions.find((fn) => fn.id === f.report.id),
          ).toEqual(savedReport);
        } finally {
          await store.closeExecutions();
        }
      });
