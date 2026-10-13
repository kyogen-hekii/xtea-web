import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  type AggregateDialog,
  type AggregateWrite,
  type ExecutionReply,
  type ExecutionState,
  type ModelScript,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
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
function setup() {
  const definition = headerDetailFixture('ReferenceCheck');
  const document = definition.documents[0]!;
  const header = document.tables[0]!;
  const detail = document.tables[1]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  header.fields.push({ ...newField('TRACE', 'Trace'), virtual: true });
  detail.references.push({
    ...structuredClone(detail.references[0]!),
    id: 'second',
    alias: 'second',
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-reference-check-')));
  const id = store.create({ name: 'S02 reference check' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const key = { TENANT: '2026', CODE: 'A' };
  store.writeApplicationRecord(id, 'ReferenceCheck_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { ...key, TITLE: 'before' },
  });
  store.writeApplicationRecord(id, 'ReferenceCheck_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'before row' },
  });
  const apply = () => {
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, document.id);
  };
  const raw = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return {
        header: db
          .prepare('SELECT * FROM ' + quote(physicalTable(db, document.id, header.id)))
          .all(),
        detail: db
          .prepare(
            'SELECT * FROM ' + quote(physicalTable(db, document.id, detail.id)) + ' ORDER BY SEQ',
          )
          .all(),
        audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      };
    } finally {
      db.close();
    }
  };
  const reply = (state: ExecutionState, reply: Omit<ExecutionReply, 'stepId'>) =>
    store.replyExecution(id, state.id, { stepId: state.pending!.stepId, ...reply }, 'owner');
  const start = () =>
    store.startExecution(
      id,
      fn.id,
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: key,
      },
      'owner',
    );
  return { definition, document, header, detail, fn, store, id, key, apply, raw, reply, start };
}
function offer(state: ExecutionState): AggregateDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind, state.error).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}

