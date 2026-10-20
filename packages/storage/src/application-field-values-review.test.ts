import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  newField,
  type AggregateDialog,
  type AggregateWrite,
  type BatchDialog,
  type ExecutionReply,
  type ExecutionState,
} from '@xtea/model';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { batchFixture } from '../../../tests/fixtures/batch-list';
import { batchGroupingFixture } from '../../../tests/fixtures/batch-grouping';
import { ProjectStore } from './index';

async function install(f: ReturnType<typeof batchFixture>) {
  f.batch.filters = [];
  f.batch.attributes.InitialListing = 'T';
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-field-review-')));
  const id = store.create({ name: f.document.id }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (fn = f.batch.id, parameters: Record<string, string> = {}) =>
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
  expect((await start(f.seed.id)).status).toBe('completed');
  const view = (s: ExecutionState) => {
    expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('waiting');
    expect(s.pending?.dialog.kind).toBe('batch');
    return s.pending!.dialog as BatchDialog;
  };
  const reply = (s: ExecutionState, input: Partial<ExecutionReply>) => {
    expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('waiting');
    return store.replyExecution(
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
  };
  const button = (s: ExecutionState, action: string, input: Partial<ExecutionReply> = {}) =>
    reply(s, {
      action: 'batchButton',
      source: view(s).buttons.find((b) => b.action === action)!.id,
      ...input,
    });
  const enter = async () => {
    const s = await start();
    return button(s, 'NEXT', {
      selections: view(s)
        .page!.records.filter((r) => r.key.ID === '1')
        .map(({ key, revision }) => ({ key, revision })),
    });
  };
  return { store, id, start, view, reply, button, enter };
}

// XF110.java:5013–5036 and SubList:6573–6600/6399–6404.
// Non-NULL DB numerics are Long/Double; physical NULL sentinels are STRINGs.
test('RV-01: actual XF110 column arithmetic and detail physical-NULL old/current types preserve DB values', async () => {
  const f = batchFixture('ReviewReadTypes'),
    t = f.table.id;
  Object.assign(
    f.table.fields.find((field) => field.id === 'COUNT')!,
    { nullable: true },
  );
  f.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 });
  f.batch.columns.push({ source: t + '.AMOUNT', caption: 'Amount', options: '', visible: true });
  f.seed.scripts[0]!.text += `var op=instance.createTableOperator('Update','${t}');op.addKeyValue('ID',1);op.setValueOf('COUNT',null);op.setValueOf('AMOUNT',null);op.execute();var other=instance.createTableOperator('Update','${t}');other.addKeyValue('ID',2);other.setValueOf('AMOUNT','1.50');other.execute();instance.commit();`;
  f.batch.scripts = [
    {
      id: 'main',
      name: 'main',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
      if(${t}_COUNT.kind==='column') {
        if(Number(${t}_ID.value)===2 && (${t}_COUNT.value+1!==3 || ${t}_COUNT.oldValue!==2 || ${t}_AMOUNT.value+1!==2.5 || ${t}_AMOUNT.oldValue!==1.5)) throw Error('column arithmetic');
        if(Number(${t}_ID.value)===1 && (${t}_COUNT.value!=='0' || ${t}_AMOUNT.value!=='0.0')) throw Error('column NULL types');
      }
    `,
    },
    {
      id: 'detail',
      name: 'detail',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
      const n=${t}_COUNT, amount=${t}_AMOUNT;
      if(n.value!=='0' || n.oldValue!=='0' || amount.value!=='0.0' || amount.oldValue!=='0.0' || n.valueChanged || amount.valueChanged) throw Error('detail physical NULL types');
      n.setValue(0);amount.setValue(0);
      if(n.value!==0 || amount.value!==0 || n.oldValue!=='0' || amount.oldValue!=='0.0' || !n.valueChanged || !amount.valueChanged) throw Error('assigned number versus read STRING');
      n.setOldValue(0);amount.setOldValue(0);
      if(n.valueChanged || amount.valueChanged) throw Error('explicit old setter did not change type');
    `,
    },
  ];
  const api = await install(f);
  const state = await api.enter();
  api.view(state);
  await api.store.cancelExecution(api.id, state.id, 'owner');
  const after = api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
  expect(after.values[t + '.COUNT']).toBeNull();
  expect(after.values[t + '.AMOUNT']).toBeNull();
});

