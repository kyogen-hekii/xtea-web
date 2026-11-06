import { test, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newField,
  newFunction,
  validateApplication,
  type AggregateWrite,
  type AppAggregate,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { ProjectStore } from './index';
import { AggregateFrame } from './application-runtime';
import { openDatabase, transaction } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';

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

test('XF300 header/detail rule colors are per-record; read-only APIs do not create warnings', () => {
  const { store, id, definition } = setup('Status', 2);
  const fn = definition.documents[0]!.functions.find((item) => item.id === 'Status_INQUIRY')!;
  fn.scripts.push({
    id: 'header-status',
    name: '',
    event: 'AR',
    phase: 'AR()',
    text: `Status_PROJECT_TITLE.setColor('red'); Status_PROJECT_TITLE.setWarning('ignored'); Status_PROJECT_TITLE.setError('ignored'); Status_PROJECT_TITLE.setEditable(true); Status_PROJECT_TITLE.setValueList(['hidden']);`,
    attributes: {},
  });
  fn.details[0]!.scripts.push({
    id: 'detail-status',
    name: '',
    event: 'AR',
    phase: 'AR()',
    text: `Status_TASK_LABEL.setColor(Status_TASK_SEQ.value===1?'blue':'magenta'); Status_TASK_LABEL.setWarning('ignored'); Status_TASK_LABEL.setValueList(['hidden']);`,
    attributes: {},
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'Status');
  const header = store.applicationRecord(id, fn.id, { TENANT: '2026', CODE: 'A' });
  expect(header.fieldStates!['Status_PROJECT.TITLE']).toMatchObject({
    color: 'red',
    warning: '',
    error: '',
    invalid: false,
    valueList: [],
    editable: false,
  });
  const page = store.applicationDetail(id, fn.id, 'tasks', header.key, {});
  expect(page.records.map((row) => row.fieldStates!['Status_TASK.LABEL'])).toMatchObject([
    { color: 'blue', warning: '', valueList: [] },
    { color: 'magenta', warning: '', valueList: [] },
  ]);
});

test('synchronous XF300 detail reuses Internal Script within its tab and returns to uncached header rules', () => {
  const { store, id, definition } = setup('SyncCache', 2);
  const fn = definition.documents[0]!.functions.find((item) => item.id === 'SyncCache_INQUIRY')!;
  fn.details[0]!.scripts.push({
    id: 'detail-cache',
    name: 'detail-cache',
    event: 'AR',
    phase: 'AR()',
    attributes: {},
    text: `
      instance.executeScript("instance.setVariant('detailRuns',(instance.getVariant('detailRuns')||0)+1)");
      instance.executeScript("instance.setVariant('detailRuns',100)");
      instance.returnMap.put('DETAIL_RUNS',instance.getVariant('detailRuns'));
    `,
  });
  fn.scripts.push({
    id: 'header-cache',
    name: 'header-cache',
    event: 'AR',
    phase: 'AS()',
    attributes: {},
    text: `
      instance.executeScript("instance.setVariant('headerRuns',1)");
      instance.executeScript("instance.setVariant('headerRuns',2)");
      instance.returnMap.put('HEADER_RUNS',instance.getVariant('headerRuns'));
      if(instance.getVariant('headerRuns')!==2 || instance.getVariant('detailRuns')!==4)
        throw Error('header/detail script namespace');
    `,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'SyncCache');
  const page = store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {});
  expect(page.records).toHaveLength(2);
});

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
}, 60000); // More than 100 durable SQLite writes for the cross-parent pagination fixture on Windows.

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

test('unsupported fixed conditions block apply without changing active reads while repaired summary events run after detail listing', () => {
  const { store, id, definition } = setup();
  const fn = definition.documents[0]!.functions[1]!;
  fn.details[0]!.attributes.FixedWhere = 'SEQ > (SELECT 1)';
  store.saveApplication(id, 1, definition);
  expect(() => store.applyApplication(id, 2, 'PLAN')).toThrow('固定検索条件');
  expect(store.application(id).activeRevision).toBe(1);
  expect(() =>
    store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {}),
  ).not.toThrow();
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
  expect(() => store.applicationRecord(id, fn.id, { TENANT: '2026', CODE: 'A' })).not.toThrow();
  expect(() =>
    store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {}),
  ).not.toThrow();
});

