import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { instanceReferenceAggregateFixture } from '../../../tests/fixtures/instance-state';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

// XF310:1028–1035 shares header/reference objects with detail bindings;
// :4703–4737 has numeric header getters, while :7722–7760 has STRING detail NULLs.
// :1280–1324/:1630–1656 count reference-phase vetoes even after terminal clearing.
for (const prefix of ['GlueOwners', 'RenamedGlueOwners'])
  for (const retained of [false, true])
    test(`G01 ${prefix}/${retained ? 'retained' : 'sync'}: header reference ownership preserves typed values, controls, identity and phase vetoes`, async () => {
      const f = instanceReferenceAggregateFixture(prefix);
      const detail = f.document.tables.find((table) => table.id === f.fn.details[0]!.table)!;
      f.reference.fields.find((field) => field.id === 'NUMBER')!.attributes.NoUpdate = 'T';
      detail.fields.push({ ...newField('ROW_REF', 'Row lookup'), type: 'CHAR', size: 8 });
      f.document.functions
        .find((fn) => fn.id === prefix + '_TASK_EDIT')!
        .fields.push({
          source: detail.id + '.ROW_REF',
          caption: 'Row lookup',
          options: '',
          visible: true,
        });
      detail.references.push({
        id: 'rowLookup',
        alias: 'rowLookup',
        target: f.reference.id,
        fields: ['ROW_REF'],
        targetFields: ['CODE'],
        displayFields: ['NUMBER'],
        enforce: false,
        attributes: { Optional: 'T' },
      });
      f.fn.details[0]!.columns.push({
        source: 'rowLookup.NUMBER',
        caption: 'Row number',
        options: '',
        visible: true,
      });
      f.fn.scripts.push(
        script(
          'header-reference-veto',
          'BU',
          'AR(lookup)',
          `if(${f.header.id}_TITLE.value==='phase reject') lookup_NUMBER.setError('header-reference phase veto');`,
        ),
        script(
          'header-reference-controls',
          'BU',
          'AR()',
          `lookup_NUMBER.setError(false);fallback_NUMBER.setWarning('header review');fallback_NUMBER.setEnabled(false);`,
        ),
      );
      f.fn.details[0]!.scripts.push(
        script(
          'preview-header-state',
          'BC',
          'AR()',
          `if(fallback_NUMBER!==instance.getVariant('headerReferences')['fallback.NUMBER'] || fallback_NUMBER.isEditable() || fallback_NUMBER.isEnabled() || fallback_NUMBER.getWarning()!=='header review') throw Error('row preview reset shared header reference');`,
        ),
        script(
          'cross-owner-check',
          'BU',
          'AR()',
          `
          var refs=instance.getVariant('headerReferences');
          for(var alias of ['lookup','fallback']) {
            var cell=instance.getFieldObjectByID(alias,'NUMBER');
            if(cell!==refs[alias+'.NUMBER']) throw Error('header reference identity lost in detail');
            if(typeof cell.value!=='number' || typeof cell.oldValue!=='number' || cell.valueChanged) throw Error('header numeric type/snapshot lost');
            if(cell.isEditable()) throw Error('header NoUpdate lost in detail');
          }
          if(fallback_NUMBER.value!==0 || fallback_NUMBER.oldValue!==0 || fallback_NUMBER.isEnabled() || fallback_NUMBER.getWarning()!=='header review') throw Error('header NULL/control state lost');
          if(rowLookup_NUMBER===refs['fallback.NUMBER'] || rowLookup_NUMBER.value!=='0.0' || rowLookup_NUMBER.oldValue!=='0.0' || rowLookup_NUMBER.valueChanged) throw Error('detail reference NULL origin lost');
          if(${detail.id}_COST.value!=='0.0' || ${detail.id}_COST.oldValue!=='0.0') throw Error('primary detail NULL origin lost');
          `,
        ),
        script(
          'detail-summary-boundary',
          'BU',
          'AS()',
          `if(${f.header.id}_TITLE.value==='phase reject') throw Error('detail AS escaped header reference veto');`,
        ),
      );
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-integration-')));
      const id = store.create({ name: prefix }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      for (const code of ['A', 'B'])
        store.writeApplicationRecord(id, f.referenceEdit.id, 'create', {
          definitionRevision: 1,
          values: {
            CODE: code,
            NAME: 'Lookup ' + code,
            NUMBER: code === 'A' ? '9007199254740993.25' : null,
            NEXT: code === 'A' ? 'B' : null,
          },
        });
      const key = { TENANT: '2026', CODE: 'A' };
      store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { ...key, TITLE: 'before', REF_CODE: 'A' },
      });
      store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row1', ROW_REF: 'B', COST: null },
      });
      const raw = () => {
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          return {
            reference: db
              .prepare(
                'SELECT * FROM ' +
                  quote(physicalTable(db, f.document.id, f.reference.id)) +
                  ' ORDER BY CODE',
              )
              .all(),
            header: db
              .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, f.header.id)))
              .all(),
            detail: db
              .prepare('SELECT * FROM ' + quote(physicalTable(db, f.document.id, detail.id)))
              .all(),
            audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const offer = (state: ExecutionState) => {
        expect(state.status, state.error).toBe('waiting');
        expect(state.pending!.dialog.kind).toBe('aggregate');
        return state.pending!.dialog as AggregateDialog;
      };
      const reply = (
        state: ExecutionState,
        action: 'check' | 'save' | 'aggregateReload',
        aggregate?: AggregateWrite,
      ) =>
        store.replyExecution(
          id,
          state.id,
          { stepId: state.pending!.stepId, cancel: false, values: {}, action, aggregate },
          'owner',
        );
      const baseline = raw();
      let state = retained
        ? await store.startExecution(
            id,
            f.fn.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: key },
            'owner',
          )
        : undefined;
      if (state) {
        offer(state);
        state = await reply(state, 'aggregateReload');
        expect(offer(state).message).toBe('');
      }
      const snapshot = state ? offer(state).snapshot : store.applicationAggregate(id, f.fn.id, key);
      expect(snapshot.header.values['lookup.NUMBER']).toBe('9007199254740993.25');
      expect(snapshot.header.values['fallback.NUMBER']).toBeNull();
      expect(snapshot.rows[0]!.values['rowLookup.NUMBER']).toBeNull();
      expect(snapshot.header.fieldStates!['fallback.NUMBER']).toMatchObject({
        warning: 'header review',
        enabled: false,
        editable: false,
      });
      if (!retained) {
        const rowId = randomUUID();
        for (const version of [1, 2])
          store.previewAggregateRow(id, f.fn.id, {
            key: snapshot.header.key,
            revision: snapshot.revision,
            rowId,
            version,
            values: { SEQ: '2', LABEL: 'preview' },
          });
        expect(raw()).toEqual(baseline);
      }
      const input: AggregateWrite = {
        key: snapshot.header.key,
        revision: snapshot.revision,
        definitionRevision: 1,
        header: { TITLE: 'phase reject' },
        rows: snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      for (const action of ['check', 'save'] as const) {
        if (state) {
          state = await reply(state, action, input);
          expect(offer(state).message).toContain('header-reference phase veto');
        } else {
          expect(() =>
            action === 'check'
              ? store.writeApplicationAggregate(id, f.fn.id, input, undefined, true)
              : store.writeApplicationAggregate(id, f.fn.id, input),
          ).toThrow('header-reference phase veto');
        }
        expect(raw()).toEqual(baseline);
      }
      input.header = { TITLE: 'corrected' };
      if (state) {
        state = await reply(state, 'check', input);
        expect(offer(state).message).toContain('まだ保存していません');
        expect(raw()).toEqual(baseline);
        state = await reply(state, 'save', input);
        expect(state.status, state.error).toBe('completed');
      } else {
        expect(store.writeApplicationAggregate(id, f.fn.id, input, undefined, true)).toEqual({
          checked: true,
        });
        expect(raw()).toEqual(baseline);
        store.writeApplicationAggregate(id, f.fn.id, input);
      }
      const saved = raw();
      expect(saved.reference).toEqual(baseline.reference);
      expect(saved.detail).toEqual(
        baseline.detail.map((row) => ({ ...row, UPDCOUNTER: Number(row.UPDCOUNTER) + 1 })),
      );
      expect(saved.header[0]!.TITLE).toBe('corrected');
    });
