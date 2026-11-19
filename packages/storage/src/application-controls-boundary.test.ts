import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { newFunction, type AggregateDialog, type AggregateWrite } from '@xtea/model';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { numberingFixture } from '../../../tests/fixtures/numbering';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { RuleExecution } from './application-rule-execution';
import { AggregateFrame } from './application-runtime';
import { bindSession, newRuntimeSession, runtimeSession } from './application-session';

for (const nested of [false, true])
  for (const action of ['check', 'aggregateRow', 'save'] as const)
    for (const failure of ['none', 'rule', 'accessor'] as const) {
      if (action === 'save' && failure !== 'rule') continue;
      test(`INT-RV04: ${nested ? 'nested' : 'ordinary'} ${action}/${failure} serializes controls inside SQL/session/numbering boundary`, async () => {
        const f = rowAdditionFixture('ControlsBoundary');
        const { numbers } = numberingFixture('AccessorNumbers');
        f.document.tables.push(numbers);
        f.document.attributes.NumberingTable = numbers.id;
        f.document.functions.push(newFunction(numbers.id + '_CRUD', numbers, 'XF200'));
        const title = f.header.id + '_TITLE';
        f.header.scripts.push({
          id: 'accessor',
          name: '',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `var retainedTitle=${title};var reads=0;var used=0;var probe={};Object.defineProperty(probe,'read',{enumerable:true,get:function(){if(++reads===3){used++;session.setAttribute('AccessorLeak','uncommitted');var op=instance.createTableOperator('Insert','${f.dictionary.id}');op.addValue('STATE','G');op.addValue('DESCRIPTION','getter SQL');op.execute();retainedTitle.setWarning('accessor SQL ran once');${failure === 'accessor' ? "throw Error('accessor rejected');" : ''}}return reads;}});instance.parmMap.put('Probe',probe);`,
        });
        f.detail.scripts.push({
          id: 'acknowledged-rule',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `if(retainedTitle!==${title} || retainedTitle.oldValue!=='before' || probe!==instance.parmMap.get('Probe'))throw Error('identity/oldValue lost');${failure === 'rule' ? "if(!instance.getVariant('rejected')){instance.setVariant('rejected',true);throw Error('rule rejected');}" : ''}`,
        });
        f.header.scripts.push({
          id: 'state-coherence',
          name: '',
          event: 'BU',
          phase: 'BR()',
          attributes: {},
          text: `if(typeof reads!=='undefined' && reads>=3 && (used!==1 || retainedTitle!==${title} || retainedTitle.oldValue!=='before'))throw Error('guest state rewound');`,
        });
        const parent = newFunction('Parent', f.header, 'XF000');
        parent.scripts = [
          {
            id: 'call',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: `instance.callFunction('${f.edit.id}');`,
          },
        ];
        f.document.functions.push(parent);
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-controls-boundary-')));
        const id = store.create({ name: 'Controls boundary' }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
        store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
          definitionRevision: 1,
          values: { ...f.key, TITLE: 'before' },
        });
        store.writeApplicationRecord(id, numbers.id + '_CRUD', 'create', {
          definitionRevision: 1,
          values: {
            IDNUMBER: 'PLAIN',
            NRCURRENT: '8',
            NRNUMDIGIT: '0',
            TXPREFIX: 'P',
            FGWITHCD: '0',
          },
        });
        // Inspect the owning transaction directly, not just another connection's
        // committed snapshot (which would hide the original uncommitted leak).
        let live: DatabaseSync | undefined;
        const parameterMap = RuleExecution.prototype.parameterMap;
        const serialization = vi
          .spyOn(RuleExecution.prototype, 'parameterMap')
          .mockImplementation(function (this: RuleExecution) {
            live = (this as unknown as { db: DatabaseSync }).db;
            return parameterMap.call(this);
          });
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
        const raw = (connection = db) => ({
          header: connection.prepare('SELECT * FROM ' + table(f.header.id)).all(),
          detail: connection.prepare('SELECT * FROM ' + table(f.detail.id)).all(),
          unrelated: connection.prepare('SELECT * FROM ' + table(f.dictionary.id)).all(),
          numbers: connection.prepare('SELECT * FROM ' + table(numbers.id)).all(),
          history: connection.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
          versions: connection
            .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
            .all(),
        });
        const journal = openDatabase(join(store.root, id, 'data.sqlite3.numbers'));
        try {
          let state = await store.startExecution(
            id,
            nested ? parent.id : f.edit.id,
            {
              requestId: randomUUID(),
              definitionRevision: 1,
              parameters: f.key,
            },
            'owner',
          );
          const dialog = (): AggregateDialog => {
            if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
            return state.pending.dialog;
          };
          const reply = async (input: object) =>
            (state = await store.replyExecution(
              id,
              state.id,
              {
                stepId: state.pending!.stepId,
                cancel: false,
                values: {},
                ...input,
              },
              'owner',
            ));
          const original = raw();
          const originalEvents = journal.prepare('SELECT * FROM events ORDER BY sequence').all();
          const rowId = randomUUID();
          const input: AggregateWrite = {
            definitionRevision: 1,
            key: f.key,
            revision: dialog().snapshot.revision,
            offerRevision: dialog().snapshot.offerRevision,
            header: { ...f.key, TITLE: 'before' },
            rows: [
              {
                operation: 'create',
                rowId,
                values: {
                  ...f.key,
                  [f.code]: 'A',
                  [f.version]: '1',
                  LABEL: 'initial',
                  COST: '2.50',
                },
              },
            ],
          };
          const row = { rowId, version: 1, values: input.rows[0]!.values };
          const entries = serialization.mock.calls.length;
          await reply({ action: 'aggregateRowPrepare', aggregate: input, row });
          await reply({ action: 'aggregateRowDiscard', aggregate: input, row });
          expect(serialization.mock.calls).toHaveLength(entries);
          await reply({
            action,
            aggregate: dialog().input,
            ...(action === 'aggregateRow' ? { row: { ...row, version: 2 } } : {}),
          });
          if (failure === 'rule') {
            expect(state.commits).toBe(0);
            if (nested) {
              expect(state.status).toBe('failed');
              expect(state.error).toContain('Call wire: property read');
            } else {
              expect(state).toMatchObject({ status: 'completed', result: { RETURN_CODE: '99' } });
            }
            expect(state.pending).toBeUndefined();
            expect(state.logs.join('\n')).toContain('rule rejected');
            expect(raw()).toEqual(original);
            expect(journal.prepare('SELECT * FROM events ORDER BY sequence').all()).toEqual(
              originalEvents,
            );
            expect(store.activeApplication(id, 'owner').session.attributes.AccessorLeak).toBe(
              'uncommitted',
            );
            return;
          }
          if (action === 'aggregateRow' && failure === 'none') expect(dialog().message).toBe('');
          else
            expect(dialog().message).toContain(
              failure === 'accessor' ? 'accessor rejected' : 'まだ保存していません',
            );
          expect(dialog().snapshot.header.fieldStates![f.header.id + '.TITLE']!.warning).toContain(
            'accessor SQL ran once',
          );
          expect(dialog().input!.rows[0]!.rowId).toBe(rowId);
          expect(raw(live!)).toEqual(original);
          expect(raw()).toEqual(original);
          expect(journal.prepare('SELECT * FROM events ORDER BY sequence').all()).toEqual(
            originalEvents,
          );
          // No rule rejects/cleans the marker SQL: SAVE must really succeed
          // without committing any artifact from the preceding acknowledged turn.
          const saved = await reply({ action: 'save', aggregate: dialog().input });
          if (nested) {
            expect(saved.status, JSON.stringify(saved)).toBe('failed');
            expect(saved.error).toContain('Call wire: property read');
            expect(saved.commits).toBe(0);
            expect(raw()).toEqual(original);
            expect(journal.prepare('SELECT * FROM events ORDER BY sequence').all()).toEqual(
              originalEvents,
            );
            expect(store.activeApplication(id, 'owner').session.attributes.AccessorLeak).toBe(
              'uncommitted',
            );
            return;
          }
          expect(saved.status, JSON.stringify(saved)).toBe('completed');
          expect(saved.result?.RETURN_CODE).toBe('20');
          expect(raw().unrelated).toEqual(original.unrelated);
          expect(raw().numbers).toEqual(original.numbers);
          expect(journal.prepare('SELECT * FROM events ORDER BY sequence').all()).toEqual(
            originalEvents,
          );
          expect(raw().detail).toHaveLength(1);
          expect(raw().detail[0]!.COST).toBe('2.50');
          expect(raw().history).toHaveLength(original.history.length + 2);
          expect(raw().versions).toHaveLength(original.versions.length + 1);
          expect(store.activeApplication(id, 'owner').session.attributes.AccessorLeak).toBe(
            'uncommitted',
          );
        } finally {
          serialization.mockRestore();
          journal.close();
          db.close();
        }
      });
    }

