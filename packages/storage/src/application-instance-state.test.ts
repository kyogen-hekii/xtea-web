import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  newFunction,
  type AggregateDialog,
  type AggregateWrite,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import {
  instanceAggregateFixture,
  instanceBatchFixture,
  instanceReferenceAggregateFixture,
} from '../../../tests/fixtures/instance-state';
import { ProjectStore } from './index';

function setup(definition: ReturnType<typeof instanceAggregateFixture>['definition']) {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-instance-')));
  const id = store.create({ name: 'instance state' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, definition.documents[0]!.id);
  const start = (fn: string, parameters = {}) =>
    store.startExecution(
      id,
      fn,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters,
      },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      {
        stepId: s.pending!.stepId,
        cancel: false,
        values: {},
        ...input,
      },
      'owner',
    );
  const recover = (s: ExecutionState) => {
    expect(() => store.executionState(id, s.id, 'other')).toThrow();
    expect(store.executionState(id, s.id, 'owner')).toEqual(s);
  };
  return { store, id, start, reply, recover };
}
function batch(s: ExecutionState) {
  expect(s.status, s.error || JSON.stringify(s.result)).toBe('waiting');
  expect(s.pending!.dialog.kind).toBe('batch');
  return s.pending!.dialog as BatchDialog;
}
function aggregate(s: ExecutionState) {
  expect(s.status, s.error || JSON.stringify(s.result)).toBe('waiting');
  expect(s.pending!.dialog.kind).toBe('aggregate');
  return s.pending!.dialog as AggregateDialog;
}
function draft(s: ExecutionState, title: string): AggregateWrite {
  const snapshot = aggregate(s).snapshot;
  return {
    key: snapshot.header.key,
    revision: snapshot.revision,
    definitionRevision: 1,
    header: { TITLE: title },
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: {},
    })),
  };
}

for (const prefix of ['StateBatch', 'RenamedBatch']) {
  test(`${prefix}: XF110 main cache, SubList dynamic wait/child/error/retry and invocation isolation`, async () => {
    const f = instanceBatchFixture(prefix);
    const r = setup(f.definition);
    expect((await r.start(f.seed.id)).status).toBe('completed');
    let s = await r.start(f.batch.id);
    const button = (action: string, input: Partial<ExecutionReply> = {}) =>
      r.reply(s, {
        action: 'batchButton',
        source: batch(s).buttons.find((b) => b.action === action)!.id,
        ...input,
      });
    const query = () =>
      r.reply(s, {
        action: 'batchQuery',
        query: {
          search: '',
          direction: 'asc',
          offset: 0,
          refresh: randomUUID(),
          filters: '{"0":"Alpha"}',
        },
      });
    s = await query();
    const row = batch(s).page!.records.find((row) => row.key.ID === '1')!;
    s = await button('NEXT', { selections: [{ key: row.key, revision: row.revision }] });
    const edit = (note: string) => ({
      edits: [{ key: row.key, revision: row.revision, values: { [f.table.id + '.NOTE']: note } }],
    });
    s = await r.reply(s, { action: 'batchCheck', ...edit('wait') });
    expect(s.pending!.dialog.kind).toBe('input');
    r.recover(s);
    const request = { values: { '0': 'answer' } };
    const waiting = s;
    s = await r.reply(s, request);
    expect(s.pending!.dialog.kind).toBe('record');
    expect(await r.reply(waiting, request)).toEqual(s);
    r.recover(s);
    s = await r.reply(s, { cancel: true });
    expect(batch(s).rows[0]!.values[f.table.id + '.NOTE']).toBe('answer / 11');
    s = await r.reply(s, { action: 'batchCheck', ...edit('reject') });
    expect(batch(s).message).toContain('correct and retry');
    s = await r.reply(s, { action: 'batchCheck', ...edit('fixed') });
    expect(batch(s).message).toContain('全行');
    s = await button('PREV');
    s = await query();
    const reread = batch(s).page!.records.find((candidate) => candidate.key.ID === '1')!;
    s = await button('NEXT', { selections: [{ key: reread.key, revision: reread.revision }] });
    expect(batch(s).rows[0]!.values[f.table.id + '.NOTE']).toBe('fixed');
    s = await r.reply(s, { action: 'batchCheck' });
    expect(batch(s).message).toContain('全行');
    s = await button('EXIT');
    expect(s.status, s.error).toBe('completed');
    // Last main body observes its own dynamic suffix plus the preceding
    // main/edit/continuation suffixes, but not its own body suffix yet.
    expect(s.result).toMatchObject({
      MAIN_COUNT: 6,
      MAIN_SHARED: 29,
      WAITED: true,
      CHILD_CODE: '11',
    });
    expect(
      r.store.applicationRecord(r.id, f.edit.id, { TENANT: '2026', ID: '1' }).values[
        f.table.id + '.NOTE'
      ],
    ).toBe('row1');
    // A new function has a new VM, cache and variants, including for the same user.
    s = await r.start(f.batch.id);
    s = await query();
    s = await button('EXIT');
    // On a fresh owner there are three main bodies: two complete body/dynamic
    // pairs, then the third dynamic suffix before its enclosing body finishes.
    expect(s.result).toMatchObject({ MAIN_COUNT: 3, MAIN_SHARED: 5 });
    expect(s.result!.WAITED).toBeUndefined();
  });
}

