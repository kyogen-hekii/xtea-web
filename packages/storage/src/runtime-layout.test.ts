import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';
import { ProjectStore } from './index';

function setup() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-layout-')));
  const id = store.importLegacy(definitionInput).id;
  store.importLegacyData(id, encodeData(dataFixture()));
  return { store, id };
}
test('preview is read-only; saved column order, visibility, captions and sorting are used after reopening', () => {
  const { store, id } = setup();
  const { layout } = store.runtimeLayout(id);
  layout.title = '組織の一覧';
  layout.columns.reverse();
  layout.columns = layout.columns.map((column) => ({
    ...column,
    visible: column.source !== 'AT010.NRKANRISYA',
    caption: column.source === 'AT010.TXBUMON' ? 'チーム名' : column.caption,
  }));
  layout.sort = { source: 'AT010.CDBUMON', direction: 'desc' };
  const before = store.legacyDataOriginal(id);
  const preview = store.previewRuntimeLayout(id, layout);
  expect(preview.records.map((record) => record.key)).toEqual(['00002', '00001']);
  expect(store.runtimeWorkspace(id).definition!.title).toBe('部門管理');
  expect(store.runtimeWorkspace(id).activities).toEqual([]);
  expect(store.saveRuntimeLayout(id, layout).revision).toBe(1);
  const reopened = new ProjectStore(store.root);
  expect(reopened.runtimeWorkspace(id).definition).toMatchObject({
    title: layout.title,
    columns: layout.columns,
    sort: layout.sort,
    layoutRevision: 1,
  });
  expect(reopened.runtimeList(id).records.map((record) => record.key)).toEqual(['00002', '00001']);
  expect(reopened.legacyDataOriginal(id).equals(before)).toBe(true);
  expect(reopened.runtimeWorkspace(id).activities[0]!.operation).toBe('design');
});
test('rejects conflicting drafts, hidden-all, duplicate or injected fields without publishing changes', () => {
  const { store, id } = setup();
  const { layout } = store.runtimeLayout(id);
  store.saveRuntimeLayout(id, { ...layout, title: '先に保存' });
  expect(() => store.saveRuntimeLayout(id, { ...layout, title: '後から上書き' })).toThrow(
    '別の画面',
  );
  const latest = store.runtimeLayout(id).layout;
  expect(() =>
    store.saveRuntimeLayout(id, {
      ...latest,
      columns: latest.columns.map((column) => ({ ...column, visible: false })),
    }),
  ).toThrow('1つ以上');
  expect(() =>
    store.saveRuntimeLayout(id, {
      ...latest,
      columns: latest.columns.map(() => latest.columns[0]!),
    }),
  ).toThrow('一致しません');
  expect(() =>
    store.saveRuntimeLayout(id, {
      ...latest,
      sort: { source: 'CDBUMON;DROP TABLE', direction: 'asc' },
    }),
  ).toThrow('一致しません');
  expect(() => store.saveRuntimeLayout(id, { ...latest, sourceHash: 'a'.repeat(64) })).toThrow(
    '元の定義',
  );
  expect(store.runtimeWorkspace(id).definition!.title).toBe('先に保存');
  expect(store.runtimeWorkspace(id).activities).toHaveLength(1);
});
