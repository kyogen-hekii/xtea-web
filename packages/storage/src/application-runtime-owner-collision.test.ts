import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  type AggregateDialog,
  type AggregateWrite,
  type AppAggregate,
  type RecordValues,
  type ModelScript,
} from '@xtea/model';
import { ownerCollisionFixture as fixture } from '../../../tests/fixtures/owner-collision';
import { ProjectStore } from './index';
import { RuleExecution } from './application-rule-execution';
import { openDatabase } from './sqlite';
import { bindSession, newRuntimeSession } from './application-session';

const script = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: {},
});

// XF310:1028–1035 gives public bindings header priority, not ownership of the
// separate detail columns/read maps (:1369–1376,1517–1560,9048–9076).
for (const kind of ['references', 'header-primary', 'detail-primary'] as const)
  for (const retained of [false, true])
    for (const mutate of [false, true])
      test(`G01-RV-01 ${kind}/${retained ? 'retained' : 'sync'}/${mutate ? 'mutation' : 'read'}: public header priority never corrupts detail values or header old snapshots`, async () => {
        const f = fixture(kind);
        const binding = f.alias + '_NUMBER';
        f.fn.scripts = [
          script(
            'hold-header',
            'AR,BU',
            'AR()',
            `
          if(instance.getVariant('header')==='') instance.setVariant('header',${binding});
          if(instance.getVariant('header')!==${binding}) throw Error('header identity lost');
        `,
          ),
        ];
        f.fn.details[0]!.scripts = [
          script(
            'public-priority',
            'AR,BU',
            'AR()',
            `
          var held=instance.getVariant('header');
          if(${binding}!==held || instance.getFieldObjectByID('${f.alias}','NUMBER')!==held) throw Error('public header priority lost');
          if(held.oldValue!==10) throw Error('detail read changed header old snapshot: '+held.oldValue);
          if(!${mutate} && (held.value!==10 || held.valueChanged)) throw Error('unedited header changed');
          if(${mutate}) { held.setValue(15);held.setColor('red');held.setEnabled(false);held.setWarning('header only'); }
        `,
          ),
        ];
        f.fn.details[0]!.scripts.push(
          script(
            'preview-key',
            'BC',
            'BR()',
            `if(${f.detail.id}_LABEL.value!=='missing') ${f.detail.id}_REF.setValue('B');`,
          ),
          script(
            'preview-priority',
            'BC',
            'AR()',
            `if(${binding}!==instance.getVariant('header') || ${binding}.oldValue!==10 || ${binding}.value!==${mutate ? 15 : 10}) throw Error('row preview mixed header/detail cells');`,
          ),
        );
        f.fn.scripts.push(
          script(
            'summary-priority',
            'AR,BU',
            'AS()',
            `
          if(${binding}!==instance.getVariant('header') || ${binding}.oldValue!==10 || ${binding}.value!==${mutate ? 15 : 10}) throw Error('header AS rebound detail object');
        `,
          ),
        );
        const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-owner-collision-')));
        const id = store.create({ name: f.prefix }).id;
        store.saveApplication(id, 0, f.definition);
        store.applyApplication(id, 1, f.document.id);
        for (const [code, number] of [
          ['A', '10'],
          ['B', '20'],
          ['C', '30'],
        ] as const)
          store.writeApplicationRecord(id, f.prefix + '_LOOKUP_EDIT', 'create', {
            definitionRevision: 1,
            values: { CODE: code, NUMBER: number },
          });
        const key = { TENANT: '2026', CODE: 'A' };
        store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
          definitionRevision: 1,
          values: {
            ...key,
            TITLE: 'before',
            REF: 'A',
            ...(kind === 'header-primary' ? { NUMBER: '10' } : {}),
          },
        });
        if (kind === 'header-primary')
          for (const [code, number] of [
            ['B', '20'],
            ['C', '30'],
          ] as const)
            store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
              definitionRevision: 1,
              values: { TENANT: '2026', CODE: code, TITLE: 'other', NUMBER: number },
            });
        for (const [seq, code, number] of [
          ['1', 'B', '20'],
          ['2', 'C', '30'],
        ] as const)
          store.writeApplicationRecord(id, f.prefix + '_TASK_EDIT', 'create', {
            definitionRevision: 1,
            values: {
              YEAR: '2026',
              OWNER: 'A',
              SEQ: seq,
              LABEL: 'row' + seq,
              REF: code,
              ...(kind === 'detail-primary' ? { NUMBER: number } : {}),
            },
          });
        let state = retained
          ? await store.startExecution(
              id,
              f.fn.id,
              { requestId: randomUUID(), definitionRevision: 1, parameters: key },
              'owner',
            )
          : undefined;
        const offer = () => {
          expect(state!.status, state!.error).toBe('waiting');
          expect(state!.pending!.dialog.kind).toBe('aggregate');
          return state!.pending!.dialog as AggregateDialog;
        };
        const snapshot = state ? offer().snapshot : store.applicationAggregate(id, f.fn.id, key);
        const checkDisplay = (snapshot: AppAggregate, edited = false) => {
          expect(snapshot.header.values[f.alias + '.NUMBER']).toBe(
            mutate ? '15' : kind === 'header-primary' ? '10' : '10.00',
          );
          expect(snapshot.rows.map((row) => row.values[f.alias + '.NUMBER'])).toEqual(
            kind === 'references'
              ? ['20.00', '30.00']
              : ['20', kind === 'detail-primary' && edited ? '35' : '30'],
          );
          for (const row of snapshot.rows)
            expect(row.fieldStates![f.alias + '.NUMBER']).toMatchObject({
              color: 'black',
              enabled: true,
              warning: '',
            });
          if (mutate)
            expect(snapshot.header.fieldStates![f.alias + '.NUMBER']).toMatchObject({
              color: 'red',
              enabled: false,
              warning: 'header only',
            });
        };
        checkDisplay(snapshot);
        if (!retained) {
          const rowId = randomUUID();
          for (const version of [1, 2]) {
            const preview = store.previewAggregateRow(id, f.fn.id, {
              key: snapshot.header.key,
              revision: snapshot.revision,
              rowId,
              version,
              values: {
                SEQ: '3',
                LABEL: 'preview',
                ...(kind === 'detail-primary' ? { NUMBER: '40' } : {}),
              },
            });
            expect(preview.values[f.alias + '.NUMBER']).toBe(
              kind === 'references' ? '20.00' : kind === 'header-primary' ? '20' : '40',
            );
            expect(preview.fieldStates![f.alias + '.NUMBER']).toMatchObject({
              color: 'black',
              warning: '',
              enabled: true,
            });
          }
        }
        if (kind === 'references') {
          const rowId = randomUUID();
          for (const version of [1, 2]) {
            const values = { SEQ: '3', LABEL: 'missing' };
            let preview;
            if (state) {
              state = await store.replyExecution(
                id,
                state.id,
                {
                  stepId: state.pending!.stepId,
                  cancel: false,
                  action: 'aggregateRow',
                  row: { rowId, version, values },
                  values: {},
                },
                'owner',
              );
              preview = offer().previews[rowId]!;
            } else
              preview = store.previewAggregateRow(id, f.fn.id, {
                key,
                revision: snapshot.revision,
                rowId,
                version,
                values,
              });
            expect(preview.values[f.alias + '.NUMBER']).toBeNull();
            expect(preview.fieldStates![f.alias + '.NUMBER']).toMatchObject({
              color: 'black',
              warning: '',
              enabled: true,
            });
            if (state) checkDisplay(offer().snapshot);
          }
        }
        if (state) {
          state = await store.replyExecution(
            id,
            state.id,
            { stepId: state.pending!.stepId, cancel: false, values: {}, action: 'aggregateReload' },
            'owner',
          );
          expect(offer().message).toBe('');
          checkDisplay(offer().snapshot);
        }
        const input: AggregateWrite = {
          key: snapshot.header.key,
          revision: snapshot.revision,
          definitionRevision: 1,
          header: { TITLE: 'saved' },
          rows: snapshot.rows.map((row): AggregateWrite['rows'][number] => ({
            operation: 'update',
            key: row.key,
            revision: row.revision,
            values: kind === 'detail-primary' && row.key.SEQ === '2' ? { NUMBER: '35' } : {},
          })),
        };
        if (state) {
          state = await store.replyExecution(
            id,
            state.id,
            {
              stepId: state.pending!.stepId,
              cancel: false,
              values: {},
              action: 'check',
              aggregate: input,
            },
            'owner',
          );
          expect(offer().message).toContain('まだ保存していません');
          checkDisplay(offer().snapshot, true);
          state = await store.replyExecution(
            id,
            state.id,
            {
              stepId: state.pending!.stepId,
              cancel: false,
              values: {},
              action: 'save',
              aggregate: input,
            },
            'owner',
          );
          expect(state.status, state.error).toBe('completed');
        } else {
          expect(store.writeApplicationAggregate(id, f.fn.id, input, undefined, true)).toEqual({
            checked: true,
          });
          store.writeApplicationAggregate(id, f.fn.id, input);
        }
        expect(
          store.applicationRecord(id, f.prefix + '_PROJECT_EDIT', key).values[
            f.header.id + '.TITLE'
          ],
        ).toBe('saved');
        for (const [seq, expected] of [
          ['1', '20'],
          ['2', '35'],
        ] as const)
          if (kind === 'detail-primary')
            expect(
              store.applicationRecord(id, f.prefix + '_TASK_EDIT', {
                YEAR: '2026',
                OWNER: 'A',
                SEQ: seq,
              }).values[f.detail.id + '.NUMBER'],
            ).toBe(expected);
        expect(
          store.applicationRecord(id, f.prefix + '_LOOKUP_EDIT', { CODE: 'A' }).values[
            f.lookup.id + '.NUMBER'
          ],
        ).toBe('10.00');
        if (kind === 'header-primary')
          expect(
            store.applicationRecord(id, f.prefix + '_PROJECT_EDIT', key).values[
              f.header.id + '.NUMBER'
            ],
          ).toBe(mutate ? '15' : '10');
      });

