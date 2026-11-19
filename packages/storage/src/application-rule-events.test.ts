import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  validateApplication,
  type ModelScript,
} from '@xtea/model';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { matchesRuleEvent } from './application-rule-events';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

const rule = (event: string, phase: string, text: string, hold = ''): ModelScript => ({
  id: event + phase + text.length,
  name: event + phase,
  event,
  phase,
  text,
  attributes: hold ? { Hold: hold } : {},
});

test('EventP comma/semicolon, EventR, Hold and original empty-phase wildcard selection', () => {
  const script = rule('AR,BU;BC', 'BR(ref)', '');
  expect(matchesRuleEvent(script, 'BU', 'BR(ref)')).toBe(true);
  expect(matchesRuleEvent(script, 'AR', 'AR(ref)')).toBe(false);
  expect(matchesRuleEvent(script, 'BC', '')).toBe(false);
  expect(matchesRuleEvent(script, 'AR', '')).toBe(false); // Web terminal AR/empty only
  expect(matchesRuleEvent({ ...script, attributes: { Hold: 'T' } }, 'BU', '')).toBe(false);
  expect(matchesRuleEvent(rule('AC', 'AR(ref)', ''), 'AC', '')).toBe(true);
  expect(matchesRuleEvent(script, 'AR,BU', 'BR(ref)')).toBe(true);
});

test('import and Web validation retain unknown and held targets until release', () => {
  const doc = newDocument('runtime', 'Rules', 'Rules');
  const table = newTable('Owner', 'Owner');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  doc.tables = [table];
  const fn = newFunction('OwnerForm', table, 'XF200');
  doc.functions = [fn];
  fn.scripts.push(rule('AR', 'AR(missing)', '', 'T'));
  const definition = { formatVersion: 2 as const, documents: [doc], mappings: [] };
  expect(validateApplication(definition).some((item) => item.message.includes('AR(missing)'))).toBe(
    false,
  );
  fn.scripts[0]!.attributes.Hold = 'F';
  expect(validateApplication(definition).some((item) => item.message.includes('AR(missing)'))).toBe(
    true,
  );
});

