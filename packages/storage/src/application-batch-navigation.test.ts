import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import {
  batchButtons,
  executionReplySchema,
  executeQuerySchema,
  newField,
  newTable,
  newFunction,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { ProjectStore } from './index';

async function setup(
  prefix = 'Batch',
  configure: (f: ReturnType<typeof batchFixture>) => void = () => {},
) {
  const f = batchFixture(prefix);
  configure(f);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-batch-')));
  const id = store.create({ name: 'Batch navigation' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (fn = f.batch.id, parameters = {}) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  expect((await start(f.seed.id)).status).toBe('completed');
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const dialog = (state: ExecutionState) => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('batch');
    return state.pending!.dialog as BatchDialog;
  };
  const query = (state: ExecutionState, filters = '{}') =>
    reply(state, {
      action: 'batchQuery',
      query: { search: '', offset: 0, direction: 'asc', refresh: randomUUID(), filters },
    });
  const button = (state: ExecutionState, action: string, input: Partial<ExecutionReply> = {}) =>
    reply(state, {
      action: 'batchButton',
      source: dialog(state).buttons.find((button) => button.action === action)!.id,
      ...input,
    });
  return { ...f, store, id, start, reply, dialog, query, button };
}

for (const kind of ['checklist', 'option', 'input'] as const)
  for (const cancel of [false, true])
    test(`XF110 ${kind} wait preserves selected offers, draft and pending writes (cancel=${cancel})`, async () => {
      const f = await setup('Wait' + kind, (f) => {
        const create =
          kind === 'checklist'
            ? "var d=session.getCheckListDialog();d.clear();d.addRow('A','Alpha',true);"
            : kind === 'option'
              ? "var d=session.getOptionDialog();d.addOption('Alpha');"
              : "var d=session.getInputDialog();d.clear();d.addField('Answer','ALPHA');";
        f.batch.scripts.push({
          id: 'wait',
          name: 'wait',
          event: 'BU',
          phase: 'AR()',
          attributes: {},
          text: `${create} var held=${f.table.id}_NOTE; var answer=d.request('Entry dialog'); if(held!==${f.table.id}_NOTE) throw Error('field identity lost'); instance.returnMap.put('ANSWER',answer);`,
        });
      });
      let state = await f.start(f.root.id);
      state = await f.query(state, '{"0":"Alpha"}');
      const offered = f.dialog(state).page!.records.find((row) => row.key.ID === '1')!;
      const selected = [{ key: offered.key, revision: offered.revision }];
      const answer = async () => {
        expect(state.pending?.dialog.kind, state.error).toBe(kind);
        expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
        state = await f.reply(
          state,
          cancel
            ? { cancel: true }
            : kind === 'checklist'
              ? { checked: ['A'] }
              : kind === 'option'
                ? { choice: 0 }
                : {},
        );
        expect(f.dialog(state).stage).toBe('edit');
      };
      state = await f.button(state, 'NEXT', { selections: selected });
      await answer();
      const row = f.dialog(state).rows[0]!;
      expect(row.values[f.table.id + '.COUNT']).toBe('8');
      state = await f.reply(state, {
        action: 'batchEdit',
        edits: [
          {
            key: row.key,
            revision: row.revision,
            values: { [f.table.id + '.NOTE']: 'dialog draft' },
          },
        ],
      });
      state = await f.button(state, 'PREV');
      expect(f.dialog(state).selected).toEqual(selected);
      state = await f.button(state, 'NEXT');
      await answer();
      expect(f.dialog(state).rows[0]!.values[f.table.id + '.NOTE']).toBe('dialog draft');
      state = await f.button(state, 'PREV');
      state = await f.button(state, 'EXIT');
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('21');
      expect(state.result?.ANSWER).toBe(cancel ? -1 : 0);
      expect(state.result?.OWNER).toBe('retained');
      const saved = f.store.applicationRecord(
        f.id,
        f.edit.id,
        { TENANT: '2026', ID: '1' },
        'owner',
      );
      expect(saved.values[f.table.id + '.COUNT']).toBe('8');
      expect(saved.values[f.table.id + '.NOTE']).toBe('row1');
    });

for (const prefix of ['Batch', 'Unrelated'])
  test(
    prefix +
      ': extraction → selected-only NEXT → edit → PREV → changed conditions retains invocation, never writes UPDATE',
    async () => {
      const f = await setup(prefix);
      let state = await f.start();
      expect(f.dialog(state).page).toBeUndefined();
      state = await f.query(state, '{"0":"Alpha"}');
      const main = f.dialog(state);
      expect(main.page?.records.map((row) => row.key)).toEqual([
        { TENANT: '2026', ID: '2' },
        { TENANT: '2026', ID: '1' },
      ]);
      expect(main.page!.records[0]!.values['category.NAME']).toBe('Alpha');
      const selected = [main.page!.records[1]!].map(({ key, revision }) => ({ key, revision }));
      state = await f.button(state, 'NEXT', { selections: selected, values: { '0': 'Alpha' } });
      expect(f.dialog(state).stage).toBe('edit');
      expect(f.dialog(state).rows).toHaveLength(1);
      expect(f.dialog(state).rows[0]!.values[f.table.id + '.NOTE']).toBe('edit-ready');
      const row = f.dialog(state).rows[0]!;
      const edits = [
        {
          key: row.key,
          revision: row.revision,
          values: { [f.table.id + '.NOTE']: 'draft', [f.table.id + '.COUNT']: '9' },
        },
      ];
      const editReply = {
        stepId: state.pending!.stepId,
        cancel: false,
        action: 'batchEdit' as const,
        values: {},
        edits,
      };
      const edited = await f.store.replyExecution(f.id, state.id, editReply, 'owner');
      expect(await f.store.replyExecution(f.id, state.id, editReply, 'owner')).toEqual(edited);
      expect(() =>
        f.store.replyExecution(f.id, state.id, { ...editReply, edits: [] }, 'owner'),
      ).toThrow('同じ入力ID');
      state = edited;
      expect(f.store.executionState(f.id, state.id, 'owner').pending!.dialog).toEqual(
        f.dialog(state),
      );
      expect(() => f.store.executionState(f.id, state.id, 'forged-owner')).toThrow(
        '見つかりません',
      );
      expect(() => f.store.applyApplication(f.id, 1, f.document.id)).toThrow('入力待ち');
      expect(f.dialog(state).buttons.find((button) => button.action === 'UPDATE')?.enabled).toBe(
        true,
      );
      expect(() => f.reply(state, { action: 'save' })).toThrow('操作');
      expect(() =>
        f.reply(state, {
          action: 'batchEdit',
          edits: [{ ...edits[0]!, values: { [f.table.id + '.COUNT']: '1000' } }],
        }),
      ).toThrow('桁数');
      expect(() =>
        f.reply(state, {
          action: 'batchEdit',
          edits: [{ ...edits[0]!, values: { [f.table.id + '.ID']: '100' } }],
        }),
      ).toThrow('変更できない');
      expect(() =>
        f.reply(state, {
          action: 'batchEdit',
          edits: [{ ...edits[0]!, values: { 'category.NAME': 'forged' } }],
        }),
      ).toThrow('変更できない');
      expect(() =>
        f.reply(state, {
          action: 'batchEdit',
          edits: [{ ...edits[0]!, key: { TENANT: '2026', ID: '3' } }],
        }),
      ).toThrow('編集対象');
      state = await f.button(state, 'PREV');
      expect(f.dialog(state).selected).toEqual(selected);
      state = await f.button(state, 'NEXT');
      expect(f.dialog(state).rows[0]!.values[f.table.id + '.NOTE']).toBe('draft');
      state = await f.button(state, 'PREV');
      state = await f.query(state, '{"0":"Beta"}');
      expect(f.dialog(state).selected).toEqual([]);
      expect(f.dialog(state).page!.records.map((row) => row.key.ID)).toEqual(['3']);
      expect(() => f.button(state, 'NEXT', { selections: selected })).toThrow('再検索');
      expect(() => f.button(state, 'NEXT')).toThrow('対象');
      state = await f.button(state, 'EXIT');
      expect(state.status, state.error).toBe('completed');
      expect(state.result?.RETURN_CODE).toBe('21');
      expect(state.result?.READS).toBe(8);
      expect(state.result?.ENTRY_READS).toBe(5);
      expect(
        f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', ID: '1' }, 'owner').values[
          f.table.id + '.COUNT'
        ],
      ).toBe('1');
    },
  );

for (const references of [false, true])
  test(`NEXT native event order, row state and side effects survive re-entry (references=${references})`, async () => {
    const f = await setup('Entry' + references, (f) => {
      if (!references) {
        f.table.references = [];
        f.batch.columns = f.batch.columns.filter(
          (column) => !column.source.startsWith('category.'),
        );
        f.batch.filters = f.batch.filters.filter(
          (filter) => !filter.source.startsWith('category.'),
        );
      }
      const audit = newTable(f.document.id + '_Audit', 'Entry side effects');
      audit.fields = [
        { ...newField('ID', 'ID'), type: 'INTEGER', nullable: false },
        newField('LABEL', 'LABEL'),
      ];
      audit.keys = [{ type: 'PK', fields: ['ID'] }];
      f.document.tables.push(audit);
      f.document.functions.push(newFunction(audit.id + '_List', audit, 'XF100'));
      const note = f.table.id + '_NOTE',
        count = f.table.id + '_COUNT';
      const script = (event: string, phase: string, label: string, before = '', after = '') => ({
        id: label,
        name: label,
        event,
        phase,
        attributes: {},
        text: `${before}
      if (instance.getVariant('inEntry') === true) {
        session.setAttribute('entryTrace', (session.getAttribute('entryTrace') || '') + '${label},');
        var seq=Number(instance.getVariant('auditN') || 0)+1;
        var log=instance.createTableOperator('Insert','${audit.id}');log.setValueOf('ID',seq);log.setValueOf('LABEL','${label}');log.execute();instance.setVariant('auditN',seq);
        ${count}.value=${count}.value+1;
        ${after}
      }`,
      });
      f.batch.scripts = [
        script(
          'BU',
          'BR()',
          'BU_BR',
          `instance.setVariant('inEntry',true);instance.setVariant('entryN',Number(instance.getVariant('entryN')||0)+1);${count}.value=10*instance.getVariant('entryN');${note}.setEditable(false);${references ? "category_NAME.value='BU reference';" : ''}`,
        ),
        script(
          'AR',
          'BR()',
          'AR_BR',
          '',
          `if(${note}.isEditable()) throw new Error('BU field state reset');${references ? "if(category_NAME.value!=='BU reference') throw new Error('BU reference assignment lost');" : ''}${note}.setColor('blue');`,
        ),
        ...(references
          ? [
              script('AR', 'BR(category)', 'AR_REF_BR'),
              script(
                'AR',
                'AR(category)',
                'AR_REF_AR',
                '',
                "if(category_NAME.value!=='Beta') throw new Error('reference not loaded before AR');category_NAME.value='AR reference';",
              ),
            ]
          : []),
        script('AR', 'AR()', 'AR_AR', '', `${note}.setWarning('AR state');`),
        script(
          'BU',
          'AR()',
          'BU_AR',
          '',
          `if(${note}.getWarning()!=='AR state') throw new Error('AR state lost');${note}.value='fresh-'+instance.getVariant('entryN');${note}.setEditable(true);${note}.setValueList(['fresh-1','fresh-2','user']);instance.returnMap.put('ENTRY_TRACE',session.getAttribute('entryTrace'));instance.setVariant('inEntry',false);instance.commit();`,
        ),
        ...(references
          ? ['BR(category)', 'AR(category)'].map((phase, index) => ({
              id: 'wrong' + index,
              name: 'wrong',
              event: 'BU',
              phase,
              attributes: {},
              text: "throw new Error('BU reference events must not run on NEXT')",
            }))
          : []),
      ];
    });
    let state = await f.query(await f.start());
    const offer = f.dialog(state).page!.records[0]!;
    const selections = [{ key: offer.key, revision: offer.revision }];
    state = await f.button(state, 'NEXT', { selections });
    let row = f.dialog(state).rows[0]!;
    expect(row.values[f.table.id + '.COUNT']).toBe(references ? '16' : '14');
    expect(row.values[f.table.id + '.NOTE']).toBe('fresh-1');
    if (references) expect(row.values['category.NAME']).toBe('AR reference');
    expect(row.fieldStates?.[f.table.id + '.NOTE']).toMatchObject({
      editable: true,
      warning: 'AR state',
      color: 'blue',
      valueList: ['fresh-1', 'fresh-2', 'user'],
    });
    state = await f.button(state, 'PREV', {
      edits: [{ key: row.key, revision: row.revision, values: { [f.table.id + '.NOTE']: 'user' } }],
    });
    state = await f.button(state, 'NEXT');
    row = f.dialog(state).rows[0]!;
    expect(row.values[f.table.id + '.COUNT']).toBe(references ? '26' : '24');
    expect(row.values[f.table.id + '.NOTE']).toBe('user');
    expect(row.fieldStates?.[f.table.id + '.NOTE']).toMatchObject({
      editable: true,
      warning: 'AR state',
      color: 'blue',
      valueList: ['fresh-1', 'fresh-2', 'user'],
    });
    expect(f.dialog(f.store.executionState(f.id, state.id, 'owner')).rows[0]).toEqual(row);
    state = await f.button(state, 'EXIT');
    const cycle = references
      ? ['BU_BR', 'AR_BR', 'AR_REF_BR', 'AR_REF_AR', 'AR_AR', 'BU_AR']
      : ['BU_BR', 'AR_BR', 'AR_AR', 'BU_AR'];
    expect(state.result?.ENTRY_TRACE).toBe([...cycle, ...cycle].join(',') + ',');
    expect(state.result?.RETURN_CODE).toBe('21');
    const audit = f.store.applicationList(f.id, f.document.id + '_Audit_List', {}, 'owner');
    expect(audit.records.map((row) => row.values[f.document.id + '_Audit.LABEL'])).toEqual([
      ...cycle,
      ...cycle,
    ]);
  });

for (const found of [true, false])
  test(`NEXT reference DB reads capture old values without resetting BU state (found=${found})`, async () => {
    const f = await setup('ReferenceOld' + found, (f) => {
      const source = f.table.id + '_';
      f.batch.scripts = [
        {
          id: 'prepare',
          name: 'prepare',
          event: 'BU',
          phase: 'BR()',
          attributes: {},
          text: `var entry=Number(instance.getVariant('entry')||0)+1;
          instance.setVariant('entry',entry);instance.setVariant('inEntry',true);
          ${source}GROUP.value=${found ? "entry===1?'2':'1'" : "'none'"};
          ${source}COUNT.value=10*entry;
          ${source}NOTE.value='BU value';${source}NOTE.setEditable(false);
          ${source}NOTE.setWarning('BU state');${source}NOTE.setColor('blue');
          category_NAME.value='BU reference';category_NAME.setEnabled(false);
          category_NAME.setWarning('BU reference state');category_NAME.setValueList(['Alpha','Beta']);`,
        },
        {
          id: 'reference-read',
          name: 'reference-read',
          event: 'AR',
          phase: 'AR(category)',
          attributes: {},
          text: `if(instance.getVariant('inEntry')===true) {
            var reads=instance.getVariant('referenceReads')||[];
            function capture(stage) { reads.push({entry:instance.getVariant('entry'),stage:stage,
              current:category_NAME.value,old:category_NAME.getOldValue(),changed:category_NAME.isValueChanged()}); }
            capture('loaded');
            category_NAME.value='AR reference';capture('assigned');
            category_NAME.value=category_NAME.getOldValue();capture('reverted');
            category_NAME.value='AR reference';instance.setVariant('referenceReads',reads);
          }`,
        },
        {
          id: 'entry-state',
          name: 'entry-state',
          event: 'BU',
          phase: 'AR()',
          attributes: {},
          text: `var entries=instance.getVariant('entryStates')||[];
          entries.push({count:${source}COUNT.value,oldCount:${source}COUNT.getOldValue(),countChanged:${source}COUNT.isValueChanged(),
            reference:category_NAME.value,oldReference:category_NAME.getOldValue(),referenceChanged:category_NAME.isValueChanged()});
          instance.setVariant('entryStates',entries);instance.returnMap.put('ENTRY_STATES',entries);
          instance.returnMap.put('REFERENCE_READS',instance.getVariant('referenceReads')||[]);
          instance.setVariant('inEntry',false);`,
        },
      ];
    });
    let state = await f.query(await f.start());
    const offer = f.dialog(state).page!.records[0]!;
    expect(offer.key.ID).toBe('3');
    state = await f.button(state, 'NEXT', {
      selections: [{ key: offer.key, revision: offer.revision }],
    });
    for (let entry = 1; entry <= 2; entry++) {
      const row = f.dialog(state).rows[0]!;
      expect(row.values[f.table.id + '.NOTE']).toBe('BU value');
      expect(row.values[f.table.id + '.COUNT']).toBe(entry === 1 ? '10' : '19');
      expect(row.values['category.NAME']).toBe(found ? 'AR reference' : 'BU reference');
      expect(row.fieldStates?.[f.table.id + '.NOTE']).toMatchObject({
        editable: false,
        warning: 'BU state',
        color: 'blue',
      });
      expect(row.fieldStates?.['category.NAME']).toMatchObject({
        enabled: false,
        warning: 'BU reference state',
        valueList: ['Alpha', 'Beta'],
      });
      if (entry === 1) {
        state = await f.button(state, 'PREV', {
          edits: [
            { key: row.key, revision: row.revision, values: { [f.table.id + '.COUNT']: '19' } },
          ],
        });
        state = await f.button(state, 'NEXT');
      }
    }
    state = await f.button(state, 'EXIT');
    expect(state.result?.REFERENCE_READS).toEqual(
      found
        ? ['Beta', 'Alpha'].flatMap((old, index) => [
            { entry: index + 1, stage: 'loaded', current: old, old, changed: false },
            { entry: index + 1, stage: 'assigned', current: 'AR reference', old, changed: true },
            { entry: index + 1, stage: 'reverted', current: old, old, changed: false },
          ])
        : [],
    );
    expect(state.result?.ENTRY_STATES).toEqual(
      ['Beta', 'Alpha'].map((old, index) => ({
        count: 10 * (index + 1),
        oldCount: 3,
        countChanged: true,
        reference: found ? 'AR reference' : 'BU reference',
        oldReference: found ? old : '',
        referenceChanged: true,
      })),
    );
    expect(state.result?.RETURN_CODE).toBe('21');
  });

test('batch reply boundary accepts 199/200/201 rows without widening other selection frames', () => {
  for (const count of [199, 200, 201]) {
    const rows = Array.from({ length: count }, (_, index) => ({
      key: { ID: String(index) },
      revision: 'revision',
    }));
    expect(
      executionReplySchema.parse({ stepId: randomUUID(), action: 'batchSelect', selections: rows })
        .selections,
    ).toHaveLength(count);
    expect(
      executionReplySchema.parse({
        stepId: randomUUID(),
        action: 'batchEdit',
        edits: rows.map((row) => ({ ...row, values: { NOTE: 'draft' } })),
      }).edits,
    ).toHaveLength(count);
    expect(
      executionReplySchema.safeParse({
        stepId: randomUUID(),
        action: 'returnRows',
        selections: rows,
      }).success,
    ).toBe(count <= 200);
  }
});

test('251 targets across pages remain one selected/edit set through NEXT, edit paging, PREV, re-entry, restore and replay', async () => {
  const f = await setup('LargeBatch', (f) => {
    f.seed.scripts[0]!.text = f.seed.scripts[0]!.text.replace('i<=3;', 'i<=251;');
  });
  let state = await f.query(await f.start());
  // This whole-set navigation regression explicitly completes D13 reading first.
  state = await f.reply(state, {
    action: 'batchQuery',
    query: executeQuerySchema.parse({ ...f.dialog(state).query, readAll: true }),
  });
  const refresh = f.dialog(state).query!.refresh;
  const offer = f.dialog(state).page!.records[0]!;
  expect(() =>
    f.reply(state, {
      action: 'batchSelect',
      selectionDelta: {
        select: true,
        rows: [{ key: { ...offer.key, ID: '999' }, revision: offer.revision }],
      },
    }),
  ).toThrow('再検索');
  const duplicate = { key: offer.key, revision: offer.revision };
  expect(() =>
    f.reply(state, {
      action: 'batchSelect',
      selectionDelta: { select: true, rows: [duplicate, duplicate] },
    }),
  ).toThrow('重複');
  expect(f.dialog(f.store.executionState(f.id, state.id, 'owner')).selected).toEqual([]);
  for (let offset = 0; offset < 251; offset += 50) {
    if (offset)
      state = await f.reply(state, {
        action: 'batchQuery',
        query: { search: '', direction: 'asc', filters: '{}', offset, refresh },
      });
    const marks = {
      stepId: state.pending!.stepId,
      action: 'batchSelect' as const,
      cancel: false,
      values: {},
      selectionDelta: {
        select: true,
        rows: f.dialog(state).page!.records.map(({ key, revision }) => ({ key, revision })),
      },
    };
    state = await f.store.replyExecution(
      f.id,
      state.id,
      executionReplySchema.parse(marks),
      'owner',
    );
    expect(
      await f.store.replyExecution(f.id, state.id, executionReplySchema.parse(marks), 'owner'),
    ).toEqual(state);
    expect(f.dialog(state).selected).toHaveLength(Math.min(offset + 50, 251));
  }
  const selected = f.dialog(state).selected;
  expect(f.dialog(f.store.executionState(f.id, state.id, 'owner')).selected).toEqual(selected);
  state = await f.button(state, 'NEXT');
  expect(f.dialog(state).rows).toHaveLength(251);
  expect(f.dialog(state).rows.map(({ key, revision }) => ({ key, revision }))).toEqual(selected);
  const edits = f.dialog(state).rows.map(({ key, revision }) => ({
    key,
    revision,
    values: { [f.table.id + '.NOTE']: 'held-' + key.ID },
  }));
  state = await f.reply(
    state,
    executionReplySchema.parse({ stepId: state.pending!.stepId, action: 'batchEdit', edits }),
  );
  state = await f.reply(state, { action: 'batchEdit', editOffset: 200 });
  const restored = f.dialog(f.store.executionState(f.id, state.id, 'owner'));
  expect(restored.editOffset).toBe(200);
  expect(
    restored.rows.every((row) => row.values[f.table.id + '.NOTE'] === 'held-' + row.key.ID),
  ).toBe(true);
  expect(() => f.reply(state, { action: 'batchEdit', editOffset: 300 })).toThrow('編集ページ');
  state = await f.button(state, 'PREV');
  expect(f.dialog(state).selected).toEqual(selected);
  state = await f.button(state, 'NEXT');
  expect(f.dialog(state).rows).toHaveLength(251);
  expect(
    f.dialog(state).rows.every((row) => row.values[f.table.id + '.NOTE'] === 'held-' + row.key.ID),
  ).toBe(true);
  state = await f.button(state, 'EXIT');
  expect(state.result?.RETURN_CODE).toBe('21');
  expect(
    f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', ID: '1' }, 'owner').values[
      f.table.id + '.NOTE'
    ],
  ).toBe('row1');
});