for (const prefix of ['StateAggregate', 'RenamedAggregate']) {
  test(`${prefix}: XF310 retained header/row APIs through dynamic input, child cancellation, CHECK retry and explicit reload`, async () => {
    const f = instanceAggregateFixture(prefix);
    const r = setup(f.definition);
    r.store.writeApplicationRecord(r.id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: { TENANT: '2026', CODE: 'A', TITLE: 'before' },
    });
    for (const seq of ['1', '2'])
      r.store.writeApplicationRecord(r.id, prefix + '_TASK_EDIT', 'create', {
        definitionRevision: 1,
        values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'row' + seq },
      });
    const owner = prefix === 'StateAggregate' ? f.fn.id : f.root.id;
    let s = await r.start(owner, { TENANT: '2026', CODE: 'A' });
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'wait') });
    expect(s.pending!.dialog.kind).toBe('input');
    r.recover(s);
    s = await r.reply(s, { values: { '0': 'answer' } });
    expect(s.pending!.dialog.kind).toBe('record');
    r.recover(s);
    s = await r.reply(s, { cancel: true });
    expect(aggregate(s).input!.header.TITLE).toBe('answer / 11');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'reject') });
    expect(aggregate(s).message).toContain('correct and retry');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'fixed') });
    expect(aggregate(s).message).toContain('まだ保存していません');
    s = await r.reply(s, { action: 'aggregateReload' });
    expect(aggregate(s).snapshot.header.values[f.header.id + '.TITLE']).toBe('before');
    expect(aggregate(s).message).toBe('');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'after reload') });
    expect(aggregate(s).message).toContain('まだ保存していません');
    s = await r.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    // Native window close preserves the Map/code adopted by instance.callFunction.
    expect(s.result).toMatchObject({
      RETURN_CODE: '11',
      WAITED: true,
      CHILD_CODE: '11',
      HEADER_SHARED: 42,
    });
    expect(
      r.store.applicationRecord(r.id, prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A' })
        .values[f.header.id + '.TITLE'],
    ).toBe('before');
    s = await r.start(owner, { TENANT: '2026', CODE: 'A' });
    s = await r.reply(s, { cancel: true });
    expect(s.result!.WAITED).toBeUndefined();
  });
}