test('native XML EventP/EventR/Hold/order survive import and Web save and use the same record dispatcher', () => {
  const xml = `<System Name="Events">
    <Table ID="ImportedRows" Name="Rows">
      <Field ID="ID" Name="ID" Type="CHAR" Size="8" Nullable="F" />
      <Field ID="TITLE" Name="Title" Type="VARCHAR" Size="100" />
      <Key Type="PK" Fields="ID" />
      <Script Name="after" Order="20" EventP="AR,BU" EventR="AR()" Hold="F" Future="retained" Text="ImportedRows_TITLE.value+='|after';" />
      <Script Name="held" Order="30" EventP="AR,BU" EventR="unknown-phase" Hold="T" Text="throw Error('held executed');" />
      <Script Name="primary" Order="10" EventP="AR,BU" EventR="BR()" Hold="F" Text="ImportedRows_TITLE.value+='|primary';" />
    </Table>
    <Function ID="ImportedForm" Name="Form" Type="XF200" PrimaryTable="ImportedRows">
      <Field DataSource="ImportedRows.ID" /><Field DataSource="ImportedRows.TITLE" />
      <Script Name="held-function" EventP="AR" EventR="AR(missing)" Hold="T" Text="throw Error('held function');" />
    </Function>
  </System>`;
  const imported = importLegacyFiles({
    name: 'Events',
    files: [{ name: 'events.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    imported.bundle,
    Object.fromEntries(imported.sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  expect(doc.tables[0]!.scripts.map((script) => script.name)).toEqual(['primary', 'after', 'held']);
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-events-')));
  const id = store.create({ name: 'Imported events' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'ImportedForm', 'create', {
    definitionRevision: 1,
    values: { ID: 'A', TITLE: 'original' },
  });
  expect(
    store.applicationRecord(id, 'ImportedForm', { ID: 'A' }).values['ImportedRows.TITLE'],
  ).toBe('original|primary|after');
  const saved = store.application(id).definition;
  expect(saved.documents[0]!.tables[0]!.scripts[1]).toMatchObject({
    event: 'AR,BU',
    phase: 'AR()',
    attributes: { Hold: 'F', Future: 'retained' },
  });
  expect(saved.documents[0]!.functions[0]!.scripts[0]).toMatchObject({
    event: 'AR',
    phase: 'AR(missing)',
    attributes: { Hold: 'T' },
  });
  // A Web edit releases the same imported definition, not an import-only dispatch.
  saved.documents[0]!.tables[0]!.scripts[2]!.attributes.Hold = 'F';
  store.saveApplication(id, 1, saved);
  store.applyApplication(id, 2, doc.id);
  expect(() => store.applicationRecord(id, 'ImportedForm', { ID: 'A' })).toThrow(
    '未対応です: unknown-phase',
  );
});

test('after-write empty EventR wildcard runs even for a nonempty saved target and rolls back', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-after-event-')));
  const id = store.create({ name: 'After event' }).id;
  const doc = newDocument('runtime', 'AfterDoc', 'After doc');
  const table = newTable('Item', 'Item');
  table.fields = [{ ...newField('ID', 'ID'), nullable: false }];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  const form = newFunction('ItemForm', table, 'XF200');
  const list = newFunction('ItemList', table, 'XF100');
  doc.tables = [table];
  doc.functions = [form, list];
  table.scripts = [rule('AC', 'AR(unknown)', "throw new Error('after fired');")];
  const definition = { formatVersion: 2 as const, documents: [doc], mappings: [] };
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  expect(() =>
    store.writeApplicationRecord(id, form.id, 'create', {
      definitionRevision: 1,
      values: { ID: 'first' },
    }),
  ).toThrow('after fired');
  expect(store.applicationList(id, list.id, {}).total).toBe(0);
  table.scripts[0]!.attributes.Hold = 'T';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, doc.id);
  store.writeApplicationRecord(id, form.id, 'create', {
    definitionRevision: 2,
    values: { ID: 'second' },
  });
  expect(store.applicationList(id, list.id, {}).total).toBe(1);
});

test('XF300 header AR/AS follows detail rows and also runs on empty lists; XF310 keeps AR/BU summary phases', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-summary-events-')));
  const id = store.create({ name: 'Summary events' }).id;
  const definition = headerDetailFixture('Summary');
  const doc = definition.documents[0]!;
  const header = doc.tables[0]!;
  const inquiry = doc.functions.find((fn) => fn.type === 'XF300')!;
  const batch = doc.functions.find((fn) => fn.type === 'XF310')!;
  const detail = inquiry.details[0]!;
  header.scripts.push(
    rule(
      'AR,BU',
      'AS()',
      `if(instance.getVariant('rows') !== 'seen') throw new Error('summary before detail');`,
    ),
  );
  detail.scripts.push(rule('AR', 'AR()', `instance.setVariant('rows','seen');`));
  batch.details[0]!.scripts.push(rule('AR', 'AR()', `instance.setVariant('rows','seen');`));
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Summary_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, 'Summary_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'child' },
  });
  const key = { TENANT: '2026', CODE: 'A' };
  expect(store.applicationDetail(id, inquiry.id, detail.id, key, {}).records).toHaveLength(1);
  expect(store.applicationAggregate(id, batch.id, key).rows).toHaveLength(1);
  expect(() =>
    store.applicationDetail(id, inquiry.id, detail.id, key, { search: 'unmatched' }),
  ).toThrow('summary before detail');
  // A native import's BR never runs without a source row (unlike the old
  // Web-authored XF300 zero-row input continuation).
  header.scripts = [];
  detail.scripts.push({
    ...rule('BR', '', "throw new Error('no-row BR');"),
    attributes: { EventP: 'BR' },
  });
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, doc.id);
  expect(
    store.applicationDetail(id, inquiry.id, detail.id, key, { search: 'unmatched' }).records,
  ).toHaveLength(0);
});