test('common child entry observes parent pending transaction and returns original 21; abort rolls back; new revision start is guarded', async () => {
  const f = await setup('NestedBatch');
  let state = await f.start(f.root.id);
  state = await f.query(state);
  expect(
    f.dialog(state).page!.records.find((row) => row.key.ID === '1')!.values[f.table.id + '.COUNT'],
  ).toBe('8');
  state = await f.button(state, 'EXIT');
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({
    OWNER: 'retained',
    CONTEXT: { note: 'same invocation' },
    RETURN_CODE: '21',
  });
  expect(
    f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', ID: '1' }, 'owner').values[
      f.table.id + '.COUNT'
    ],
  ).toBe('8');
  const second = await f.start(f.root.id);
  expect((await f.store.cancelExecution(f.id, second.id, 'owner')).status).toBe('cancelled');
  expect(() =>
    f.store.startExecution(
      f.id,
      f.batch.id,
      { requestId: randomUUID(), definitionRevision: 99, parameters: {} },
      'owner',
    ),
  ).toThrow('実行定義');
});

test('ordinary EXIT does not commit a suspended caller; original cancelWithMessage is 01 on main and preserves the current 21 on SubList', async () => {
  const held = await setup('BatchUncommitted', (f) => {
    f.root.scripts[0]!.text = f.root.scripts[0]!.text.replace(
      "if (instance.returnMap.get('RETURN_CODE') !== '99') instance.commit();",
      "var d=session.getOptionDialog();d.addOption('Commit');d.request('caller decides');instance.commit();",
    );
  });
  let state = await held.query(await held.start(held.root.id));
  state = await held.button(state, 'EXIT');
  expect(state.pending?.dialog.title).toBe('caller decides');
  expect(state.commits).toBe(0);
  expect((await held.store.cancelExecution(held.id, state.id, 'owner')).status).toBe('cancelled');
  expect(
    held.store.applicationRecord(held.id, held.edit.id, { TENANT: '2026', ID: '1' }, 'owner')
      .values[held.table.id + '.COUNT'],
  ).toBe('1');
  for (const stage of ['main', 'edit']) {
    const f = await setup('BatchCancel' + stage, (f) => {
      f.batch.scripts[stage === 'main' ? 0 : 1]!.text =
        "instance.cancelWithMessage('source cancellation');";
    });
    state = await f.query(await f.start());
    if (stage === 'edit') {
      const row = f.dialog(state).page!.records[0]!;
      state = await f.button(state, 'NEXT', {
        selections: [{ key: row.key, revision: row.revision }],
      });
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      RETURN_CODE: stage === 'main' ? '01' : '21',
    });
    // Native cancellation displays a modal message; it does not create a return key.
    expect(state.result?.RETURN_MESSAGE).toBeUndefined();
    expect(state.logs).toContain('source cancellation');
  }
});

