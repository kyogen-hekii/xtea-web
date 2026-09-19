import { test, expect } from 'vitest';
import { mkdtempSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  newDocument,
  newTable,
  newField,
  newFunction,
  type ApplicationDefinition,
} from '@xtea/model';
import { ProjectStore } from './index';

function fixture(prefix: string): ApplicationDefinition {
  const document = newDocument('runtime', prefix + '_APP', prefix + ' の業務');
  const parent = newTable(prefix + '_ORG', '組織');
  parent.fields = [
    { ...newField('ID', '識別子'), nullable: false, size: 10 },
    { ...newField('LABEL', '名称'), nullable: false },
  ];
  parent.keys = [{ type: 'PK', fields: ['ID'] }];
  const child = newTable(prefix + '_ITEM', '記録');
  child.fields = [
    { ...newField('REF', '所属'), nullable: false, size: 10 },
    { ...newField('SEQ', '番号'), type: 'INTEGER', size: 10, nullable: false },
    { ...newField('AMOUNT', '金額'), type: 'DECIMAL', size: 20, scale: 2 },
  ];
  child.keys = [{ type: 'PK', fields: ['REF', 'SEQ'] }];
  child.references = [
    {
      id: 'owner',
      target: parent.id,
      alias: '',
      fields: ['REF'],
      targetFields: ['ID'],
      displayFields: ['LABEL'],
      enforce: true,
      attributes: {},
    },
  ];
  document.tables = [parent, child];
  document.functions = [
    newFunction(prefix + '_FORM', parent, 'XF200'),
    newFunction(prefix + '_LIST', parent, 'XF100'),
    newFunction(prefix + '_DETAIL', child, 'XF200'),
  ];
  return { formatVersion: 2, documents: [document], mappings: [] };
}