test('legacy query BR and native row BR remain separate across zero and multiple rows', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-mixed-br-'));
  const store = new ProjectStore(root);
  const id = store.create({ name: 'Mixed BR' }).id;
  const definition = headerDetailFixture('Mixed');
  const doc = definition.documents[0]!;
  const detail = doc.tables[1]!;
  const inquiry = doc.functions.find((fn) => fn.type === 'XF300')!;
  inquiry.details[0]!.attributes.FixedWhere = 'SEQ >= SESSION_ATTRIBUTE:Minimum';
  detail.fields.push({ ...newField('TRACE', 'trace'), virtual: true });
  const imported = rule(
    'BR',
    '',
    `
    var n=(instance.getVariant('rowCount')||0)+1;
    instance.setVariant('rowCount',n);
    ${detail.id}_TRACE.value='row '+n;
  `,
  );
  imported.attributes.EventP = 'BR';
  detail.scripts.push(imported);
  const legacy = rule(
    'BR',
    '',
    `
    var n=(instance.getVariant('queryCount')||0)+1;
    if(n!==1) throw new Error('query BR duplicated');
    instance.setVariant('queryCount',n);
    session.setAttribute('Minimum','1');
  `,
  );
  inquiry.details[0]!.scripts.push(legacy);
  inquiry.details[0]!.scripts.push({
    ...rule(
      'BR',
      '',
      `
      var n=(instance.getVariant('authoredCount')||0)+1;
      if(n!==instance.getVariant('rowCount')) throw new Error('mixed row target lost');
      instance.setVariant('authoredCount',n);
    `,
    ),
    attributes: { ReadScope: 'ROW' },
  });
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  // Simulate a stored v2 draft from before ReadScope existed: hydration projects
  // the old Web query target; the native rule remains row-scoped.
  const db = openDatabase(join(root, id, 'data.sqlite3'));
  delete legacy.attributes.ReadScope;
  delete imported.attributes.ReadScope;
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=1').run(
    JSON.stringify(definition),
  );
  db.close();
  const active = store.application(id).definition.documents[0]!;
  expect(
    active.functions.find((fn) => fn.id === inquiry.id)!.details[0]!.scripts[0]!.attributes
      .ReadScope,
  ).toBe('QUERY');
  expect(active.tables[1]!.scripts[0]!.attributes.ReadScope).toBe('ROW');
  store.writeApplicationRecord(id, 'Mixed_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, 'Mixed_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'child ' + seq },
    });
  const key = { TENANT: '2026', CODE: 'A' };
  expect(
    store
      .applicationDetail(id, inquiry.id, 'tasks', key, {})
      .records.map((row) => row.values[detail.id + '.TRACE']),
  ).toEqual(['row 1', 'row 2']);
  expect(
    store.applicationDetail(id, inquiry.id, 'tasks', key, { search: 'unmatched' }).records,
  ).toHaveLength(0);
  const hydrated = store.application(id);
  store.saveApplication(id, hydrated.revision, hydrated.definition);
  const saved = openDatabase(join(root, id, 'data.sqlite3'));
  const latest = JSON.parse(
    String(
      saved.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=2').get()!
        .definition,
    ),
  );
  expect(
    latest.documents[0].functions.find((fn: { id: string }) => fn.id === inquiry.id).details[0]
      .scripts[0].attributes.ReadScope,
  ).toBe('QUERY');
  const original = JSON.parse(
    String(
      saved.prepare('SELECT definition FROM xtea_definition_versions WHERE revision=1').get()!
        .definition,
    ),
  );
  expect(
    original.documents[0].functions.find((fn: { id: string }) => fn.id === inquiry.id).details[0]
      .scripts[0].attributes.ReadScope,
  ).toBeUndefined();
  saved.close();
});