// XF310:6803–6811 resets every physical detail column before validation, even
// when all header names have independent detail namesakes (no shared cells).
for (const kind of ['references', 'header-primary', 'detail-primary'] as const)
  for (const retained of [false, true])
    test(`G01-RV-02 ${kind}/${retained ? 'retained' : 'sync'}: CHECK resets detail editability without resetting its public header namesake`, async () => {
      const f = fixture(kind, 'Reset' + kind.replace('-', ''));
      const headerNumber = f.alias + '.NUMBER';
      const label = f.detail.id + '.LABEL';
      const cost = f.detail.id + '.COST';
      f.fn.scripts = [
        script(
          'header-controls',
          'AR',
          'AR()',
          `${f.alias}_NUMBER.setEditable(false);${f.alias}_NUMBER.setEnabled(false);${f.alias}_NUMBER.setColor('red');`,
        ),
        script('header-warning', 'AR,BU', 'AR()', `${f.alias}_NUMBER.setWarning('header only');`),
      ];
      f.fn.details[0]!.scripts = [
        script(
          'conditional-lock',
          'AR,BU,BC',
          'AR()',
          `if(${f.header.id}_TITLE.value==='lock' && ${f.detail.id}_SEQ.value!==2) ${f.detail.id}_LABEL.setEditable(false);`,
        ),
        script(
          'detail-controls',
          'AR,BC',
          'AR()',
          `${f.detail.id}_COST.setEnabled(false);${f.detail.id}_COST.setColor('blue');`,
        ),
      ];
      const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-owner-reset-')));
      const id = store.create({ name: f.prefix }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      store.writeApplicationRecord(id, f.prefix + '_LOOKUP_EDIT', 'create', {
        definitionRevision: 1,
        values: { CODE: 'A', NUMBER: '10' },
      });
      const key = { TENANT: '2026', CODE: 'A' };
      store.writeApplicationRecord(id, f.prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: {
          ...key,
          TITLE: 'lock',
          REF: 'A',
          ...(kind === 'header-primary' ? { NUMBER: '10' } : {}),
        },
      });
      for (const seq of ['1', '2'])
        store.writeApplicationRecord(id, f.prefix + '_TASK_EDIT', 'create', {
          definitionRevision: 1,
          values: {
            YEAR: '2026',
            OWNER: 'A',
            SEQ: seq,
            LABEL: 'row' + seq,
            REF: 'A',
            ...(kind === 'detail-primary' ? { NUMBER: '20' } : {}),
          },
        });
      const persisted = () => {
        const db = openDatabase(join(store.root, id, 'data.sqlite3'));
        try {
          return {
            audit: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
            versions: db.prepare('SELECT * FROM xtea_app_versions ORDER BY rowid').all(),
          };
        } finally {
          db.close();
        }
      };
      const baseline = persisted();
      let state = retained
        ? await store.startExecution(
            id,
            f.fn.id,
            { requestId: randomUUID(), definitionRevision: 1, parameters: key },
            'owner',
          )
        : undefined;
      const offer = () => {
        expect(state!.status, state!.error).toBe('waiting');
        expect(state!.pending!.dialog.kind).toBe('aggregate');
        return state!.pending!.dialog as AggregateDialog;
      };
      const snapshot = () =>
        state ? offer().snapshot : store.applicationAggregate(id, f.fn.id, key, undefined, true);
      const assertControls = (current: AppAggregate, locked: boolean) => {
        expect(current.rows.map((row) => row.fieldStates![label]!.editable)).toEqual([
          !locked,
          true,
        ]);
        expect(current.header.fieldStates![headerNumber]).toMatchObject({
          editable: false,
          enabled: false,
          color: 'red',
          warning: 'header only',
        });
        for (const row of current.rows) {
          expect(row.fieldStates![cost]).toMatchObject({ enabled: false, color: 'blue' });
          expect(row.fieldStates![f.detail.id + '.SEQ']!.editable).toBe(false);
          expect(row.fieldStates![headerNumber]).toMatchObject({
            editable: kind === 'detail-primary',
            enabled: true,
            color: 'black',
            warning: '',
          });
        }
      };
      assertControls(snapshot(), true);
      const input: AggregateWrite = {
        key,
        revision: snapshot().revision,
        definitionRevision: 1,
        header: { TITLE: 'unlock' },
        rows: snapshot().rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      };
      const write = async (action: 'check' | 'save') => {
        input.offerRevision = snapshot().offerRevision;
        if (state) {
          state = await store.replyExecution(
            id,
            state.id,
            { stepId: state.pending!.stepId, cancel: false, values: {}, action, aggregate: input },
            'owner',
          );
          if (action === 'check') expect(offer().message).toContain('まだ保存していません');
          else expect(state.status, state.error).toBe('completed');
        } else if (action === 'check')
          expect(store.writeApplicationAggregate(id, f.fn.id, input, undefined, true)).toEqual({
            checked: true,
          });
        else store.writeApplicationAggregate(id, f.fn.id, input);
      };
      for (const title of ['unlock', 'lock', 'unlock']) {
        input.header = { TITLE: title };
        await write('check');
        assertControls(snapshot(), title === 'lock');
        expect(persisted()).toEqual(baseline);
      }
      // Repeated new-row previews already reset by row phase, including an empty
      // shared-header exclusion set. Exercise that adjacent boundary as well.
      const rowId = randomUUID();
      for (const version of [1, 2]) {
        const row = {
          rowId,
          version,
          values: { SEQ: '3', LABEL: 'preview' },
          header: { TITLE: version === 1 ? 'lock' : 'unlock' },
          offerRevision: snapshot().offerRevision,
        };
        let preview;
        if (state) {
          state = await store.replyExecution(
            id,
            state.id,
            {
              stepId: state.pending!.stepId,
              cancel: false,
              values: {},
              action: 'aggregateRow',
              row,
            },
            'owner',
          );
          expect(offer().message).toBe('');
          preview = offer().previews[rowId]!;
        } else
          preview = store.previewAggregateRow(id, f.fn.id, {
            ...row,
            key,
            revision: input.revision,
          });
        expect(preview.fieldStates![label]!.editable).toBe(version === 2);
        expect(preview.fieldStates![cost]).toMatchObject({ enabled: false, color: 'blue' });
        assertControls(snapshot(), false);
        expect(persisted()).toEqual(baseline);
      }
      // The recovered offer must authorize real edits, not merely display an unlocked control.
      input.rows[0]!.values = { LABEL: 'edited after CHECK' };
      await write('check');
      expect(snapshot().rows[0]!.values[label]).toBe('edited after CHECK');
      assertControls(snapshot(), false);
      expect(persisted()).toEqual(baseline);
      await write('save');
      expect(
        store.applicationRecord(id, f.prefix + '_TASK_EDIT', {
          YEAR: '2026',
          OWNER: 'A',
          SEQ: '1',
        }).values[label],
      ).toBe('edited after CHECK');
      expect(
        store.applicationRecord(id, f.prefix + '_PROJECT_EDIT', key).values[f.header.id + '.TITLE'],
      ).toBe('unlock');
    });

