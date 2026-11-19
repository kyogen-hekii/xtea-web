import { test, expect } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ExecutionState, ExecutionReply, RecordDialog } from '@xtea/model';
import { importLegacyFiles, applicationFromLegacy } from '@xtea/legacy-import';
import { recordDetailFixture } from '../../../tests/fixtures/record-detail-numbering';
import { ProjectStore } from './index';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier as quote } from './application-store';

function setup(
  prefix = 'Lines',
  imported = false,
  configure?: (f: ReturnType<typeof recordDetailFixture>) => void,
) {
  const f = recordDetailFixture(prefix);
  configure?.(f);
  if (imported) {
    const escape = (text: string) =>
      text
        .replaceAll('&', '&amp;')
        .replaceAll('"', '&quot;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;')
        .replaceAll('\n', '&#10;');
    const xml = `<System Name="Imported"><Table ID="${f.table.id}" Name="明細" DetailRowNumberAuto="T">${f.table.fields.map((field) => `<Field ID="${field.id}" Name="${field.name}" Type="${field.type}" Size="${field.size}" Nullable="${field.nullable ? 'T' : 'F'}" TypeOptions="${field.virtual ? 'VIRTUAL' : ''}"/>`).join('')}<Key Type="PK" Fields="ORG;GROUP;LINE"/>${f.table.scripts.map((script) => `<Script Name="${script.id}" EventP="${script.event}" EventR="${script.phase}" Text="${escape(script.text)}"/>`).join('')}</Table>${[f.form, f.child, f.seed].map((fn) => `<Function ID="${fn.id}" Name="${fn.name}" Type="XF200" PrimaryTable="${f.table.id}" ContinueAdd="${fn.attributes.ContinueAdd || 'F'}">${fn.fields.map((field, i) => `<Field Order="${String(i).padStart(2, '0')}" DataSource="${field.source}"/>`).join('')}</Function>`).join('')}</System>`;
    const input = importLegacyFiles({
      name: prefix,
      files: [{ name: 'lines.xeaf', base64: Buffer.from(xml).toString('base64') }],
    });
    f.definition = applicationFromLegacy(
      input.bundle,
      Object.fromEntries(input.sources.map((s) => [s.document.id, s.tree])),
    );
    f.document = f.definition.documents[0]!;
    f.table = f.document.tables[0]!;
    f.form = f.document.functions.find((fn) => fn.id === f.form.id)!;
  }
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-detail-number-')));
  const id = store.create({ name: prefix }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  const start = (parameters = {}) =>
    store.startExecution(
      id,
      f.form.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters },
      'owner',
    );
  const reply = (state: ExecutionState, input: Partial<ExecutionReply> = {}) =>
    store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: {}, ...input },
      'owner',
    );
  const rows = () => {
    const db = openDatabase(join(store.root, id, 'data.sqlite3'));
    try {
      return db
        .prepare(
          'SELECT * FROM ' +
            quote(physicalTable(db, f.document.id, f.table.id)) +
            ' ORDER BY ORG, "GROUP", LINE',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const create = (ORG: string, GROUP: string, LABEL: string) =>
    store.writeApplicationRecord(id, f.seed.id, 'create', {
      definitionRevision: 1,
      values: { ORG, GROUP, LABEL },
    });
  return { ...f, store, id, start, reply, rows, create, s: f.table.id + '.' };
}
function record(state: ExecutionState) {
  expect(state.status, state.error).toBe('waiting');
  expect(state.pending?.dialog.kind).toBe('record');
  return state.pending!.dialog as RecordDialog;
}

for (const imported of [false, true])
  test(
    (imported ? 'imported' : 'web-created') +
      ' composite-key copy/repeat/check uses the declared prefix and protects keyed ADD',
    async () => {
      const f = setup(imported ? 'Foreign' : 'Lines', imported),
        s = f.s;
      f.create('O', 'G', 'source');
      f.create('O', 'G', 'second');
      f.create('O', 'H', 'other group');
      f.create('P', 'G', 'other org');
      const baseline = f.rows();
      let state = await f.start({ ORG: 'O', GROUP: 'G', LINE: '1', INSTANCE_MODE: 'ADD' });
      expect(record(state).mode).toBe('ADD');
      expect(record(state).values[s + 'LABEL']).toBe('source');
      expect(record(state).controls[s + 'ORG']!.editable).toBe(false);
      expect(() => f.reply(state, { action: 'check', values: { [s + 'ORG']: 'forged' } })).toThrow(
        '変更できない',
      );
      await f.store.cancelExecution(f.id, state.id, 'owner');
      state = await f.start({ ORG: 'O', GROUP: 'G', LINE: '1' });
      state = await f.reply(state, { action: 'copy' });
      expect(record(state).mode).toBe('COPY');
      expect(record(state).values).toMatchObject({
        [s + 'ORG']: 'O',
        [s + 'GROUP']: 'G',
        [s + 'LINE']: null,
        [s + 'LABEL']: 'source',
        [s + 'TRACE']: '1',
      });
      expect(record(state).controls[s + 'ORG']!.editable).toBe(true);
      expect(record(state).controls[s + 'LINE']!.editable).toBe(false);
      expect(() => f.reply(state, { action: 'save', values: { [s + 'LINE']: '99' } })).toThrow(
        '変更できない',
      );
      state = await f.reply(state, { action: 'check' });
      expect(record(state).messageKind).toBe('success');
      expect(f.rows()).toEqual(baseline);
      state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: 'copied' } });
      expect(state.commits).toBe(1);
      expect(state.pending?.dialog.kind).toBe('option');
      state = await f.reply(state, { choice: 1 });
      expect(record(state).values).toMatchObject({ [s + 'LINE']: null, [s + 'LABEL']: 'copied' });
      const old = state;
      state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: 'repeated' } });
      expect(() => f.reply(old, { action: 'save', values: { [s + 'LABEL']: 'stale' } })).toThrow(
        '同じ入力ID',
      );
      state = await f.reply(state, { choice: 0 });
      expect(state.result).toMatchObject({ RETURN_CODE: '10', ORG: 'O', GROUP: 'G', LINE: '4' });
      const saved = f.rows();
      expect(
        saved.filter((r) => String(r.ORG).trim() === 'O' && r.GROUP === 'G').map((r) => r.LINE),
      ).toEqual([1, 2, 3, 4]);
      expect(saved.slice(0, 2)).toEqual(baseline.slice(0, 2));
      expect(
        saved.filter((r) => r.GROUP === 'H' || String(r.ORG).trim() === 'P').map((r) => r.LINE),
      ).toEqual([1, 1]);
      expect(
        f.store.application(f.id).definition.documents[0]!.tables[0]!.attributes
          .DetailRowNumberAuto,
      ).toBe('T');
    },
  );