test('XF310 selects AR,BU once at every header/detail/reference/summary target in source order', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-composite-events-')));
  const id = store.create({ name: 'Composite events' }).id;
  const definition = headerDetailFixture('Composite');
  const doc = definition.documents[0]!;
  const header = doc.tables[0]!;
  const detail = doc.tables[1]!;
  const batch = doc.functions.find((fn) => fn.type === 'XF310')!;
  const scoped = batch.details[0]!;
  detail.references.push({
    ...structuredClone(detail.references[0]!),
    id: 'second',
    alias: 'second',
  });
  header.fields.push({ ...newField('TRACE', 'trace'), virtual: true });
  detail.fields.push({ ...newField('TRACE', 'trace'), virtual: true });
  const log = (value: string) =>
    `instance.setVariant('events',(instance.getVariant('events')||'')+'${value}|');`;
  header.scripts.push(rule('AR,BU', 'BR()', log('header-primary')));
  header.scripts.push(rule('AR,BU', 'AR()', log('header-after')));
  for (const [phase, label] of [
    ['BR()', 'detail-primary'],
    ['BR(project)', 'project-before'],
    ['AR(project)', 'project-after'],
    ['BR(second)', 'second-before'],
    ['AR(second)', 'second-after'],
    ['AR()', 'detail-after'],
  ] as const)
    scoped.scripts.push(rule('AR,BU', phase, log(label)));
  header.scripts.push(
    rule(
      'AR,BU',
      'AS()',
      `
    var expected='header-primary|header-after|detail-primary|project-before|project-after|second-before|second-after|detail-after|';
    if(instance.getVariant('events')!==expected) throw new Error('composite order: '+instance.getVariant('events'));
    ${header.id}_TRACE.value=instance.getVariant('events')+'summary|';
  `,
    ),
  );
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Composite_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, 'Composite_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'child' },
  });
  expect(
    store.applicationAggregate(id, batch.id, { TENANT: '2026', CODE: 'A' }).header.values[
      header.id + '.TRACE'
    ],
  ).toContain('detail-after|summary|');
});

test('XF310 composite read diagnoses BU targets, but keeps held unsupported targets inert', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-bu-target-')));
  const id = store.create({ name: 'BU target' }).id;
  const definition = headerDetailFixture('Target');
  const doc = definition.documents[0]!;
  const batch = doc.functions.find((fn) => fn.type === 'XF310')!;
  batch.scripts.push(rule('BU', 'unknown-phase', "throw Error('must not execute');", 'T'));
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Target_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  expect(store.applicationAggregate(id, batch.id, { TENANT: '2026', CODE: 'A' }).rows).toHaveLength(
    0,
  );
  batch.scripts[0]!.attributes.Hold = 'F';
  store.saveApplication(id, 1, definition);
  store.applyApplication(id, 2, doc.id);
  expect(() => store.applicationAggregate(id, batch.id, { TENANT: '2026', CODE: 'A' })).toThrow(
    '未対応です: unknown-phase',
  );
});