test('XF110 reentry keeps all visited editing rows separate from each other and the main-list fields', async () => {
  const f = instanceBatchFixture('ReentryRows');
  f.batch.scripts = [
    {
      id: 'main-fields',
      name: '',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
      var main=instance.getVariant('main')||{};
      var id=String(${f.table.id}_ID.value);
      if(!main[id]) main[id]=${f.table.id}_NOTE;
      instance.setVariant('main',main);
    `,
    },
    {
      id: 'edit-fields',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
      var id=String(${f.table.id}_ID.value), cell=${f.table.id}_NOTE;
      var held=instance.getVariant('edit')||{};
      if(held[id] && (held[id]!==cell || cell.marker!=='row '+id)) throw Error('visited row identity lost');
      if(cell===instance.getVariant('main')[id]) throw Error('main/edit fields mixed');
      for(var other in held) if(other!==id && held[other]===cell) throw Error('row fields mixed');
      if(cell.oldValue!=='row'+id || !cell.isEditable() || cell.getValueList()!==null) throw Error('reentry did not initialize DB/control values');
      cell.marker='row '+id; held[id]=cell; instance.setVariant('edit',held);
      cell.setOldValue('old override'); cell.setEditable(false); cell.setValueList(['row'+id]);
      instance.returnMap.put('ENTRIES',(instance.returnMap.get('ENTRIES')||0)+1);
    `,
    },
  ];
  const r = setup(f.definition);
  await r.start(f.seed.id);
  let s = await r.start(f.batch.id);
  const button = (action: string, input: Partial<ExecutionReply> = {}) =>
    r.reply(s, {
      action: 'batchButton',
      source: batch(s).buttons.find((b) => b.action === action)!.id,
      ...input,
    });
  for (const id of ['1', '2', '1']) {
    s = await r.reply(s, {
      action: 'batchQuery',
      query: { search: '', direction: 'asc', offset: 0, refresh: randomUUID() },
    });
    const row = batch(s).page!.records.find((candidate) => candidate.key.ID === id)!;
    s = await button('NEXT', { selections: [{ key: row.key, revision: row.revision }] });
    expect(batch(s).rows[0]!.key.ID).toBe(id);
    r.recover(s);
    s = await button('PREV');
  }
  s = await button('EXIT');
  expect(s.result!.ENTRIES).toBe(3);
});

for (const prefix of ['AlternateHeader', 'RenamedAlternateHeader']) {
  test(`${prefix}: XF310 declared non-PK header keys retain fields before BR and after reload`, async () => {
    const f = instanceAggregateFixture(prefix);
    f.header.fields.push({
      ...newField('ALT', 'Alternate key'),
      type: 'CHAR',
      size: 8,
      nullable: false,
    });
    f.header.keys.push({ type: 'SK', fields: ['ALT'] });
    f.document.functions
      .find((fn) => fn.id === prefix + '_PROJECT_EDIT')!
      .fields.push({
        source: f.header.id + '.ALT',
        caption: 'Alternate key',
        options: '',
        visible: true,
      });
    f.fn.headerKeys = ['ALT'];
    f.fn.scripts.unshift({
      id: 'before-read',
      name: '',
      event: 'BR',
      phase: '',
      attributes: {},
      text: `
        var previous=instance.getVariant('object');
        if(previous!=='' && previous.field!==${f.header.id}_TITLE) throw Error('alternate BR identity lost');
        if(${f.header.id}_TITLE.getValue()!=='') throw Error('BR exposed fetched title');
        instance.returnMap.put('BR_COUNT',(instance.returnMap.get('BR_COUNT')||0)+1);
      `,
    });
    const r = setup(f.definition);
    for (const code of ['A', 'B'])
      r.store.writeApplicationRecord(r.id, prefix + '_PROJECT_EDIT', 'create', {
        definitionRevision: 1,
        values: { TENANT: '2026', CODE: code, ALT: 'ALT' + code, TITLE: 'before ' + code },
      });
    r.store.writeApplicationRecord(r.id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row1' },
    });
    const owner = prefix === 'AlternateHeader' ? f.fn.id : f.root.id;
    let s = await r.start(owner, { ALT: 'ALTA' });
    expect(aggregate(s).snapshot.header.key).toEqual({ TENANT: '2026', CODE: 'A' });
    s = await r.reply(s, { action: 'aggregateReload' });
    expect(aggregate(s).message).toBe('');
    expect(aggregate(s).snapshot.header.values[f.header.id + '.TITLE']).toBe('before A');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'after reload') });
    expect(aggregate(s).message).toContain('まだ保存していません');
    s = await r.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result!.BR_COUNT).toBe(2);
  });
}

