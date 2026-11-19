import { expect, test } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import { executionFixture } from '../../../tests/fixtures/execution';
import { applicationFromLegacy, importLegacyFiles } from '@xtea/legacy-import';

function setup(
  prefix: string,
  rootScript: string,
  childScript = '',
  composite = false,
  store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-nested-'))),
) {
  const id = store.create({ name: prefix }).id;
  const sample = executionFixture(prefix);
  if (composite) {
    sample.table.keys = [{ type: 'PK', fields: ['ID', 'NOTE'] }];
    sample.table.fields[2]!.nullable = false;
  }
  sample.root.scripts[0]!.text = rootScript
    .replaceAll('$TABLE', sample.table.id)
    .replaceAll('$CHILD', sample.child.id);
  sample.child.scripts[0]!.text = childScript.replaceAll('$TABLE', sample.table.id);
  store.saveApplication(id, 0, sample.definition);
  store.applyApplication(id, 1, sample.document.id);
  const observe = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT ID,COUNT,NOTE FROM ' +
            quoteIdentifier(physicalTable(db, sample.document.id, sample.table.id)) +
            ' ORDER BY ID',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const start = (client: string) =>
    store.startExecution(
      id,
      sample.root.id,
      {
        requestId: randomUUID(),
        definitionRevision: 1,
        parameters: {},
      },
      client,
    );
  return { store, id, sample, observe, start };
}

const insert = (id: number) =>
  `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',${id});op.setValueOf('COUNT',${id});op.execute();`;
const compositeInsert = (id: number) =>
  `var op=instance.createTableOperator('Insert','$TABLE');op.setValueOf('ID',${id});op.setValueOf('NOTE','key ${id}');op.setValueOf('COUNT',${id});op.execute();`;

test('Session memory survives successful close and failure independently of the SQL checkpoint', async () => {
  const sessionOnly = setup('SessionOnly', `session.setAttribute('marker','published');`);
  const first = await sessionOnly.start('alice');
  expect(first.status).toBe('completed');
  expect(
    sessionOnly.store.activeApplication(sessionOnly.id, 'alice').session.attributes.marker,
  ).toBe('published');
  const unresolved = setup(
    'SessionUnresolved',
    `${insert(1)} session.setAttribute('marker','pending');`,
  );
  const unresolvedResult = await unresolved.start('alice');
  expect(unresolvedResult.status).toBe('completed');
  expect(unresolvedResult.result?.RETURN_CODE).toBe('00');
  expect(unresolved.observe()).toEqual([]);
  expect(unresolved.store.activeApplication(unresolved.id, 'alice').session.attributes.marker).toBe(
    'pending',
  );
  const unfinished = setup(
    'SessionFailure',
    `session.setAttribute('marker','pending');throw Error('later');`,
  );
  const unfinishedResult = await unfinished.start('alice');
  expect(unfinishedResult.status).toBe('completed');
  expect(unfinishedResult.result?.RETURN_CODE).toBe('99');
  expect(unfinished.store.activeApplication(unfinished.id, 'alice').session.attributes.marker).toBe(
    'pending',
  );
  const checkpoint = setup(
    'SessionCheckpoint',
    `${insert(1)} session.setAttribute('marker','kept');instance.commit(); ${insert(2)} session.setAttribute('marker','discarded'); throw Error('later');`,
  );
  const failed = await checkpoint.start('alice');
  expect(failed.status).toBe('completed');
  expect(failed.result?.RETURN_CODE).toBe('99');
  expect(failed.commits).toBe(1);
  expect(checkpoint.observe()).toEqual([{ ID: 1, COUNT: 1, NOTE: null }]);
  expect(checkpoint.store.activeApplication(checkpoint.id, 'alice').session.attributes.marker).toBe(
    'discarded',
  );
  expect(
    checkpoint.store.activeApplication(checkpoint.id, 'bob').session.attributes.marker,
  ).toBeUndefined();
});

