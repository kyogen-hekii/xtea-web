import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecutionState, ExecutionReply } from '@xtea/model';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';

function setup(prefix: string, text: string, child?: string) {
  const f = executionFixture(prefix);
  f.root.scripts[0]!.text = text.replaceAll('$TABLE', f.table.id).replaceAll('$CHILD', f.child.id);
  if (child) f.child.scripts[0]!.text = child;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-checklist-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (parameters: Record<string, unknown> = {}, client = 'owner') =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      client,
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  return { f, store, id, start, reply };
}
const insert =
  "var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',1);op.setValueOf('COUNT',1);op.execute();";

test.each(['Checklist', 'Unrelated'])(
  'CheckList APIs match distributed Driver behavior across seven cases (%s)',
  async (prefix) => {
    const original = JSON.parse(
      readFileSync(
        new URL('../../../docs/inventory/driver-checklist-reference.json', import.meta.url),
        'utf8',
      ),
    );
    const expected = original.binary.checkLists;
    expect(
      expected.map(({ rowsBefore: _a, rowsAfter: _b, ...item }: Record<string, unknown>) => item),
    ).toEqual(
      original.pinned.checkLists.map(
        ({ rowsBefore: _a, rowsAfter: _b, ...item }: Record<string, unknown>) => item,
      ),
    );
    const cases = expected.map((item: { case: string }) => item.case);
    const f = setup(
      prefix,
      insert +
        `
    var d=session.getCheckListDialog();
    if(d!==session.getCheckListDialog()) throw new Error('identity');
    var results=[];
    for(var scenario of ${JSON.stringify(cases)}) {
      d.clear();d.addRow(' B ','Beta',true);d.addRow('A','Alpha');d.addRow('C','Gamma',true);
      if(scenario!=='reused') d.sortList(scenario!=='explicit-descending');
      if(scenario==='explicit-descending') d.setListSelected(';A;;unknown;C;');
      if(scenario==='duplicate') {d.addRow('B','ignored',false);d.addRow('D','Beta',true);d.addRow(' E ','  spaced  ',true);}
      if(scenario==='empty-key') {d.clear();d.addRow('','Empty',true);}
      var before=d.getRowCount(),reply=d.request(scenario),selected=d.getListSelected(),hasB=d.isSelected('B');d.clear();
      results.push({case:scenario,rowsBefore:before,reply,selected,hasB,rowsAfter:d.getRowCount(),selectedAfterClear:d.getListSelected()});
    }
    instance.commit();instance.returnMap.put('results',results);
  `,
    );
    let state = await f.start();
    for (const item of expected) {
      expect(state.status, state.error).toBe('waiting');
      const dialog = state.pending!.dialog;
      if (dialog.kind !== 'checklist') throw new Error('Expected checklist');
      expect(dialog.rows).toEqual(item.presented);
      expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
      const checked =
        item.case === 'explicit-descending'
          ? ['C', 'B']
          : item.case === 'empty'
            ? []
            : dialog.rows.filter((row) => row.selected).map((row) => row.key);
      const input = { cancel: item.case === 'cancel', checked };
      const previous = state;
      state = await f.reply(previous, input);
      expect(await f.reply(previous, input)).toEqual(state);
    }
    expect(state.status, state.error).toBe('completed');
    expect(state.commits).toBe(1);
    expect(state.result?.results).toEqual(
      expected.map(({ presented: _p, ...item }: Record<string, unknown>) => item),
    );
  },
);

test('checklist rejects forged/duplicate selections and preserves the same wait; cancellation rolls back pending writes', async () => {
  const f = setup(
    'Guard',
    insert +
      "var d=session.getCheckListDialog();d.addRow('known','Known');d.request('Wait');instance.cancelWithMessage('abort');",
  );
  const state = await f.start();
  for (const checked of [undefined, ['forged'], ['known', 'known']]) {
    expect(() => f.reply(state, { checked })).toThrow('表示されたチェック');
    expect(f.store.executionState(f.id, state.id, 'owner')).toEqual(state);
  }
  const done = await f.reply(state, { checked: [], cancel: true });
  expect(done.status).toBe('failed');
  expect(done.error).toContain('abort');
  expect(
    f.store.applicationList(
      f.id,
      f.f.document.functions.find((fn) => fn.type === 'XF100')!.id,
      {},
      'owner',
    ).total,
  ).toBe(0);
});

test('a session shares checklist state across child VMs and runs, independent of rollback and other clients', async () => {
  const f = setup(
    'Nested',
    `
    var d=session.getCheckListDialog();
    if(instance.parmMap.get('read')) {
      instance.returnMap.put('keys',d.getListSelected());instance.returnMap.put('count',d.getRowCount());
    } else {
      d.clear();d.addRow('A','Alpha');d.addRow('Z','Zulu',true);d.sortList(false);
      instance.callFunction('$CHILD');instance.rollback();
      instance.returnMap.put('keys',d.getListSelected());instance.returnMap.put('count',d.getRowCount());
      d.addRow('A','Alpha',true);d.addRow('Z','Zulu',true);d.request('After child');
      instance.returnMap.put('keys',d.getListSelected());
    }
  `,
    "var d=session.getCheckListDialog();d.request('Child');instance.returnMap.put('child',d.getListSelected());",
  );
  let state = await f.start();
  expect(state.pending?.dialog.title).toBe('Child');
  state = await f.reply(state, { checked: ['Z'] });
  if (state.pending?.dialog.kind !== 'checklist') throw new Error('Expected checklist');
  expect(state.pending.dialog.rows.map((row) => row.key)).toEqual(['Z', 'A']);
  state = await f.reply(state, { checked: ['A', 'Z'] });
  expect(state.result).toMatchObject({ keys: 'Z;A', count: 2, child: 'Z' });
  expect((await f.start({ read: true })).result).toMatchObject({ keys: 'Z;A', count: 2 });
  expect((await f.start({ read: true }, 'another')).result).toMatchObject({ keys: '', count: 0 });
  f.store.endApplicationSession(f.id, 'owner');
  expect((await f.start({ read: true })).result).toMatchObject({ keys: '', count: 0 });
});

test('global stop clears pending choices without publishing provisional business data', async () => {
  const f = setup(
    'Stop',
    insert +
      "var d=session.getCheckListDialog();d.addRow('A','Alpha',true);d.request('Stop');instance.commit();",
  );
  const state = await f.start();
  expect((await f.store.cancelExecution(f.id, state.id, 'owner')).status).toBe('cancelled');
  expect(
    f.store.applicationList(
      f.id,
      f.f.document.functions.find((fn) => fn.type === 'XF100')!.id,
      {},
      'owner',
    ).total,
  ).toBe(0);
});