test('RV-03: XF310 reload cannot expose the previous header reference in BR', async () => {
  const f = instanceReferenceAggregateFixture('ReferenceBR');
  f.fn.scripts = [
    {
      id: 'before-read',
      name: '',
      event: 'BR',
      phase: '',
      attributes: {},
      text: `
        var ref=instance.getFieldObjectByID('lookup','NAME');
        if(ref!==null && ref.getValue()!=='') throw Error('BR exposed previous reference');
        if(instance.getVariant('ref')!=='' && instance.getVariant('ref')!==ref) throw Error('reference identity lost');
      `,
    },
    {
      id: 'after-read',
      name: '',
      event: 'BU',
      phase: 'AR()',
      attributes: {},
      text: `
        var ref=instance.getFieldObjectByID('lookup','NAME');
        if(ref.getValue()!=='Lookup A') throw Error('reference not fetched');
        if(instance.getVariant('ref')!=='' && instance.getVariant('ref')!==ref) throw Error('reference replaced');
        instance.setVariant('ref',ref);
      `,
    },
  ];
  const r = setup(f.definition);
  r.store.writeApplicationRecord(r.id, f.referenceEdit.id, 'create', {
    definitionRevision: 1,
    values: { CODE: 'A', NAME: 'Lookup A' },
  });
  r.store.writeApplicationRecord(r.id, 'ReferenceBR_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'before', REF_CODE: 'A' },
  });
  let s = await r.start(f.fn.id, { TENANT: '2026', CODE: 'A' });
  expect(aggregate(s).snapshot.header.values['lookup.NAME']).toBe('Lookup A');
  s = await r.reply(s, { action: 'aggregateReload' });
  expect(aggregate(s).message).toBe('');
  expect(aggregate(s).snapshot.header.values['lookup.NAME']).toBe('Lookup A');
  s = await r.reply(s, { cancel: true });
  expect(s.status, s.error).toBe('completed');
});

for (const prefix of ['ReferenceHeader', 'RenamedReferenceHeader']) {
  test(`${prefix}: XF310 initializes retained hidden/typed/chained/virtual header references before every BR`, async () => {
    const f = instanceReferenceAggregateFixture(prefix);
    const alternate = prefix === 'RenamedReferenceHeader';
    if (alternate) {
      f.header.fields.push({ ...newField('ALT', 'Alternate key'), type: 'CHAR', size: 8 });
      f.header.keys.push({ type: 'SK', fields: ['ALT'] });
      f.document.functions
        .find((fn) => fn.id === prefix + '_PROJECT_EDIT')!
        .fields.push({
          source: f.header.id + '.ALT',
          caption: 'Alternate key',
          options: '',
          visible: true,
        });
      f.fn.headerKeys = ['ALT'];
    }
    const r = setup(f.definition);
    for (const code of ['A', 'B'])
      r.store.writeApplicationRecord(r.id, f.referenceEdit.id, 'create', {
        definitionRevision: 1,
        values: {
          CODE: code,
          NAME: 'Lookup ' + code,
          NUMBER: code === 'A' ? '9007199254740993.25' : null,
          DAY: code === 'A' ? '2026-10-11' : null,
          NEXT: code === 'A' ? 'B' : null,
        },
      });
    r.store.writeApplicationRecord(r.id, prefix + '_PROJECT_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        TENANT: '2026',
        CODE: 'A',
        TITLE: 'before',
        REF_CODE: 'A',
        ...(alternate ? { ALT: 'ALTA' } : {}),
      },
    });
    r.store.writeApplicationRecord(r.id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: '1', LABEL: 'row1' },
    });
    let s = await r.start(alternate ? f.root.id : f.fn.id, {
      ...(alternate ? { ALT: 'ALTA' } : { TENANT: '2026', CODE: 'A' }),
      REFERENCE_SEQUENCE: ['A', 'B', null, 'missing'],
    });
    let header = aggregate(s).snapshot.header;
    expect(header.values['lookup.NAME']).toBe('Lookup A');
    expect(header.values['lookup.NUMBER']).toBe('9007199254740993.25');
    expect(header.values['lookup.DAY']).toBe('2026-10-11');
    expect(header.values['fallback.NAME']).toBe('Lookup B');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'wait') });
    expect(s.pending!.dialog.kind).toBe('input');
    s = await r.reply(s, { values: { '0': 'answer' } });
    expect(s.pending!.dialog.kind).toBe('record');
    r.recover(s);
    s = await r.reply(s, { cancel: true });
    expect(aggregate(s).input!.header.TITLE).toBe('answer / 11');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'reject') });
    expect(aggregate(s).message).toContain('correct and retry');
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'fixed') });
    expect(aggregate(s).message).toContain('まだ保存していません');
    for (const [index, expected] of ['Lookup B', null, null].entries()) {
      s = await r.reply(s, { action: 'aggregateReload' });
      expect(aggregate(s).message).toBe('');
      header = aggregate(s).snapshot.header;
      expect(header.values['lookup.NAME']).toBe(expected);
      expect(header.values['lookup.NUMBER']).toBeNull();
      expect(header.values['lookup.DAY']).toBeNull();
      expect(header.values['fallback.NAME']).toBeNull();
      expect(header.values['lookup.VIRTUAL']).toBe('BR seed ' + (index + 2));
      expect(header.values['fallback.VIRTUAL']).toBe('BR seed ' + (index + 2));
      r.recover(s);
    }
    s = await r.reply(s, { action: 'check', aggregate: draft(s, 'after reload') });
    expect(aggregate(s).message).toContain('まだ保存していません');
    s = await r.reply(s, { cancel: true });
    expect(s.status, s.error).toBe('completed');
    expect(s.result!.BR_COUNT).toBe(4);
    // Reload/BR/virtual assignments and CHECK are not writes.
    expect(
      r.store.applicationRecord(r.id, prefix + '_PROJECT_EDIT', { TENANT: '2026', CODE: 'A' })
        .values[f.header.id + '.REF_CODE'],
    ).toBe('A');
    s = await r.start(f.fn.id, alternate ? { ALT: 'ALTA' } : { TENANT: '2026', CODE: 'A' });
    expect(aggregate(s).snapshot.header.values['lookup.NAME']).toBe('Lookup A');
    s = await r.reply(s, { cancel: true });
    expect(s.result!.BR_COUNT).toBe(1);
  });
}

