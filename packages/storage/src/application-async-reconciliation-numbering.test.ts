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

for (const nested of [false, true])
  for (const realReservation of ['none', 'rule', 'child'] as const)
    for (const getterThrows of [false, true])
      test(`INT-RV04 async: ${nested ? 'nested' : 'ordinary'} failed SAVE reconciliation ${getterThrows ? 'throws' : 'returns'}, preserves ${realReservation} real reservations through retry`, async () => {
        const f = rowAdditionFixture('AsyncReconciliation');
        const { numbers } = numberingFixture('RecoveryNumbers');
        f.document.attributes.NumberingTable = numbers.id;
        f.document.tables.push(numbers);
        f.document.functions.push(newFunction(numbers.id + '_CRUD', numbers, 'XF200'));
        const title = f.header.id + '_TITLE';
        f.header.scripts.push({
          id: 'warning-accessor',
          name: '',
          event: 'AR',
          phase: 'AR()',
          attributes: {},
          text: `var retainedTitle=${title};var armed=false;var consumed=0;var getterNumber='';var warning='';var rejected=false;Object.defineProperty(retainedTitle,'warning',{get:function(){if(armed && !consumed){consumed++;var control=instance.createTableOperator('Select','${numbers.id}');if(!control.next())throw Error('missing numbering control');getterNumber='P'+control.getValueOf('NRCURRENT');${getterThrows ? "throw Error('getter recovery rejected');" : ''}}return warning+(consumed?'getter saw '+getterNumber:'');},set:function(value){warning=value;}});`,
        });
        const child = newFunction('NumberChild', f.header, 'XF000');
        child.scripts = [
          {
            id: 'real-reservation',
            name: '',
            event: 'execute',
            phase: '',
            attributes: {},
            text: "instance.returnMap.put('Number',session.getNextNumber('PLAIN'));",
          },
        ];
        f.document.functions.push(child);
        f.detail.scripts.push({
          id: 'reject-once',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: `if(retainedTitle!==${title} || ${title}.oldValue!=='before')throw Error('identity/oldValue lost');if(!rejected){${realReservation === 'rule' ? "session.getNextNumber('PLAIN');" : realReservation === 'child' ? `instance.callFunction('${child.id}');` : ''}rejected=true;armed=true;throw Error('rule rejected once');}if(consumed!==1)throw Error('guest flag rewound');`,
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
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-async-reconcile-number-')));
        const id = store.create({ name: 'Async reconciliation numbering' }).id;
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
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        const journal = openDatabase(join(store.root, id, 'data.sqlite3.numbers'));
        const table = (name: string) => quoteIdentifier(physicalTable(db, f.document.id, name));
        const control = (connection = db) =>
          connection.prepare('SELECT * FROM ' + table(numbers.id)).all();
        const events = () => journal.prepare('SELECT * FROM events ORDER BY sequence').all();
        const reservations = (connection = db) => ({
          history: connection
            .prepare(
              "SELECT * FROM xtea_app_history WHERE operation='number-reservation' ORDER BY 1",
            )
            .all(),
          versions: connection
            .prepare('SELECT * FROM xtea_app_versions WHERE table_id=? ORDER BY record_key')
            .all(numbers.id),
        });
        const business = (connection = db) => ({
          header: connection.prepare('SELECT * FROM ' + table(f.header.id)).all(),
          detail: connection.prepare('SELECT * FROM ' + table(f.detail.id)).all(),
          history: connection
            .prepare(
              "SELECT * FROM xtea_app_history WHERE operation<>'number-reservation' ORDER BY 1",
            )
            .all(),
          versions: connection
            .prepare(
              'SELECT * FROM xtea_app_versions WHERE table_id<>? ORDER BY table_id,record_key',
            )
            .all(numbers.id),
        });
        // A nested aggregate retains the caller's transaction. Inspect its live
        // mirror as well as the independent journal and committed DB snapshot.
        let live: DatabaseSync | undefined;
        const parameterMap = RuleExecution.prototype.parameterMap;
        const serialization = vi
          .spyOn(RuleExecution.prototype, 'parameterMap')
          .mockImplementation(function (this: RuleExecution) {
            live = (this as unknown as { db: DatabaseSync }).db;
            return parameterMap.call(this);
          });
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
          const originalBusiness = business();
          const originalControl = control();
          const originalEvents = events();
          const originalReservations = reservations();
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
          await reply({ action: 'aggregateRowPrepare', aggregate: input, row });
          await reply({ action: 'aggregateRowDiscard', aggregate: input, row });
          expect(control()).toEqual(originalControl);
          expect(events()).toEqual(originalEvents);
          await reply({ action: 'save', aggregate: dialog().input });
          const realCount = realReservation === 'none' ? 0 : 1;
          if (!getterThrows) {
            // An ordinary BC exception closes the screen; no recovery projection
            // or second SAVE may run in that VM.
            expect(state).toMatchObject({
              status: 'completed',
              commits: 0,
              result: { RETURN_CODE: '99' },
            });
            expect(state.pending).toBeUndefined();
            expect(state.logs.join('\n')).toContain('rule rejected once');
            expect(business()).toEqual(originalBusiness);
            expect(control()).toEqual(
              originalControl.map((record) => ({
                ...record,
                NRCURRENT: Number(record.NRCURRENT) + realCount,
                UPDCOUNTER: Number(record.UPDCOUNTER) + realCount,
              })),
            );
            const terminalEvents = events();
            expect(terminalEvents).toHaveLength(originalEvents.length + realCount);
            const terminalReservations = reservations();
            expect(terminalReservations.history).toHaveLength(
              originalReservations.history.length + realCount,
            );
            if (!realCount) expect(terminalReservations).toEqual(originalReservations);
            else {
              const event = terminalEvents.at(-1)!;
              expect(JSON.parse(String(event.before_state)).NRCURRENT).toBe('8');
              expect(JSON.parse(String(event.after_state)).NRCURRENT).toBe('9');
              expect(terminalReservations.versions[0]!.token).toBe(event.id);
            }
            return;
          }
          expect(dialog().message).toContain('getter recovery rejected');
          expect(dialog().snapshot.header.fieldStates![f.header.id + '.TITLE']!.warning).toContain(
            'getter saw P' + (8 + realCount),
          );
          expect(dialog().input!.rows[0]!.rowId).toBe(rowId);
          expect(business()).toEqual(originalBusiness);
          expect(business(live!)).toEqual(originalBusiness);
          const expectedControl = originalControl.map((record) => ({
            ...record,
            NRCURRENT: Number(record.NRCURRENT) + realCount,
            UPDCOUNTER: Number(record.UPDCOUNTER) + realCount,
          }));
          expect(control(live!)).toEqual(expectedControl);
          expect(control()).toEqual(nested ? originalControl : expectedControl);
          const afterFailureEvents = events();
          const afterFailureReservations = reservations(live!);
          expect(afterFailureEvents).toHaveLength(originalEvents.length + realCount);
          expect(afterFailureReservations.history).toHaveLength(
            originalReservations.history.length + realCount,
          );
          if (!realCount) expect(afterFailureReservations).toEqual(originalReservations);
          else {
            const event = afterFailureEvents.at(-1)!;
            expect(JSON.parse(String(event.before_state)).NRCURRENT).toBe('8');
            expect(JSON.parse(String(event.after_state)).NRCURRENT).toBe('9');
            expect(afterFailureReservations.versions[0]!.token).toBe(event.id);
          }
          const afterFailureControl = control(live!);
          // Retrying really saves; no rule restores/cleans the reservation, and
          // the same consumed accessor flag/field objects remain in this VM.
          const saved = await reply({ action: 'save', aggregate: dialog().input });
          expect(saved.status, JSON.stringify(saved)).toBe('completed');
          expect(saved.result?.RETURN_CODE).toBe('20');
          expect(control()).toEqual(afterFailureControl);
          expect(events()).toEqual(afterFailureEvents);
          expect(reservations()).toEqual(afterFailureReservations);
          expect(business().header[0]!.TITLE).toBe('before');
          expect(business().detail).toHaveLength(1);
          expect(business().detail[0]!.COST).toBe('2.50');
          expect(business().history).toHaveLength(originalBusiness.history.length + 2);
          expect(business().versions).toHaveLength(originalBusiness.versions.length + 1);
        } finally {
          serialization.mockRestore();
          journal.close();
          db.close();
        }
      });