test('older saved versions gain detail metadata without losing the active/draft split, prior versions or records', () => {
  const { store, root, id } = setup();
  const active = store.application(id).definition;
  const draft = structuredClone(active);
  draft.documents[0]!.functions[1]!.name = '未適用の編集';
  store.saveApplication(id, 1, draft);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  transaction(db, () => {
    for (const revision of [1, 2]) {
      const raw = revision === 1 ? active : draft;
      for (const fn of raw.documents[0]!.functions) Reflect.deleteProperty(fn, 'details');
      db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
        JSON.stringify(raw),
        revision,
      );
    }
  });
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
function batchInput(snapshot: AppAggregate): AggregateWrite {
  return {
    definitionRevision: snapshot.definitionRevision,
    key: snapshot.header.key,
    revision: snapshot.revision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      values: {},
      key: row.key,
      revision: row.revision,
    })),
  };
}
test('XF310 aggregate owner retains dynamic global and field identity across preview, rejected write and retry', () => {
  const prefix = 'AggregateVM';
  const { store, id, definition } = setup(prefix, 1);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.scripts.push({
    id: 'hold',
    name: 'hold',
    event: 'AR',
    phase: 'AR()',
    attributes: {},
    text: `
    if(instance.getVariant('headerField')==='') {
      instance.setVariant('headerField',${prefix}_PROJECT_TITLE);
      instance.executeScript("var aggregateGlobal=19");
    }
  `,
  });
  fn.details[0]!.scripts.push({
    id: 'verify',
    name: 'verify',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: `
    if(instance.getVariant('headerField').value!=='A計画' || aggregateGlobal!==19)
      throw Error('aggregate VM lost');
    var n=(instance.getVariant('tries')||0)+1;
    instance.setVariant('tries',n);
    if(${prefix}_TASK_LABEL.value==='reject') ${prefix}_TASK_LABEL.setError('rejected once');
  `,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const key = { TENANT: '2026', CODE: 'A' };
  const offer = store.applicationAggregate(id, fn.id, key);
  const preview = store.previewAggregateRow(id, fn.id, {
    key,
    revision: offer.revision,
    rowId: '00000000-0000-4000-8000-000000000009',
    version: 1,
    values: { SEQ: '3', LABEL: 'preview' },
  });
  expect(preview.values[prefix + '_TASK.LABEL']).toBe('preview');
  const failed = batchInput(offer);
  failed.rows[0]!.values = { LABEL: 'reject' };
  expect(() => store.writeApplicationAggregate(id, fn.id, failed)).toThrow('rejected once');
  const restored = store.applicationAggregate(id, fn.id, key, undefined, true);
  const accepted = batchInput(restored);
  accepted.rows[0]!.values = { LABEL: 'accepted' };
  expect(store.writeApplicationAggregate(id, fn.id, accepted).updated).toBe(true);
  expect(store.applicationAggregate(id, fn.id, key).rows[0]!.values[prefix + '_TASK.LABEL']).toBe(
    'accepted',
  );
});

test('XF310 offers per-row controls and rejects forged locked or non-candidate values', () => {
  for (const prefix of ['BatchStateA', 'BatchStateB']) {
    const { store, id, definition } = setup(prefix);
    const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
    fn.scripts.push({
      id: 'header-state',
      name: '',
      event: 'BU',
      phase: 'AR()',
      text: `${prefix}_PROJECT_TITLE.setEditable(false); ${prefix}_PROJECT_TITLE.setColor('magenta');`,
      attributes: {},
    });
    fn.details[0]!.scripts.push({
      id: 'row-state',
      name: '',
      event: 'BU',
      phase: 'AR()',
      text: `${prefix}_TASK_LABEL.setValueList(['allowed']); ${prefix}_TASK_LABEL.setColor('blue');`,
      attributes: {},
    });
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, prefix);
    const before = store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' });
    expect(before.header.fieldStates![prefix + '_PROJECT.TITLE']).toMatchObject({
      editable: false,
      color: 'magenta',
    });
    expect(before.rows.map((row) => row.fieldStates![prefix + '_TASK.LABEL']?.valueList)).toEqual([
      ['allowed'],
      ['allowed'],
    ]);
    const input = batchInput(before);
    input.header = { TITLE: 'forged' };
    expect(() => store.writeApplicationAggregate(id, fn.id, input)).toThrow('変更できない');
    input.header = {};
    input.rows[0]!.values = { LABEL: 'not offered' };
    expect(() => store.writeApplicationAggregate(id, fn.id, input)).toThrow('候補');
    expect(
      store.applicationAggregate(id, fn.id, before.header.key).rows[0]!.values[
        prefix + '_TASK.LABEL'
      ],
    ).toBe(before.rows[0]!.values[prefix + '_TASK.LABEL']);
  }
});

test('XF310 new detail rejects NON_EDITABLE and rule-disabled forged input without writes', () => {
  const prefix = 'CreateGuard';
  const { store, id, definition } = setup(prefix, 0);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.details[0]!.columns.find((item) => item.source === prefix + '_TASK.LABEL')!.options =
    'NON_EDITABLE';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const before = store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' });
  const request = batchInput(before);
  request.rows.push({ operation: 'create', values: { SEQ: '1', LABEL: 'forged' } });
  expect(() => store.writeApplicationAggregate(id, fn.id, request)).toThrow('変更できない');
  expect(store.applicationAggregate(id, fn.id, before.header.key).rows).toHaveLength(0);
  fn.details[0]!.columns.find((item) => item.source === prefix + '_TASK.LABEL')!.options = '';
  fn.details[0]!.scripts.push({
    id: 'disable-new',
    name: '',
    event: 'BC',
    phase: 'AR()',
    text: `${prefix}_TASK_LABEL.setEnabled(false);
      ${prefix}_TASK_LABEL.setColor('green');
      ${prefix}_TASK_COST.setValueList(${prefix}_TASK_SEQ.value === 2 ? ['2.50'] : ['1.25']);`,

    attributes: {},
  });
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, prefix);
  const offered = store.applicationAggregate(id, fn.id, before.header.key);
  const rowId = '00000000-0000-4000-8000-000000000001';
  const preview = store.previewAggregateRow(id, fn.id, {
    key: offered.header.key,
    revision: offered.revision,
    rowId,
    version: 1,
    values: { SEQ: '1' },
  });
  expect(preview.fieldStates![prefix + '_TASK.LABEL']).toMatchObject({
    enabled: false,
    color: 'green',
  });
  expect(preview.fieldStates![prefix + '_TASK.COST']?.valueList).toEqual(['1.25']);
  expect(
    store.previewAggregateRow(id, fn.id, {
      key: offered.header.key,
      revision: offered.revision,
      rowId,
      version: 2,
      values: { SEQ: '2' },
    }).fieldStates![prefix + '_TASK.COST']?.valueList,
  ).toEqual(['2.50']);
  const dynamic = batchInput(offered);
  dynamic.rows.push({ operation: 'create', values: { SEQ: '1', LABEL: 'forged' } });
  expect(() => store.writeApplicationAggregate(id, fn.id, dynamic)).toThrow('変更できない');
  expect(store.applicationAggregate(id, fn.id, before.header.key).rows).toHaveLength(0);
});