test('nested child checkpoints both parent and child work, then parent rollback discards only later work', async () => {
  for (const prefix of ['NestedAlpha', 'NestedBeta']) {
    const f = setup(
      prefix,
      `${insert(1)} instance.callFunction('$CHILD'); ${insert(3)} instance.rollback();`,
      `${insert(2)} session.setAttribute('marker','committed');instance.commit();`,
    );
    const result = await f.start('alice');
    expect(result.status, result.error).toBe('completed');
    expect(result.commits).toBe(1);
    expect(f.observe()).toEqual([
      { ID: 1, COUNT: 1, NOTE: null },
      { ID: 2, COUNT: 2, NOTE: null },
    ]);
    expect(f.store.activeApplication(f.id, 'alice').session.attributes.marker).toBe('committed');
  }
});

test('composite keys use the same parent/child checkpoint and revision path', async () => {
  const f = setup(
    'CompositeKeys',
    `${compositeInsert(1)} instance.callFunction('$CHILD'); ${compositeInsert(3)} instance.rollback();`,
    `${compositeInsert(2)} instance.commit();`,
    true,
  );
  const result = await f.start('alice');
  expect(result.status, result.error).toBe('completed');
  expect(f.observe()).toEqual([
    { ID: 1, COUNT: 1, NOTE: 'key 1' },
    { ID: 2, COUNT: 2, NOTE: 'key 2' },
  ]);
  const rows = f.store.applicationList(
    f.id,
    f.sample.document.functions.find((fn) => fn.type === 'XF100')!.id,
    {},
  );
  expect(rows.records.map((row) => row.revision)).toHaveLength(2);
  expect(rows.records.every((row) => !!row.revision)).toBe(true);
});

test('an imported and subsequently edited definition uses the same shared checkpoint runtime', async () => {
  const xml = `<System Name="Imported"><Table ID="DifferentTable" Name="Imported">
    <Field ID="Code" Name="Code" Type="INTEGER" Size="8" Nullable="F"/>
    <Field ID="Label" Name="Label" Type="VARCHAR" Size="32"/>
    <Key Type="PK" Fields="Code"/></Table>
    <Function ID="ImportRoot" Name="ImportRoot" Type="XF000"/>
    <Function ID="ImportChild" Name="ImportChild" Type="XF000"/>
    <Menu ID="M" Name="M"><Option FunctionID="ImportRoot" Index="0"/></Menu></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: 'imported',
    files: [{ name: 'imported.xeaf', base64: Buffer.from(xml).toString('base64') }],
  });
  const definition = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  );
  const doc = definition.documents[0]!;
  const root = doc.functions.find((fn) => fn.id === 'ImportRoot')!;
  const child = doc.functions.find((fn) => fn.id === 'ImportChild')!;
  root.scripts = [
    {
      id: 'root',
      name: 'root',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var first=instance.createTableOperator('Insert','DifferentTable');first.setValueOf('Code',1);first.execute();
    instance.callFunction('ImportChild');
    var pending=instance.createTableOperator('Insert','DifferentTable');pending.setValueOf('Code',3);pending.execute();
    instance.rollback();
  `,
    },
  ];
  child.scripts = [
    {
      id: 'child',
      name: 'child',
      event: 'execute',
      phase: '',
      attributes: {},
      text: `
    var second=instance.createTableOperator('Insert','DifferentTable');second.setValueOf('Code',2);second.execute();
    instance.commit();
  `,
    },
  ];
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-import-transaction-')));
  const id = store.create({ name: 'imported' }).id;
  store.saveApplication(id, 0, definition);
  store.applyApplication(id, 1, doc.id);
  const result = await store.startExecution(
    id,
    root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(result.status, result.error).toBe('completed');
  const db = openDatabase(join(store.root, id, 'data.sqlite3'));
  try {
    expect(
      db
        .prepare(
          'SELECT Code FROM ' +
            quoteIdentifier(physicalTable(db, doc.id, 'DifferentTable')) +
            ' ORDER BY Code',
        )
        .all()
        .map((row) => Number(row.Code)),
    ).toEqual([1, 2]);
  } finally {
    db.close();
  }
});