// XFUtility:1005–1138: editable setters share numeric conversion with details.
function numericProbe(integer: string, float: string, batch: boolean) {
  return `
    const n=${integer}, amount=${float};
    for(const [input,value] of [['1,234.0',1234],['1E3',1000],['1e3',13],['badE',0]]) {
      n.setValue(input);
      if(n.value!==value || n.value+1!==value+1) throw Error('editable integer normalization '+input);
      n.setOldValue(input);
      if(n.oldValue!==value || n.valueChanged) throw Error('editable old normalization '+input);
    }
    amount.setValue('1,234.50');amount.setOldValue('1234.5');
    if(amount.value!==1234.5 || amount.oldValue!==1234.5 || amount.valueChanged) throw Error('editable decimal normalization');
    for(const field of [n,amount]) {
      try { field.setValue('2.5e-21');throw Error('invalid current accepted'); }
      catch(error) { if(!String(error).includes('数値形式')) throw error; }
    }
    n.setValue('bade');
    if(n.value!==0) throw Error('filtered empty current');
    ${batch ? "n.setOldValue('ignored');if(n.oldValue!==0 || n.valueChanged) throw Error('batch old setter must remain no-op');" : "n.setOldValue('bade');try {n.getOldValue();throw Error('empty old accepted');} catch(error) {if(!String(error).includes('旧値の数値形式')) throw error;}"}
    n.setValue('1,234.0');${batch ? '' : "n.setOldValue('1234');"}
  `;
}

for (const held of [false, true])
  test(`RV-02: XF200 ${held ? 'held' : 'direct'} numeric current/old setters normalize before persistence`, async () => {
    const f = batchFixture(held ? 'OtherEditableNumbers' : 'EditableNumbers'),
      t = f.table.id;
    Object.assign(
      f.table.fields.find((field) => field.id === 'COUNT')!,
      { type: 'BIGINT', size: 20 },
    );
    f.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 });
    f.edit.fields.push({ source: t + '.AMOUNT', caption: 'Amount', options: '', visible: true });
    f.batch.scripts = [];
    f.edit.scripts = [
      {
        id: 'normalize',
        name: 'normalize',
        event: 'BU',
        phase: 'AR()',
        attributes: {},
        text: numericProbe(t + '_COUNT', t + '_AMOUNT', false),
      },
    ];
    const api = await install(f);
    if (held) {
      let s = await api.start(f.edit.id, { TENANT: '2026', ID: '1' });
      s = await api.reply(s, { action: 'edit' });
      s = await api.reply(s, { action: 'save' });
      expect(s.status, s.error).toBe('completed');
    } else {
      const before = api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
      api.store.writeApplicationRecord(api.id, f.edit.id, 'update', {
        definitionRevision: 1,
        key: before.key,
        revision: before.revision,
        values: {},
      });
    }
    const after = api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
    expect(after.values[t + '.COUNT']).toBe('1234');
    expect(after.values[t + '.AMOUNT']).toBe('1234.50');
  });

test('RV-02: actual XF110 batch numeric setters normalize while old setters remain no-ops', async () => {
  const f = batchGroupingFixture('EditableBatchNumbers'),
    h = f.header.id;
  f.header.fields.push(
    { ...newField('N', 'Number'), type: 'BIGINT', size: 20 },
    { ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 },
  );
  for (const field of f.header.fields.slice(-2))
    f.batch.batchFields!.push({
      source: h + '.' + field.id,
      caption: field.name,
      options: '',
      visible: true,
    });
  f.batch.scripts = [];
  f.header.scripts.push({
    id: 'normalize',
    name: 'normalize',
    event: 'BC',
    phase: 'BR()',
    attributes: {},
    text: numericProbe(h + '_N', h + '_AMOUNT', true) + `${h}_COMMENT.setValue('normalized');`,
  });
  const api = await install(f);
  let s = await api.enter();
  s = await api.reply(s, { action: 'batchCheck', batchFollowUp: false });
  expect(api.view(s).message).toContain('全行');
  s = await api.button(s, 'UPDATE', { batchFollowUp: false });
  expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('completed');
  expect(s.result?.RETURN_CODE).toBe('20');
  const row = api.store.applicationList(api.id, f.headerForm.id, {}).records[0]!;
  expect(row.values[h + '.N']).toBe('1234');
  expect(row.values[h + '.AMOUNT']).toBe('1234.50');
});

