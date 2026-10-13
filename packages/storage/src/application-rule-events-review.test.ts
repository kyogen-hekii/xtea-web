import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  type AggregateDialog,
  type AggregateWrite,
  type AppAggregate,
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
  const definition = headerDetailFixture('EventReview');
  const document = definition.documents[0]!;
  const header = document.tables[0]!;
  const detail = document.tables[1]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  detail.references.push({
    ...structuredClone(detail.references[0]!),
    id: 'second',
    alias: 'second',
  });
  header.references.push({
    id: 'self',
    alias: 'self',
    target: header.id,
    fields: ['TENANT', 'CODE'],
    targetFields: ['TENANT', 'CODE'],
    displayFields: ['TITLE'],
    enforce: false,
    attributes: { Optional: 'T' },
  });
  header.fields.push({ ...newField('TRACE', 'Trace'), virtual: true });
  detail.fields.push({ ...newField('TRACE', 'Trace'), virtual: true });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-event-review-')));
  const id = store.create({ name: 'S02 review' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  const key = { TENANT: '2026', CODE: 'A' };
  store.writeApplicationRecord(id, 'EventReview_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { ...key, TITLE: 'before' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, 'EventReview_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before ' + seq },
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
  const start = () =>
    store.startExecution(
      id,
      fn.id,
      { requestId: randomUUID(), definitionRevision: 2, parameters: key },
      'owner',
    );
  const reply = (state: ExecutionState, aggregate: AggregateWrite, action: 'check' | 'save') =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, aggregate, action },
      'owner',
    );
  return { definition, document, header, detail, fn, store, id, key, apply, raw, start, reply };
}
function offer(state: ExecutionState): AggregateDialog {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending!.dialog.kind).toBe('aggregate');
  return state.pending!.dialog as AggregateDialog;
}
function input(snapshot: AppAggregate): AggregateWrite {
  return {
    key: snapshot.header.key,
    definitionRevision: snapshot.definitionRevision,
    revision: snapshot.revision,
    header: { TITLE: 'reject' },
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

// Source: XF310:1280–1397/1630–1656/8219–8238/9048–9076.
// A phase group counts its final errors; subsequent groups cannot erase that count.
for (const retained of [false, true])
  for (const target of ['header', 'update', 'create', 'delete'] as const)
    for (const phaseKind of [
      'primary',
      'reference-before',
      'reference-after',
      'same-phase',
    ] as const)
      test(`S02-RV01 ${retained ? 'retained' : 'sync'} ${target}/${phaseKind}: phase veto, CHECK/save invariance and corrected retry`, async () => {
        const f = setup();
        const event = target === 'create' ? 'BC' : target === 'delete' ? 'BD' : 'BU';
        const rules = target === 'header' ? f.fn.scripts : f.fn.details[0]!.scripts;
        const alias = target === 'header' ? 'self' : 'project';
        const phase =
          phaseKind === 'reference-before'
            ? `BR(${alias})`
            : phaseKind === 'reference-after'
              ? `AR(${alias})`
              : 'BR()';
        const field = target === 'header' ? 'EventReview_PROJECT_TITLE' : 'EventReview_TASK_LABEL';
        rules.push(
          script(
            'veto',
            event,
            phase,
            `if(EventReview_PROJECT_TITLE.value==='reject') ${field}.setError('phase veto');`,
          ),
        );
        rules.push(
          script(
            'clear',
            event,
            phaseKind === 'same-phase' ? phase : 'AR()',
            `${field}.setError(false);`,
          ),
        );
        f.fn.scripts.push(
          script(
            'header-summary',
            'BU',
            'AS()',
            `EventReview_PROJECT_TRACE.value='header summary';`,
          ),
        );
        if (phaseKind !== 'same-phase')
          f.fn.details[0]!.scripts.push(
            script(
              'detail-summary-boundary',
              'BU,BC',
              'AS()',
              `if(EventReview_PROJECT_TITLE.value==='reject') throw Error('detail AS escaped veto');`,
            ),
          );
        f.apply();
        const baseline = f.raw();
        let state = retained ? await f.start() : undefined;
        const snapshot = state
          ? offer(state).snapshot
          : f.store.applicationAggregate(f.id, f.fn.id, f.key);
        const request = input(snapshot);
        if (target === 'create')
          request.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'new' } });
        if (target === 'delete') request.rows[0]!.operation = 'delete';
        for (const action of ['check', 'save'] as const) {
          if (state) {
            state = await f.reply(state, request, action);
            if (phaseKind === 'same-phase' && action === 'save')
              expect(state.status, state.error).toBe('completed');
            else {
              const dialog = offer(state);
              if (phaseKind !== 'same-phase') expect(dialog.message).toContain('phase veto');
              expect(dialog.snapshot.header.values['EventReview_PROJECT.TRACE']).toBe(
                'header summary',
              );
            }
          } else {
            const write = () =>
              action === 'check'
                ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
                : f.store.writeApplicationAggregate(f.id, f.fn.id, request);
            if (phaseKind === 'same-phase') write();
            else expect(write).toThrow('phase veto');
          }
          if (action === 'check' || phaseKind !== 'same-phase') expect(f.raw()).toEqual(baseline);
        }
        if (phaseKind !== 'same-phase') {
          request.header = { TITLE: 'corrected' };
          if (state) {
            state = await f.reply(state, request, 'check');
            expect(offer(state).message).toContain('まだ保存していません');
            expect(f.raw()).toEqual(baseline);
            state = await f.reply(state, request, 'save');
            expect(state.status, state.error).toBe('completed');
          } else {
            expect(
              f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true),
            ).toEqual({ checked: true });
            expect(f.raw()).toEqual(baseline);
            expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
          }
          expect(f.raw().header[0]!.TITLE).toBe('corrected');
        }
      });

