import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  dataFixture,
  definitionBytes,
  definitionInput,
  encodeData,
} from '../../../tests/fixtures/legacy/data';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';

const values = { CDBUMON: 'OPS', TXBUMON: '業務推進部', NRKANRISYA: '00001', TXTEKIYO: null };
function setup() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-runtime-')));
  const id = store.importLegacy(definitionInput).id;
  store.importLegacyData(id, encodeData(dataFixture()));
  return { store, id };
}
test('compiles the imported XF100/XF200 definition and runs create, read, edit and delete with audit history', () => {
  const { store, id } = setup();
  const definition = store.runtimeWorkspace(id).definition!;
  expect(definition.fields.map((field) => [field.id, field.maxLength, field.required])).toEqual([
    ['CDBUMON', 5, true],
    ['TXBUMON', 30, true],
    ['NRKANRISYA', 5, true],
    ['TXTEKIYO', 300, false],
  ]);
  expect(
    definition.columns.filter((column) => column.visible).map((column) => column.caption),
  ).toEqual(['部門名', '管理者', '管理者名']);
  expect(store.runtimeEmployees(id).employees).toEqual([{ key: '00001', name: 'テスト担当' }]);
  const created = store.createRuntimeRecord(id, values);
  expect(created.counter).toBe('0');
  expect(created.values['AT020.TXKANJI']).toBe('テスト担当');
  expect(store.legacyDataSummary(id).currentCounts?.AT010).toBe(3);
  expect(store.legacyDataReport(id)!.tables[0]!.rowCount).toBe(2);
  expect(store.importLegacyData(id, encodeData(dataFixture())).unchanged).toBe(true);
  expect(store.runtimeDetail(id, created.key).record.revision).toBe(created.revision);
  const edited = store.updateRuntimeRecord(
    id,
    'OPS',
    { ...values, TXBUMON: '業務管理部' },
    created.revision,
  );
  expect(edited.counter).toBe('1');
  expect(edited.revision).not.toBe(created.revision);
  expect(new ProjectStore(store.root).runtimeList(id, '業務').records).toEqual([edited]);
  store.deleteRuntimeRecord(id, 'OPS', edited.revision);
  expect(store.runtimeList(id, '業務').total).toBe(0);
  expect(store.runtimeWorkspace(id).activities.map((item) => item.operation)).toEqual([
    'delete',
    'update',
    'create',
  ]);
});
test('enforces required fields, declared lengths, references, duplicate keys and immutable primary keys', () => {
  const { store, id } = setup();
  expect(() => store.createRuntimeRecord(id, { ...values, TXBUMON: ' ' })).toThrow('部門名を入力');
  expect(() => store.createRuntimeRecord(id, { ...values, TXBUMON: 'あ'.repeat(31) })).toThrow(
    '30文字',
  );
  expect(() => store.createRuntimeRecord(id, { ...values, NRKANRISYA: '99999' })).toThrow(
    '登録済みの従業員',
  );
  const created = store.createRuntimeRecord(id, values);
  expect(() => store.createRuntimeRecord(id, values)).toThrow('登録済み');
  expect(() =>
    store.updateRuntimeRecord(id, 'OPS', { ...values, CDBUMON: 'NEW' }, created.revision),
  ).toThrow('部門コードは変更');
  expect(store.runtimeWorkspace(id).activities).toHaveLength(1);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare(
          "SELECT CDBUMON, length(TXBUMON) AS size, TXTEKIYO FROM legacy_AT010 WHERE CDBUMON = 'OPS  '",
        )
        .get(),
    ).toEqual({ CDBUMON: 'OPS  ', size: 30, TXTEKIYO: null });
  } finally {
    db.close();
  }
});
test('rejects stale edits and deletes including delete/recreate with identical values', () => {
  const { store, id } = setup();
  const a = store.createRuntimeRecord(id, values);
  const b = store.updateRuntimeRecord(id, a.key, { ...values, TXTEKIYO: '最新' }, a.revision);
  expect(() => store.updateRuntimeRecord(id, a.key, values, a.revision)).toThrow('別の画面');
  expect(() => store.deleteRuntimeRecord(id, a.key, a.revision)).toThrow('別の画面');
  store.deleteRuntimeRecord(id, b.key, b.revision);
  const recreated = store.createRuntimeRecord(id, values);
  expect(recreated.revision).not.toBe(a.revision);
  expect(() => store.updateRuntimeRecord(id, a.key, values, a.revision)).toThrow('別の画面');
});
test('enforces each original department delete guard and shows related data', () => {
  const { store, id } = setup();
  const parent = store.runtimeDetail(id, '00001');
  const child = store.runtimeDetail(id, '00002');
  expect(parent.references).toEqual({ hierarchy: 0, children: 1, memberships: 0 });
  expect(child.references).toEqual({ hierarchy: 1, children: 0, memberships: 1 });
  expect(child.parents[0]!.name).toBe('総務部');
  expect(child.memberships[0]!.name).toBe('テスト担当');
  expect(() => store.deleteRuntimeRecord(id, '00001', parent.record.revision)).toThrow(
    '上位部門として',
  );
  expect(() => store.deleteRuntimeRecord(id, '00002', child.record.revision)).toThrow(
    '従業員の所属',
  );
  expect(store.runtimeWorkspace(id).stats.departments).toBe(2);
  expect(store.runtimeWorkspace(id).activities).toEqual([]);
});
test('binds search and data values, validates sort names and isolates project data', () => {
  const { store, id } = setup();
  store.createRuntimeRecord(id, { ...values, CDBUMON: "Q'--", TXBUMON: '100%_部門' });
  expect(store.runtimeList(id, '%_').total).toBe(1);
  expect(store.runtimeList(id, "' OR 1=1 --").total).toBe(0);
  expect(() => store.runtimeList(id, '', 0, 'x;DROP TABLE')).toThrow('並び順');
  const another = store.importLegacy(definitionInput).id;
  expect(() => store.runtimeList(another)).toThrow('業務データを取り込む');
});
test('blocks unknown scripts rather than skipping declared business rules', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-runtime-block-')));
  const bytes = Buffer.from(
    definitionBytes
      .toString()
      .replace('<Function ID="AF012"', '<Function Script="throw new Error()" ID="AF012"'),
  );
  const id = store.importLegacy({
    name: '未知ルール',
    files: [{ name: 'unknown.xeaf', base64: bytes.toString('base64') }],
  }).id;
  const data = dataFixture();
  data.source.definitionSha256 = createHash('sha256').update(bytes).digest('hex');
  store.importLegacyData(id, encodeData(data));
  expect(store.runtimeWorkspace(id).reason).toContain('未移植');
  expect(() => store.createRuntimeRecord(id, values)).toThrow('未移植');
  expect(store.legacyDataPage(id, 'AT010').total).toBe(2);
});