// XFUtility.java:179–210,1005–1138. This includes the review's DECIMAL(22,0)
// corruption counterexample, small numeric exponent and distinct literal-string result.
const exponentCases = [
  { name: 'large-number', input: 1e21, scale: 0, stored: '1000000000000000000000' },
  { name: 'small-number', input: 1e-7, scale: 7, stored: '0.0000001' },
  { name: 'whole-number', input: 1000, scale: 0, stored: '1000' },
  { name: 'java-exponent-threshold', input: 1e7, scale: 0, stored: '10000000' },
  { name: 'double-suffix', input: '1E3D', scale: 0, stored: '1000' },
  { name: 'hexadecimal-with-E', input: '0x1Ep2', scale: 0, stored: '120' },
  { name: 'literal-string', input: '1e21', scale: 0, stored: '121' },
  {
    name: 'rounded-positive-number',
    input: 1.51e-30,
    scale: 30,
    stored: '0.' + '0'.repeat(29) + '2',
  },
  {
    name: 'rounded-negative-number',
    input: -1.51e-30,
    scale: 30,
    stored: '-0.' + '0'.repeat(29) + '2',
  },
  {
    name: 'rounded-positive-E-string',
    input: '1.49E-30',
    scale: 30,
    stored: '0.' + '0'.repeat(29) + '1',
  },
  {
    name: 'rounded-negative-E-string',
    input: '-1.49E-30',
    scale: 30,
    stored: '-0.' + '0'.repeat(29) + '1',
  },
];
for (const mode of ['screen-direct', 'screen-held', 'batch110'] as const)
  test.each(exponentCases)(
    `RV-06/RV-08: ${mode} persists $name without exponent value corruption`,
    async ({ input, scale, stored }) => {
      const grouped =
        mode === 'batch110' ? batchGroupingFixture('NumericBatchArgument') : undefined;
      const f = grouped ?? batchFixture('NumericScreenArgument');
      const table = grouped?.header ?? f.table;
      const source = table.id + '.AMOUNT';
      table.fields.push({
        ...newField('AMOUNT', 'Amount'),
        type: 'DECIMAL',
        size: Math.max(22, scale + 1),
        scale,
      });
      const field = { source, caption: 'Amount', options: '', visible: true };
      if (grouped) f.batch.batchFields!.push(field);
      else f.edit.fields.push(field);
      f.batch.scripts = [];
      const probe = `
      const amount=${table.id}_AMOUNT;
      amount.setValue('1e21');amount.setOldValue('1e21');
      if(amount.value!==121 || amount.oldValue!==121 || amount.valueChanged) throw Error('literal lower-case exponent');
      try {amount.setValue('1e-7');throw Error('literal invalid exponent accepted');}
      catch(error) {if(!String(error).includes('数値形式')) throw error;}
      amount.setValue(${JSON.stringify(input)});amount.setOldValue(${JSON.stringify(input)});
      if(amount.value!==${Number(stored)} || amount.oldValue!==${Number(stored)} || amount.valueChanged) throw Error('final numeric argument');
    `;
      if (grouped)
        table.scripts.push({
          id: 'numeric-argument',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: probe + `${table.id}_COMMENT.setValue('numeric');`,
        });
      else
        f.edit.scripts = [
          {
            id: 'numeric-argument',
            name: '',
            event: 'BU',
            phase: 'AR()',
            attributes: {},
            text: probe,
          },
        ];
      const api = await install(f);
      if (mode === 'batch110') {
        let s = await api.enter();
        s = await api.reply(s, { action: 'batchCheck', batchFollowUp: false });
        expect(api.view(s).message).toContain('全行');
        s = await api.button(s, 'UPDATE', { batchFollowUp: false });
        expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('completed');
      } else if (mode === 'screen-held') {
        let s = await api.start(f.edit.id, { TENANT: '2026', ID: '1' });
        s = await api.reply(s, { action: 'edit' });
        s = await api.reply(s, { action: 'check' });
        expect(s.status, s.error).toBe('waiting');
        s = await api.reply(s, { action: 'save' });
        expect(s.status, s.error).toBe('completed');
      } else {
        const before = api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
        api.store.writeApplicationRecord(api.id, f.edit.id, 'update', {
          definitionRevision: 1,
          key: before.key,
          revision: before.revision,
          values: {},
        });
      }
      const after = grouped
        ? api.store.applicationList(api.id, grouped.headerForm.id, {}).records[0]!
        : api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
      expect(after.values[source]).toBe(stored);
    },
  );