test('XF310 retries validate the latest offered choices and editability, not the DB baseline', () => {
  const prefix = 'ChangingOffer';
  const { store, id, definition } = setup(prefix, 1);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.details[0]!.scripts.push({
    id: 'reoffer',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `var changed=${prefix}_TASK_COST.value === 1.25;
      ${prefix}_TASK_LABEL.setValueList(changed ? ['fresh'] : ['old']);
      ${prefix}_TASK_LABEL.setEnabled(changed);
      if (changed && ${prefix}_TASK_LABEL.value !== 'fresh')
        ${prefix}_TASK_COST.setError('choose new label');`,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const key = { TENANT: '2026', CODE: 'A' };
  const baseline = store.applicationAggregate(id, fn.id, key);
  expect(baseline.rows[0]!.fieldStates![prefix + '_TASK.LABEL']).toMatchObject({
    enabled: false,
    valueList: ['old'],
  });
  const first = batchInput(baseline);
  first.rows[0]!.values = { COST: '1.25' };
  expect(() => store.writeApplicationAggregate(id, fn.id, first)).toThrow('choose new label');
  const offered = store.applicationAggregate(id, fn.id, key, undefined, true);
  expect(offered.rows[0]!.fieldStates![prefix + '_TASK.LABEL']).toMatchObject({
    enabled: true,
    valueList: ['fresh'],
  });
  const rejected = batchInput(offered);
  rejected.rows[0]!.values = { COST: '1.25', LABEL: 'old' };
  expect(() => store.writeApplicationAggregate(id, fn.id, rejected)).toThrow('候補');
  const corrected = batchInput(offered);
  corrected.rows[0]!.values = { COST: '1.25', LABEL: 'fresh' };
  expect(store.writeApplicationAggregate(id, fn.id, corrected).updated).toBe(true);
  expect(store.applicationAggregate(id, fn.id, key).rows[0]!.values[prefix + '_TASK.LABEL']).toBe(
    'fresh',
  );
});

test('XF310 retry cannot bypass a field newly disabled by failed BU validation', () => {
  const prefix = 'NewLock';
  const { store, id, definition } = setup(prefix, 1);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.details[0]!.scripts.push({
    id: 'new-lock',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_TASK_COST.value === 1.25) {
      ${prefix}_TASK_LABEL.setEnabled(false);
      ${prefix}_TASK_COST.setError('retry with corrected cost');
    }`,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const key = { TENANT: '2026', CODE: 'A' };
  const baseline = store.applicationAggregate(id, fn.id, key);
  const bad = batchInput(baseline);
  bad.rows[0]!.values = { COST: '1.25', LABEL: 'accepted' };
  expect(() => store.writeApplicationAggregate(id, fn.id, bad)).toThrow(
    'retry with corrected cost',
  );
  const offered = store.applicationAggregate(id, fn.id, key, undefined, true);
  expect(offered.rows[0]!.fieldStates![prefix + '_TASK.LABEL']?.enabled).toBe(false);
  expect(offered.rows[0]!.values[prefix + '_TASK.LABEL']).toBe('accepted');
  // The unvalidated second change must not enter the offer even after a rejected request.
  const forged = batchInput(offered);
  forged.rows[0]!.values = { LABEL: 'forged' };
  expect(() => store.writeApplicationAggregate(id, fn.id, forged)).toThrow('変更できない');
  expect(
    store.applicationAggregate(id, fn.id, key, undefined, true).rows[0]!.values[
      prefix + '_TASK.LABEL'
    ],
  ).toBe('accepted');
  const corrected = batchInput(offered);
  // An omitted disabled field retains the last accepted input, not the DB baseline.
  corrected.rows[0]!.values = { COST: '2.50' };
  expect(store.writeApplicationAggregate(id, fn.id, corrected).updated).toBe(true);
  expect(store.applicationAggregate(id, fn.id, key).rows[0]!.values[prefix + '_TASK.LABEL']).toBe(
    'accepted',
  );
});

test('XF310 header accepted value survives a detail-rule failure after header disables it', () => {
  const prefix = 'HeaderLock';
  const { store, id, definition } = setup(prefix, 1);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.scripts.push({
    id: 'disable-title',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_PROJECT_TITLE.value === 'accepted') ${prefix}_PROJECT_TITLE.setEnabled(false);`,
  });
  fn.details[0]!.scripts.push({
    id: 'reject-cost',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_TASK_COST.value === 1.25) ${prefix}_TASK_COST.setError('fix cost');`,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const key = { TENANT: '2026', CODE: 'A' };
  const before = store.applicationAggregate(id, fn.id, key);
  const bad = batchInput(before);
  bad.header = { TITLE: 'accepted' };
  bad.rows[0]!.values = { COST: '1.25' };
  expect(() => store.writeApplicationAggregate(id, fn.id, bad)).toThrow('fix cost');
  const offered = store.applicationAggregate(id, fn.id, key, undefined, true);
  expect(offered.header.fieldStates![prefix + '_PROJECT.TITLE']?.enabled).toBe(false);
  expect(offered.header.values[prefix + '_PROJECT.TITLE']).toBe('accepted');
  const forged = batchInput(offered);
  forged.header = { TITLE: 'forged' };
  expect(() => store.writeApplicationAggregate(id, fn.id, forged)).toThrow('変更できない');
  const corrected = batchInput(offered);
  corrected.header = {};
  corrected.rows[0]!.values = { COST: '2.50' };
  expect(store.writeApplicationAggregate(id, fn.id, corrected).updated).toBe(true);
  expect(store.applicationAggregate(id, fn.id, key).header.values[prefix + '_PROJECT.TITLE']).toBe(
    'accepted',
  );
});

test('XF310 new-row preview retains frame variants, per-row guest fields and computed BC defaults', () => {
  const prefix = 'RetainedCreate';
  const { store, id, definition } = setup(prefix, 0);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.scripts.push({
    id: 'header-mode',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `instance.setVariant('mode', 'locked');`,
  });
  fn.details[0]!.scripts.push({
    id: 'new-mode',
    name: '',
    event: 'BC',
    phase: 'AR()',
    attributes: {},
    text: `if(instance.getVariant('mode') === 'locked') {
      ${prefix}_TASK_LABEL.setValue('generated');
      ${prefix}_TASK_LABEL.setEnabled(false);
      ${prefix}_TASK_LABEL.setColor('green');
      ${prefix}_TASK_LABEL.setWarning('same frame');
    }
    instance.setVariant('previews', (instance.getVariant('previews') || 0) + 1);
    ${prefix}_TASK_COST.setValueList(instance.getVariant('previews') === 1 ? ['1.25'] : ['2.50']);`,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const initial = store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' });
  const rowId = '00000000-0000-4000-8000-000000000002';
  const request = (version: number, seq: string) => ({
    key: initial.header.key,
    revision: initial.revision,
    rowId,
    version,
    values: { SEQ: seq, LABEL: 'generated' },
  });
  // The first preview cannot seed a disabled value; the rule itself supplies it.
  const first = store.previewAggregateRow(id, fn.id, { ...request(1, '1'), values: { SEQ: '1' } });
  expect(first.values[prefix + '_TASK.LABEL']).toBe('generated');
  expect(first.fieldStates![prefix + '_TASK.LABEL']).toMatchObject({
    enabled: false,
    color: 'green',
    warning: 'same frame',
  });
  expect(first.fieldStates![prefix + '_TASK.COST']?.valueList).toEqual(['1.25']);
  const second = store.previewAggregateRow(id, fn.id, request(2, '2'));
  expect(second.fieldStates![prefix + '_TASK.COST']?.valueList).toEqual(['2.50']);
  expect(store.previewAggregateRow(id, fn.id, request(1, '1'))).toEqual(second);
  const forged = batchInput(initial);
  forged.rows.push({
    operation: 'create',
    rowId,
    values: { SEQ: '2', LABEL: 'forged', COST: '2.50' },
  });
  expect(() => store.writeApplicationAggregate(id, fn.id, forged)).toThrow('変更できない');
  const valid = batchInput(initial);
  valid.rows.push({
    operation: 'create',
    rowId,
    values: { SEQ: '2', LABEL: 'generated', COST: '2.50' },
  });
  expect(store.writeApplicationAggregate(id, fn.id, valid).updated).toBe(true);
  const after = store.applicationAggregate(id, fn.id, initial.header.key);
  expect(after.rows[0]!.values[prefix + '_TASK.LABEL']).toBe('generated');
  expect(after.rows[0]!.values[prefix + '_TASK.COST']).toBe('2.50');
});

test('XF310 save reruns BU/AR() against changed input and clears rule errors on retry', () => {
  const prefix = 'Recheck';
  const { store, id, definition } = setup(prefix, 1);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.scripts.push({
    id: 'validate-title',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_PROJECT_TITLE.value === 'NG') ${prefix}_PROJECT_TITLE.setError('bad title');`,
  });
  fn.details[0]!.scripts.push({
    id: 'validate-row',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `if (${prefix}_TASK_LABEL.value === 'NG') ${prefix}_TASK_LABEL.setError('bad row');`,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const key = { TENANT: '2026', CODE: 'A' };
  const before = store.applicationAggregate(id, fn.id, key);
  const bad = batchInput(before);
  bad.header = { TITLE: 'NG' };
  expect(() => store.writeApplicationAggregate(id, fn.id, bad)).toThrow('bad title');
  expect(
    store.applicationAggregate(id, fn.id, key, undefined, true).header.fieldStates![
      prefix + '_PROJECT.TITLE'
    ],
  ).toMatchObject({ invalid: true, error: 'bad title' });
  bad.header = { TITLE: 'good' };
  bad.rows[0]!.values = { LABEL: 'NG' };
  expect(() => store.writeApplicationAggregate(id, fn.id, bad)).toThrow('bad row');
  bad.rows[0]!.values = { LABEL: 'corrected' };
  expect(store.writeApplicationAggregate(id, fn.id, bad).updated).toBe(true);
  const after = store.applicationAggregate(id, fn.id, key);
  expect(after.header.values[prefix + '_PROJECT.TITLE']).toBe('good');
  expect(after.rows[0]!.values[prefix + '_TASK.LABEL']).toBe('corrected');
});

test('XF310 held frame keeps row state across restoration and retry while rechecking BU', () => {
  const prefix = 'HeldBatch';
  const { store, id, definition } = setup(prefix, 2);
  const fn = definition.documents[0]!.functions.find((item) => item.id === prefix + '_BATCH')!;
  fn.details[0]!.scripts.push({
    id: 'once',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text: `
    var id=${prefix}_TASK_SEQ.value;
    instance.setVariant('seen'+id, true);
    ${prefix}_TASK_LABEL.setEnabled(false); ${prefix}_TASK_LABEL.setColor('green');`,
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, prefix);
  const key = { TENANT: '2026', CODE: 'A' };
  const before = store.applicationAggregate(id, fn.id, key);
  expect(before.rows[0]!.fieldStates![prefix + '_TASK.LABEL']).toMatchObject({
    enabled: false,
    color: 'green',
  });
  expect(store.applicationAggregate(id, fn.id, key, undefined, true)).toEqual(before);
  const invalid = batchInput(before);
  invalid.rows[0]!.values = { LABEL: 'forged' };
  expect(() => store.writeApplicationAggregate(id, fn.id, invalid)).toThrow('変更できない');
  expect(store.applicationAggregate(id, fn.id, key, undefined, true)).toEqual(before);
  const invalidNumeric = batchInput(before);
  invalidNumeric.rows[0]!.values = { COST: 'not-a-number' };
  expect(() => store.writeApplicationAggregate(id, fn.id, invalidNumeric)).toThrow();
  const diagnostic = store.applicationAggregate(id, fn.id, key, undefined, true);
  expect(diagnostic.rows[0]!.values).toEqual(before.rows[0]!.values);
  expect(diagnostic.rows[0]!.fieldStates![prefix + '_TASK.COST']).toMatchObject({ invalid: true });
  expect(diagnostic.rows[0]!.fieldStates![prefix + '_TASK.LABEL']).toEqual(
    before.rows[0]!.fieldStates![prefix + '_TASK.LABEL'],
  );
  const valid = batchInput(before);
  valid.header = { TITLE: '一回だけ読取' };
  expect(store.writeApplicationAggregate(id, fn.id, valid).updated).toBe(true);
  expect(store.applicationRecord(id, fn.id, key).values[prefix + '_PROJECT.TITLE']).toBe(
    '一回だけ読取',
  );
});

test('one atomic save updates the header, edits/adds/removes details and leaves other parents untouched', () => {
  const { store, id } = setup();
  const before = store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'A' });
  const input = batchInput(before);
  input.header = { TITLE: 'まとめて更新' };
  input.rows[0]!.values = { LABEL: '更新済み', COST: '123456789012345678.12' };
  input.rows[1]!.operation = 'delete';
  const rowId = '00000000-0000-4000-8000-000000000003';
  store.previewAggregateRow(id, 'PLAN_BATCH', {
    key: before.header.key,
    revision: before.revision,
    rowId,
    version: 1,
    values: { YEAR: '2026', OWNER: 'A' },
  });
  store.previewAggregateRow(id, 'PLAN_BATCH', {
    key: before.header.key,
    revision: before.revision,
    rowId,
    version: 2,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '3', LABEL: '追加済み', COST: '1.25' },
  });
  input.rows.push({
    operation: 'create',
    rowId,
    values: { SEQ: '3', LABEL: '追加済み', COST: '1.25' },
  });
  store.writeApplicationAggregate(id, 'PLAN_BATCH', input);
  const after = store.applicationAggregate(id, 'PLAN_BATCH', before.header.key);
  expect(after.header.values['PLAN_PROJECT.TITLE']).toBe('まとめて更新');
  expect(after.rows.map((row) => row.key.SEQ)).toEqual(['1', '3']);
  expect(after.rows[0]!.values['PLAN_TASK.COST']).toBe('123456789012345678.12');
  expect(after.rows[1]!.key.OWNER).toBe('A');
  expect(
    store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'B' }).rows,
  ).toHaveLength(2);
  expect(after.revision).not.toBe(before.revision);
});
test('refused owner aggregate writes retain their actual frame; only explicit fresh reads replace it without changing the business DTO', async () => {
  const { store, id } = setup();
  const key = { TENANT: '2026', CODE: 'A' };
  const restore = vi.spyOn(AggregateFrame.prototype, 'restore');
  const before = store.applicationAggregate(id, 'PLAN_BATCH', key);
  const frame = restore.mock.contexts.at(-1) as AggregateFrame;
  restore.mockRestore();
  const close = vi.spyOn(frame, 'close');
  try {
    expect(before).not.toHaveProperty('frameId');
    const input = batchInput(before);
    input.rows.pop();
    expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', input)).toThrow('不足');
    expect(close).not.toHaveBeenCalled();
    const retained = store.applicationAggregate(id, 'PLAN_BATCH', key, undefined, true);
    expect(retained).toEqual(before);
    expect(retained).not.toHaveProperty('frameId');
    expect(close).not.toHaveBeenCalled();
    const fresh = store.applicationAggregate(id, 'PLAN_BATCH', key);
    expect(close).toHaveBeenCalledTimes(1);
    expect(fresh).toEqual(before);
    expect(fresh).not.toHaveProperty('frameId');
  } finally {
    close.mockRestore();
    await store.closeExecutions();
  }
});