// The host must also retain independent physical detail old values, including
// read-string NULL origins, when scripts deliberately override the public header old value.
test('G01-RV-01: detail physical rereads and header script old/current/control mutations use separate cells', () => {
  const f = fixture('references');
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-owner-snapshots-')));
  const id = store.create({ name: 'snapshots' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  bindSession(db, newRuntimeSession(db, f.document, 1), f.document);
  const rules = new RuleExecution(db, f.document, f.fn.id);
  const header = { [f.header.id + '.TITLE']: 'header', 'lookup.NUMBER': '10' };
  const row: RecordValues = { ...header, [f.detail.id + '.LABEL']: 'row', 'lookup.NUMBER': '20' };
  try {
    rules.initialize(f.header, { TITLE: 'header' }, header);
    rules.run(
      [
        script(
          'mutate',
          '',
          '',
          "instance.setVariant('header',lookup_NUMBER);lookup_NUMBER.setValue(15);lookup_NUMBER.setOldValue(7);lookup_NUMBER.setColor('red');lookup_NUMBER.setWarning('header only');",
        ),
      ],
      'mutate',
    );
    rules.initialize(f.detail, { LABEL: 'row' }, row);
    rules.captureOld(row, ['lookup.NUMBER']);
    rules.evaluate(
      f.detail,
      { ...f.fn, table: f.detail.id, scripts: [] },
      { LABEL: 'row' },
      'AR',
      'AR()',
      undefined,
      row,
    );
    expect(rules.states(header).lookup_NUMBER).toMatchObject({
      value: '15',
      oldValue: '7',
      color: 'red',
      warning: 'header only',
    });
    expect(rules.states(row).lookup_NUMBER).toMatchObject({
      value: '20',
      oldValue: '20',
      color: 'black',
      warning: '',
    });
    expect(row['lookup.NUMBER']).toBe('20');
    row['lookup.NUMBER'] = '25';
    rules.applyInput(f.detail, { LABEL: 'row' }, row);
    expect(rules.states(row).lookup_NUMBER).toMatchObject({ value: '25', oldValue: '20' });
    expect(rules.states(header).lookup_NUMBER).toMatchObject({ value: '15', oldValue: '7' });
    row['lookup.NUMBER'] = null;
    rules.captureOld(row, ['lookup.NUMBER']);
    rules.run(
      [
        script(
          'types',
          '',
          '',
          "if(lookup_NUMBER!==instance.getVariant('header') || lookup_NUMBER.value!==15 || lookup_NUMBER.oldValue!==7 || !lookup_NUMBER.valueChanged) throw Error('public mutation or identity lost');",
        ),
      ],
      'types',
    );
    expect(rules.states(row).lookup_NUMBER).toMatchObject({ value: null, oldValue: null });
  } finally {
    rules.close();
    db.close();
  }
});