test('imported XF110 and XF310 definitions renamed and edited through the canonical model use retained owning VMs', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-instance-import-')));
  const xml = `<System Name="Imported state">
    <Table ID="H"><Field ID="ID" Type="CHAR" Size="8" Nullable="F"/><Field ID="ALT" Type="CHAR" Size="8" Nullable="F"/><Field ID="TITLE" Type="VARCHAR" Size="40"/><Field ID="REF" Type="CHAR" Size="8"/><Key Type="PK" Fields="ID"/><Key Type="SK" Fields="ALT"/><Refer ToTable="R" TableAlias="lookup" WithKeyFields="H.REF" ToKeyFields="CODE" Fields="NAME"/></Table>
    <Table ID="D"><Field ID="OWNER" Type="CHAR" Size="8" Nullable="F"/><Field ID="N" Type="INTEGER" Size="8" Nullable="F"/><Field ID="TEXT" Type="VARCHAR" Size="40"/><Key Type="PK" Fields="OWNER;N"/></Table>
    <Table ID="R"><Field ID="CODE" Type="CHAR" Size="8" Nullable="F"/><Field ID="NAME" Type="VARCHAR" Size="40"/><Key Type="PK" Fields="CODE"/></Table>
    <Function ID="B" Type="XF110" PrimaryTable="D"><Column DataSource="D.OWNER"/><Column DataSource="D.N"/><Column DataSource="D.TEXT"/></Function>
    <Function ID="A" Type="XF310" HeaderTable="H" HeaderKeyFields="ALT" DetailTable="D" DetailKeyFields="OWNER;N"><Field DataSource="H.ID"/><Field DataSource="H.TITLE"/><Field DataSource="lookup.NAME"/><Column DataSource="D.OWNER"/><Column DataSource="D.N"/><Column DataSource="D.TEXT"/></Function>
  </System>`;
  const id = store.importLegacy({
    name: 'Imported state',
    files: [{ name: 'state.xeaf', base64: Buffer.from(xml).toString('base64') }],
  }).id;
  const saved = store.application(id);
  const definition = saved.definition;
  const document = definition.documents[0]!;
  const a = document.functions.find((fn) => fn.type === 'XF310')!;
  const b = document.functions.find((fn) => fn.type === 'XF110')!;
  a.id = 'RenamedAggregate';
  b.id = 'RenamedBatch';
  const script = (text: string) => ({
    id: 'state',
    name: '',
    event: 'BU',
    phase: 'AR()',
    attributes: {},
    text,
  });
  a.scripts = [
    {
      ...script(`
        var ref=instance.getFieldObjectByID('lookup','NAME');
        if(ref===null || ref.getValue()!=='') throw Error('imported BR exposed reference');
        if(instance.getVariant('ref')!=='' && instance.getVariant('ref')!==ref) throw Error('imported BR reference identity');
      `),
      id: 'reference-before-read',
      event: 'BR',
      phase: '',
    },
    script(`
    if(instance.getVariant('field')==='') instance.setVariant('field',H_TITLE);
    if(instance.getVariant('field')!==H_TITLE || instance.getFieldObjectByID('H','TITLE')!==H_TITLE) throw Error('imported header identity');
    instance.executeScript("var importedGlobal=(typeof importedGlobal==='undefined'?0:importedGlobal)+1");
    instance.returnMap.put('N',importedGlobal);
    var ref=instance.getFieldObjectByID('lookup','NAME');
    if(ref.getValue()!=='imported reference' || (instance.getVariant('ref')!=='' && instance.getVariant('ref')!==ref)) throw Error('imported reference not retained/fetched');
    instance.setVariant('ref',ref);
  `),
  ];
  a.details[0]!.scripts = [
    script(`
    if(instance.getVariant('row')==='') instance.setVariant('row',D_TEXT);
    if(instance.getVariant('row')!==D_TEXT) throw Error('imported detail identity');
  `),
  ];
  b.scripts = [
    {
      ...script(`
    if(instance.getVariant('field')!=='' || typeof importedGlobal!=='undefined') throw Error('imported invocation leaked');
    instance.executeScript("var listGlobal=(typeof listGlobal==='undefined'?0:listGlobal)+1");
    instance.returnMap.put('N',listGlobal);
  `),
      event: 'AR',
    },
  ];
  document.functions.push(
    newFunction('HeaderEdit', document.tables[0]!, 'XF200'),
    newFunction('DetailEdit', document.tables[1]!, 'XF200'),
    newFunction('ReferenceEdit', document.tables[2]!, 'XF200'),
  );
  const revision = store.saveApplication(id, saved.revision, definition).revision;
  store.applyApplication(id, revision, document.id);
  store.writeApplicationRecord(id, 'ReferenceEdit', 'create', {
    definitionRevision: revision,
    values: { CODE: 'A', NAME: 'imported reference' },
  });
  store.writeApplicationRecord(id, 'HeaderEdit', 'create', {
    definitionRevision: revision,
    values: { ID: 'A', ALT: 'ALTA', TITLE: 'before', REF: 'A' },
  });
  store.writeApplicationRecord(id, 'DetailEdit', 'create', {
    definitionRevision: revision,
    values: { OWNER: 'A', N: '1', TEXT: 'before row' },
  });
  const start = (fn: string, parameters = {}) =>
    store.startExecution(
      id,
      fn,
      { requestId: randomUUID(), definitionRevision: revision, parameters },
      'owner',
    );
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>) =>
    store.replyExecution(
      id,
      s.id,
      { stepId: s.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  let s = await start(a.id, { ALT: 'ALTA' });
  aggregate(s);
  s = await reply(s, { action: 'aggregateReload' });
  expect(aggregate(s).message).toBe('');
  s = await reply(s, { cancel: true });
  expect(s.result!.N).toBe(2);
  s = await start(b.id);
  s = await reply(s, { action: 'batchQuery', query: { search: '', offset: 0, direction: 'asc' } });
  expect(batch(s).page!.records).toHaveLength(1);
  s = await reply(s, { cancel: true });
  expect(s.result!.N).toBe(1);
});
