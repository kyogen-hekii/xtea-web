import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  validateApplication,
  type AggregateDialog,
  type ExecutionState,
  type RecordValues,
} from '@xtea/model';
import { aggregateCandidateDeleteFixture } from '../../../tests/fixtures/aggregate-candidate-delete';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind, state.error).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}

for (const alternate of [false, true])
  for (const sameTable of [false, true])
    for (const context of sameTable ? ['grid'] : ['grid', 'initialized empty', 'lazy empty'])
      test(`RV05 candidate cancel then empty-queue DELETE retains ${alternate ? 'date/char' : 'composite/integer'} ${context} bindings (${sameTable ? 'same' : 'different'} candidate table)`, async () => {
        const nonempty = context === 'grid';
        const f = aggregateCandidateDeleteFixture(alternate, sameTable);
        if (context === 'lazy empty') {
          // No header AS means no detail field objects existed before the query.
          f.edit.scripts = f.edit.scripts.filter((script) => script.id !== 'remember-grid');
          f.edit.scripts[0]!.text = `if(String(${f.detail.id}_${f.version}.value)!=='${alternate ? '' : '0'}' || String(${f.detail.id}_LABEL.value)!=='' || String(tag_DESCRIPTION.value)!=='' || String(parent_TITLE.value)!=='' || typeof ${f.source.id}_CODE!=='undefined' || typeof category_DESCRIPTION!=='undefined') throw Error('lazy empty binding lost');instance.returnMap.put('GRID_BD',true);`;
        }
        expect(validateApplication(f.definition)).toEqual([]);
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'r22-candidates-')));
        const id = store.create({ name: f.document.name }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
        const create = (table: string, values: RecordValues) =>
          store.writeApplicationRecord(id, table + '_CRUD', 'create', {
            definitionRevision: 1,
            values,
          });
        create(f.header.id, { ...f.key, TITLE: 'original header' });
        create(f.dictionary.id, { STATE: 'Y', DESCRIPTION: 'grid alias' });
        for (const row of f.candidates) create(f.source.id, row);
        if (nonempty) for (const row of f.lines) create(f.detail.id, row);
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        const raw = () => ({
          rows: f.document.tables.map((table) =>
            db.prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, table.id))).all(),
          ),
          history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
          versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
        });
        const reply = (state: ExecutionState, payload: object) =>
          store.replyExecution(
            id,
            state.id,
            { stepId: state.pending!.stepId, values: {}, cancel: false, ...payload },
            'owner',
          );
        try {
          let state = await store.startExecution(
            id,
            f.edit.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
            'owner',
          );
          const snapshot = dialog(state).snapshot;
          const request = {
            key: f.key,
            revision: snapshot.revision,
            definitionRevision: 1,
            header: {},
            rows: snapshot.rows.map((row) => ({
              operation: 'update' as const,
              key: row.key,
              revision: row.revision,
              values: {},
            })),
          };
          const before = raw();
          // Two searches use independent query scopes, not the last actual detail row's identity.
          for (let search = 0; search < 2; search++) {
            state = await reply(state, {
              action: 'aggregateAddition',
              aggregateAddition: {
                key: f.key,
                revision: snapshot.revision,
                action: 'list',
                draft: { header: {}, rows: request.rows },
                query: { search: '', offset: 0, direction: 'asc' },
              },
            });
            const addition = dialog(state).snapshot.rowAddition!;
            expect(addition.candidates).toHaveLength(sameTable ? 2 : 3);
            state = await reply(state, {
              action: 'aggregateAddition',
              aggregateAddition: {
                key: f.key,
                revision: snapshot.revision,
                action: 'cancel',
                offerId: addition.offerId,
              },
            });
            expect(dialog(state).snapshot.rowAddition?.offerId).toBeUndefined();
            expect(raw()).toEqual(before);
          }
          state = await reply(state, { action: 'delete', aggregate: request });
          expect(state.pending!.dialog.kind).toBe('option');
          state = await reply(state, { choice: 1 });
          expect(dialog(state).message).toContain('取り消し');
          expect(raw()).toEqual(before);
          state = await reply(state, { action: 'delete', aggregate: request });
          state = await reply(state, { choice: 0 });
          if (nonempty) {
            // BD must succeed with the original grid objects, then the genuine parent reference vetoes.
            expect(dialog(state).message).toContain('参照され');
            expect(raw()).toEqual(before);
            state = await reply(state, { cancel: true });
          } else {
            expect(state.status, JSON.stringify(state)).toBe('completed');
            const after = raw();
            expect(after.rows).toEqual(before.rows.map((rows, index) => (index === 0 ? [] : rows)));
            expect(after.history.slice(0, -1)).toEqual(before.history);
            expect(after.history.at(-1)).toMatchObject({
              function_id: f.edit.id,
              operation: 'delete',
            });
            expect(after.versions.filter((row) => row.table_id !== f.header.id)).toEqual(
              before.versions.filter((row) => row.table_id !== f.header.id),
            );
            expect(after.versions).toHaveLength(before.versions.length);
            expect(after.versions.filter((row) => row.table_id === f.header.id)).not.toEqual(
              before.versions.filter((row) => row.table_id === f.header.id),
            );
          }
          expect(state.result?.GRID_BD).toBe(true);
          if (!sameTable) expect(state.result?.QUERY_RAN).toBe(true);
          expect(state.result?.RETURN_CODE).toBe(nonempty ? '21' : '30');
        } finally {
          db.close();
        }
      });
