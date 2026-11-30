import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { executionReplySchema, type ExecutionState, type HeaderTreeAction } from '@xtea/model';
import { headerTreeFixture } from '../../../tests/fixtures/header-tree';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { HeaderTree } from './application-header-tree';

function dialog(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  const dialog = state.pending?.dialog;
  if (dialog?.kind !== 'header' || !dialog.tree?.root) throw Error('Expected the composition tree');
  return { ...dialog, root: dialog.tree.root };
}

test('XF300 matches timestamps across temporal spellings and uses native label literals', () => {
  const f = headerTreeFixture('TemporalTree');
  const start = '2028-08-20 09:00:00';
  const end = '2028-08-21 09:00:00';
  f.table.fields.find(({ id }) => id === 'TENANT')!.type = 'TIMESTAMP';
  for (const id of ['UY', 'DY']) f.edge.fields.find((field) => field.id === id)!.type = 'TIMESTAMP';
  // This case exercises the graph adapter itself, independent of detail shape.
  f.document.functions = [f.edit, f.edgeEdit];
  f.document.tables = [f.table, f.edge];
  f.document.menus = [];
  f.header.attributes.StructureRootText = "'O''Brien: ';TITLE";
  f.header.attributes.StructureNodeIconsFieldID = 'TITLE';
  f.header.attributes.StructureNodeIconsFieldValues = "' Alpha ';'Beta'";
  f.header.attributes.StructureNodeIcons = 'spaced.png;beta.png';
  f.header.attributes.StructureNodeDefaultIcon = 'default.png';
  const dir = mkdtempSync(join(tmpdir(), 'xtea-tree-time-'));
  const store = new ProjectStore(dir);
  try {
    const id = store.create({ name: 'time' }).id;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    for (const [TENANT, CODE, TITLE] of [
      [start, 'A', '\tAlpha\r'],
      [end, 'B', 'Beta'],
    ])
      store.writeApplicationRecord(id, f.edit.id, 'create', {
        definitionRevision: 1,
        values: { TENANT: TENANT!, CODE: CODE!, TITLE: TITLE! },
      });
    store.writeApplicationRecord(id, f.edgeEdit.id, 'create', {
      definitionRevision: 1,
      values: {
        SEQ: '1',
        UY: start + '.000000',
        DY: end + '.000000',
        UC: 'A',
        DC: 'B',
        NOTE: 'linked',
      },
    });
    const db = openDatabase(join(dir, id, 'data.sqlite3'));
    try {
      const tree = new HeaderTree(f.document, f.header, f.table);
      tree.reset(db, {}, { TENANT: start, CODE: 'A' });
      expect(tree.view().root).toMatchObject({
        label: 'OBrien: Alpha',
        icon: 'default.png',
        children: [{ label: 'Beta: linked', icon: 'beta.png' }],
      });
      const child = tree.view().root!.children![0]!;
      expect(tree.selection(db, child.id).key?.CODE).toBe('B');
      tree.markSelected(child.id);
      expect(tree.change(db, 'headerTreeDirection', 'reverse')).toBe('');
      expect(tree.view().root?.children?.[0]?.label).toBe('Alpha: linked');
    } finally {
      db.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

for (const nested of [false, true]) {
  test(`XF300 composition follows both directions and keeps path-local cycles (${nested ? 'script child' : 'direct'})`, async () => {
    const f = headerTreeFixture(nested ? 'ChildParts' : 'DirectParts');
    Object.assign(f.header.attributes, {
      StructureNodeDefaultIcon: 'default.png',
      StructureNodeIconsFieldID: 'CODE',
      StructureNodeIconsFieldValues: "'B';'D'",
      StructureNodeIcons: 'part.gif;assembly.png',
    });
    f.edge.fields.find((field) => field.id === 'UY')!.type = 'BIGINT';
    f.edge.fields.find((field) => field.id === 'DC')!.type = 'VARCHAR';
    const dir = mkdtempSync(join(tmpdir(), 'xtea-tree-'));
    const store = new ProjectStore(dir);
    try {
      const id = store.create({ name: 'parts' }).id;
      store.saveApplication(id, 0, f.definition);
      store.applyApplication(id, 1, f.document.id);
      for (const [fn, rows] of [
        [f.edit, f.headers],
        [f.edgeEdit, f.edges],
      ] as const)
        for (const values of rows)
          store.writeApplicationRecord(id, fn.id, 'create', { definitionRevision: 1, values });
      const detailEdit = f.document.functions.find(({ id }) => id.endsWith('_TASK_EDIT'))!;
      for (const OWNER of ['A', 'D'])
        store.writeApplicationRecord(id, detailEdit.id, 'create', {
          definitionRevision: 1,
          values: { YEAR: '2026', OWNER, SEQ: '1', LABEL: 'detail ' + OWNER },
        });
      const start = (functionId: string) =>
        store.startExecution(
          id,
          functionId,
          {
            requestId: randomUUID(),
            definitionRevision: 1,
            parameters: nested
              ? { TENANT: '2026', CODE: 'A' }
              : { TENANT: '2026', CODE: 'B', [f.table.id + '.CODE']: 'A' },
          },
          'owner',
        );
      const act = (state: ExecutionState, action: HeaderTreeAction, source: string) =>
        store.replyExecution(
          id,
          state.id,
          executionReplySchema.parse({ stepId: state.pending!.stepId, action, source }),
          'owner',
        );
      let state = await start(nested ? f.root.id : f.header.id);
      const initial = dialog(state);
      expect(initial.root.label).toBe('起点: 部品A');
      expect(initial.root.children?.map(({ label, status }) => [label, status])).toEqual([
        ['2026 / X', 'missing'],
        ['部品C: AC', 'available'],
        ['部品B: AB', 'available'],
      ]);
      const [missing, c, b] = initial.root.children!;
      expect([initial.root.icon, missing!.icon, c!.icon, b!.icon]).toEqual([
        'default.png',
        undefined,
        'default.png',
        'part.gif',
      ]);
      expect(() => act(state, 'headerTreeSelect', missing!.id)).toThrow('構成ノード');
      expect(() => act(state, 'headerTreeExpand', randomUUID())).toThrow('構成ノード');
      expect(store.executionState(id, state.id, 'owner').pending?.stepId).toBe(
        state.pending?.stepId,
      );
      state = await act(state, 'headerTreeExpand', b!.id);
      state = await act(state, 'headerTreeExpand', c!.id);
      const [, branchC, branchB] = dialog(state).root.children!;
      const d1 = branchB!.children![0]!;
      const d2 = branchC!.children![0]!;
      expect(d1.id).not.toBe(d2.id);
      state = await act(state, 'headerTreeExpand', d1.id);
      const cycle = dialog(state).root.children![2]!.children![0]!.children![0]!;
      expect(cycle).toMatchObject({ status: 'cycle', label: '部品A: DA' });
      expect(() => act(state, 'headerTreeExpand', cycle.id)).toThrow('構成ノード');
      state = await act(state, 'headerTreeSelect', d2.id);
      expect(dialog(state).header.key.CODE).toBe('D');
      expect(dialog(state).page?.records.map(({ key }) => key.OWNER)).toEqual(['D']);
      expect(dialog(store.executionState(id, state.id, 'owner')).tree?.selected).toBe(d2.id);
      state = await act(state, 'headerTreeDirection', 'reverse');
      expect(dialog(state).root).toMatchObject({ label: '起点: 部品D', icon: 'assembly.png' });
      expect(dialog(state).root.children?.map(({ label }) => label)).toEqual([
        '部品C: CD',
        '部品B: BD',
      ]);
      expect(() => act(state, 'headerTreeSelect', d2.id)).toThrow('構成ノード');
      state = await act(state, 'headerTreeExpand', dialog(state).root.children![0]!.id);
      expect(dialog(state).root.children![0]!.children![0]!.label).toBe('部品A: AC');
      state = await act(
        state,
        'headerTreeSelect',
        dialog(state).root.children![0]!.children![0]!.id,
      );
      expect(dialog(state).header.key.CODE).toBe('A');
      state = await act(state, 'headerTreeDirection', 'forward');
      expect(dialog(state).root.label).toBe('起点: 部品A');
      await store.cancelExecution(id, state.id, 'owner');
    } finally {
      await store.closeExecutions();
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
