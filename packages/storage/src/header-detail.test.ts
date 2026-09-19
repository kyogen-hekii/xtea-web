import { test, expect } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { newField, validateApplication } from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';

function setup(prefix = 'PLAN', rows = 2) {
  const root = mkdtempSync(join(tmpdir(), 'xtea-header-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: prefix });
  const definition = headerDetailFixture(prefix);
  store.saveApplication(project.id, 0, definition);
  store.applyApplication(project.id, 1, prefix);
  for (const code of ['A', 'B']) {
    store.writeApplicationRecord(project.id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: code, TITLE: code + '計画' },
    });
    for (let index = 1; index <= rows; index++)
      store.writeApplicationRecord(project.id, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: {
          YEAR: '2026',
          OWNER: code,
          SEQ: String(index),
          LABEL: code + 'の作業' + index,
          COST: '999999999999999999.12',
        },
      });
  }
  store.writeApplicationRecord(project.id, prefix + '_NOTE_EDIT', 'create', {
    definitionRevision: 1,
    values: { DAY: '2026-09-19', REF: 'A', TEXT: '日付キーの別構造' },
  });
  return { root, store, id: project.id, definition };
}

test('header details use ordered key mappings, scoped search, stable pages and unrelated tab schemas', () => {
  const { store, id, definition } = setup('Renamed', 52);
  expect(validateApplication(definition)).toEqual([]);
  const key = { TENANT: '2026', CODE: 'A' };
  const header = store.applicationRecord(id, 'Renamed_INQUIRY', key);
  expect(header.values['Renamed_PROJECT.TITLE']).toBe('A計画');
  const first = store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, {});
  expect(first.total).toBe(52);
  expect(first.records).toHaveLength(50);
  expect(first.records.every((record) => record.key.OWNER === 'A')).toBe(true);
  expect(first.records[0]!.values['project.TITLE']).toBe('A計画');
  expect(first.records[0]!.values['Renamed_TASK.COST']).toBe('999999999999999999.12');
  const next = store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { offset: 50 });
  expect(next.records.map((record) => record.key.SEQ)).toEqual(['51', '52']);
  expect(
    store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { search: 'Bの' }).total,
  ).toBe(0);
  expect(
    store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', key, { search: "' OR 1=1 --" }).total,
  ).toBe(0);
  expect(store.applicationDetail(id, 'Renamed_INQUIRY', 'notes', key, {}).records[0]!.key).toEqual({
    DAY: '2026-09-19',
  });
  expect(() => store.applicationDetail(id, 'Renamed_INQUIRY', 'tasks', { CODE: 'A' }, {})).toThrow(
    'キー',
  );
  expect(() =>
    store.applicationDetail(
      id,
      'Renamed_INQUIRY',
      'tasks',
      { TENANT: '2026', CODE: 'missing' },
      {},
    ),
  ).toThrow('見つかりません');
});

test('read scripts see the header, current row and reference alias in documented read order', () => {
  const { store, id, definition } = setup();
  const table = definition.documents[0]!.tables[1]!;
  table.fields.push({ ...newField('TRACE', '順序'), virtual: true });
  table.scripts = [
    {
      id: 'first',
      name: '',
      event: 'AR',
      phase: 'BR()',
      text: "PLAN_TASK_TRACE.value = PLAN_PROJECT_CODE.value + ':before';",
      attributes: {},
    },
    {
      id: 'joined',
      name: '',
      event: 'AR',
      phase: 'AR(project)',
      text: "PLAN_TASK_TRACE.value += ':' + project_TITLE.value;",
      attributes: {},
    },
    {
      id: 'last',
      name: '',
      event: 'AR',
      phase: 'AR()',
      text: "PLAN_TASK_TRACE.value += ':after';",
      attributes: {},
    },
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  expect(
    store.applicationDetail(id, 'PLAN_INQUIRY', 'tasks', { TENANT: '2026', CODE: 'A' }, {})
      .records[0]!.values['PLAN_TASK.TRACE'],
  ).toBe('A:before:A計画:after');
});

test('unsupported fixed conditions and summary events fail visibly instead of returning incomplete detail data', () => {
  const { store, id, definition } = setup();
  const fn = definition.documents[0]!.functions[1]!;
  fn.details[0]!.attributes.FixedWhere = 'SEQ > 1';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  expect(() =>
    store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {}),
  ).toThrow('固定検索条件');
  fn.details[0]!.attributes.FixedWhere = '';
  fn.scripts.push({
    id: 'summary',
    name: '',
    event: 'AR',
    phase: 'AS()',
    text: '',
    attributes: {},
  });
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, 'PLAN');
  expect(() => store.applicationRecord(id, fn.id, { TENANT: '2026', CODE: 'A' })).toThrow(
    '実行段階',
  );
});

test('older saved versions gain detail metadata without losing the active/draft split, prior versions or records', () => {
  const { store, root, id } = setup();
  const active = store.application(id).definition;
  const draft = structuredClone(active);
  draft.documents[0]!.functions[1]!.name = '未適用の編集';
  store.saveApplication(id, 1, draft);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  for (const revision of [1, 2]) {
    const raw = revision === 1 ? active : draft;
    for (const fn of raw.documents[0]!.functions) Reflect.deleteProperty(fn, 'details');
    db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
      JSON.stringify(raw),
      revision,
    );
  }
  db.close();
  const migrated = store.application(id);
  expect(migrated.activeRevision).toBe(3);
  expect(migrated.revision).toBe(4);
  expect(migrated.definition.documents[0]!.functions[1]!.name).toBe('未適用の編集');
  expect(store.activeApplication(id).document.functions[1]!.name).toBe('プロジェクトの詳細');
  expect(store.applicationList(id, 'PLAN_LIST', {}).total).toBe(2);
  expect(store.application(id).revision).toBe(4);
  expect(
    readdirSync(join(root, id, 'backups')).some((name) =>
      name.startsWith('before-detail-migration-'),
    ),
  ).toBe(true);
  const verify = openDatabase(join(root, id, 'data.sqlite3'));
  expect(verify.prepare('SELECT COUNT(*) AS n FROM xtea_definition_versions').get()!.n).toBe(4);
  verify.close();
});