test('invalid typed filters are retryable; normal escape routes MENU; no cross-definition offers', async () => {
  const f = await setup('BatchError');
  let state = await f.start();
  expect(() => f.store.applicationList(f.id, f.list.id, {}, 'owner')).toThrow('入力待ち');
  state = await f.reply(state, { cancel: true, source: 'MENU' });
  expect(state.result).toMatchObject({ RETURN_CODE: '21', RETURN_TO: 'MENU' });
  state = await f.start(f.root.id);
  expect(() => f.query(state, '{"1":"not numeric"}')).toThrow('型・桁数');
  expect(f.store.executionState(f.id, state.id, 'owner').pending!.stepId).toBe(
    state.pending!.stepId,
  );
  state = await f.query(state, '{"1":"2"}');
  expect(f.dialog(state).page!.records).toHaveLength(3);
  expect((await f.store.cancelExecution(f.id, state.id, 'owner')).status).toBe('cancelled');
  expect(
    f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', ID: '1' }, 'owner').values[
      f.table.id + '.COUNT'
    ],
  ).toBe('1');
});

test('native source-row read blocks accumulate selected offers without re-reading on restore', async () => {
  const f = await setup('BatchBlocks', (f) => {
    f.batch.attributes.InitialListing = 'T';
    f.batch.attributes.InitialReadCount = '1';
  });
  let state = await f.start();
  expect(f.dialog(state).page).toMatchObject({ readCount: 1, hasMore: true });
  const row = f.dialog(state).page!.records[0]!;
  const selected = [{ key: row.key, revision: row.revision }];
  state = await f.reply(state, { action: 'batchSelect', selections: selected });
  state = await f.reply(state, {
    action: 'batchQuery',
    query: { search: '', direction: 'asc', offset: 1, more: true },
  });
  expect(f.dialog(state).page).toMatchObject({ readCount: 2, hasMore: true });
  expect(f.dialog(state).page!.records).toHaveLength(2);
  expect(f.dialog(state).selected).toEqual(selected);
  state = await f.button(state, 'NEXT');
  expect(f.dialog(state).rows[0]!.key).toEqual(row.key);
  state = await f.button(state, 'EXIT');
  expect(state.result?.READS).toBe(3);
});