for (const retained of [false, true])
  test(`XF310 ${retained ? 'retained' : 'compatibility'} CHECK/mixed CRUD has one ordered primary/reference/summary/after sequence`, async () => {
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-crud-events-')));
    const id = store.create({ name: 'CRUD events' }).id;
    const definition = headerDetailFixture('CrudEvents');
    const doc = definition.documents[0]!;
    const header = doc.tables[0]!;
    const table = doc.tables[1]!;
    const batch = doc.functions.find((fn) => fn.type === 'XF310')!;
    const scoped = batch.details[0]!;
    table.references.push({
      ...structuredClone(table.references[0]!),
      id: 'second',
      alias: 'second',
    });
    store.saveApplication(id, 0, definition);
    store.applyApplication(id, 1, doc.id);
    store.writeApplicationRecord(id, 'CrudEvents_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
    });
    for (const seq of ['1', '2'])
      store.writeApplicationRecord(id, 'CrudEvents_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'child' },
      });
    const log = (label: string) =>
      `instance.setVariant('events',(instance.getVariant('events')||'')+'${label}|');`;
    for (const event of ['AR,BU', 'BU'])
      for (const phase of ['BR()', 'AR()', 'AS()'])
        header.scripts.push(rule(event, phase, log('H:' + event + '/' + phase)));
    header.scripts.push(rule('BR', '', log('H:BR')));
    header.scripts.push(
      rule(
        'BD',
        'AS()',
        log('H:BD/AS()') +
          `if(${table.id}_SEQ.value!==2 || project_TITLE.value!=='header') throw Error('BD summary lost selected row bindings');`,
      ),
    );
    for (const event of ['AR,BU', 'BU', 'BC', 'BD'])
      for (const phase of [
        'BR()',
        'BR(project)',
        'AR(project)',
        'BR(second)',
        'AR(second)',
        'AR()',
        ...(['BU', 'BC'].includes(event) ? ['AS()'] : []),
      ])
        scoped.scripts.push(rule(event, phase, log('D:' + event + '/' + phase)));
    scoped.scripts.push(rule('BR', '', log('D:BR')));
    for (const event of ['AC', 'AU', 'AD'])
      scoped.scripts.push(rule(event, 'AR(any)', log('D:' + event)));
    const d = (event: string) =>
      ['BR()', 'BR(project)', 'AR(project)', 'BR(second)', 'AR(second)', 'AR()']
        .map((phase) => 'D:' + event + '/' + phase + '|')
        .join('');
    // Composite scripts precede single-BU scripts in definition order, and run once.
    const hb = 'H:AR,BU/BR()|H:BU/BR()|H:AR,BU/AR()|H:BU/AR()|';
    const db = ['BR()', 'BR(project)', 'AR(project)', 'BR(second)', 'AR(second)', 'AR()']
      .map((phase) => 'D:AR,BU/' + phase + '|D:BU/' + phase + '|')
      .join('');
    const initial = 'H:BR|' + hb + ('D:BR|' + db).repeat(2) + 'H:AR,BU/AS()|H:BU/AS()|';
    // Native removeRow queues a single BD before automatic CHECK. SAVE repeats
    // validation of current/new rows, not removal, and only SAVE runs after-events.
    const removal = d('BD') + 'H:BD/AS()|';
    const validation = hb + db + d('BC') + 'H:AR,BU/AS()|H:BU/AS()|D:BU/AS()|D:BC/AS()|';
    header.scripts.push(
      rule(
        'AU',
        '',
        `var expected=${JSON.stringify(initial + removal + validation.repeat(2) + 'D:AD|D:AU|D:AC|')};if(instance.getVariant('events')!==expected) throw Error('event order: '+instance.getVariant('events'));instance.returnMap.put('ORDER_OK',true);`,
      ),
    );
    store.saveApplication(id, 1, definition);
    store.applyApplication(id, 2, doc.id);
    const key = { TENANT: '2026', CODE: 'A' };
    let state = retained
      ? await store.startExecution(
          id,
          batch.id,
          { requestId: crypto.randomUUID(), definitionRevision: 2, parameters: key },
          'owner',
        )
      : undefined;
    const snapshot = retained
      ? (state!.pending!.dialog as import('@xtea/model').AggregateDialog).snapshot
      : store.applicationAggregate(id, batch.id, key);
    const input: import('@xtea/model').AggregateWrite = {
      key,
      definitionRevision: 2,
      revision: snapshot.revision,
      header: {},
      rows: snapshot.rows.map((row, index) => ({
        operation: index ? 'delete' : 'update',
        key: row.key,
        revision: row.revision,
        values: {},
      })),
    };
    input.rows.push({ operation: 'create', values: { SEQ: '3', LABEL: 'new' } });
    if (retained) {
      state = await store.replyExecution(
        id,
        state!.id,
        {
          stepId: state!.pending!.stepId,
          cancel: false,
          values: {},
          action: 'check',
          aggregate: input,
        },
        'owner',
      );
      expect(state.status, state.error).toBe('waiting');
      state = await store.replyExecution(
        id,
        state.id,
        {
          stepId: state.pending!.stepId,
          cancel: false,
          values: {},
          action: 'save',
          aggregate: input,
        },
        'owner',
      );
      expect(state.status, state.error).toBe('completed');
      expect(state.result!.ORDER_OK).toBe(true);
    } else {
      expect(store.writeApplicationAggregate(id, batch.id, input, undefined, true)).toEqual({
        checked: true,
      });
      expect(store.writeApplicationAggregate(id, batch.id, input).updated).toBe(true);
    }
    expect(
      store.applicationList(id, 'CrudEvents_TASK_EDIT', {}).records.map((row) => row.key.SEQ),
    ).toEqual(['1', '3']);
  });

