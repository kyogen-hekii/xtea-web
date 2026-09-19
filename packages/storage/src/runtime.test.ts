import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from 'vitest';
import { dataFixture, definitionInput, encodeData } from '../../../tests/fixtures/legacy/data';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';

const values = { CDBUMON: 'OPS', TXBUMON: '業務推進部', NRKANRISYA: '00001', TXTEKIYO: null };
function setup() {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-runtime-')));
  const id = store.importLegacy(definitionInput).id;
  store.importLegacyData(id, encodeData(dataFixture()));
  const state = store.application(id);
  store.saveApplication(id, 0, state.definition);
  store.applyApplication(id, 1, state.definition.documents[0]!.id);
  return { store, id };
}
test('imported data is used by the generic runtime, preserves source bytes and survives reopening', () => {
  const { store, id } = setup();
  const original = store.legacyDataOriginal(id);
  const created = store.writeApplicationRecord(id, 'AF012', 'create', {
    definitionRevision: 1,
    values,
  })!;
  expect(store.applicationRecord(id, 'AF012', created.key).values['AT020.TXKANJI']).toBe(
    'テスト担当',
  );
  const edited = store.writeApplicationRecord(id, 'AF012', 'update', {
    definitionRevision: 1,
    key: created.key,
    revision: created.revision,
    values: { TXBUMON: '業務管理部' },
  })!;
  expect(
    new ProjectStore(store.root).applicationList(id, 'AF010', { search: '業務管理部' }).total,
  ).toBe(1);
  expect(store.legacyDataSummary(id).currentCounts?.AT010).toBe(3);
  expect(store.legacyDataOriginal(id)).toEqual(original);
  store.writeApplicationRecord(id, 'AF012', 'delete', {
    definitionRevision: 1,
    key: edited.key,
    revision: edited.revision,
    values: {},
  });
  expect(store.applicationList(id, 'AF010', { search: '業務' }).total).toBe(0);
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare('SELECT operation FROM xtea_app_history ORDER BY at')
        .all()
        .map((row) => row.operation),
    ).toEqual(['create', 'update', 'delete']);
  } finally {
    db.close();
  }
});
test('generic writes enforce fields, lengths, references, duplicate and immutable keys', () => {
  const { store, id } = setup();
  const create = (input: typeof values) =>
    store.writeApplicationRecord(id, 'AF012', 'create', { definitionRevision: 1, values: input });
  expect(() => create({ ...values, TXBUMON: ' ' })).toThrow('入力');
  expect(() => create({ ...values, TXBUMON: 'あ'.repeat(31) })).toThrow('型・桁数');
  expect(() => create({ ...values, NRKANRISYA: '99999' })).toThrow('参照先');
  const created = create(values)!;
  expect(() => create(values)).toThrow('重複');
  expect(() =>
    store.writeApplicationRecord(id, 'AF012', 'update', {
      definitionRevision: 1,
      key: created.key,
      revision: created.revision,
      values: { CDBUMON: 'OTHER' },
    }),
  ).toThrow('主キー');
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare("SELECT length(TXBUMON) AS size, TXTEKIYO FROM legacy_AT010 WHERE CDBUMON='OPS  '")
        .get(),
    ).toEqual({ size: 30, TXTEKIYO: null });
  } finally {
    db.close();
  }
});
test('original-style table operators guard deletion from arbitrary definition scripts without fingerprints', () => {
  const { store, id } = setup();
  const state = store.application(id);
  state.definition.documents[0]!.tables[0]!.scripts.push({
    id: 'delete-guard',
    name: '参照確認',
    event: 'BD',
    phase: 'BR()',
    attributes: {},
    text: "var op=instance.createTableOperator('Count','AT011'); op.addKeyValue('CDJYOUIBUMON',AT010_CDBUMON.value); if(op.execute()>0) AT010_CDBUMON.error='参照を解消してください';",
  });
  store.saveApplication(id, 1, state.definition);
  store.applyApplication(id, 2, state.definition.documents[0]!.id);
  const record = store.applicationRecord(id, 'AF012', { CDBUMON: '00001' });
  expect(() =>
    store.writeApplicationRecord(id, 'AF012', 'delete', {
      definitionRevision: 2,
      key: record.key,
      revision: record.revision,
      values: {},
    }),
  ).toThrow('参照を解消');
  expect(store.applicationList(id, 'AF010', {}).total).toBe(2);
});
test('search is bound, sort identifiers validated and project data isolated', () => {
  const { store, id } = setup();
  expect(store.applicationList(id, 'AF010', { search: "' OR 1=1 --" }).total).toBe(0);
  expect(() => store.applicationList(id, 'AF010', { sort: 'x;DROP TABLE data' })).toThrow(
    '並べ替え',
  );
  expect(
    store.applicationList(id, 'AF010', { sort: 'AT010.CDBUMON', direction: 'desc' }).records[0]!
      .key,
  ).toEqual({ CDBUMON: '00002' });
  const other = store.create({ name: '別プロジェクト' });
  expect(() => store.applicationList(other.id, 'AF010', {})).toThrow('適用');
});
test('unknown host APIs and infinite scripts fail with transaction rollback', () => {
  for (const text of ['process.exit()', 'while(true) {}']) {
    const { store, id } = setup();
    const state = store.application(id);
    state.definition.documents[0]!.tables[0]!.scripts.push({
      id: 'bad',
      name: '未対応',
      event: 'AC',
      phase: '',
      attributes: {},
      text,
    });
    store.saveApplication(id, 1, state.definition);
    store.applyApplication(id, 2, state.definition.documents[0]!.id);
    expect(() =>
      store.writeApplicationRecord(id, 'AF012', 'create', { definitionRevision: 2, values }),
    ).toThrow('ルールの実行');
    expect(store.applicationList(id, 'AF010', {}).total).toBe(2);
  }
});
test('schema preview rejects incompatible existing data and preserves the active revision', () => {
  const { store, id } = setup();
  const state = store.application(id);
  state.definition.documents[0]!.tables[0]!.fields[1]!.size = 2;
  store.saveApplication(id, 1, state.definition);
  expect(() => store.applyApplication(id, 2, state.definition.documents[0]!.id)).toThrow(
    '既存データ',
  );
  expect(store.activeApplication(id).revision).toBe(1);
});

test('NULL and exhausted update counters cannot silently disable optimistic updates', () => {
  for (const counter of [null, 2147483647]) {
    const { store, id } = setup();
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    db.prepare("UPDATE legacy_AT010 SET UPDCOUNTER=? WHERE CDBUMON='00001'").run(counter);
    db.close();
    const before = store.applicationRecord(id, 'AF012', { CDBUMON: '00001' });
    expect(() =>
      store.writeApplicationRecord(id, 'AF012', 'update', {
        definitionRevision: 1,
        key: before.key,
        revision: before.revision,
        values: { TXBUMON: '更新しない' },
      }),
    ).toThrow('更新カウンター');
    expect(store.applicationRecord(id, 'AF012', before.key).values).toEqual(before.values);
  }
});