for (const retained of [false, true])
  test(`S02-RV01 ${retained ? 'retained' : 'sync'}: missing required reference count cannot be erased by terminal key/error correction`, async () => {
    const f = setup();
    f.fn.details[0]!.scripts.push(
      script(
        'missing',
        'BU',
        'BR(project)',
        "if(EventReview_PROJECT_TITLE.value==='reject') EventReview_TASK_OWNER.value='missing';",
      ),
      script(
        'correct-key',
        'BU',
        'AR()',
        "EventReview_TASK_OWNER.value='A';EventReview_TASK_YEAR.setError(false);EventReview_TASK_OWNER.setError(false);",
      ),
    );
    f.apply();
    const baseline = f.raw();
    let state = retained ? await f.start() : undefined;
    const snapshot = state
      ? offer(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = input(snapshot);
    for (const action of ['check', 'save'] as const) {
      if (state) {
        state = await f.reply(state, request, action);
        expect(offer(state).message).toContain('見つかりません');
      } else {
        const write = () =>
          action === 'check'
            ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
            : f.store.writeApplicationAggregate(f.id, f.fn.id, request);
        expect(write).toThrow('見つかりません');
      }
      expect(f.raw()).toEqual(baseline);
    }
    request.header = { TITLE: 'corrected' };
    if (state) {
      state = await f.reply(state, request, 'save');
      expect(state.status, state.error).toBe('completed');
    } else expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
  });

// Source: XF310:1028–1035/1579/1640–1646/1707–1744/3640–3647.
for (const retained of [false, true])
  for (const lookup of [false, true])
    test(`S02-RV02 ${retained ? 'retained' : 'sync'} ${lookup ? 'lookup' : 'direct'}: normal header AS/AU retain final detail and multiple aliases`, async () => {
      const f = setup();
      const bindings = lookup
        ? `var row=instance.getFieldObjectByID('${f.detail.id}','LABEL'),seq=instance.getFieldObjectByID('${f.detail.id}','SEQ'),one=instance.getFieldObjectByID('project','TITLE'),two=instance.getFieldObjectByID('second','TITLE');`
        : 'var row=EventReview_TASK_LABEL,seq=EventReview_TASK_SEQ,one=project_TITLE,two=second_TITLE;';
      const check = `${bindings}if(!row || !one || !two || seq.value!==2) throw Error('missing final detail/aliases');if(row.oldValue!=='before 2' || one.oldValue!=='before' || two.oldValue!=='before') throw Error('snapshot changed');if(EventReview_PROJECT_TITLE!==instance.getVariant('header')) throw Error('header identity changed');`;
      f.fn.scripts.push(
        script(
          'identity',
          'AR,BU',
          'BR()',
          "instance.setVariant('header',EventReview_PROJECT_TITLE);",
        ),
      );
      f.fn.scripts.push(
        script(
          'initial-summary',
          'AR',
          'AS()',
          check +
            "row.value='read summary';instance.setVariant('row',row);instance.setVariant('one',one);instance.setVariant('two',two);" +
            (retained
              ? "var d=session.getOptionDialog();d.addOption('Continue');d.request('Header summary wait');" +
                check
              : ''),
        ),
      );
      f.fn.scripts.push(
        script(
          'write-summary',
          'BU',
          'AS()',
          check +
            "if(instance.getVariant('row')!==row || instance.getVariant('one')!==one || instance.getVariant('two')!==two) throw Error('context identity changed');row.value='write summary';one.value='alias summary';EventReview_PROJECT_TRACE.value='header summary';",
        ),
      );
      f.fn.scripts.push(
        script(
          'after-header',
          'AU',
          '',
          check +
            "if(row!==instance.getVariant('row') || row.value!=='write summary' || one.value!=='alias summary') throw Error('AU lost summary changes');row.value='after header';instance.returnMap.put('BOUND',true);",
        ),
      );
      // Initial composite AS requests BU as well; only exercise the write summary on CHECK/save.
      f.fn.scripts[2]!.text = "if(instance.getVariant('writing')) {" + f.fn.scripts[2]!.text + '}';
      f.fn.scripts.push(
        script(
          'write-mode',
          'BU',
          'AR()',
          "if(EventReview_PROJECT_TITLE.value==='changed') instance.setVariant('writing',true);",
        ),
      );
      f.apply();
      let state = retained ? await f.start() : undefined;
      if (state) {
        expect(state.pending!.dialog.kind).toBe('option');
        const answer = { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 };
        state = await f.store.replyExecution(f.id, state.id, answer, 'owner');
        expect(await f.store.replyExecution(f.id, state.id, answer, 'owner')).toEqual(state);
      }
      const snapshot = state
        ? offer(state).snapshot
        : f.store.applicationAggregate(f.id, f.fn.id, f.key);
      expect(snapshot.rows[1]!.values[f.detail.id + '.LABEL']).toBe('read summary');
      const request = input(snapshot);
      request.header = { TITLE: 'changed' };
      const baseline = f.raw();
      if (state) {
        state = await f.reply(state, request, 'check');
        expect(offer(state).snapshot.rows[1]!.values[f.detail.id + '.LABEL']).toBe('write summary');
        expect(f.raw()).toEqual(baseline);
        state = await f.reply(state, request, 'save');
        expect(state.status, state.error).toBe('completed');
        expect(state.result!.BOUND).toBe(true);
      } else {
        f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true);
        expect(f.raw()).toEqual(baseline);
        expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
      }
      expect(f.raw().detail[1]!.LABEL).toBe('write summary'); // AU is after persistence, not a second write.
    });