test.each(['sync', 'retained', 'parent', 'removal', 'getter-only removal'] as const)(
  'RV-12 %s CHECK publishes rule writes but never field serialization SQL',
  async (mode) => {
    const f = rowAdditionFixture('CheckProjection');
    const put = (code: string, label: string) => `{
      let op=instance.createTableOperator('Insert','${f.dictionary.id}');
      op.setValueOf('STATE','${code}'); op.setValueOf('DESCRIPTION','${label}'); op.execute();
    }`;
    const ruleWrite = mode !== 'parent' && mode !== 'getter-only removal';
    const removing = mode.endsWith('removal');
    const title = f.header.id + '_TITLE';
    const source = removing ? f.detail.id + '_LABEL' : title;
    f.header.scripts.push({
      id: 'offer-getter',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `{
        ${
          mode === 'sync'
            ? ''
            : `let map=instance.parmMap, get=map.get, initialRead=false;
        map.put('INITIAL_MESSAGE','Ready to check');
        map.get=function(key){
          if(key==='INITIAL_MESSAGE'&&!initialRead){initialRead=true;${put('I', 'initial message getter')};instance.setProcessLog('Initial getter ran');}
          return get.call(this,key);
        };`
        }
        let cell=${title}, warning=cell.warning, ran=false;
        Object.defineProperty(cell,'warning',{configurable:true,get:function(){
          if(!ran){ran=true; ${put('O', 'opening getter')};
            instance.parmMap.put('OPEN_GETTER_RAN','yes');
            ${mode === 'sync' ? '' : "instance.setProcessLog('Opening getter ran');"}}
          return warning;
        },set:function(value){warning=value;}});
      }`,
    });
    (removing ? f.detail.scripts : f.edit.scripts).push({
      id: 'check-write',
      name: '',
      event: removing ? 'BD' : 'BU',
      phase: removing ? 'BR()' : 'AS()',
      attributes: {},
      text: `if(${removing ? 'true' : `${title}.value==='checked'`} && !instance.getVariant('installed')) {
        instance.setVariant('installed',true);
        ${ruleWrite ? put('A', 'rule body') : ''}
        let cell=${source}, warning=cell.warning, ran=false;
        Object.defineProperty(cell,'warning',{configurable:true,get:function(){
          if(!ran){ran=true; ${put('G', 'getter')}; warning='getter ran';
            instance.parmMap.put('CHECK_GETTER_RAN','yes');
            ${mode === 'sync' ? '' : "instance.setProcessLog('CHECK getter ran');"}}
          return warning;
        },set:function(value){warning=value;}});
      }`,
    });
    const parent = newFunction('Parent', f.header, 'XF000');
    parent.scripts = [
      {
        id: 'call',
        name: '',
        event: 'execute',
        phase: '',
        attributes: {},
        text: `
      ${put('P', 'pending parent')}; instance.callFunction('${f.edit.id}');
    `,
      },
    ];
    f.document.functions.push(parent);
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-check-projection-')));
    const id = store.create({ name: 'CHECK projection' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
      definitionRevision: 1,
      values: { ...f.key, TITLE: 'before' },
    });
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
    try {
      if (removing)
        store.writeApplicationRecord(id, f.detail.id + '_CRUD', 'create', {
          definitionRevision: 1,
          values: { ...f.key, [f.code]: 'A', [f.version]: '1', LABEL: 'before', COST: '2.50' },
        });
      const raw = () => ({
        dictionary: db
          .prepare(`SELECT STATE,DESCRIPTION FROM ${table(f.dictionary.id)} ORDER BY STATE`)
          .all(),
        detail: db.prepare(`SELECT * FROM ${table(f.detail.id)}`).all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
        versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
      });
      const before = raw();
      const makeInput = (snapshot: AggregateDialog['snapshot']): AggregateWrite => ({
        definitionRevision: 1,
        key: f.key,
        revision: snapshot.revision,
        offerRevision: snapshot.offerRevision,
        header: { ...f.key, TITLE: 'checked' },
        rows: snapshot.rows.map(({ key, revision }) => ({
          operation: 'delete',
          key,
          revision,
          values: {},
        })),
      });
      const published = mode !== 'getter-only removal';
      if (mode === 'sync') {
        bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
        const frame = new AggregateFrame(db, f.edit.id, f.key);
        try {
          expect(frame.rules.parameterMap().OPEN_GETTER_RAN).toBe('yes');
          expect(raw()).toEqual(before);
          const checkpoint = vi.fn();
          frame.write(makeInput(frame.restore()), true, checkpoint);
          expect(checkpoint).toHaveBeenCalledOnce();
          expect(frame.rules.parameterMap().CHECK_GETTER_RAN).toBe('yes');
        } finally {
          frame.rules.close();
        }
      } else {
        let state = await store.startExecution(
          id,
          mode === 'parent' ? parent.id : f.edit.id,
          { requestId: randomUUID(), definitionRevision: 1, parameters: f.key },
          'owner',
        );
        expect(state.logs.filter((line) => line === 'Opening getter ran')).toHaveLength(1);
        // The accepted host extraction reads the backing data descriptor, not a guest Map.get override.
        expect(state.logs).not.toContain('Initial getter ran');
        expect(raw()).toEqual(before);
        const dialog = () => {
          if (state.pending?.dialog.kind !== 'aggregate') throw Error(JSON.stringify(state));
          return state.pending.dialog;
        };
        expect(dialog().message).toBe('Ready to check');
        state = await store.replyExecution(
          id,
          state.id,
          {
            stepId: state.pending!.stepId,
            cancel: false,
            values: {},
            action: 'check',
            aggregate: makeInput(dialog().snapshot),
          },
          'owner',
        );
        expect(dialog().message).toContain('まだ保存');
        expect(state.commits).toBe(published ? 1 : 0);
        expect(state.logs.filter((line) => line === 'CHECK getter ran')).toHaveLength(1);
      }
      const after = raw();
      const effects = !published
        ? []
        : mode === 'parent'
          ? [{ STATE: 'P', DESCRIPTION: 'pending parent' }]
          : [{ STATE: 'A', DESCRIPTION: 'rule body' }];
      expect(after.dictionary).toEqual(effects);
      expect(after.detail).toEqual(before.detail);
      expect(after.history.slice(0, before.history.length)).toEqual(before.history);
      expect(
        after.history
          .slice(before.history.length)
          .map((row) => [row.operation, JSON.parse(String(row.after_json))]),
      ).toEqual(
        effects.map((row) => [
          'operator-insert',
          { table: f.dictionary.id, rows: [{ ...row, UPDCOUNTER: '0' }] },
        ]),
      );
      expect(after.versions.slice(0, before.versions.length)).toEqual(before.versions);
      expect(
        after.versions.slice(before.versions.length).map((row) => [row.table_id, row.record_key]),
      ).toEqual(effects.map((row) => [f.dictionary.id, JSON.stringify([row.STATE])]));
    } finally {
      await store.closeExecutions();
      db.close();
    }
  },
);