test('editable cell PROMPT_CALL suspends the common engine and restores row drafts without trusting client result maps', async () => {
  const f = await setup('BatchPrompt', (f) => {
    const source = f.table.id + '.NOTE';
    f.batch.columns.find((column) => column.source === source)!.options =
      `PROMPT_CALL(${f.root.id}),PROMPT_CALL_TO_PUT(${source}),PROMPT_CALL_TO_PUT_TO(INPUT),PROMPT_CALL_TO_GET(OUTPUT),PROMPT_CALL_TO_GET_TO(${source})`;
    f.root.scripts[0]!.text =
      "var d=session.getOptionDialog();d.addOption('OK');d.request('cell child');instance.returnMap.put('OUTPUT',String(instance.parmMap.get('INPUT'))+' child');";
  });
  let state = await f.query(await f.start());
  const row = f.dialog(state).page!.records[0]!;
  state = await f.button(state, 'NEXT', { selections: [{ key: row.key, revision: row.revision }] });
  state = await f.reply(state, {
    action: 'batchCellPrompt',
    source: f.table.id + '.NOTE',
    selection: { key: row.key, revision: row.revision },
    edits: [{ key: row.key, revision: row.revision, values: { [f.table.id + '.NOTE']: 'draft' } }],
  });
  expect(state.pending?.dialog.kind).toBe('option');
  state = await f.reply(state, { choice: 0 });
  expect(f.dialog(state).stage).toBe('edit');
  expect(f.dialog(state).rows[0]!.values[f.table.id + '.NOTE']).toBe('draft child');
  expect(f.dialog(state).selected).toEqual([{ key: row.key, revision: row.revision }]);
  state = await f.button(state, 'EXIT');
  expect(state.result?.RETURN_CODE).toBe('21');
});