// XFUtility.java:190,1005–1138: the 30-place HALF_EVEN formatter runs
// before INTEGER .0 removal, but physical reads bypass that setter conversion.
const roundingCases = [
  { name: 'positive-number', input: 1e-40 },
  { name: 'negative-number', input: -1e-40 },
  { name: 'positive-E-string', input: '1E-40' },
  { name: 'negative-E-string', input: '-1E-40' },
];
for (const mode of ['screen-direct', 'screen-held', 'batch110'] as const)
  test.each(roundingCases)(
    `RV-08: ${mode} rounds $name to source Long zero before saving`,
    async ({ input }) => {
      const grouped = mode === 'batch110' ? batchGroupingFixture('RoundedBatch') : undefined;
      const f = grouped ?? batchFixture('RoundedScreen');
      const table = grouped?.header ?? f.table;
      const source = table.id + '.' + (grouped ? 'N' : 'COUNT');
      const readSource = f.table.id + '.UNTOUCHED';
      const readValue = '0.' + '0'.repeat(30) + '1';
      if (grouped) {
        table.fields.push({ ...newField('N', 'Number'), type: 'BIGINT', size: 20 });
        f.batch.batchFields!.push({ source, caption: 'Number', options: '', visible: true });
      } else {
        table.fields.push({
          ...newField('UNTOUCHED', 'Untouched'),
          type: 'DECIMAL',
          size: 31,
          scale: 31,
        });
        f.edit.fields.push({
          source: readSource,
          caption: 'Untouched',
          options: '',
          visible: true,
        });
        f.seed.scripts[0]!.text += `var op=instance.createTableOperator('Update','${table.id}');op.addKeyValue('ID',1);op.setValueOf('COUNT',0);op.setValueOf('UNTOUCHED','${readValue}');op.execute();instance.commit();`;
      }
      f.batch.scripts = [];
      const probe = `
      const n=${source.replace('.', '_')};
      n.setValue(0);n.setOldValue(0);n.setValue(${JSON.stringify(input)});
      if(n.value!==0 || n.oldValue!==0 || !n.isNull() || n.valueChanged) throw Error('RV-08 rounded Long current');
      n.setValue(1);n.setOldValue(${JSON.stringify(input)});
      if(n.oldValue!==${grouped ? 1 : 0} || n.valueChanged!==${!grouped}) throw Error('RV-08 rounded Long old');
      n.setValue(${JSON.stringify(input)});
      if(n.value!==0 || n.oldValue!==0 || !n.isNull() || n.valueChanged) throw Error('RV-08 final rounded Long');
      ${grouped ? `${table.id}_COMMENT.setValue('rounded');` : `const untouched=${table.id}_UNTOUCHED;if(untouched.value!==1e-31 || untouched.oldValue!==1e-31 || untouched.valueChanged) throw Error('physical numeric read was rounded');`}
    `;
      if (grouped)
        table.scripts.push({
          id: 'rounding',
          name: '',
          event: 'BC',
          phase: 'BR()',
          attributes: {},
          text: probe,
        });
      else
        f.edit.scripts = [
          { id: 'rounding', name: '', event: 'BU', phase: 'AR()', attributes: {}, text: probe },
        ];
      const api = await install(f);
      if (mode === 'batch110') {
        let s = await api.enter();
        s = await api.reply(s, { action: 'batchCheck', batchFollowUp: false });
        expect(api.view(s).message).toContain('全行');
        s = await api.button(s, 'UPDATE', { batchFollowUp: false });
        expect(s.status, s.error ?? String(s.result?.RETURN_MESSAGE)).toBe('completed');
      } else if (mode === 'screen-held') {
        let s = await api.start(f.edit.id, { TENANT: '2026', ID: '1' });
        s = await api.reply(s, { action: 'edit' });
        s = await api.reply(s, { action: 'check' });
        expect(s.status, s.error).toBe('waiting');
        s = await api.reply(s, { action: 'save' });
        expect(s.status, s.error).toBe('completed');
      } else {
        const before = api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
        api.store.writeApplicationRecord(api.id, f.edit.id, 'update', {
          definitionRevision: 1,
          key: before.key,
          revision: before.revision,
          values: {},
        });
      }
      const after = grouped
        ? api.store.applicationList(api.id, grouped.headerForm.id, {}).records[0]!
        : api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' });
      expect(after.values[source]).toBe('0');
      if (!grouped) expect(after.values[readSource]).toBe(readValue);
    },
  );