test('held rules do not execute or block runtime phases; removing Hold re-enables the rule', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-held-rules-')));
  const id = store.create({ name: 'ルールの停止' }).id;
  const definition = fixture('Held');
  const doc = definition.documents[0]!;
  const held = (id: string, event: string, phase = '') => ({
    id,
    name: id,
    event,
    phase,
    attributes: { Hold: 'T' },
    text: "throw new Error('停止中のルール');",
  });
  doc.scripts = [held('login', 'LoginScript'), held('shared', 'ScriptFunctions')];
  doc.tables[0]!.scripts = [
    held('before', 'BC;BU', 'BR()'),
    held('after-read', 'AR', 'BR()'),
    held('unknown-phase', 'AC;AU;AR', 'not-a-phase'),
  ];
  doc.functions[0]!.scripts = [
    held('function', 'BC;BU;BD', 'AR()'),
    {
      id: 'enabled',
      name: '',
      event: 'BC',
      phase: 'BR()',
      attributes: {},
      text: "Held_ORG_LABEL.value = '有効なルール';",
    },
  ];
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const saved = store.writeApplicationRecord(id, 'Held_FORM', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', LABEL: '入力' },
  })!;
  expect(store.applicationRecord(id, 'Held_FORM', saved.key).values['Held_ORG.LABEL']).toBe(
    '有効なルール',
  );
  expect(store.applicationList(id, 'Held_LIST', {}).total).toBe(1);
  store.writeApplicationRecord(id, 'Held_FORM', 'update', {
    definitionRevision: 1,
    key: saved.key,
    revision: saved.revision,
    values: { LABEL: '更新' },
  });
  doc.tables[0]!.scripts[0]!.attributes.Hold = 'F';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, doc.id);
  expect(() =>
    store.writeApplicationRecord(id, 'Held_FORM', 'create', {
      definitionRevision: 2,
      values: { ID: 'B', LABEL: '拒否' },
    }),
  ).toThrow('停止中のルール');
  expect(store.applicationList(id, 'Held_LIST', {}).total).toBe(1);
});
test('script text/date null views preserve stored nulls and reference values across reads and updates', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-null-fields-')));
  const id = store.create({ name: 'NULL項目のルール' }).id;
  const definition = fixture('Empty');
  const doc = definition.documents[0]!;
  const parent = doc.tables[0]!;
  parent.fields[1]!.nullable = true;
  parent.fields.push({ ...newField('DAY', '日付'), type: 'DATE', size: 10 });
  parent.scripts.push({
    id: 'null-check',
    name: '',
    event: 'AR;BU',
    phase: 'BR()',
    attributes: {},
    text: `
      if (Empty_ORG_LABEL.value !== '' || Empty_ORG_LABEL.oldValue !== '') throw new Error('text');
      if (Empty_ORG_DAY.value.replace(/-/g, '') !== '' || Empty_ORG_DAY.oldValue !== '') throw new Error('date');
    `,
  });
  const child = doc.tables[1]!;
  child.references[0]!.alias = 'owner';
  child.fields.push({ ...newField('NOTE', '判定'), virtual: true });
  child.scripts.push({
    id: 'ref-check',
    name: '',
    event: 'AR',
    phase: 'AR()',
    attributes: {},
    text: `
      if (owner_DAY.getValue().replace(/-/g, '') !== '' || owner_LABEL.value !== '') throw new Error('reference');
      Empty_ITEM_NOTE.setValue(owner_DAY.value === '' ? '未設定' : '設定済み');
    `,
  });
  doc.functions[0] = newFunction('Empty_FORM', parent, 'XF200');
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const created = store.writeApplicationRecord(id, 'Empty_FORM', 'create', {
    definitionRevision: 1,
    values: { ID: '01', LABEL: null, DAY: null },
  })!;
  const before = store.applicationRecord(id, 'Empty_FORM', created.key);
  expect(before.values).toMatchObject({ 'Empty_ORG.LABEL': null, 'Empty_ORG.DAY': null });
  store.writeApplicationRecord(id, 'Empty_FORM', 'update', {
    definitionRevision: 1,
    key: created.key,
    revision: before.revision,
    values: {},
  });
  expect(store.applicationRecord(id, 'Empty_FORM', created.key).values).toEqual(before.values);
  const row = store.writeApplicationRecord(id, 'Empty_DETAIL', 'create', {
    definitionRevision: 1,
    values: { REF: '01', SEQ: '1', AMOUNT: '999999999999999999.12' },
  })!;
  expect(store.applicationRecord(id, 'Empty_DETAIL', row.key).values).toMatchObject({
    'owner.DAY': null,
    'owner.LABEL': null,
    'Empty_ITEM.NOTE': '未設定',
    'Empty_ITEM.AMOUNT': '999999999999999999.12',
  });
});
test('the same runtime executes renamed definitions, composite keys, precision and references', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-generic-'));
  const store = new ProjectStore(root);
  for (const prefix of ['A', 'Different']) {
    const project = store.create({ name: prefix });
    const initial = store.application(project.id);
    const saved = store.saveApplication(project.id, initial.revision, fixture(prefix));
    store.applyApplication(project.id, saved.revision, prefix + '_APP');
    const parent = store.writeApplicationRecord(project.id, prefix + '_FORM', 'create', {
      definitionRevision: 1,
      values: { ID: '01', LABEL: '保存した名称' },
    })!;
    expect(store.applicationList(project.id, prefix + '_LIST', { search: '保存' }).total).toBe(1);
    const child = store.writeApplicationRecord(project.id, prefix + '_DETAIL', 'create', {
      definitionRevision: 1,
      values: { REF: '01', SEQ: '2', AMOUNT: '999999999999999999.12' },
    })!;
    expect(child.key).toEqual({ REF: '01', SEQ: '2' });
    expect(child.values.AMOUNT).toBe('999999999999999999.12');
    expect(() =>
      store.writeApplicationRecord(project.id, prefix + '_FORM', 'delete', {
        definitionRevision: 1,
        key: parent.key,
        revision: parent.revision,
        values: {},
      }),
    ).toThrow('参照されている');
    expect(
      store.applicationReference(project.id, prefix + '_DETAIL', 'owner', '名称', 0).total,
    ).toBe(1);
    expect(new ProjectStore(root).application(project.id).activeDocument).toBe(prefix + '_APP');
    expect(readdirSync(join(root, project.id, 'backups')).length).toBe(1);
  }
});

test('a structurally different one-table calendar application runs without any application-specific code', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-calendar-')));
  const project = store.create({ name: '予定' });
  const document = newDocument('runtime', 'schedule', '個人の予定');
  const table = newTable('events', '予定');
  table.fields = [
    { ...newField('when', '日付'), type: 'DATE', size: 10, nullable: false },
    { ...newField('done', '完了'), type: 'BOOLEAN', size: 5 },
    { ...newField('note', '記録'), size: 500 },
  ];
  table.keys = [{ type: 'PK', fields: ['when'] }];
  document.tables = [table];
  document.functions = [
    newFunction('calendar', table, 'XF100'),
    newFunction('appointment', table, 'XF200'),
  ];
  store.saveApplication(project.id, 0, { formatVersion: 2, documents: [document], mappings: [] });
  store.applyApplication(project.id, 1, document.id);
  store.writeApplicationRecord(project.id, 'appointment', 'create', {
    definitionRevision: 1,
    values: { when: '2028-02-29', done: 'false', note: '複数行\n日本語と🫖' },
  });
  expect(store.applicationList(project.id, 'calendar', {}).records[0]!.values).toEqual({
    'events.when': '2028-02-29',
    'events.done': 'false',
    'events.note': '複数行\n日本語と🫖',
  });
  expect(() =>
    store.writeApplicationRecord(project.id, 'appointment', 'create', {
      definitionRevision: 1,
      values: { when: '2027-02-29', done: 'false', note: null },
    }),
  ).toThrow('型・桁数');
});