// XF310:1639–1640/6792–6817 resets non-detail current columns before BU/BC,
// even after a successful new-row BC preview. BD and initial AR,BU do not reset.
for (const retained of [false, true])
  for (const create of [false, true])
    for (const optional of [false, true])
      test(`S02-B34-RV02 ${retained ? 'retained' : 'sync'} ${create ? 'previewed BC' : 'BU'} ${optional ? 'optional' : 'required'}: CHECK/save initialize references, preserve old/header objects and never save stale calculations`, async () => {
        const f = setup();
        f.detail.references[1]!.attributes.Optional = optional ? 'T' : '';
        const seq = create ? 2 : 1;
        const event = create ? 'BC' : 'BU';
        const active = `ReferenceCheck_TASK_SEQ.value===${seq} && ReferenceCheck_PROJECT_TITLE.value==='changed'`;
        const identity =
          "if(instance.getFieldObjectByID('second','TITLE')!==second_TITLE || instance.getFieldObjectByID('project','TITLE')!==project_TITLE || instance.getFieldObjectByID('ReferenceCheck_PROJECT','TITLE')!==ReferenceCheck_PROJECT_TITLE || instance.getVariant('alias'+ReferenceCheck_TASK_SEQ.value)!==second_TITLE || instance.getVariant('header'+ReferenceCheck_TASK_SEQ.value)!==ReferenceCheck_PROJECT_TITLE) throw Error('lost reference/header identity');";
        const header =
          "if(ReferenceCheck_PROJECT_TITLE.value!=='changed' || ReferenceCheck_PROJECT_TITLE.oldValue!=='before' || ReferenceCheck_PROJECT_TRACE.value!=='header marker' || ReferenceCheck_PROJECT_TITLE.isEditable()) throw Error('reset shared header');";
        const old =
          "if(second_TITLE.oldValue!=='before' || second_TENANT.oldValue!==instance.getVariant('oldTenant'+ReferenceCheck_TASK_SEQ.value)) throw Error('reset alias oldValue');";
        f.fn.scripts.push(
          script(
            'header-state',
            'BU',
            'AR()',
            "ReferenceCheck_PROJECT_TRACE.value='header marker';if(ReferenceCheck_PROJECT_TITLE.value==='changed') ReferenceCheck_PROJECT_TITLE.setEditable(false);",
          ),
        );
        f.fn.details[0]!.scripts.push(
          script(
            'remember',
            'AR,BC',
            'AR(second)',
            "second_TRACE.value='read marker';instance.setVariant('alias'+ReferenceCheck_TASK_SEQ.value,second_TITLE);instance.setVariant('oldTenant'+ReferenceCheck_TASK_SEQ.value,second_TENANT.oldValue);instance.setVariant('header'+ReferenceCheck_TASK_SEQ.value,ReferenceCheck_PROJECT_TITLE);",
          ),
          script(
            'cleared-before-primary',
            event,
            'BR()',
            `if(${active}) {${identity}${header}${old}if(!project_TITLE.isNull() || !second_TITLE.isNull() || !second_TRACE.isNull() || second_TENANT.value!==0 || !second_TENANT.isNull() || second_CODE.value!=='') throw Error('stale reference at BR()');if(ReferenceCheck_TASK_LABEL.oldValue!==${JSON.stringify(create ? '' : 'before row')}) throw Error('reset physical oldValue');}`,
          ),
          script(
            'missing',
            event,
            'BR(second)',
            `if(${active}) {${identity}${header}${old}if(project_TITLE.value!=='before' || !second_TITLE.isNull()) throw Error('incorrect reference order/reset');ReferenceCheck_TASK_OWNER.value='missing';}`,
          ),
          script(
            'missing-must-skip',
            event,
            'AR(second)',
            `if(${active}) throw Error('missing alias dispatched AR');`,
          ),
          script(
            'calculate-and-repair',
            event,
            'AR()',
            `if(${active}) {${identity}${header}${old}if(!second_TITLE.isNull() || !second_TRACE.isNull() || second_TENANT.value!==0 || !second_TENANT.isNull()) throw Error('miss kept stale reference');ReferenceCheck_TASK_COST.value=second_TITLE.isNull()?7:99;ReferenceCheck_TASK_OWNER.value='A';ReferenceCheck_TASK_OWNER.setError(false);instance.setVariant('cycles',(instance.getVariant('cycles')||0)+1);${retained ? "if(!instance.getVariant('waited')) {instance.setVariant('waited',true);var d=session.getOptionDialog();d.addOption('Continue');d.request('Reference check wait');}" + identity + header + old + "if(!second_TITLE.isNull()) throw Error('wait reset reference again');" : ''}}`,
          ),
          script(
            'summary',
            event,
            'AS()',
            `if(${active}) {${identity}${header}${old}if(!second_TITLE.isNull() || ReferenceCheck_TASK_COST.value!==7) throw Error('summary kept stale calculation');}`,
          ),
          script(
            'after',
            create ? 'AC' : 'AU',
            '',
            `if(${active}) {${identity}${header}${old}if(!second_TITLE.isNull() || ReferenceCheck_TASK_COST.value!==7) throw Error('after kept stale calculation');instance.returnMap.put('CYCLES',instance.getVariant('cycles'));}`,
          ),
        );
        f.apply();
        const baseline = f.raw();
        let state = retained ? await f.start() : undefined;
        const snapshot = state
          ? offer(state).snapshot
          : f.store.applicationAggregate(f.id, f.fn.id, f.key);
        expect(snapshot.rows[0]!.values['second.TITLE']).toBe('before');
        expect(snapshot.rows[0]!.values['second.TRACE']).toBe('read marker');
        const request: AggregateWrite = {
          key: snapshot.header.key,
          definitionRevision: snapshot.definitionRevision,
          revision: snapshot.revision,
          header: {},
          rows: snapshot.rows.map((row) => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: {},
          })),
        };
        if (create) {
          const rowId = randomUUID();
          request.rows.push({ operation: 'create', rowId, values: { SEQ: '2', LABEL: 'new' } });
          let preview;
          if (state) {
            state = await f.reply(state, {
              cancel: false,
              values: {},
              action: 'aggregateRow',
              aggregate: request,
              row: { rowId, version: 1, values: { SEQ: '2', LABEL: 'new' } },
            });
            preview = offer(state).previews[rowId]!;
          } else
            preview = f.store.previewAggregateRow(f.id, f.fn.id, {
              key: f.key,
              revision: snapshot.revision,
              rowId,
              version: 1,
              values: { SEQ: '2', LABEL: 'new' },
            });
          expect(preview.values['second.TITLE']).toBe('before');
          expect(preview.values['second.TRACE']).toBe('read marker');
          expect(f.raw()).toEqual(baseline);
        }
        request.header = { TITLE: 'changed' };
        for (const action of ['check', 'save'] as const) {
          if (state) {
            state = await f.reply(state, { cancel: false, values: {}, action, aggregate: request });
            if (state.pending?.dialog.kind === 'option') {
              expect(state.pending.dialog.title).toBe('Reference check wait');
              expect(f.raw()).toEqual(baseline);
              const waiting = state;
              state = await f.reply(waiting, { cancel: false, values: {}, choice: 0 });
              expect(await f.reply(waiting, { cancel: false, values: {}, choice: 0 })).toEqual(
                state,
              );
            }
            if (optional && action === 'save') {
              expect(state.status, state.error).toBe('completed');
              expect(state.result!.CYCLES).toBe(2);
            } else {
              const dialog = offer(state);
              expect(dialog.message).toContain(
                optional ? 'まだ保存していません' : '見つかりません',
              );
            }
          } else {
            const write = () =>
              action === 'check'
                ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
                : f.store.writeApplicationAggregate(f.id, f.fn.id, request);
            if (optional)
              expect(write()).toMatchObject(
                action === 'check' ? { checked: true } : { updated: true },
              );
            else expect(write).toThrow('見つかりません');
          }
          if (action === 'check' || !optional) expect(f.raw()).toEqual(baseline);
        }
        if (optional) expect(f.raw().detail.at(-1)!.COST).toBe('7.00');
      });