test('a late after-update rule failure rolls back the header, children, history and revision tokens', () => {
  const { store, id, root, definition } = setup();
  definition.documents[0]!.tables[1]!.scripts = [
    {
      id: 'reject',
      name: '',
      event: 'AU',
      phase: '',
      text: "if (PLAN_TASK_LABEL.value === 'reject') throw new Error('明細ルールで取消');",
      attributes: {},
    },
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  const before = store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'A' });
  const input = batchInput(before);
  input.header = { TITLE: '保存されない' };
  input.rows[0]!.values = { LABEL: 'reject' };
  input.rows[1]!.operation = 'delete';
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const count = db.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n;
  db.close();
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', input)).toThrow(
    '明細ルールで取消',
  );
  expect(store.applicationAggregate(id, 'PLAN_BATCH', before.header.key)).toEqual(before);
  const verify = openDatabase(join(root, id, 'data.sqlite3'));
  expect(verify.prepare('SELECT COUNT(*) AS n FROM xtea_app_history').get()!.n).toBe(count);
  verify.close();
});
test('XF310 aggregate AU failure rolls back Evaluator effects, aggregate rows, history and revisions', () => {
  const { store, id, root, definition } = setup('BatchRule');
  definition.documents[0]!.functions.find((fn) => fn.id === 'BatchRule_BATCH')!.scripts = [
    {
      id: 'atomic-side-write',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `
        var side=instance.createTableEvaluator('BatchRule_NOTE');
        side.setValueOf('BatchRule_NOTE_DAY','2026-10-05');
        side.setValueOf('BatchRule_NOTE_REF','A');
        side.setValueOf('BatchRule_NOTE_TEXT','side effect');
        if (side.insert() !== 1) throw new Error('Evaluator write failed');
        if (BatchRule_PROJECT_TITLE.value === 'changed') {
          session.setAttribute('marker','uncommitted');
          throw new Error('reject aggregate after Evaluator write');
        }
        session.setAttribute('marker','committed');
      `,
    },
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'BatchRule');
  const key = { TENANT: '2026', CODE: 'A' };
  const owner = 'batch-owner';
  const before = store.applicationAggregate(id, 'BatchRule_BATCH', key, owner);
  const input = batchInput(before);
  input.header = { TITLE: 'changed' };
  input.rows[0]!.values = { LABEL: 'changed' };
  input.rows[1]!.operation = 'delete';
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const table = (id: string) => quoteIdentifier(physicalTable(db, 'BatchRule', id));
  const snapshot = () => ({
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    headers: db
      .prepare('SELECT * FROM ' + table('BatchRule_PROJECT') + ' ORDER BY TENANT,CODE')
      .all(),
    details: db
      .prepare('SELECT * FROM ' + table('BatchRule_TASK') + ' ORDER BY YEAR,OWNER,SEQ')
      .all(),
    notes: db.prepare('SELECT * FROM ' + table('BatchRule_NOTE') + ' ORDER BY DAY').all(),
  });
  try {
    const initial = snapshot();
    expect(store.activeApplication(id, owner).session.attributes.marker).toBeUndefined();
    expect(() => store.writeApplicationAggregate(id, 'BatchRule_BATCH', input, owner)).toThrow(
      'reject aggregate after Evaluator write',
    );
    expect(store.activeApplication(id, owner).session.attributes.marker).toBeUndefined();
    const retained = store.applicationAggregate(id, 'BatchRule_BATCH', key, owner, true);
    expect(retained.header.values['BatchRule_PROJECT.TITLE']).toBe('changed');
    expect(retained.rows[0]!.values['BatchRule_TASK.LABEL']).toBe('changed');
    expect(snapshot()).toEqual(initial);
    const retry = batchInput(before);
    retry.header = { TITLE: 'saved' };
    retry.rows[0]!.values = { LABEL: 'saved' };
    retry.rows[1]!.operation = 'delete';
    expect(store.writeApplicationAggregate(id, 'BatchRule_BATCH', retry, owner).updated).toBe(true);
    expect(store.activeApplication(id, owner).session.attributes.marker).toBe('committed');
    expect(store.activeApplication(id, 'other-owner').session.attributes.marker).toBeUndefined();
    const after = snapshot();
    expect(after.headers).not.toEqual(initial.headers);
    expect(after.details).not.toEqual(initial.details);
    expect(after.notes).not.toEqual(initial.notes);
    expect(after.history.length).toBeGreaterThan(initial.history.length);
    expect(after.versions).not.toEqual(initial.versions);
  } finally {
    db.close();
  }
});

