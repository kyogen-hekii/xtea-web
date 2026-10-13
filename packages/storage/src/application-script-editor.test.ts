import { expect, test } from 'vite-plus/test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { moveScript, scriptContext, scriptEventPlan, type ModelScript } from '@xtea/model';
import { ProjectStore } from './index';
import { recordExecutionFixture } from '../../../tests/fixtures/record-execution';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
const rule = (id: string, event: string, phase: string, text: string): ModelScript => ({
  id,
  name: id,
  event,
  phase,
  text,
  attributes: { Unknown: id },
});
test('edited definition order executes table then function, draft/reload/apply separation, held invalid/released rejection and save conflict', () => {
  const f = recordExecutionFixture('EditedOrder');
  f.table.scripts = [rule('table', 'AR', 'AR()', 'EditedOrder_Rows_TITLE.value+="|table";')];
  f.form.scripts = [
    rule('one', 'AR', 'AR()', 'EditedOrder_Rows_TITLE.value+="|one";'),
    rule('two', 'AR', 'AR()', 'EditedOrder_Rows_TITLE.value+="|two";'),
    {
      ...rule('held', 'AR', 'invalid', 'throw Error("held");'),
      attributes: { Hold: 'T', EventP: 'AR', EventR: 'invalid', Unknown: 'hold' },
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-edited-order-')));
  const id = store.create({ name: 'Script editing' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', TITLE: 'original' },
  });
  const read = () =>
    store.applicationRecord(id, f.form.id, { ID: 'A' }).values[f.table.id + '.TITLE'];
  expect(read()).toBe('original|table|one|two');
  f.form.scripts[1]!.text = 'EditedOrder_Rows_TITLE.value+="|edited two";';
  f.form.scripts = moveScript(f.form.scripts, 'two', -1);
  store.saveApplication(id, 1, f.definition);
  expect(read()).toBe('original|table|one|two');
  const saved = store.application(id);
  expect(
    saved.definition.documents[0]!.functions.find((fn) => fn.id === f.form.id)!.scripts.map(
      (script) => script.id,
    ),
  ).toEqual(['two', 'one', 'held']);
  expect(() => store.saveApplication(id, 1, f.definition)).toThrow();
  expect(store.application(id).definition).toEqual(saved.definition);
  store.applyApplication(id, 2, f.document.id);
  expect(read()).toBe('original|table|edited two|one');
  f.form.scripts.find((script) => script.id === 'held')!.attributes.Hold = 'F';
  store.saveApplication(id, 2, f.definition);
  store.applyApplication(id, 3, f.document.id);
  expect(read).toThrow('invalid');
  const held = store
    .application(id)
    .definition.documents[0]!.functions.find((fn) => fn.id === f.form.id)!.scripts[2]!;
  expect(held).toMatchObject({
    event: 'AR',
    phase: 'invalid',
    attributes: { EventP: 'AR', EventR: 'invalid', Hold: 'F', Unknown: 'hold' },
  });
  const repaired = f.form.scripts.find((script) => script.id === 'held')!;
  repaired.event = 'BU';
  repaired.phase = 'BR()';
  repaired.text = 'EditedOrder_Rows_TITLE.value+="|updated event";';
  store.saveApplication(id, 3, f.definition);
  store.applyApplication(id, 4, f.document.id);
  const row = store.applicationRecord(id, f.form.id, { ID: 'A' });
  expect(row.values[f.table.id + '.TITLE']).toBe('original|table|edited two|one');
  store.writeApplicationRecord(id, f.form.id, 'update', {
    definitionRevision: 4,
    key: row.key,
    revision: row.revision,
    values: { TITLE: 'changed' },
  });
  expect(read()).toBe('changed|updated event|table|edited two|one');
});
test('RV-02: exact-empty before-write plan follows reference phases and matches saved create/update logs', () => {
  const f = recordExecutionFixture('EmptyPhase');
  f.table.scripts = [];
  // Definition order is deliberately different from dispatch-phase order.
  f.form.scripts = [
    rule('empty', 'BC;BU', '', 'EmptyPhase_Rows_TITLE.value+="|empty";'),
    rule('terminal', 'BC;BU', 'AR()', 'EmptyPhase_Rows_TITLE.value+="|terminal";'),
    rule('primary', 'BC;BU', 'BR()', 'EmptyPhase_Rows_TITLE.value+="|primary";'),
  ];
  const expected = ['primary', 'terminal', 'empty'];
  for (const event of ['BC', 'BU'])
    expect(
      scriptEventPlan(scriptContext(f.form.type), f.table, f.form.scripts)
        .filter((stage) => stage.events === event)
        .flatMap((stage) => stage.rules.map((entry) => entry.script.id)),
    ).toEqual(expected);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-empty-stage-plan-')));
  const id = store.create({ name: 'Empty write phases' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.writeApplicationRecord(id, f.form.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', TITLE: 'create' },
  });
  let row = store.applicationRecord(id, f.form.id, { ID: 'A' });
  expect(row.values[f.table.id + '.TITLE']).toBe('create|' + expected.join('|'));
  store.writeApplicationRecord(id, f.form.id, 'update', {
    definitionRevision: 1,
    key: row.key,
    revision: row.revision,
    values: { TITLE: 'update' },
  });
  row = store.applicationRecord(id, f.form.id, { ID: 'A' });
  expect(row.values[f.table.id + '.TITLE']).toBe('update|' + expected.join('|'));
});
test('edited summary order runs after ordered aliases through the existing XF300 owner, matching the plan', () => {
  const definition = headerDetailFixture('EditedSummary');
  const doc = definition.documents[0]!;
  const fn = doc.functions.find((item) => item.type === 'XF300')!;
  const t = doc.tables[0]!;
  fn.scripts = [
    rule(
      'one',
      'AR',
      'AS()',
      'EditedSummary_PROJECT_TITLE.value+="|one";if(EditedSummary_PROJECT_TITLE.value!=="before|two|one") throw Error("summary order: "+EditedSummary_PROJECT_TITLE.value);',
    ),
    rule('two', 'AR', 'AS()', 'EditedSummary_PROJECT_TITLE.value+="|two";'),
  ];
  fn.scripts = moveScript(fn.scripts, 'two', -1);
  const plan = scriptEventPlan(scriptContext(fn.type), t, fn.scripts);
  expect(
    plan.find((stage) => stage.phase === 'AS()')!.rules.map((entry) => entry.script.id),
  ).toEqual(['two', 'one']);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-edited-summary-')));
  const id = store.create({ name: 'Summary editor' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'EditedSummary_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
  });
  const detail = store.applicationDetail(id, fn.id, 'tasks', { TENANT: '2026', CODE: 'A' }, {});
  expect(detail.records).toHaveLength(0); // AS verifies the actual log even with zero detail rows.
});