// XF110_SubList.java:6501–6502 / XF310.java:7646–7647: real owning runtimes,
// with persisted SQL NULL and persisted numeric zero (not just adapter mocks).
test('RV-07: actual XF110 detail SQL NULL and zero are null sentinels without changing snapshots or storage', async () => {
  const f = batchFixture('DetailNullPredicate'),
    t = f.table.id;
  f.table.fields.find((field) => field.id === 'COUNT')!.nullable = true;
  f.table.fields.push({ ...newField('AMOUNT', 'Amount'), type: 'DECIMAL', size: 22, scale: 2 });
  f.batch.columns.push({ source: t + '.AMOUNT', caption: 'Amount', options: '', visible: true });
  f.seed.scripts[0]!.text += `for(var i=1;i<=2;i++){var op=instance.createTableOperator('Update','${t}');op.addKeyValue('ID',i);op.setValueOf('COUNT',i===1?null:0);op.setValueOf('AMOUNT',i===1?null:'0.00');op.execute();}instance.commit();`;
  f.batch.scripts = [
    {
      id: 'null-predicate',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
    const n=${t}_COUNT, amount=${t}_AMOUNT, physicalNull=${t}_ID.value===1;
    if(!n.isNull() || !amount.isNull() || n.valueChanged || amount.valueChanged) throw Error('detail numeric NULL predicate');
    if(n.value!==(physicalNull?'0':0) || n.oldValue!==n.value || amount.value!==(physicalNull?'0.0':0) || amount.oldValue!==amount.value) throw Error('NULL predicate modified getter types');
  `,
    },
  ];
  const api = await install(f);
  let s = await api.start();
  s = await api.button(s, 'NEXT', {
    selections: api
      .view(s)
      .page!.records.filter((r) => r.key.ID !== '3')
      .map(({ key, revision }) => ({ key, revision })),
  });
  s = await api.reply(s, { action: 'batchCheck' });
  expect(api.view(s).message).toContain('全行');
  await api.store.cancelExecution(api.id, s.id, 'owner');
  for (const [key, count, amount] of [
    ['1', null, null],
    ['2', '0', '0.00'],
  ] as const) {
    const after = api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: key });
    expect(after.values[t + '.COUNT']).toBe(count);
    expect(after.values[t + '.AMOUNT']).toBe(amount);
  }
});

test('RV-07: actual XF310 detail SQL NULL and zero survive CHECK with source null predicates and typed old snapshots', async () => {
  const prefix = 'AggregateNullPredicate',
    definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const detail = document.tables[1]!,
    fn = document.functions.find((fn) => fn.type === 'XF310')!;
  detail.fields.push({ ...newField('N', 'Number'), type: 'BIGINT', size: 20 });
  const field = { source: detail.id + '.N', caption: 'Number', options: '', visible: true };
  fn.details[0]!.columns.push(field);
  document.functions.find((fn) => fn.id === prefix + '_TASK_EDIT')!.fields.push(field);
  fn.details[0]!.scripts.push({
    id: 'null-predicate',
    name: '',
    event: 'BU',
    phase: 'BR()',
    attributes: {},
    text: `
    const n=${detail.id}_N, amount=${detail.id}_COST, physicalNull=${detail.id}_SEQ.value===1;
    if(!n.isNull() || !amount.isNull() || n.valueChanged || amount.valueChanged) throw Error('aggregate numeric NULL predicate');
    if(n.value!==(physicalNull?'0':0) || n.oldValue!==n.value || amount.value!==(physicalNull?'0.0':0) || amount.oldValue!==amount.value) throw Error('aggregate NULL getter types');
  `,
  });
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-null-predicate-'))),
    id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: {
        YEAR: '2026',
        OWNER: 'A',
        SEQ: seq,
        LABEL: 'task',
        N: seq === '1' ? null : '0',
        COST: seq === '1' ? null : '0.00',
      },
    });
  let s = await store.startExecution(
    id,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
    'owner',
  );
  expect(s.status, s.error).toBe('waiting');
  if (s.pending?.dialog.kind !== 'aggregate') throw Error('aggregate missing');
  const snapshot = s.pending.dialog.snapshot;
  s = await store.replyExecution(
    id,
    s.id,
    {
      stepId: s.pending.stepId,
      cancel: false,
      values: {},
      action: 'check',
      aggregate: {
        definitionRevision: 1,
        key: snapshot.header.key,
        revision: snapshot.revision,
        header: {},
        rows: snapshot.rows.map((row) => ({
          operation: 'update',
          key: row.key,
          revision: row.revision,
          values: {},
        })),
      },
    },
    'owner',
  );
  expect(s.status, s.error).toBe('waiting');
  if (s.pending?.dialog.kind !== 'aggregate') throw Error('aggregate CHECK missing');
  expect(s.pending.dialog.message).toContain('まだ保存');
  await store.cancelExecution(id, s.id, 'owner');
  for (const row of store.applicationAggregate(id, fn.id, { TENANT: '2026', CODE: 'A' }).rows) {
    expect(row.values[detail.id + '.N']).toBe(row.key.SEQ === '1' ? null : '0');
    expect(row.values[detail.id + '.COST']).toBe(row.key.SEQ === '1' ? null : '0.00');
  }
});

// XF310.java:7806–7826: a nonnumeric NULL old object always exposes empty text,
// independently of XFUtility's CLOB NULL sentinel used by XF390 columns.
test('RV-S03-B2-03: actual XF310 virtual CLOB old NULL falls back to empty through CHECK and save', async () => {
  const prefix = 'AggregateClobOld',
    definition = headerDetailFixture(prefix),
    document = definition.documents[0]!;
  const detail = document.tables[1]!,
    fn = document.functions.find((fn) => fn.type === 'XF310')!;
  detail.fields.push({
    ...newField('LOB', 'Virtual CLOB'),
    type: 'CLOB',
    virtual: true,
    attributes: { TypeOptions: 'VIRTUAL' },
  });
  fn.details[0]!.columns.push({
    source: detail.id + '.LOB',
    caption: 'Virtual CLOB',
    options: '',
    visible: true,
  });
  fn.details[0]!.scripts.push(
    {
      id: 'clob-old',
      name: '',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
      var cell=${detail.id}_LOB, key='lob'+${detail.id}_SEQ.value, held=instance.getVariant(key);
      if(cell.kind!=='detail310' || cell.getBasicType()!=='CLOB' || cell.getNullValue()!==null) throw Error('wrong CLOB owner/basic sentinel');
      if(held && held!==cell) throw Error('CLOB object replaced');
      instance.setVariant(key,cell);
      cell.setValue('');cell.setOldValue(null);
      if(cell.getOldValue()!=='') throw Error('XF310 CLOB old NULL must expose empty text');
      if(cell.getValue()!=='' || cell.isValueChanged()) throw Error('XF310 empty CLOB falsely changed');
      cell.setValue(' x ');
      if(cell.getValue()!==' x ' || cell.getOldValue()!=='' || !cell.isValueChanged()) throw Error('CLOB assignment/old snapshot');
      cell.setOldValue(' x ');
      if(cell.getOldValue()!==' x ' || cell.isValueChanged()) throw Error('CLOB old setter trimmed');
      cell.setValue('');cell.setOldValue(null);
    `,
    },
    {
      id: 'clob-after',
      name: '',
      event: 'AU',
      phase: '',
      attributes: {},
      text: `
      var cell=${detail.id}_LOB, seq=${detail.id}_SEQ.value;
      if(cell!==instance.getVariant('lob'+seq) || cell.getValue()!=='' || cell.getOldValue()!=='' || cell.isValueChanged()) throw Error('CLOB snapshot lost at AU');
      instance.returnMap.put('CLOB_OLD_'+seq,'empty');
    `,
    },
  );
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-clob-old-'))),
    id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, document.id);
  store.writeApplicationRecord(id, prefix + '_PROJECT_EDIT', 'create', {
    definitionRevision: 1,
    values: { TENANT: '2026', CODE: 'A', TITLE: 'header' },
  });
  for (const seq of ['1', '2'])
    store.writeApplicationRecord(id, prefix + '_TASK_EDIT', 'create', {
      definitionRevision: 1,
      values: { YEAR: '2026', OWNER: 'A', SEQ: seq, LABEL: 'before', COST: null },
    });
  let state = await store.startExecution(
    id,
    fn.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: { TENANT: '2026', CODE: 'A' } },
    'owner',
  );
  const view = (state: ExecutionState) => {
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending?.dialog.kind).toBe('aggregate');
    return state.pending!.dialog as AggregateDialog;
  };
  const snapshot = view(state).snapshot;
  expect(store.executionState(id, state.id, 'owner')).toEqual(state);
  const input: AggregateWrite = {
    definitionRevision: 1,
    key: snapshot.header.key,
    revision: snapshot.revision,
    header: {},
    rows: snapshot.rows.map((row) => ({
      operation: 'update',
      key: row.key,
      revision: row.revision,
      values: { LABEL: 'after' },
    })),
  };
  for (const action of ['check', 'save'] as const) {
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, action, aggregate: input },
      'owner',
    );
    if (action === 'check') expect(view(state).message).toContain('まだ保存');
  }
  expect(state.status, state.error).toBe('completed');
  expect(state.result).toMatchObject({
    RETURN_CODE: '20',
    CLOB_OLD_1: 'empty',
    CLOB_OLD_2: 'empty',
  });
  for (const seq of ['1', '2']) {
    const row = store.applicationRecord(id, prefix + '_TASK_EDIT', {
      YEAR: '2026',
      OWNER: 'A',
      SEQ: seq,
    });
    expect(row.values[detail.id + '.LABEL']).toBe('after');
    expect(row.values[detail.id + '.COST']).toBeNull();
  }
});