for (const retained of [false, true])
  test(`S02-RV02 ${retained ? 'retained' : 'sync'}: empty detail summary exposes stable initialized objects without row events`, async () => {
    const f = setup();
    for (const seq of ['1', '2']) {
      const row = f.store.applicationRecord(f.id, 'EventReview_TASK_EDIT', {
        YEAR: '2026',
        OWNER: 'A',
        SEQ: seq,
      });
      f.store.writeApplicationRecord(f.id, 'EventReview_TASK_EDIT', 'delete', {
        definitionRevision: 1,
        key: row.key,
        revision: row.revision,
        values: {},
      });
    }
    f.fn.details[0]!.scripts.push(
      script(
        'no-row-events',
        'BR,AR,BU,BC',
        'BR()',
        "throw Error('empty collection ran row phase');",
      ),
    );
    f.fn.scripts.push(
      script(
        'empty-context',
        'AR,BU,AU',
        'AS()',
        "var row=instance.getFieldObjectByID('EventReview_TASK','LABEL'),one=instance.getFieldObjectByID('project','TITLE'),two=instance.getFieldObjectByID('second','TITLE');if(!row || row!==EventReview_TASK_LABEL || !one || !two) throw Error('empty bindings missing');var old=instance.getVariant('emptyRow');if(old && old!==row) throw Error('empty identity changed');instance.setVariant('emptyRow',row);",
      ),
    );
    f.fn.scripts.push(
      script(
        'empty-after',
        'AU',
        '',
        "if(instance.getFieldObjectByID('EventReview_TASK','LABEL')!==instance.getVariant('emptyRow')) throw Error('empty AU lost identity');",
      ),
    );
    f.apply();
    let state = retained ? await f.start() : undefined;
    const snapshot = state
      ? offer(state).snapshot
      : f.store.applicationAggregate(f.id, f.fn.id, f.key);
    const request = input(snapshot);
    request.header = { TITLE: 'changed' };
    const baseline = f.raw();
    if (state) {
      state = await f.reply(state, request, 'check');
      offer(state);
      expect(f.raw()).toEqual(baseline);
      state = await f.reply(state, request, 'save');
      expect(state.status, state.error).toBe('completed');
    } else {
      f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true);
      expect(f.raw()).toEqual(baseline);
      expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
    }
    expect(f.raw().detail).toHaveLength(0);
  });

