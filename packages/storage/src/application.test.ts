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
test('the same runtime executes different imported definitions, composite keys, precision and references', () => {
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