test('PROMPT_LIST uses composite-key constrained server candidates and maps reference keys into retained cells only', async () => {
  const f = await setup('BatchReference', (f) => {
    f.batch.columns.find((column) => column.source === 'category.NAME')!.options = 'PROMPT_LIST';
  });
  let state = await f.query(await f.start(), '{"0":"Alpha"}');
  const row = f.dialog(state).page!.records[0]!;
  state = await f.button(state, 'NEXT', { selections: [{ key: row.key, revision: row.revision }] });
  const list = f.dialog(state).lists[0]!['category.NAME']!;
  const choice = list.findIndex((candidate) => candidate.label === 'Beta');
  expect(choice).toBeGreaterThan(0);
  expect(list[choice]!.key).toEqual({
    [f.table.id + '.TENANT']: '2026',
    [f.table.id + '.GROUP']: '2',
  });
  expect(() =>
    f.reply(state, {
      action: 'batchList',
      source: 'category.NAME',
      selection: { key: row.key, revision: row.revision },
      choice: 999,
    }),
  ).toThrow('参照候補');
  state = await f.reply(state, {
    action: 'batchList',
    source: 'category.NAME',
    selection: { key: row.key, revision: row.revision },
    choice,
  });
  expect(f.dialog(state).rows[0]!.values).toMatchObject({
    'category.NAME': 'Beta',
    [f.table.id + '.GROUP']: '2',
  });
  state = await f.button(state, 'EXIT');
  expect(state.result?.RETURN_CODE).toBe('21');
  expect(
    f.store.applicationRecord(f.id, f.edit.id, row.key, 'owner').values[f.table.id + '.GROUP'],
  ).toBe('1');
});

