import { test, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  executionReplySchema,
  type ExecutionState,
  type ExecutionReply,
  type ApplicationDefinition,
} from '@xtea/model';
import { CheckList } from './application-check-list';
import { executionFixture } from '../../../tests/fixtures/execution';
import { ProjectStore } from './index';
import {
  applicationFromLegacy,
  exportRuntimeFunctionsXml,
  importLegacyFiles,
} from '@xtea/legacy-import';
import manifest from '../../../docs/inventory/o09-comparisons.json';

function setup(prefix: string, text: string, child?: string, imported = false) {
  const f = executionFixture(prefix);
  f.root.scripts[0]!.text = text.replaceAll('$TABLE', f.table.id).replaceAll('$CHILD', f.child.id);
  if (child) f.child.scripts[0]!.text = child;
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-checklist-')));
  const id = store.create({ name: prefix }).id;
  let definition: ApplicationDefinition = f.definition;
  if (imported) {
    const { bundle, sources } = importLegacyFiles({
      name: 'Imported native CheckList inputs',
      files: [
        {
          name: 'checks.xeaf',
          base64: Buffer.from(exportRuntimeFunctionsXml(f.document)).toString('base64'),
        },
      ],
    });
    definition = applicationFromLegacy(
      bundle,
      Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
    );
  }
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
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

test('W14 every retained CheckList capture is consumed with version-specific counts visible', () => {
  const reference = JSON.parse(
    readFileSync('docs/inventory/driver-checklist-reference.json', 'utf8'),
  );
  const files = [
    'docs/inventory/driver-button-reference.json',
    'docs/inventory/driver-checklist-reference.json',
    'docs/inventory/driver-column-value-reference.json',
    'docs/inventory/driver-header-execution-reference.json',
    'docs/inventory/driver-header-reference.json',
    'docs/inventory/driver-multi-row-reference.json',
    'docs/inventory/driver-return-routing-reference.json',
    'docs/inventory/driver-selection-exit-reference.json',
  ];
  expect(
    manifest.captures
      .filter((cap) => cap.roots.some((root) => root.endsWith('/checkLists')))
      .map((cap) => cap.file),
  ).toEqual(files);
  for (const file of files) {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    for (const side of ['binary', 'pinned'])
      expect(value[side].checkLists).toEqual(reference[side].checkLists);
  }
  expect(
    reference.binary.checkLists.map((item: { rowsBefore: number; rowsAfter: number }) => [
      item.rowsBefore,
      item.rowsAfter,
    ]),
  ).not.toEqual(
    reference.pinned.checkLists.map((item: { rowsBefore: number; rowsAfter: number }) => [
      item.rowsBefore,
      item.rowsAfter,
    ]),
  );
});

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
      undefined,
      prefix === 'Unrelated', // Alternate test case exercises the imported route.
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
  expect(done.status).toBe('completed');
  expect(done.result?.RETURN_CODE).toBe('99');
  expect(done.logs.join('\n')).toContain('abort');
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

test('unsorted replacement order, default sort, Java trim and semicolon edge cases', () => {
  const d = new CheckList();
  d.operation('addRow', [' B ', 'Beta', true]);
  d.operation('addRow', ['A', 'Alpha']);
  d.operation('addRow', ['B', 'ignored', true]);
  d.operation('addRow', ['C', 'Beta']);
  d.operation('addRow', ['B', 'New Beta', true]); // Old B was displaced; can be offered again.
  d.operation('addRow', ['\u00a0X\u00a0', 'Unicode spaces', true]);
  expect(d.request('Unsorted').rows.map((row) => row.key)).toEqual([
    'C',
    'A',
    'B',
    '\u00a0X\u00a0',
  ]);
  d.operation('sortList', []);
  expect(d.request('Ascending').rows.map((row) => row.label)).toEqual([
    'Alpha',
    'Beta',
    'New Beta',
    'Unicode spaces',
  ]);
  d.operation('clear', []);
  d.operation('addRow', ['', 'Alpha empty', true]);
  d.operation('addRow', ['A;B', 'Beta token', true]);
  d.operation('addRow', ['', 'duplicate empty', true]);
  const dialog = d.request('Semicolon');
  expect(d.accept(dialog, ['', 'A;B'], false)).toBe(0);
  expect(d.operation('getListSelected', [])).toBe('A;B');
  expect(d.operation('isSelected', ['A;B'])).toBe(false);
  expect(d.operation('isSelected', ['A'])).toBe(true);
  expect(d.operation('getRowCount', [])).toBe(2);
  expect(d.request('Repeated empty').rows).toEqual([]);
  expect(d.operation('getListSelected', [])).toBe('');
  expect(d.accept(d.request('Cancel'), [], true)).toBe(-1);
});

test('malformed checklist definitions fail visibly without replacing pending rows', () => {
  const d = new CheckList();
  d.operation('addRow', ['A', 'Alpha', true]);
  for (const args of [
    [123, 'label'],
    ['B'.repeat(129), 'label'],
    ['B', 'label'.repeat(201)],
  ])
    expect(() => d.operation('addRow', args)).toThrow('文字列');
  for (const title of [null, {}, 'T'.repeat(1001)])
    expect(() => d.request(title)).toThrow('タイトル');
  expect(() => d.operation('unknown', [])).toThrow('未対応');
  expect(d.request('Valid').rows).toEqual([{ key: 'A', label: 'Alpha', selected: true }]);
});

test('setWidth persists through clear/OK/cancel and rejects malformed widths', () => {
  const d = new CheckList();
  expect(d.request('Default').width).toBe(300);
  for (const width of [0, -1, 1.2, Infinity, NaN, '700', 2147483648])
    expect(() => d.operation('setWidth', [width])).toThrow('幅');
  d.operation('setWidth', [720]);
  d.operation('addRow', ['A', 'Alpha', true]);
  const dialog = d.request('Wide');
  expect(dialog.width).toBe(720);
  d.accept(dialog, ['A'], false);
  d.clear();
  expect(d.request('Reuse').width).toBe(720);
  d.accept(d.request('Cancel'), [], true);
  expect(d.request('Again').width).toBe(720);
});

test.each(['LargeChoices', 'DifferentChoices'])(
  'more than 200 rows and answers traverse the suspended VM and boundary schema (%s)',
  async (prefix) => {
    const f = setup(
      prefix,
      insert +
        `
    var d=session.getCheckListDialog();d.clear();d.setWidth(720);
    for(var i=0;i<260;i++) d.addRow('K'+i,'Row '+String(i).padStart(3,'0'),true);
    d.sortList(false);
    d.setListSelected('${Array.from({ length: 260 }, (_, i) => 'K' + i).join(';')}');
    var held={value:41};instance.setVariant('held',held);
    var reply=d.request('Large');
    if(held!==instance.getVariant('held')) throw Error('VM lost');
    instance.returnMap.put('reply',reply);instance.returnMap.put('selected',d.getListSelected());
    instance.returnMap.put('count',d.getRowCount());instance.commit();
  `,
    );
    const waiting = await f.start();
    expect(waiting.status, waiting.error).toBe('waiting');
    if (waiting.pending?.dialog.kind !== 'checklist') throw Error('Expected checklist');
    expect(waiting.pending.dialog.rows).toHaveLength(260);
    expect(waiting.pending.dialog.rows.every((row) => row.selected)).toBe(true);
    expect(waiting.pending.dialog.width).toBe(720);
    const checked = Array.from({ length: 260 }, (_, i) => 'K' + i);
    const input = executionReplySchema.parse({ stepId: waiting.pending.stepId, checked });
    const done = await f.reply(waiting, input);
    expect(done.status, done.error).toBe('completed');
    expect(done.result).toMatchObject({
      reply: 0,
      count: 260,
      selected: waiting.pending.dialog.rows.map((row) => row.key).join(';'),
    });
    expect(done.commits).toBe(1);
  },
);

test('owner, stale step, replay mismatch, extraneous action and definition changes are rejected', async () => {
  const f = setup(
    'ReplyGuards',
    `var d=session.getCheckListDialog();d.clear();d.addRow('A','Alpha');d.request('First');d.addRow('B','Beta');d.request('Second');`,
  );
  const first = await f.start();
  const input = { stepId: first.pending!.stepId, cancel: false, values: {}, checked: ['A'] };
  expect(() => f.store.replyExecution(f.id, first.id, input, 'other')).toThrow();
  expect(() => f.store.executionState(f.id, first.id, 'other')).toThrow();
  expect(() => f.store.saveApplication(f.id, 1, f.f.definition)).toThrow('入力待ち');
  expect(() => f.store.applyApplication(f.id, 1, f.f.document.id)).toThrow('入力待ち');
  expect(() => f.reply(first, { stepId: randomUUID(), checked: [] })).toThrow('終了');
  expect(() => f.reply(first, { action: 'save', checked: ['A'] })).toThrow('チェック');
  expect(() => f.reply(first, { values: { forged: 'value' }, checked: ['A'] })).toThrow('チェック');
  expect(() => f.reply(first, { cancel: true, checked: ['forged'] })).toThrow('チェック');
  for (const patch of [
    { choice: 0 },
    { source: 'foreign-control' },
    { query: { search: '', offset: 0, direction: 'asc' as const } },
    { selection: { key: { ID: '1' }, revision: 'foreign' } },
    { selections: [] },
  ]) {
    expect(() => f.reply(first, { checked: ['A'], ...patch })).toThrow('チェック');
    expect(() => f.reply(first, { cancel: true, checked: [], ...patch })).toThrow('チェック');
    expect(f.store.executionState(f.id, first.id, 'owner')).toEqual(first);
  }
  const second = await f.reply(first, { checked: ['A'] });
  expect(second.pending?.dialog.title).toBe('Second');
  expect(await f.reply(first, { checked: ['A'] })).toEqual(second);
  expect(() => f.reply(first, { checked: [] })).toThrow('異なる');
  await f.reply(second, { cancel: true });
  f.store.saveApplication(f.id, 1, f.f.definition);
  f.store.applyApplication(f.id, 2, f.f.document.id);
  expect(() => f.start()).toThrow();
  const fresh = await f.store.startExecution(
    f.id,
    f.f.root.id,
    { requestId: randomUUID(), definitionRevision: 2, parameters: {} },
    'owner',
  );
  expect(fresh.pending?.dialog.title).toBe('First');
  await f.store.cancelExecution(f.id, fresh.id, 'owner');
});