test('XF300 detail selection rejects primary rows before references', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-detail-selection-')));
  const id = store.create({ name: 'Detail selection' }).id;
  const definition = headerDetailFixture('Stage');
  const doc = definition.documents[0]!;
  const detail = doc.tables[1]!;
  const inquiry = doc.functions.find((fn) => fn.type === 'XF300')!;
  detail.fields.push({ ...newField('STATE', 'State'), virtual: true });
  inquiry.details[0]!.filters.push({
    source: detail.id + '.STATE',
    caption: 'State',
    options: 'EQ',
    visible: true,
  });
  inquiry.details[0]!.scripts.push(rule('AR', 'BR()', `${detail.id}_STATE.value='exclude';`));
  inquiry.details[0]!.scripts.push(
    rule('AR', 'BR(project)', "throw new Error('excluded detail reached reference');"),
  );
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Stage_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  store.writeApplicationRecord(id, 'Stage_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'child' },
  });
  expect(
    store.applicationDetail(
      id,
      inquiry.id,
      'tasks',
      { TENANT: '2026', CODE: 'A' },
      { filters: '{"0":"include"}' },
    ).records,
  ).toHaveLength(0);
});

test('XF300 rejected reference rows stay excluded after terminal AR rewrites the filter', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-detail-reference-reject-')));
  const id = store.create({ name: 'Detail reference rejection' }).id;
  const definition = headerDetailFixture('Reject');
  const doc = definition.documents[0]!;
  const header = doc.tables[0]!;
  const detail = doc.tables[1]!;
  const inquiry = doc.functions.find((fn) => fn.type === 'XF300')!;
  detail.references.push({
    ...structuredClone(detail.references[0]!),
    id: 'second',
    alias: 'second',
  });
  inquiry.details[0]!.filters.push({
    source: 'project.TITLE',
    caption: 'Project',
    options: 'EQ',
    visible: true,
  });
  inquiry.details[0]!.scripts.push(
    rule('AR', 'BR(second)', "throw new Error('rejected detail reached later reference');"),
  );
  inquiry.details[0]!.scripts.push(
    rule(
      'AR',
      'AR()',
      `
    if(project_TITLE.value!=='other') throw new Error('first reference not loaded');
    project_TITLE.value='match';
    instance.setVariant('detailTerminal',Number(instance.getVariant('detailTerminal')||0)+1);
  `,
    ),
  );
  header.scripts.push(
    rule(
      'AR',
      'AS()',
      "if(instance.getVariant('detailTerminal')!==1) throw new Error('terminal missing or repeated');",
    ),
  );
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, 'Reject_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'other' },
  });
  store.writeApplicationRecord(id, 'Reject_TASK_EDIT', 'create', {
    definitionRevision: 1,
    values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'child' },
  });
  expect(
    store.applicationDetail(
      id,
      inquiry.id,
      'tasks',
      { TENANT: '2026', CODE: 'A' },
      { filters: '{"0":"match"}' },
    ).records,
  ).toHaveLength(0);
});

test('XF100 row BR binds reference display cells before read, including absent references', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-br-alias-')));
  const id = store.create({ name: 'Before read alias' }).id;
  const doc = newDocument('runtime', 'Aliases', 'Aliases');
  const owner = newTable('Owner', 'Owner');
  owner.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('NAME', 'Name')];
  owner.keys = [{ type: 'PK', fields: ['ID'] }];
  const row = newTable('Entry', 'Entry');
  row.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('OWNER', 'Owner')];
  row.keys = [{ type: 'PK', fields: ['ID'] }];
  row.references = [
    {
      id: 'owner',
      alias: 'owner',
      target: 'Owner',
      fields: ['OWNER'],
      targetFields: ['ID'],
      displayFields: ['NAME'],
      enforce: false,
      attributes: {},
    },
  ];
  const form = newFunction('Edit', row, 'XF200');
  const ownerForm = newFunction('OwnerForm', owner, 'XF200');
  const list = newFunction('Browse', row, 'XF100');
  list.columns.push({ source: 'owner.NAME', caption: 'Owner', options: '', visible: true });
  // If the alias is not bound at BR, this raises a ReferenceError. The alias
  // must not yet contain the DB-backed display value.
  list.scripts.push(
    rule('BR', '', "if(owner_NAME.value !== '') throw new Error('BR alias not initialized');"),
  );
  doc.tables = [owner, row];
  doc.functions = [form, ownerForm, list];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  store.writeApplicationRecord(id, ownerForm.id, 'create', {
    definitionRevision: 1,
    values: { ID: 'A', NAME: 'Exists' },
  });
  store.writeApplicationRecord(id, form.id, 'create', {
    definitionRevision: 1,
    values: { ID: '1', OWNER: 'A' },
  });
  expect(store.applicationList(id, list.id, {}).records).toHaveLength(1);
});