test('a waiting project rejects cross-client and cross-run control without losing its next committed update', async () => {
  const f = setup(
    'Ownership',
    `${insert(1)} var d=session.getOptionDialog();d.addOption('save');d.request('待機');instance.commit();`,
  );
  const waiting = await f.start('alice');
  expect(waiting.status).toBe('waiting');
  expect(f.observe()).toEqual([]);
  expect(() =>
    f.store.replyExecution(
      f.id,
      waiting.id,
      { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} },
      'bob',
    ),
  ).toThrow();
  expect(() => f.store.cancelExecution(f.id, waiting.id, 'bob')).toThrow();
  expect(() => f.start('bob')).toThrow();
  const reply = { stepId: waiting.pending!.stepId, cancel: false, choice: 0, values: {} };
  expect(() =>
    f.store.replyExecution(f.id, waiting.id, { ...reply, stepId: randomUUID() }, 'alice'),
  ).toThrow();
  const done = await f.store.replyExecution(f.id, waiting.id, reply, 'alice');
  expect(done.status, done.error).toBe('completed');
  expect(await f.store.replyExecution(f.id, waiting.id, reply, 'alice')).toEqual(done);
  expect(f.observe()).toEqual([{ ID: 1, COUNT: 1, NOTE: null }]);
});

test('a second client reads and updates the first client’s committed row without a lost update', async () => {
  const f = setup(
    'SerializedWriters',
    `
    var read=instance.createTableOperator('Select','$TABLE');read.addKeyValue('ID',1);
    var value=read.next()?Number(read.getValueOf('COUNT')):0;
    var op=instance.createTableOperator(value?'Update':'Insert','$TABLE');
    if(value) op.addKeyValue('ID',1);
    op.setValueOf('ID',1);op.setValueOf('COUNT',value+1);op.execute();
    var dialog=session.getOptionDialog();dialog.addOption('save');dialog.request('待機');
    instance.commit();
  `,
  );
  const first = await f.start('alice');
  expect(first.status, first.error).toBe('waiting');
  expect(() => f.start('bob')).toThrow();
  const reply = (stepId: string) => ({ stepId, cancel: false, choice: 0, values: {} });
  expect(
    (await f.store.replyExecution(f.id, first.id, reply(first.pending!.stepId), 'alice')).status,
  ).toBe('completed');
  const second = await f.start('bob');
  expect(second.status).toBe('waiting');
  expect(
    (await f.store.replyExecution(f.id, second.id, reply(second.pending!.stepId), 'bob')).status,
  ).toBe('completed');
  expect(f.observe()).toEqual([{ ID: 1, COUNT: 2, NOTE: null }]);
});

test('parallel projects keep independent checkpoints for separate clients', async () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-parallel-')));
  const script = `${insert(1)} var d=session.getOptionDialog();d.addOption('continue');d.request('待機');instance.commit();`;
  const a = setup('ProjectOne', script, '', false, store);
  const b = setup('ProjectTwo', script, '', false, store);
  const [one, two] = await Promise.all([a.start('alice'), b.start('bob')]);
  expect([one.status, two.status]).toEqual(['waiting', 'waiting']);
  expect(a.observe()).toEqual([]);
  expect(b.observe()).toEqual([]);
  const done = await a.store.replyExecution(
    a.id,
    one.id,
    { stepId: one.pending!.stepId, cancel: false, choice: 0, values: {} },
    'alice',
  );
  expect(done.status, done.error).toBe('completed');
  expect(a.observe()).toHaveLength(1);
  expect(b.observe()).toEqual([]);
  expect((await b.store.cancelExecution(b.id, two.id, 'bob')).status).toBe('cancelled');
  expect(b.observe()).toEqual([]);
  expect(a.observe()).toHaveLength(1);
});