test('a composite-key successor opens the inserted row and takes priority over repetition', async () => {
  const f = setup('CompositeAfter', false, (m) => {
    m.form.attributes.FunctionAfterInsert = m.child.id;
  });
  let state = await f.start({ ORG: 'O', GROUP: 'G' });
  state = await f.reply(state, { action: 'save', values: { [f.s + 'LABEL']: 'saved' } });
  expect(record(state).functionId).toBe(f.child.id);
  expect(record(state).values).toMatchObject({
    [f.s + 'ORG']: 'O',
    [f.s + 'GROUP']: 'G',
    [f.s + 'LINE']: '1',
    [f.s + 'LABEL']: 'saved',
  });
  state = await f.reply(state, { cancel: true });
  expect(state.result).toMatchObject({ RETURN_CODE: '10', ORG: 'O', GROUP: 'G', LINE: '1' });
  expect(f.rows()).toHaveLength(1);
});

test('empty groups, validation failures, AC rollback and errors do not consume a detail sequence', async () => {
  for (const failure of ['reject', 'rollback', 'throw']) {
    const f = setup('Failure' + failure),
      s = f.s;
    let state = await f.start({ ORG: 'O', GROUP: 'G' });
    state = await f.reply(state, { action: 'save', values: { [s + 'LABEL']: failure } });
    expect(f.rows()).toEqual([]);
    if (failure === 'reject') {
      expect(record(state).message).toContain('拒否');
      state = await f.reply(state, { cancel: true });
    } else {
      expect(state.status).toBe('completed');
      if (failure === 'throw') expect(state.result?.RETURN_CODE).toBe('99');
    }
    state = await f.start({ ORG: 'O', GROUP: 'G' });
    state = await f.reply(state, { action: 'check', values: { [s + 'LABEL']: 'saved' } });
    expect(f.rows()).toEqual([]);
    state = await f.reply(state, { action: 'save' });
    state = await f.reply(state, { choice: 0 });
    expect(state.result).toMatchObject({ RETURN_CODE: '10', LINE: '1' });
    expect(f.rows().map((r) => r.LINE)).toEqual([1]);
  }
});

test('detail sequence respects integer bounds and never overwrites an existing row', async () => {
  const f = setup('Limits'),
    db = openDatabase(join(f.store.root, f.id, 'data.sqlite3'));
  db.prepare(
    'INSERT INTO ' +
      quote(physicalTable(db, f.document.id, f.table.id)) +
      ' (ORG, "GROUP", LINE, LABEL) VALUES (?, ?, ?, ?)',
  ).run('O'.padEnd(8), 'G', 2147483647, 'limit');
  db.close();
  expect(() => f.create('O', 'G', 'overflow')).toThrow();
  expect(f.rows().map((r) => r.LABEL)).toEqual(['limit']);
  expect(f.create('O', 'H', 'different')!.key.LINE).toBe('1');
});

function worker(f: ReturnType<typeof setup>, name: string) {
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        'tests/fixtures/record-detail-worker.ts',
        f.store.root,
        f.id,
        f.seed.id,
        name,
      ],
      { windowsHide: true },
    );
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (data) => (stdout += data));
    child.stderr.on('data', (data) => (stderr += data));
    child.on('error', reject);
    child.on('close', (code) =>
      code === 0 ? resolve(JSON.parse(stdout)) : reject(new Error(stderr)),
    );
  });
}
test('contending writer processes serialize last+1 with insertion and retain every row', async () => {
  const f = setup('Contended');
  const numbers = (await Promise.all([worker(f, 'A'), worker(f, 'B')]))
    .flat()
    .map(Number)
    .sort((a, b) => a - b);
  expect(numbers).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  expect(f.rows()).toHaveLength(12);
  expect(new Set(f.rows().map((r) => r.LABEL)).size).toBe(12);
});