test('XF100 selection stops excluded primary and later references without dropping terminal AR after a reference', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-read-selection-')));
  const id = store.create({ name: 'Read selection' }).id;
  const doc = newDocument('runtime', 'Selection', 'Selection');
  const owner = newTable('Owner', 'Owner');
  owner.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('NAME', 'Name')];
  owner.keys = [{ type: 'PK', fields: ['ID'] }];
  const row = newTable('Entry', 'Entry');
  row.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    newField('OWNER', 'Owner'),
    newField('OTHER', 'Other'),
    { ...newField('TRACE', 'Trace'), virtual: true },
  ];
  row.keys = [{ type: 'PK', fields: ['ID'] }];
  row.references = ['first', 'second'].map((alias, index) => ({
    id: alias,
    alias,
    target: 'Owner',
    fields: [index ? 'OTHER' : 'OWNER'],
    targetFields: ['ID'],
    displayFields: ['NAME'],
    enforce: false,
    attributes: {},
  }));
  const ownerEdit = newFunction('OwnerEdit', owner, 'XF200');
  const edit = newFunction('Edit', row, 'XF200');
  const list = newFunction('Browse', row, 'XF100');
  list.filters.push({ source: 'Entry.TRACE', caption: 'Trace', options: 'EQ', visible: true });
  list.filters.push({ source: 'first.NAME', caption: 'First', options: 'EQ', visible: true });
  list.scripts.push(
    rule('AR', 'BR()', "Entry_TRACE.value=Entry_ID.value==='0-reject'?'no':'yes';"),
  );
  list.scripts.push(
    rule(
      'AR',
      'BR(first)',
      "if(Entry_ID.value==='0-reject') throw new Error('excluded primary reached reference');",
    ),
  );

  doc.tables = [owner, row];
  doc.functions = [ownerEdit, edit, list];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  for (const [key, name] of [
    ['A', 'match'],
    ['B', 'other'],
  ])
    store.writeApplicationRecord(id, ownerEdit.id, 'create', {
      definitionRevision: 1,
      values: { ID: key!, NAME: name! },
    });
  for (const [key, ownerKey] of [
    ['0-reject', 'A'],
    ['1-ref', 'B'],
    ['2-ok', 'A'],
  ])
    store.writeApplicationRecord(id, edit.id, 'create', {
      definitionRevision: 1,
      values: { ID: key!, OWNER: ownerKey!, OTHER: 'A' },
    });
  expect(
    store
      .applicationList(id, list.id, { filters: JSON.stringify({ '0': 'yes' }) })
      .records.map((record) => record.key.ID),
  ).toEqual(['1-ref', '2-ok']);
  // The reference predicate becomes settled after AR(first). AR() still runs for
  // that excluded row; the following reference must never be read.
  list.scripts.push(
    rule(
      'AR',
      'BR(second)',
      "if(Entry_ID.value==='1-ref') throw new Error('excluded reference reached next reference');",
    ),
  );
  list.scripts.push(
    rule(
      'AR',
      'AR()',
      `
      var n=Number(instance.getVariant('terminalCount')||0)+1;
      if(n>2) throw new Error('terminal replayed');
      instance.setVariant('terminalCount',n);
      if(Entry_ID.value==='1-ref') {
        if(first_NAME.value!=='other') throw new Error('reference was not rejected');
        first_NAME.value='match'; // Would revive this row if exclusion is not latched.
      }
    `,
    ),
  );
  list.scripts.push(
    rule(
      'AR',
      'AR(first)',
      "if(Entry_ID.value==='2-ok' && instance.getVariant('terminalCount')!==1) throw new Error('missing or repeated rejected-row terminal AR');",
    ),
  );
  store.saveApplication(id, 1, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 2, doc.id);
  expect(
    store
      .applicationList(id, list.id, { filters: JSON.stringify({ '0': 'yes', '1': 'match' }) })
      .records.map((record) => record.key.ID),
  ).toEqual(['2-ok']);
  // A rejected row still runs Web terminal AR/empty and must propagate real errors.
  list.scripts.push(
    rule('AR', '', "if(Entry_ID.value==='1-ref') throw new Error('terminal exception');"),
  );
  store.saveApplication(id, 2, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 3, doc.id);
  expect(() =>
    store.applicationList(id, list.id, { filters: JSON.stringify({ '0': 'yes', '1': 'match' }) }),
  ).toThrow('terminal exception');
});