// Setup-only BC previews preserve their mapped/retained current aliases. The
// countErrors reset belongs to full CHECK/save, not the AddRowList setup stage.
for (const retained of [false, true])
  test(`S02-B34-RV02 ${retained ? 'retained' : 'sync'} re-preview: preserve setup-stage aliases and BR fallback on miss`, async () => {
    const f = setup();
    f.detail.references[1]!.attributes.Optional = 'T';
    f.fn.details[0]!.scripts.push(
      script(
        'entry',
        'BC',
        'BR()',
        "if(instance.getVariant('cell')==='') {if(!project_TITLE.isNull() || !second_TITLE.isNull()) throw Error('new preview borrowed reference');} else if(second_TITLE.value!=='before' || second_TITLE.oldValue!=='before') throw Error('setup-only preview reset reference');",
      ),
      script('remember', 'BC', 'AR(second)', "instance.setVariant('cell',second_TITLE);"),
      script(
        'fallback',
        'BC',
        'BR(second)',
        "if(ReferenceCheck_TASK_LABEL.value==='missing') {if(second_TITLE!==instance.getVariant('cell')) throw Error('preview replaced cell');second_TITLE.value='script fallback';ReferenceCheck_TASK_OWNER.value='missing';}",
      ),
      script(
        'no-read',
        'BC',
        'AR(second)',
        "if(ReferenceCheck_TASK_LABEL.value==='missing') throw Error('miss dispatched AR');",
      ),
      script(
        'repair',
        'BC',
        'AR()',
        "if(ReferenceCheck_TASK_LABEL.value==='missing') {if(second_TITLE.value!=='script fallback' || second_TITLE.oldValue!=='before') throw Error('miss erased fallback/oldValue');ReferenceCheck_TASK_OWNER.value='A';}instance.setVariant('previews',(instance.getVariant('previews')||0)+1);ReferenceCheck_TASK_COST.value=instance.getVariant('previews');",
      ),
    );
    f.apply();
    const baseline = f.raw();
    let state = retained ? await f.start() : undefined;
    const snapshot = state
      ? offer(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const rowId = randomUUID();
    const request: AggregateWrite = {
      key: snapshot.header.key,
      definitionRevision: snapshot.definitionRevision,
      revision: snapshot.revision,
      header: {},
      rows: [
        ...snapshot.rows.map((row) => ({
          operation: 'update' as const,
          key: row.key,
          revision: row.revision,
          values: {},
        })),
        { operation: 'create', rowId, values: { SEQ: '2', LABEL: 'new' } },
      ],
    };
    for (const version of [1, 2, 2]) {
      const values = { SEQ: '2', LABEL: version === 1 ? 'new' : 'missing' };
      request.rows.at(-1)!.values = values;
      let preview;
      if (state) {
        state = await f.reply(state, {
          cancel: false,
          values: {},
          action: 'aggregateRow',
          aggregate: request,
          row: { rowId, version, values },
        });
        preview = offer(state).previews[rowId]!;
      } else
        preview = f.store.previewAggregateRow(f.id, f.fn.id, {
          key: f.key,
          revision: snapshot.revision,
          rowId,
          version,
          values,
        });
      expect(preview.values['second.TITLE']).toBe(version === 1 ? 'before' : 'script fallback');
      expect(preview.values['ReferenceCheck_TASK.COST']).toBe(String(version));
      expect(f.raw()).toEqual(baseline);
    }
  });
