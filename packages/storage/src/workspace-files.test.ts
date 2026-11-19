import { expect, test } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { workspaceFileExtension } from '@xtea/model';
import { ProjectStore } from './index';
import {
  workspacePath,
  workspaceOperation,
  workspaceChooser,
  acceptWorkspaceChoice,
  putWorkspaceFile,
  workspaceInventory,
  readWorkspaceFile,
  validateWorkspaceDatabase,
} from './workspace-files';
import { workspaceFilesFixture, workspaceBytes } from '../../../tests/fixtures/workspace-files';
import { openDatabase } from './sqlite';
import { physicalTable, quoteIdentifier } from './application-store';
import nativeExternal from '../../../docs/inventory/driver-external-outcomes-1113b-reference.json';
import { isTerminalHostError } from './errors';

const root = () => mkdtempSync(join(tmpdir(), 'xtea-workspace-'));
function setup(imported = false) {
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Files' }).id,
    f = workspaceFilesFixture(imported ? 'DifferentGraph' : 'Files', imported);
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.putWorkspaceFile(id, 0, 'in/payload.bin', workspaceBytes.toString('base64'));
  store.putWorkspaceFile(id, 1, 'readme.txt', Buffer.from('text').toString('base64'));
  const start = (client = 'owner') =>
    store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      client,
    );
  return { store, id, f, start, path: join(store.root, id, 'data.sqlite3') };
}
test('portable namespace rejects host, traversal, foreign project and ambiguous identities', () => {
  for (const [path, expected] of [
    ['a\\b.bin', 'a/b.bin'],
    ['<CURRENT>/a.bin', 'a.bin'],
    ['xtea://project/a.bin', 'a.bin'],
    ['.\\a.bin', 'a.bin'],
  ])
    expect(workspacePath(path)).toBe(expected);
  for (const path of [
    '../a',
    'a/../b',
    '/etc/passwd',
    'C:\\a',
    '\\\\server\\a',
    'xtea://other/a',
    'xtea://projects/foreign/a',
    'https://host/a',
    'a%2fb',
    'a//b',
    'con.txt',
    'a.',
    'a\u0000b',
    '<CURRENT>suffix/a',
  ])
    expect(() => workspacePath(path), path).toThrow();
  for (const path of ['/', '\\', '//', '\\\\', '/etc/', 'C:\\', 'C:/', '\\\\server\\share\\']) {
    expect(() => workspacePath(path, true), path).toThrow();
  }
  for (const path of [
    '',
    '.',
    './',
    '<CURRENT>',
    '<CURRENT>/',
    '<CURRENT>\\',
    'xtea://project',
    'xtea://project/',
    'xtea://project\\',
  ])
    expect(workspacePath(path, true), path).toBe('');
});
test('chooser listing classification uses basename extensions, not bare or leading-dot names', () => {
  for (const path of [
    'bin',
    '.bin',
    'folder.bin/bin',
    'folder.bin/.bin',
    'folder.bin\\bin',
    'folder.bin\\.bin',
  ])
    expect(workspaceFileExtension(path), path).toBeUndefined();
  for (const path of ['bin.bin', '.bin.bin', 'folder.bin/named.BIN', 'folder.bin\\named.BIN'])
    expect(workspaceFileExtension(path), path).toBe('bin');
});
test('byte-preserving copy overwrite, no-clobber rename, same-file and failure booleans', () => {
  const main = join(root(), 'main.sqlite3');
  putWorkspaceFile(main, 0, 'src.bin', workspaceBytes.toString('base64'));
  putWorkspaceFile(main, 1, 'target.bin', '');
  expect(workspaceOperation(main, 'copy', 'src.bin', 'target.bin')).toBe(true);
  expect(readWorkspaceFile(main, 'target.bin').bytes).toEqual(new Uint8Array(workspaceBytes));
  expect(workspaceOperation(main, 'rename', 'src.bin', 'target.bin')).toBe(false);
  for (const op of ['copy', 'rename'] as const)
    expect(workspaceOperation(main, op, 'src.bin', 'src.bin')).toBe(true);
  expect(readWorkspaceFile(main, 'src.bin').bytes).toEqual(new Uint8Array(workspaceBytes));
  expect(workspaceOperation(main, 'rename', 'target.bin', 'renamed.bin')).toBe(true);
  expect(workspaceOperation(main, 'exists', 'target.bin')).toBe(false);
  expect(workspaceOperation(main, 'delete', 'renamed.bin')).toBe(true);
  for (const op of ['copy', 'rename', 'delete', 'exists'] as const)
    expect(workspaceOperation(main, op, 'missing', 'out')).toBe(false);
  for (const target of ['../out', 'C:\\outside', 'SRC.bin', 'src.bin/child', 'xtea://other/out'])
    expect(workspaceOperation(main, 'copy', 'src.bin', target), target).toBe(false);
  expect(workspaceOperation(main, 'delete', '../src.bin')).toBe(false);
  expect(workspaceInventory(main).files.map((f) => f.path)).toEqual(['src.bin']);
});
test('empty files, stale revisions, quota failure, locked concurrent store and rollback atomicity', () => {
  const main = join(root(), 'main.sqlite3');
  putWorkspaceFile(main, 0, 'empty.bin', '');
  expect(readWorkspaceFile(main, 'empty.bin').bytes).toHaveLength(0);
  expect(() => putWorkspaceFile(main, 0, 'other.bin', '')).toThrow(/再読込/);
  expect(() => putWorkspaceFile(main, 1, 'other.bin', 'bad')).toThrow();
  expect(() =>
    putWorkspaceFile(main, 1, 'large.bin', Buffer.alloc(8 * 1024 * 1024 + 1).toString('base64')),
  ).toThrow(/8MB/);
  putWorkspaceFile(main, 1, 'target.bin', 'AQ==');
  const locked = new DatabaseSync(main + '.workspace');
  try {
    locked.exec('BEGIN IMMEDIATE');
    expect(workspaceOperation(main, 'rename', 'empty.bin', 'after.bin')).toBe(false);
    locked.exec('ROLLBACK');
  } finally {
    locked.close();
  }
  expect(workspaceInventory(main).files.map((f) => f.path)).toEqual(['empty.bin', 'target.bin']);
  expect(workspaceOperation(main, 'rename', 'target.bin', 'empty.bin/child')).toBe(false);
  expect(readWorkspaceFile(main, 'target.bin').bytes).toEqual(new Uint8Array([1]));
});
test('guest copy rejects workspace quota terminally without changing inventory', () => {
  const main = join(root(), 'main.sqlite3');
  putWorkspaceFile(main, 0, 'src.bin', 'AQ==');
  const db = new DatabaseSync(main + '.workspace');
  try {
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<999)
      INSERT INTO workspace_files SELECT i||'.bin',i||'.bin',X'' FROM n`);
  } finally {
    db.close();
  }
  const before = workspaceInventory(main);
  expect(before.files).toHaveLength(1000);
  let refusal: unknown;
  try {
    workspaceOperation(main, 'copy', 'src.bin', 'out.bin');
  } catch (error) {
    refusal = error;
  }
  expect(isTerminalHostError(refusal)).toBe(true);
  expect(workspaceInventory(main)).toEqual(before);
});

test('chooser overloads, directory/defaults, extension resolution, filter validation and changed offer rejection', () => {
  const main = new DatabaseSync(join(root(), 'main.sqlite3'));
  try {
    putWorkspaceFile(main, 0, 'in/payload.bin', workspaceBytes.toString('base64'));
    putWorkspaceFile(main, 1, 'empty', '');
    expect(workspaceChooser(main, ['bin'])).toMatchObject({
      directory: '',
      initial: '',
      extensions: ['bin'],
    });
    expect(workspaceChooser(main, ['bin', '<CURRENT>\\in'])).toMatchObject({
      directory: 'in',
      initial: '',
    });
    const dialog = workspaceChooser(main, ['txt,bin', 'xtea://project/in', 'payload']);
    expect(dialog.initial).toBe('in/payload');
    expect(acceptWorkspaceChoice(main, dialog, 'payload')).toBe('xtea://project/in/payload.bin');
    expect(acceptWorkspaceChoice(main, dialog, 'in/payload')).toBe('xtea://project/in/payload.bin');
    expect(acceptWorkspaceChoice(main, workspaceChooser(main, ['']), 'empty')).toBe(
      'xtea://project/empty',
    );
    for (const args of [
      [],
      ['a', 'b', 'c', 'd'],
      ['*.bin'],
      ['bin', '../'],
      ['bin', '/'],
      ['bin', '\\'],
      ['bin', '', 42],
    ])
      expect(() => workspaceChooser(main, args)).toThrow();
    expect(() => acceptWorkspaceChoice(main, dialog, '../payload.bin')).toThrow();
    expect(() => acceptWorkspaceChoice(main, dialog, 'empty')).toThrow();
    putWorkspaceFile(main, 2, 'in/payload.bin', 'AQ==');
    expect(() => acceptWorkspaceChoice(main, dialog, 'in/payload.bin')).toThrow(/変更/);
  } finally {
    main.close();
  }
});
for (const imported of [false, true])
  test(`shared imported=${imported} chooser retains stack, nested calls, replay and file lifetime independent of SQL`, async () => {
    const f = setup(imported);
    let state = await f.start();
    expect(state.pending?.dialog.kind, state.error).toBe('workspaceFile');
    const first = state.pending!,
      input = { stepId: first.stepId, cancel: false, values: { path: 'in/payload' } };
    const native = nativeExternal.binary.fileChoices[1]!;
    if (first.dialog.kind !== 'workspaceFile') throw Error('Chooser missing');
    expect(first.dialog.initial.split('/').at(-1)).toBe(native.offer.filenameText); // UI filename, not JFileChooser's validated selection.
    expect(first.dialog.extensions).toEqual(
      native.offer.filters.filter((name) => ['txt', 'bin'].includes(name)),
    );
    expect(() => f.store.replyExecution(f.id, state.id, input, 'foreign')).toThrow();
    state = await f.store.replyExecution(f.id, state.id, input, 'owner');
    expect(state.pending?.stepId).not.toBe(first.stepId);
    expect(state.pending?.dialog.kind).toBe('workspaceFile');
    expect((await f.store.replyExecution(f.id, state.id, input, 'owner')).pending?.stepId).toBe(
      state.pending?.stepId,
    );
    expect(() =>
      f.store.replyExecution(f.id, state.id, { ...input, values: { path: 'readme.txt' } }, 'owner'),
    ).toThrow(/同じ入力ID/);
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    state = await f.store.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('completed');
    expect(state.result).toMatchObject({
      FIRST: 'xtea://project/in/payload.bin',
      NESTED: '',
      SECOND: '',
      ROOT: 'xtea://project',
      EXISTS: true,
    });
    expect(String(state.result?.FIRST).split('/').at(-1)).toBe(
      native.returned.replaceAll('\\', '/').split('/').at(-1),
    );
    expect(state.result?.NESTED).toBe(nativeExternal.binary.fileChoices[2]!.returned);
    const db = openDatabase(f.path);
    try {
      expect(
        db
          .prepare(
            'SELECT * FROM ' + quoteIdentifier(physicalTable(db, f.f.document.id, f.f.table.id)),
          )
          .all(),
      ).toEqual([]);
    } finally {
      db.close();
    }
    const restarted = new ProjectStore(f.store.root);
    expect(restarted.readWorkspaceFile(f.id, 'renamed.bin').bytes).toEqual(
      new Uint8Array(workspaceBytes),
    );
    expect(restarted.workspaceFiles(f.id).files.map((file) => file.path)).toEqual([
      'in/payload.bin',
      'readme.txt',
      'renamed.bin',
    ]);
  });
test('XF100 asynchronous read rules use the same workspace bridge and preserve field identity', async () => {
  const f = workspaceFilesFixture('RuleFiles'),
    list = f.document.functions.find((fn) => fn.type === 'XF100')!;
  f.root.scripts[0]!.text = `var op=instance.createTableOperator('Insert','${f.table.id}');op.setValueOf('ID',1);op.setValueOf('COUNT',2);op.execute();instance.callFunction('${list.id}');instance.rollback();`;
  list.scripts = [
    {
      id: 'rule',
      name: 'rule',
      event: 'AR',
      phase: 'AR()',
      attributes: {},
      text: `
    var field=${f.table.id}_NOTE;
    if(!session.copyFile('source.bin','rule-copy.bin'))throw Error('rule copy');
    var selected=session.showDialogToChooseFile('bin');
    if(field!==${f.table.id}_NOTE)throw Error('lost field');
    field.value=selected;
  `,
    },
  ];
  const store = new ProjectStore(root()),
    id = store.create({ name: 'Rule files' }).id;
  store.saveApplication(id, 0, f.definition);
  store.applyApplication(id, 1, f.document.id);
  store.putWorkspaceFile(id, 0, 'source.bin', workspaceBytes.toString('base64'));
  let state = await store.startExecution(
    id,
    f.root.id,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  state = await store.replyExecution(
    id,
    state.id,
    {
      stepId: state.pending!.stepId,
      cancel: false,
      action: 'selectionQuery',
      query: { search: '', offset: 0, direction: 'asc' },
      values: {},
    },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('workspaceFile');
  state = await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending!.stepId, cancel: false, values: { path: 'source.bin' } },
    'owner',
  );
  expect(state.pending?.dialog.kind, state.error).toBe('selection');
  if (state.pending?.dialog.kind !== 'selection') throw Error(state.error);
  expect(state.pending.dialog.page?.records[0]?.values[f.table.id + '.NOTE']).toBe(
    'xtea://project/source.bin',
  );
  await store.replyExecution(
    id,
    state.id,
    { stepId: state.pending.stepId, cancel: true, values: {} },
    'owner',
  );
  expect(store.readWorkspaceFile(id, 'rule-copy.bin').bytes).toEqual(
    new Uint8Array(workspaceBytes),
  );
});

test('execution cancel and restart lose waiting continuation but never undo external file effects', async () => {
  const f = setup();
  const state = await f.start();
  expect(f.store.readWorkspaceFile(f.id, 'before.bin').bytes).toEqual(
    new Uint8Array(workspaceBytes),
  );
  await f.store.cancelExecution(f.id, state.id, 'owner');
  const restarted = new ProjectStore(f.store.root);
  expect(restarted.readWorkspaceFile(f.id, 'before.bin').bytes).toEqual(
    new Uint8Array(workspaceBytes),
  );
  expect(() =>
    restarted.replyExecution(
      f.id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    ),
  ).toThrow();
});
test('failed invocation and graceful server shutdown retain independently committed file effects', async () => {
  for (const fail of [false, true]) {
    const store = new ProjectStore(root()),
      id = store.create({ name: 'File lifetime' }).id,
      f = workspaceFilesFixture('Lifetime');
    f.root.scripts[0]!.text = `if(!session.copyFile('source.bin','durable.bin'))throw Error('copy failed');${fail ? "throw Error('intentional failure');" : "session.showDialogToChooseFile('bin');"}`;
    store.saveApplication(id, 0, f.definition);
    store.applyApplication(id, 1, f.document.id);
    store.putWorkspaceFile(id, 0, 'source.bin', workspaceBytes.toString('base64'));
    const state = await store.startExecution(
      id,
      f.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe(fail ? 'completed' : 'waiting');
    if (fail) {
      expect(state.result?.RETURN_CODE).toBe('99');
      expect(state.logs.join('\n')).toContain('intentional failure');
    }
    await store.closeExecutions();
    const restarted = new ProjectStore(store.root);
    expect(restarted.readWorkspaceFile(id, 'durable.bin').bytes).toEqual(
      new Uint8Array(workspaceBytes),
    );
    expect(() => restarted.executionState(id, state.id, 'owner')).toThrow();
  }
});

test('whole-project backup restores workspace bytes to a fresh isolated project and rejects malformed sidecars', () => {
  const f = setup();
  const backup = f.store.exportBackup(f.id);
  expect(backup.files.some((file) => file.path === 'data.sqlite3.workspace')).toBe(true);
  const preview = f.store.previewBackup(Buffer.from(JSON.stringify(backup)));
  const restored = f.store.confirmRestore(preview.id);
  expect(f.store.readWorkspaceFile(restored.id, 'in/payload.bin').bytes).toEqual(
    new Uint8Array(workspaceBytes),
  );
  expect(
    f.store.exportBackup(restored.id).files.find((file) => file.path === 'data.sqlite3.workspace'),
  ).toEqual(backup.files.find((file) => file.path === 'data.sqlite3.workspace'));
  f.store.deleteWorkspaceFile(restored.id, 2, 'in/payload.bin');
  expect(f.store.readWorkspaceFile(f.id, 'in/payload.bin').bytes).toEqual(
    new Uint8Array(workspaceBytes),
  );
  const broken = structuredClone(backup),
    file = broken.files.find((file) => file.path === 'data.sqlite3.workspace')!,
    temporary = join(root(), 'broken.sqlite3');
  writeFileSync(temporary, Buffer.from(file.base64, 'base64'));
  const invalid = new DatabaseSync(temporary);
  invalid.exec('UPDATE workspace_state SET version=2');
  invalid.close();
  const bytes = readFileSync(temporary);
  Object.assign(file, {
    base64: bytes.toString('base64'),
    size: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  });
  expect(() => f.store.previewBackup(Buffer.from(JSON.stringify(broken)))).toThrow(/バージョン/);
  const db = new DatabaseSync(':memory:');
  try {
    expect(() => validateWorkspaceDatabase(db)).toThrow();
  } finally {
    db.close();
  }
});