test('a suspended aggregate cannot overwrite another committed invocation’s session', async () => {
  const { store, id, root, definition } = setup('BatchSession');
  const document = definition.documents[0]!;
  const rootFunction = newFunction('BatchSession_Commit', document.tables[0]!, 'XF000');
  rootFunction.scripts = [
    {
      id: 'session-commit',
      name: '',
      event: 'execute',
      phase: '',
      attributes: {},
      text: "session.setAttribute('marker','kept'); instance.commit();",
    },
  ];
  document.functions.push(rootFunction);
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'BatchSession');
  const owner = 'same-owner';
  const key = { TENANT: '2026', CODE: 'A' };
  const before = store.applicationAggregate(id, 'BatchSession_BATCH', key, owner);
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  const snapshot = () => ({
    history: db.prepare('SELECT * FROM xtea_app_history ORDER BY rowid').all(),
    versions: db
      .prepare('SELECT * FROM xtea_app_versions ORDER BY document,table_id,record_key')
      .all(),
    headers: db
      .prepare(
        'SELECT * FROM ' +
          quoteIdentifier(physicalTable(db, 'BatchSession', 'BatchSession_PROJECT')) +
          ' ORDER BY TENANT,CODE',
      )
      .all(),
  });
  try {
    const committed = await store.startExecution(
      id,
      rootFunction.id,
      {
        requestId: randomUUID(),
        definitionRevision: 2,
        parameters: {},
      },
      owner,
    );
    expect(committed.status, committed.error).toBe('completed');
    expect(committed.commits).toBe(1);
    expect(store.activeApplication(id, owner).session.attributes.marker).toBe('kept');
    const baseline = snapshot();
    const stale = batchInput(before);
    stale.header = { TITLE: 'stale edit' };
    expect(() => store.writeApplicationAggregate(id, 'BatchSession_BATCH', stale, owner)).toThrow(
      'セッションが別の処理で変更',
    );
    expect(store.activeApplication(id, owner).session.attributes.marker).toBe('kept');
    expect(snapshot()).toEqual(baseline);
    // The old offer survives for copying, but must not be saved over the newer session.
    expect(store.applicationAggregate(id, 'BatchSession_BATCH', key, owner, true)).toEqual(before);
    const fresh = store.applicationAggregate(id, 'BatchSession_BATCH', key, owner);
    const input = batchInput(fresh);
    input.header = { TITLE: 'fresh edit' };
    expect(store.writeApplicationAggregate(id, 'BatchSession_BATCH', input, owner).updated).toBe(
      true,
    );
    expect(store.activeApplication(id, owner).session.attributes.marker).toBe('kept');
    expect(snapshot().headers).not.toEqual(baseline.headers);
    expect(snapshot().versions).not.toEqual(baseline.versions);
    expect(snapshot().history.length).toBeGreaterThan(baseline.history.length);
  } finally {
    db.close();
  }
});