// NEXT: SubList:1233–1314 physically reloads; retained authored inputs remain setters.
test('RV-03: same-raw NULL draft restored by PREV/NEXT retains setter origin at CHECK', async () => {
  const f = batchFixture('RestoredNullDraft'),
    t = f.table.id;
  Object.assign(
    f.table.fields.find((field) => field.id === 'COUNT')!,
    { nullable: true },
  );
  f.seed.scripts[0]!.text += `var op=instance.createTableOperator('Update','${t}');op.addKeyValue('ID',1);op.setValueOf('COUNT',null);op.execute();instance.commit();`;
  f.batch.scripts = [
    {
      id: 'draft-origin',
      name: 'draft-origin',
      event: 'BU',
      phase: 'BR()',
      attributes: {},
      text: `
    var visit=Number(instance.getVariant('visits')||0)+1;instance.setVariant('visits',visit);
    const n=${t}_COUNT;
    if(n.oldValue!=='0') throw Error('physical old snapshot lost');
    if(visit<=2 && (n.value!=='0' || n.valueChanged)) throw Error('NEXT physical load');
    if(visit===3 && (n.value!=='' || !n.valueChanged)) n.setError('restored NULL input origin lost');
  `,
    },
  ];
  const api = await install(f);
  let s = await api.enter();
  const row = api.view(s).rows[0]!;
  s = await api.reply(s, {
    action: 'batchEdit',
    edits: [{ key: row.key, revision: row.revision, values: { [t + '.COUNT']: null } }],
  });
  s = await api.button(s, 'PREV');
  s = await api.button(s, 'NEXT');
  expect(api.view(s).rows[0]!.values[t + '.COUNT']).toBeNull();
  s = await api.reply(s, { action: 'batchCheck' });
  expect(api.view(s).message).toContain('全行');
  await api.store.cancelExecution(api.id, s.id, 'owner');
  expect(
    api.store.applicationRecord(api.id, f.edit.id, { TENANT: '2026', ID: '1' }).values[
      t + '.COUNT'
    ],
  ).toBeNull();
});