// XF310:1501–1579 leaves the last SQL-read row active for initial header AS.
// Nonphysical display ordering happens afterwards (:1581–1590); physical
// ordering is already applied by the source cursor (:8732–8760).
for (const retained of [false, true])
  for (const order of ['virtual', 'reference', 'physical'] as const)
    for (const lookup of [false, true])
      test(`S02-RV02 ${retained ? 'retained' : 'sync'} ${order}/${lookup ? 'lookup' : 'direct'}: initial AS retains read order, CHECK/AU retain display order`, async () => {
        const f = setup();
        const detail = f.fn.details[0]!;
        detail.attributes.OrderBy =
          order === 'virtual'
            ? f.detail.id + '.TRACE'
            : order === 'reference'
              ? 'project.TITLE'
              : f.detail.id + '.SEQ(D)';
        detail.scripts.push(
          script(
            'read-order',
            'AR',
            'AR()',
            "EventReview_TASK_TRACE.value=String(3-EventReview_TASK_SEQ.value);instance.setVariant('lastRead',EventReview_TASK_SEQ.value);instance.setVariant('readLog',(instance.getVariant('readLog')||'')+EventReview_TASK_SEQ.value+'|');",
          ),
          script(
            'reference-order',
            'AR',
            'AR(project)',
            'project_TITLE.value=String(3-EventReview_TASK_SEQ.value);',
          ),
        );
        const bindings = lookup
          ? `var row=instance.getFieldObjectByID('${f.detail.id}','LABEL'),seq=instance.getFieldObjectByID('${f.detail.id}','SEQ'),one=instance.getFieldObjectByID('project','TITLE'),two=instance.getFieldObjectByID('second','TITLE');`
          : 'var row=EventReview_TASK_LABEL,seq=EventReview_TASK_SEQ,one=project_TITLE,two=second_TITLE;';
        const readCheck = `${bindings}if(!row || !seq || !one || !two || seq.value!==instance.getVariant('lastRead')) throw Error('AS bound display tail instead of read tail');if(row.oldValue!=='before '+seq.value || one.oldValue!=='before' || two.oldValue!=='before') throw Error('read snapshots lost');`;
        f.fn.scripts.push(
          script(
            'read-tail',
            'AR',
            'AS()',
            readCheck +
              "instance.setVariant('readSummaryCount',Number(instance.getVariant('readSummaryCount')||0)+1);row.value='read summary';row.setError('read-tail marker');EventReview_TASK_TRACE.value='9';EventReview_PROJECT_TRACE.value=instance.getVariant('readLog')+'AS:'+seq.value;" +
              (retained
                ? "var d=session.getOptionDialog();d.addOption('Continue');d.request('Read-tail summary wait');" +
                  readCheck +
                  "if(instance.getVariant('readSummaryCount')!==1) throw Error('AS replayed');"
                : ''),
          ),
          script(
            'write-tail',
            'BU',
            'AS()',
            "if(EventReview_PROJECT_TITLE.value==='changed') {" +
              bindings +
              "if(seq.value!==1) throw Error('write AS lost display tail');row.value='write summary';instance.setVariant('writeTail',row);}",
          ),
          script(
            'after-tail',
            'AU',
            '',
            bindings +
              "if(seq.value!==1 || row!==instance.getVariant('writeTail') || row.value!=='write summary') throw Error('AU lost display tail');instance.returnMap.put('BOUND',true);",
          ),
        );
        f.apply();
        const baseline = f.raw();
        let state = retained ? await f.start() : undefined;
        if (state) {
          expect(state.pending!.dialog.kind, state.error).toBe('option');
          const answer = { stepId: state.pending!.stepId, cancel: false, values: {}, choice: 0 };
          state = await f.store.replyExecution(f.id, state.id, answer, 'owner');
          expect(await f.store.replyExecution(f.id, state.id, answer, 'owner')).toEqual(state);
        }
        const snapshot = state
          ? offer(state).snapshot
          : f.store.applicationAggregate(f.id, f.fn.id, f.key);
        // Header summary assignments cannot change the already captured display order.
        expect(snapshot.rows.map((row) => row.key.SEQ)).toEqual(['2', '1']);
        const readTail = order === 'physical' ? '1' : '2';
        expect(snapshot.header.values[f.header.id + '.TRACE']).toBe(
          order === 'physical' ? '2|1|AS:1' : '1|2|AS:2',
        );
        for (const row of snapshot.rows) {
          expect(row.values[f.detail.id + '.LABEL']).toBe(
            row.key.SEQ === readTail ? 'read summary' : 'before ' + row.key.SEQ,
          );
          expect(row.fieldStates?.[f.detail.id + '.LABEL']?.error).toBe(
            row.key.SEQ === readTail ? 'read-tail marker' : '',
          );
        }
        expect(f.raw()).toEqual(baseline);
        const request = input(snapshot);
        request.header = { TITLE: 'changed' };
        if (state) {
          state = await f.reply(state, request, 'check');
          expect(offer(state).snapshot.rows[1]!.values[f.detail.id + '.LABEL']).toBe(
            'write summary',
          );
          expect(f.raw()).toEqual(baseline);
          state = await f.reply(state, request, 'save');
          expect(state.status, state.error).toBe('completed');
          expect(state.result!.BOUND).toBe(true);
        } else {
          expect(
            f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true),
          ).toEqual({ checked: true });
          expect(f.raw()).toEqual(baseline);
          expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
        }
        expect(f.raw().detail[0]!.LABEL).toBe('write summary');
      });