for (const action of ['check', 'row', 'save'] as const)
  for (const failure of [false, true]) {
    if (action === 'save' && !failure) continue;
    test(`INT-RV04 compatibility: ${action}/${failure ? 'failure' : 'success'} keeps field serialization SQL/session inside preview/recovery`, () => {
      const f = rowAdditionFixture('FieldBoundary');
      f.header.scripts.push({
        id: 'field-accessor',
        name: '',
        event: 'AR',
        phase: 'AR()',
        attributes: {},
        text: `var active=false;var warning='';var retainedTitle=${f.header.id}_TITLE;Object.defineProperty(retainedTitle,'warning',{get:function(){if(active){session.setAttribute('FieldLeak','uncommitted');var op=instance.createTableOperator('Delete','${f.dictionary.id}');op.addKeyValue('STATE','G');op.execute();op=instance.createTableOperator('Insert','${f.dictionary.id}');op.addValue('STATE','G');op.addValue('DESCRIPTION','field serialization');op.execute();}return warning;},set:function(value){warning=value;}});`,
      });
      f.detail.scripts.push({
        id: 'activate',
        name: '',
        event: 'BC',
        phase: 'BR()',
        attributes: {},
        text: `active=true;${failure ? "throw Error('acknowledged rejection');" : ''}`,
      });
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-boundary-')));
      const id = store.create({ name: 'Field boundary' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(id, f.header.id + '_CRUD', 'create', {
        definitionRevision: 1,
        values: { ...f.key, TITLE: 'before' },
      });
      const db = openDatabase(join(store.root, id, 'data.sqlite3'));
      bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
      const frame = new AggregateFrame(db, f.edit.id, f.key);
      const raw = () => ({
        rows: db
          .prepare(
            'SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.document.id, f.dictionary.id)),
          )
          .all(),
        history: db.prepare('SELECT * FROM xtea_app_history ORDER BY 1').all(),
        versions: db
          .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
          .all(),
      });
      try {
        const original = raw();
        const session = structuredClone(runtimeSession(db));
        const snapshot = frame.restore();
        const rowId = randomUUID();
        const values = {
          ...f.key,
          [f.code]: 'A',
          [f.version]: '1',
          LABEL: 'initial',
          COST: '2.50',
        };
        const input: AggregateWrite = {
          definitionRevision: 1,
          key: f.key,
          revision: snapshot.revision,
          offerRevision: snapshot.offerRevision,
          header: { ...f.key, TITLE: 'before' },
          rows: [{ operation: 'create', rowId, values }],
        };
        if (action !== 'row') {
          frame.prepareRowPreview({ rowId, version: 1, values });
          frame.finishRowPreview();
          input.offerRevision = frame.offerRevision;
        }
        const execute = () =>
          action === 'row'
            ? frame.previewRow(rowId, 1, values)
            : frame.write(input, action === 'check');
        if (failure) expect(execute).toThrow('acknowledged rejection');
        else execute();
        expect(raw()).toEqual(original);
        expect(runtimeSession(db)).toEqual({
          ...session,
          attributes: { ...session.attributes, FieldLeak: 'uncommitted' },
        });
        expect(frame.offer.header.values[f.header.id + '.TITLE']).toBe('before');
      } finally {
        frame.close();
      }
    });
  }