test('XF100 rows run BR, ordered reference phases, AR and terminal Web phase once; empty result runs no row phases', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-rule-events-')));
  const id = store.create({ name: 'Event matrix' }).id;
  const doc = newDocument('runtime', 'EventDoc', 'Event doc');
  const owner = newTable('Source', 'Source');
  owner.fields = [{ ...newField('ID', 'ID'), nullable: false }, newField('NAME', 'Name')];
  owner.keys = [{ type: 'PK', fields: ['ID'] }];
  const row = newTable('Entry', 'Entry');
  row.fields = [
    { ...newField('ID', 'ID'), nullable: false },
    newField('ONE', 'One'),
    newField('TWO', 'Two'),
    { ...newField('TRACE', 'Trace'), virtual: true },
  ];
  row.keys = [{ type: 'PK', fields: ['ID'] }];
  row.references = ['first', 'second'].map((alias, i) => ({
    id: alias,
    target: owner.id,
    alias,
    fields: [i ? 'TWO' : 'ONE'],
    targetFields: ['ID'],
    displayFields: ['NAME'],
    enforce: false,
    attributes: {},
  }));
  const list = newFunction('Browse', row, 'XF100');
  list.columns.push({ source: 'Entry.TRACE', caption: 'Trace', options: '', visible: true });
  const phases = [
    ['BR', '', 'before'],
    ['AR', 'BR()', 'primary'],
    ['AR', 'BR(first)', 'first-before'],
    ['AR', 'AR(first)', 'first-after'],
    ['AR', 'BR(second)', 'second-before'],
    ['AR', 'AR(second)', 'second-after'],
    ['AR', 'AR()', 'all-after'],
    ['AR', '', 'web-terminal'],
  ];
  row.scripts = phases.map(([event, phase, label]) =>
    rule(
      event!,
      phase!,
      `${phase === '' && event === 'BR' ? "if(Entry_ID.value !== '') throw new Error('BR saw DB value');" : ''}` +
        `${phase === 'BR()' ? "if(Entry_ID.value !== 'row' || Entry_TRACE.value !== 'before|') throw new Error('row load lost BR virtual');" : ''}` +
        `Entry_TRACE.value += '${label}|';`,
    ),
  );
  row.scripts.push(rule('AR', 'not-a-phase', "throw new Error('held');", 'T'));
  list.scripts.push(rule('AR', 'AR()', "Entry_TRACE.value += 'function-after|';"));
  doc.tables = [owner, row];
  doc.functions = [list];
  store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 1, doc.id);
  // The owner table is seeded through its own editable definition, not application-specific SQL.
  const form = newFunction('OwnerForm', owner, 'XF200');
  doc.functions.push(form);
  store.saveApplication(id, 1, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 2, doc.id);
  for (const key of ['A', 'B'])
    store.writeApplicationRecord(id, form.id, 'create', {
      definitionRevision: 2,
      values: { ID: key, NAME: key },
    });
  const edit = newFunction('RowForm', row, 'XF200');
  doc.functions.push(edit);
  store.saveApplication(id, 2, { formatVersion: 2, documents: [doc], mappings: [] });
  store.applyApplication(id, 3, doc.id);
  store.writeApplicationRecord(id, edit.id, 'create', {
    definitionRevision: 3,
    values: { ID: 'row', ONE: 'A', TWO: 'B' },
  });
  const result = store.applicationList(id, list.id, {});
  expect(result.records).toHaveLength(1);
  expect(result.records[0]!.values['Entry.TRACE']).toBe(
    phases
      .map((p) => p[2] + '|')
      .join('')
      .replace('all-after|', 'all-after|function-after|'),
  );
  expect(store.applicationList(id, list.id, { search: 'missing' }).records).toHaveLength(0);
});