// XF310:2176 calls fetchDetailReferRecords("BD", false, ...). Missing-reference
// rejection is conditional on toBeChecked (:1384–1387), independently of script
// error counts (:9048–9076). BU/BC normal CHECK/save rows still request checked
// references (:6792–6828); initial/just-added previews have a separate contract.
for (const retained of [false, true])
  for (const event of ['BU', 'BC', 'BD'] as const)
    for (const missing of ['nonexistent', 'empty'] as const)
      for (const scriptVeto of event === 'BD' ? [false, true] : [false])
        test(`S02-RV03 ${retained ? 'retained' : 'sync'} ${event}/${missing}/${scriptVeto ? 'veto' : 'allow'}: missing-reference policy is separate from script veto counts`, async () => {
          const f = setup();
          const rejects = event !== 'BD' || scriptVeto;
          const targetSeq = event === 'BC' ? 3 : 1;
          const target = `EventReview_PROJECT_TITLE.value==='reject' && EventReview_TASK_SEQ.value===${targetSeq}`;
          // XF310:6809–6811 resets BU/BC current references before BR(), unlike BD.
          // A miss preserves that phase's current values, never resetting oldValue.
          const retainedAliases =
            event !== 'BD'
              ? "if(!project_TITLE.isNull() || !second_TITLE.isNull()) throw Error('BU/BC miss borrowed alias');"
              : "if(project_TITLE.value!=='before' || second_TITLE.value!=='before') throw Error('miss cleared retained alias');";
          const oldAliases =
            event === 'BC'
              ? "if(project_TITLE.oldValue!=='' || second_TITLE.oldValue!=='') throw Error('fresh BC alias oldValue changed');"
              : "if(project_TITLE.oldValue!=='before' || second_TITLE.oldValue!=='before') throw Error('alias oldValue changed');";
          f.fn.details[0]!.scripts.push(
            script(
              'temporary-missing',
              event,
              'BR(project)',
              `if(${target}) {EventReview_TASK_TRACE.value='BR|';EventReview_TASK_OWNER.value='${missing === 'empty' ? '' : 'missing'}';${missing === 'empty' ? "EventReview_TASK_YEAR.value='';" : ''}${scriptVeto ? "EventReview_TASK_LABEL.setError('script veto');" : ''}}`,
            ),
            script(
              'must-not-read-missing',
              event,
              'AR(project)',
              `if(${target}) throw Error('missing reference ran AR(alias)');`,
            ),
            script(
              'restore-key',
              event,
              'AR()',
              `if(${target}) {${retainedAliases}${oldAliases}EventReview_TASK_YEAR.value=2026;EventReview_TASK_OWNER.value='A';EventReview_TASK_YEAR.setError(false);EventReview_TASK_OWNER.setError(false);EventReview_TASK_LABEL.setError(false);EventReview_TASK_TRACE.value+='AR|';}`,
            ),
            script(
              'after-write',
              event === 'BC' ? 'AC' : event === 'BD' ? 'AD' : 'AU',
              '',
              `if(${target}) {if(EventReview_TASK_TRACE.value!=='BR|AR|') throw Error('lost/repeated reference phases');instance.returnMap.put('AFTER',true);}`,
            ),
          );
          f.apply();
          const baseline = f.raw();
          let state = retained ? await f.start() : undefined;
          const snapshot = state
            ? offer(state).snapshot
            : f.store.applicationAggregate(f.id, f.fn.id, f.key);
          const request = input(snapshot);
          if (event === 'BC')
            request.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'new' } });
          if (event === 'BD') request.rows[0]!.operation = 'delete';
          for (const action of ['check', 'save'] as const) {
            if (state) {
              state = await f.reply(state, request, action);
              if (!rejects && action === 'save') {
                expect(state.status, state.error).toBe('completed');
                expect(state.result!.AFTER).toBe(true);
              } else {
                const dialog = offer(state);
                expect(dialog.message).toContain(
                  scriptVeto ? 'script veto' : rejects ? '見つかりません' : 'まだ保存していません',
                );
              }
            } else {
              const write = () =>
                action === 'check'
                  ? f.store.writeApplicationAggregate(f.id, f.fn.id, request, undefined, true)
                  : f.store.writeApplicationAggregate(f.id, f.fn.id, request);
              if (!rejects)
                expect(write()).toMatchObject(
                  action === 'check' ? { checked: true } : { updated: true },
                );
              else expect(write).toThrow(scriptVeto ? 'script veto' : '見つかりません');
            }
            if (action === 'check' || rejects) expect(f.raw()).toEqual(baseline);
          }
          if (rejects) {
            request.header = { TITLE: 'corrected' };
            if (state) {
              state = await f.reply(state, request, 'save');
              expect(state.status, state.error).toBe('completed');
            } else
              expect(f.store.writeApplicationAggregate(f.id, f.fn.id, request).updated).toBe(true);
          }
          expect(f.raw().detail.map((row) => String(row.SEQ))).toEqual(
            event === 'BD' ? ['2'] : event === 'BC' ? ['1', '2', '3'] : ['1', '2'],
          );
        });