test('secondary unique keys are enforced and invalid key migrations leave the prior version active', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-unique-')));
  const project = store.create({ name: 'ユニークキー' });
  const definition = fixture('Unique');
  definition.documents[0]!.tables[0]!.keys.push({ type: 'SK', fields: ['LABEL'] });
  store.saveApplication(project.id, 0, definition);
  store.applyApplication(project.id, 1, 'Unique_APP');
  store.writeApplicationRecord(project.id, 'Unique_FORM', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', LABEL: '同じ名称' },
  });
  expect(() =>
    store.writeApplicationRecord(project.id, 'Unique_FORM', 'create', {
      definitionRevision: 1,
      values: { ID: 'B', LABEL: '同じ名称' },
    }),
  ).toThrow('重複');
  expect(store.applicationList(project.id, 'Unique_LIST', {}).total).toBe(1);
});
test('draft changes do not change the active runtime, and conflicting edits preserve both revisions', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-drafts-')));
  const project = store.create({ name: '定義の版管理' });
  const definition = fixture('Versions');
  store.saveApplication(project.id, 0, definition);
  store.applyApplication(project.id, 1, 'Versions_APP');
  definition.documents[0]!.functions[0]!.name = '下書きの名称';
  store.saveApplication(project.id, 1, definition);
  expect(store.activeApplication(project.id).document.functions[0]!.name).not.toBe('下書きの名称');
  expect(() => store.saveApplication(project.id, 1, definition)).toThrow('別の画面');
  expect(() => store.applyApplication(project.id, 1, 'Versions_APP')).toThrow('版が変わっています');
  expect(store.application(project.id).revision).toBe(2);
});
test('original-style scripts run by definition instead of a fingerprint, with failure rollback and isolation', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rules-')));
  const project = store.create({ name: '共通ルール' });
  const definition = fixture('Rules');
  const table = definition.documents[0]!.tables[0]!;
  table.scripts.push({
    id: 'validate',
    name: '任意のルール',
    event: 'BC',
    phase: 'BR()',
    text: "if (Rules_ORG_LABEL.value === '禁止') Rules_ORG_LABEL.error = '登録できない名称です';",
    attributes: {},
  });
  store.saveApplication(project.id, 0, definition);
  store.applyApplication(project.id, 1, 'Rules_APP');
  expect(() =>
    store.writeApplicationRecord(project.id, 'Rules_FORM', 'create', {
      definitionRevision: 1,
      values: { ID: '01', LABEL: '禁止' },
    }),
  ).toThrow('登録できない名称');
  expect(store.applicationList(project.id, 'Rules_LIST', {}).total).toBe(0);
  const created = store.writeApplicationRecord(project.id, 'Rules_FORM', 'create', {
    definitionRevision: 1,
    values: { ID: '01', LABEL: '許可' },
  })!;
  const updated = store.writeApplicationRecord(project.id, 'Rules_FORM', 'update', {
    definitionRevision: 1,
    key: created.key,
    revision: created.revision,
    values: { LABEL: '更新' },
  })!;
  expect(() =>
    store.writeApplicationRecord(project.id, 'Rules_FORM', 'update', {
      definitionRevision: 1,
      key: created.key,
      revision: created.revision,
      values: { LABEL: '競合' },
    }),
  ).toThrow('別の画面');
  store.writeApplicationRecord(project.id, 'Rules_FORM', 'delete', {
    definitionRevision: 1,
    key: updated.key,
    revision: updated.revision,
    values: {},
  });
  store.writeApplicationRecord(project.id, 'Rules_FORM', 'create', {
    definitionRevision: 1,
    values: { ID: '01', LABEL: '許可' },
  });
  expect(() =>
    store.writeApplicationRecord(project.id, 'Rules_FORM', 'update', {
      definitionRevision: 1,
      key: created.key,
      revision: created.revision,
      values: { LABEL: '古い画面' },
    }),
  ).toThrow('別の画面');
});