test('aggregate revisions detect child edits, phantom additions, and delete/recreate even with identical values', () => {
  const { store, id } = setup();
  const key = { TENANT: '2026', CODE: 'A' };
  let before = store.applicationAggregate(id, 'PLAN_BATCH', key);
  const row = before.rows[0]!;
  store.writeApplicationRecord(id, 'PLAN_TASK_EDIT', 'update', {
    definitionRevision: 1,
    key: row.key,
    revision: row.revision,
    values: { LABEL: '他画面' },
  });
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', batchInput(before))).toThrow(
    '別の画面',
  );
  before = store.applicationAggregate(id, 'PLAN_BATCH', key);
  store.writeApplicationRecord(id, 'PLAN_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '10', LABEL: '外部追加' },
  });
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', batchInput(before))).toThrow(
    '別の画面',
  );
  before = store.applicationAggregate(id, 'PLAN_BATCH', key);
  const current = store.applicationRecord(id, 'PLAN_TASK_EDIT', row.key);
  store.writeApplicationRecord(id, 'PLAN_TASK_EDIT', 'delete', {
    definitionRevision: 1,
    key: current.key,
    revision: current.revision,
    values: {},
  });
  store.writeApplicationRecord(id, 'PLAN_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: Object.fromEntries(
      Object.entries(current.values)
        .filter(([source]) => source.startsWith('PLAN_TASK.'))
        .map(([source, value]) => [source.slice('PLAN_TASK.'.length), value]),
    ),
  });
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', batchInput(before))).toThrow(
    '別の画面',
  );
});
test('an aggregate cannot change another parent, omit existing rows, or override forced child links', () => {
  const { store, id } = setup();
  const before = store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'A' });
  const other = store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'B' });
  const foreign = batchInput(before);
  foreign.rows[0]!.key = other.rows[0]!.key;
  foreign.rows[0]!.revision = other.rows[0]!.revision;
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', foreign)).toThrow('属さない');
  const omitted = batchInput(before);
  omitted.rows.pop();
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', omitted)).toThrow('不足');
  const moved = batchInput(before);
  moved.rows.push({
    operation: 'create',
    values: { YEAR: '2026', OWNER: 'B', SEQ: '3', LABEL: '別の所属' },
  });
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', moved)).toThrow('移すこと');
  expect(store.applicationAggregate(id, 'PLAN_BATCH', before.header.key)).toEqual(before);
});
test('all before-update rules run before SQL and header after-update runs after child writes', () => {
  const { store, id, definition } = setup();
  definition.documents[0]!.tables[1]!.scripts = [
    {
      id: 'before',
      name: '',
      event: 'BU',
      phase: '',
      text: "var op=instance.createTableOperator('Select','PLAN_PROJECT'); op.addKeyValue('TENANT','2026'); op.addKeyValue('CODE','A'); if (op.next() && !op.getValueOf('TITLE').equals('A計画')) throw new Error('早すぎる書込み');",
      attributes: {},
    },
  ];
  definition.documents[0]!.functions.at(-1)!.scripts = [
    {
      id: 'after',
      name: '',
      event: 'AU',
      phase: '',
      text: "var op=instance.createTableOperator('Count','PLAN_TASK'); op.addKeyValue('LABEL','after'); if (op.execute() !== 2) throw new Error('明細より早い見出し後処理');",
      attributes: {},
    },
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  const before = store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'A' });
  const input = batchInput(before);
  input.header = { TITLE: '保存後' };
  for (const row of input.rows) row.values = { LABEL: 'after' };
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', input)).not.toThrow();
  expect(
    store.applicationRecord(id, 'PLAN_PROJECT_EDIT', before.header.key).values[
      'PLAN_PROJECT.TITLE'
    ],
  ).toBe('保存後');
});
test('rules cannot move a child to another parent or mutate an existing primary key', () => {
  const { store, id, definition } = setup();
  definition.documents[0]!.tables[1]!.scripts = [
    {
      id: 'move',
      name: '',
      event: 'BC',
      phase: 'AS()',
      text: "PLAN_TASK_OWNER.value = 'B';",
      attributes: {},
    },
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  const before = store.applicationAggregate(id, 'PLAN_BATCH', { TENANT: '2026', CODE: 'A' });
  const input = batchInput(before);
  input.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: '移動不可' } });
  expect(() => store.writeApplicationAggregate(id, 'PLAN_BATCH', input)).toThrow('所属');
  expect(store.applicationAggregate(id, 'PLAN_BATCH', before.header.key)).toEqual(before);
  definition.documents[0]!.tables[1]!.scripts = [
    {
      id: 'key',
      name: '',
      event: 'BU',
      phase: '',
      text: "PLAN_TASK_SEQ.value = '999';",
      attributes: {},
    },
  ];
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, 'PLAN');
  const current = store.applicationRecord(id, 'PLAN_TASK_EDIT', before.rows[0]!.key);
  expect(() =>
    store.writeApplicationRecord(id, 'PLAN_TASK_EDIT', 'update', {
      definitionRevision: 3,
      key: current.key,
      revision: current.revision,
      values: {},
    }),
  ).toThrow('主キー');
});
test('saving a newer draft after only the active version is migrated never reuses a revision number', () => {
  const { store, id, root } = setup();
  const definition = store.application(id).definition;
  store.saveApplication(id, 1, definition);
  const raw = structuredClone(definition);
  for (const fn of raw.documents[0]!.functions) Reflect.deleteProperty(fn, 'details');
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
    JSON.stringify(raw),
  );
  db.close();
  expect(store.application(id).activeRevision).toBe(3);
  expect(store.application(id).revision).toBe(2);
  expect(store.saveApplication(id, 2, definition).revision).toBe(4);
});
test('metadata filters honor literal defaults, consecutive OR groups and AND ranges without escaping the parent', () => {
  const { store, id, definition } = setup();
  // A primary-table PROMPT_LIST1 needs VALUES/KUBUN; record lists are reference-only.
  definition.documents[0]!.tables[1]!.fields.find(
    (field) => field.id === 'OWNER',
  )!.attributes.TypeOptions = 'VALUES(A;B)';
  const detail = definition.documents[0]!.functions[1]!.details[0]!;
  const filter = (source: string, options: string) => ({
    source,
    options,
    caption: '',
    visible: true,
  });
  detail.filters = [
    filter('PLAN_TASK.LABEL', 'EQ,VALUE(Aの作業1)'),
    filter('PLAN_TASK.LABEL', 'EQ,VALUE(Aの作業2)'),
    filter('PLAN_TASK.SEQ', 'GE,VALUE(2)'),
    filter('PLAN_TASK.OWNER', 'PROMPT_LIST1,VALUE(VALUE:A)'),
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  const key = { TENANT: '2026', CODE: 'A' };
  expect(
    store.applicationDetail(id, 'PLAN_INQUIRY', 'tasks', key, {}).records.map((row) => row.key.SEQ),
  ).toEqual(['2']);
  expect(
    store.applicationDetail(id, 'PLAN_INQUIRY', 'tasks', key, {
      filters: JSON.stringify({ 2: '' }),
    }).total,
  ).toBe(2);
  expect(
    store.applicationDetail(id, 'PLAN_INQUIRY', 'tasks', key, {
      filters: JSON.stringify({ 0: 'Bの作業1', 1: 'Bの作業2', 2: '', 3: 'B' }),
    }).total,
  ).toBe(0);
  expect(() =>
    store.applicationDetail(id, 'PLAN_INQUIRY', 'tasks', key, { filters: '{"00":"x"}' }),
  ).toThrow('形式');
  expect(() =>
    store.applicationDetail(id, 'PLAN_INQUIRY', 'tasks', key, { filters: '{"9":"x"}' }),
  ).toThrow('定義にない');
});
// List filters belong to XF100, not to an otherwise-invalid XF200 definition.
function taskListing(definition: ReturnType<typeof headerDetailFixture>) {
  const document = definition.documents[0]!;
  const edit = document.functions[3]!;
  const fn = newFunction(
    edit.id + '_LIST',
    document.tables.find((table) => table.id === edit.table)!,
    'XF100',
  );
  fn.columns = structuredClone(edit.fields);
  document.functions.push(fn);
  return fn;
}
test('reference filters and ordering execute before pagination and preserve all matching rows', () => {
  const { store, id, definition } = setup('PLAN', 26);
  const fn = taskListing(definition);
  fn.filters = [{ source: 'project.TITLE', caption: '', options: 'SCAN', visible: true }];
  fn.attributes.OrderBy = 'project.TITLE(D)';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  expect(store.applicationList(id, fn.id, { readAll: true }).records[0]!.key.OWNER).toBe('B');
  expect(
    store.applicationList(id, fn.id, { offset: 50 }).records.map((row) => row.key.OWNER),
  ).toEqual(['A', 'A']);
  const matched = store.applicationList(id, fn.id, { filters: '{"0":"a計画"}' });
  expect(matched.total).toBe(26);
  expect(matched.records.every((row) => row.key.OWNER === 'A')).toBe(true);
  expect(store.applicationList(id, fn.id, { search: 'b計画' }).total).toBe(26);
});
test('decimal ordering and range filters preserve precision, negative ordering and zero', () => {
  const { store, id, definition } = setup('PLAN', 4);
  const edit = definition.documents[0]!.functions[3]!;
  const fn = taskListing(definition);
  fn.filters = [{ source: 'PLAN_TASK.COST', caption: '', options: 'GE', visible: true }];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  const costs = [
    '10.00',
    '2.00',
    '-2.00',
    '-10.00',
    '999999999999999999.12',
    '999999999999999999.13',
    '0.00',
    '-0.00',
  ];
  store.applicationList(id, fn.id, {}).records.forEach((row, index) =>
    store.writeApplicationRecord(id, edit.id, 'update', {
      definitionRevision: 2,
      key: row.key,
      revision: row.revision,
      values: { COST: costs[index]! },
    }),
  );
  expect(
    store
      .applicationList(id, fn.id, { sort: 'PLAN_TASK.COST' })
      .records.map((row) => row.values['PLAN_TASK.COST']),
  ).toEqual([
    '-10.00',
    '-2.00',
    '0.00',
    '-0.00',
    '2.00',
    '10.00',
    '999999999999999999.12',
    '999999999999999999.13',
  ]);
  expect(store.applicationList(id, fn.id, { filters: '{"0":"999999999999999999.13"}' }).total).toBe(
    1,
  );
  expect(store.applicationList(id, fn.id, { filters: '{"0":"0"}' }).total).toBe(6);
});
test('unsupported dynamic defaults and required readonly filters cannot be silently omitted or cleared', () => {
  const { store, id, definition } = setup();
  const fn = taskListing(definition);
  fn.filters = [
    {
      source: 'PLAN_TASK.OWNER',
      caption: '',
      options: 'VALUE(SESSION_ATTRIBUTE:Owner)',
      visible: true,
    },
  ];
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, 'PLAN');
  expect(() => store.applicationList(id, fn.id, {})).toThrow('セッション属性');
  expect(store.applicationList(id, fn.id, { filters: '{"0":"A"}' }).total).toBe(2);
  fn.filters[0]!.options = 'VALUE(A),NON_EDITABLE';
  store.saveApplication(id, 2, definition);
  store.applyApplication(id, 3, 'PLAN');
  expect(store.applicationList(id, fn.id, {}).total).toBe(2);
  expect(() => store.applicationList(id, fn.id, { filters: '{"0":""}' })).toThrow('変更不可');
});