test('column resort uses retained typed values and resets marks without re-running read rules', async () => {
  const f = await setup('BatchSort');
  let state = await f.query(await f.start());
  const row = f.dialog(state).page!.records[0]!;
  state = await f.reply(state, {
    action: 'batchSelect',
    selections: [{ key: row.key, revision: row.revision }],
  });
  state = await f.reply(state, {
    action: 'batchSort',
    query: { search: '', offset: 0, direction: 'asc', sort: f.table.id + '.ID' },
  });
  expect(f.dialog(state).page!.records.map((row) => row.key.ID)).toEqual(['1', '2', '3']);
  expect(f.dialog(state).selected).toEqual([]);
  state = await f.button(state, 'EXIT');
  expect(state.result?.READS).toBe(3);
});

test('source read-rule errors produce 99 and roll back pending parent writes', async () => {
  const f = await setup('BatchFailure', (f) => {
    f.batch.scripts[0]!.text = "throw new Error('source read failure')";
  });
  const state = await f.query(await f.start(f.root.id));
  expect(state.status).toBe('completed');
  expect(state.result?.RETURN_CODE).toBe('99');
  expect(state.logs.join('\n')).toContain('source read failure');
  expect(
    f.store.applicationRecord(f.id, f.edit.id, { TENANT: '2026', ID: '1' }, 'owner').values[
      f.table.id + '.COUNT'
    ],
  ).toBe('1');
  const direct = await f.query(await f.start());
  expect(direct.status).toBe('completed');
  expect(direct.result).toMatchObject({ RETURN_CODE: '99' });
  expect(direct.result).not.toHaveProperty('RETURN_MESSAGE');
  expect(direct.logs.join('\n')).toContain('source read failure');
});

test('XF110 source-backed buttons are screen-specific and dependency actions cannot be promoted to success', () => {
  const f = batchFixture();
  expect(batchButtons(f.document, f.batch, 'main').map((button) => button.action)).toEqual([
    'EXIT',
    'NEXT',
  ]);
  expect(
    batchButtons(f.document, f.batch, 'edit').map((button) => [button.action, button.enabled]),
  ).toEqual([
    ['EXIT', true],
    ['PREV', true],
    ['UPDATE', true],
  ]);
});
