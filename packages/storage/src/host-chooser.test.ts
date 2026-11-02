import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { HostAccessPolicy } from './host-access';
import { HostChooser, type HostChooserListing, type HostChooserInput } from './host-chooser';
import { ProjectStore } from './index';
import { inputDialogFixture } from '../../../tests/fixtures/input-dialog';

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'chooser-'));
  const folder = join(root, 'allowed');
  mkdirSync(folder);
  const outside = join(root, 'outside');
  mkdirSync(outside);
  writeFileSync(join(folder, 'a.txt'), 'hello');
  writeFileSync(join(folder, 'b.csv'), 'csv');
  writeFileSync(join(folder, 'c.exe'), 'not executable');
  mkdirSync(join(folder, 'nested'));
  const policy = new HostAccessPolicy(root);
  const project = randomUUID();
  policy.write(project, 0, { programs: [], destinations: [], folders: [folder] }, 'owner');
  const chooser = new HostChooser(policy);
  const config = { kind: 'file' as const, title: 'Open', extensions: 'txt;csv', currentFolder: '' };
  const run = (input: HostChooserInput, scope = 'step') =>
    chooser.run(project, 'owner', scope, { ...config, filter: 0 }, input);
  return {
    root,
    folder: realpathSync.native(folder),
    outside,
    policy,
    project,
    chooser,
    config,
    run,
  };
}
test('authorized roots, filters, starting folder, canonical approval and directory selection', () => {
  const f = setup();
  try {
    const roots = f.run({}) as HostChooserListing;
    expect(roots.entries.map((entry) => entry.path)).toEqual([f.folder]);
    const listing = f.run({ path: f.folder }) as HostChooserListing;
    expect(listing.entries.map((entry) => entry.name)).toEqual(['nested', 'a.txt']);
    expect(listing.parent).toBeUndefined();
    expect(f.run({ select: listing.entries[1]!.token })).toEqual({
      selected: join(f.folder, 'a.txt'),
    });
    const claim = JSON.parse(
      Buffer.from(listing.entries[1]!.token.split('.')[0]!, 'base64url').toString(),
    );
    expect(claim.scope).toHaveLength(43);
    expect(claim.scope).not.toBe('step');
    const initial = f.chooser.run(
      f.project,
      'owner',
      'step',
      { ...f.config, currentFolder: join(f.folder, 'a.txt') },
      {},
    ) as HostChooserListing;
    expect(initial.directory).toBe(f.folder);
    const dirs = f.chooser.run(
      f.project,
      'owner',
      'step',
      { ...f.config, kind: 'directory', currentFolder: f.folder },
      {},
    ) as HostChooserListing;
    expect(dirs.entries.map((entry) => entry.name)).toEqual(['nested']);
    expect(
      f.chooser.run(
        f.project,
        'owner',
        'step',
        { ...f.config, kind: 'directory' },
        { select: dirs.token },
      ),
    ).toEqual({ selected: f.folder });
    expect(f.policy.history(f.project).some((row) => row.operation === 'chooser.select')).toBe(
      true,
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
test('RV03 each extension and all-files are choosable, independent of host authority', () => {
  const f = setup();
  try {
    writeFileSync(join(f.folder, 'report.pdf'), 'pdf');
    const run = (input: HostChooserInput) =>
      f.chooser.run(f.project, 'owner', 'filters', f.config, input);
    const initial = run({ path: f.folder }) as HostChooserListing;
    expect(initial).toMatchObject({ filter: 1, filters: ['txt', 'csv'] });
    expect(initial.entries.map((entry) => entry.name)).toEqual(['nested', 'b.csv']);
    expect(run({ select: initial.entries[1]!.token })).toEqual({
      selected: join(f.folder, 'b.csv'),
    });
    const text = run({ path: f.folder, filter: 0 }) as HostChooserListing;
    expect(text.entries.map((entry) => entry.name)).toEqual(['nested', 'a.txt']);
    expect(() => run({ select: text.entries[1]!.token, filter: 1 })).toThrow();
    const all = run({ path: f.folder, filter: -1 }) as HostChooserListing;
    expect(all.entries.map((entry) => entry.name)).toContain('report.pdf');
    expect(
      run({ select: all.entries.find((entry) => entry.name === 'report.pdf')!.token, filter: -1 }),
    ).toEqual({ selected: join(f.folder, 'report.pdf') });
    expect(() => run({ path: f.outside, filter: -1 })).toThrow('not allowed');
    expect(() => run({ path: f.folder, filter: 999 })).toThrow('not allowed');
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('RV04 retained chooser directory survives cancel, approval, repeated request and parent restore without changing ALPHA on cancel', async () => {
  const f = setup();
  const store = new ProjectStore(f.root);
  const fixture = inputDialogFixture('RetainedChooserDirectory');
  fixture.root.scripts[0]!.text = `var d=session.getInputDialog(); var f=d.addField('File','ALPHA'); f.setSize(1000); f.setValue('draft'); f.setFileChooser('Open','txt;csv',${JSON.stringify(f.folder)}); d.request('First'); d.request('Again'); instance.returnMap.put('FILE',f.getValue());`;
  const id = store.create({ name: 'Retained directory' }).id;
  const nested = join(f.folder, 'nested');
  const file = join(nested, 'child.txt');
  writeFileSync(file, 'child');
  try {
    store.hostAccess.write(id, 0, { programs: [], destinations: [], folders: [f.folder] }, 'owner');
    store.saveApplication(id, 0, fixture.definition);
    store.applyApplication(id, 1, fixture.document.id);
    let state = await store.startExecution(
      id,
      fixture.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    const choose = (input: HostChooserInput) =>
      store.chooseExecutionHost(id, state.id, state.pending!.stepId, '0', input, 'owner');
    choose({ path: nested, filter: 0 });
    // Closing the browser subpanel sends no input reply: reopening/restoring uses the retained directory.
    expect((choose({}) as HostChooserListing).directory).toBe(nested);
    expect(store.executionState(id, state.id, 'owner').pending!.dialog.fields[0]!.value).toBe(
      'draft',
    );
    const listing = choose({}) as HostChooserListing;
    expect(choose({ select: listing.entries[0]!.token })).toEqual({
      selected: realpathSync.native(file),
    });
    expect((choose({}) as HostChooserListing).directory).toBe(nested);
    state = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: false, values: { '0': realpathSync.native(file) } },
      'owner',
    );
    expect(state.pending!.dialog.title).toBe('Again');
    expect(choose({})).toMatchObject({ directory: realpathSync.native(nested), filter: 0 });
    const done = await store.replyExecution(
      id,
      state.id,
      { stepId: state.pending!.stepId, cancel: true, values: {} },
      'owner',
    );
    expect(done.result?.FILE).toBe(realpathSync.native(file));
  } finally {
    await store.closeExecutions();
    rmSync(f.root, { recursive: true, force: true });
  }
});

test('default deny, traversal, outside links, tampering, changed/missing entries, scope and revocation', () => {
  const f = setup();
  try {
    for (const path of [f.outside, join(f.folder, '..', 'outside'), f.folder + '/nested/../a.txt'])
      expect(() => f.run({ path })).toThrow('not allowed');
    symlinkSync(f.outside, join(f.folder, 'escape'), 'junction');
    expect(() => f.run({ path: join(f.folder, 'escape') })).toThrow('not allowed');
    expect(
      (f.run({ path: f.folder }) as HostChooserListing).entries.some(
        (entry) => entry.name === 'escape',
      ),
    ).toBe(false);
    let listing = f.run({ path: f.folder }) as HostChooserListing;
    const token = listing.entries.find((entry) => entry.name === 'a.txt')!.token;
    expect(() => f.run({ select: token }, 'foreign')).toThrow('not allowed');
    expect(() => f.run({ select: token + 'x' })).toThrow('not allowed');
    writeFileSync(join(f.folder, 'a.txt'), 'changed');
    expect(() => f.run({ select: token })).toThrow('not allowed');
    listing = f.run({ path: f.folder, filter: 1 }) as HostChooserListing;
    const missing = listing.entries.find((entry) => entry.name === 'b.csv')!.token;
    rmSync(join(f.folder, 'b.csv'));
    expect(() => f.run({ select: missing })).toThrow('not allowed');
    f.policy.write(f.project, 1, { programs: [], destinations: [], folders: [] }, 'owner');
    expect(() => f.run({ select: token })).toThrow('not allowed');
    expect((f.run({ path: '' }) as HostChooserListing).entries).toEqual([]);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
test('retained chooser configuration, unchanged cancel, disabled/hidden/foreign/stale requests and replay', async () => {
  const f = setup();
  const store = new ProjectStore(f.root);
  const fixture = inputDialogFixture('ChooserUnrelated');
  const script = `var d=session.getInputDialog(); var f=d.addField('File','ALPHA'); f.setSize(1000); f.setValue('draft'); f.setFileChooser('Open','txt;csv',${JSON.stringify(f.folder)}); var locked=d.addField('Locked','ALPHA'); locked.setDirectoryChooser('Folder'); locked.setEditable(false); var hidden=d.addField('Hidden','ALPHA',-1); hidden.setDirectoryChooser('Hidden'); var n=d.addField('Number','NUMERIC'); n.setFileChooser('ignored','txt'); var result=d.request('Choose'); instance.returnMap.put('RETURN_MESSAGE',f.getValue());`;
  fixture.root.scripts[0]!.text = script;
  const id = store.create({ name: 'Chooser' }).id;
  try {
    store.hostAccess.write(id, 0, { programs: [], destinations: [], folders: [f.folder] }, 'owner');
    store.saveApplication(id, 0, fixture.definition);
    store.applyApplication(id, 1, fixture.document.id);
    const state = await store.startExecution(
      id,
      fixture.root.id,
      { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
      'owner',
    );
    expect(state.status, state.error).toBe('waiting');
    expect(state.pending!.dialog.fields[0]!.chooser).toMatchObject({
      kind: 'file',
      title: 'Open',
      extensions: 'txt;csv',
      currentFolder: f.folder,
    });
    expect(state.pending!.dialog.fields[3]!.chooser).toBeUndefined();
    const step = state.pending!.stepId;
    const listing = store.chooseExecutionHost(
      id,
      state.id,
      step,
      '0',
      {},
      'owner',
    ) as HostChooserListing;
    expect(listing.directory).toBe(f.folder);
    for (const key of ['1', '2', '3', 'forged'])
      expect(() => store.chooseExecutionHost(id, state.id, step, key, {}, 'owner')).toThrow();
    expect(() => store.chooseExecutionHost(id, state.id, step, '0', {}, 'foreign')).toThrow();
    expect(() => store.chooseExecutionHost(id, state.id, 'old-step', '0', {}, 'owner')).toThrow();
    const textListing = store.chooseExecutionHost(
      id,
      state.id,
      step,
      '0',
      { path: f.folder, filter: 0 },
      'owner',
    ) as HostChooserListing;
    const proof = textListing.entries.find((entry) => entry.name === 'a.txt')!.token;
    const selected = store.chooseExecutionHost(
      id,
      state.id,
      step,
      '0',
      { select: proof },
      'owner',
    ) as { selected: string };
    writeFileSync(selected.selected, 'changed after chooser approval');
    expect(() =>
      store.replyExecution(
        id,
        state.id,
        { stepId: step, cancel: false, values: { '0': selected.selected } },
        'owner',
      ),
    ).toThrow('changed');
    // A refused fresh submit must not consume the offer or prevent parent cancel.
    expect(store.executionState(id, state.id, 'owner').pending!.stepId).toBe(step);
    const reply = { stepId: step, cancel: true, values: {} };
    const done = await store.replyExecution(id, state.id, reply, 'owner');
    expect(done.status, done.error).toBe('completed');
    expect(done.result?.RETURN_MESSAGE).toBe('draft');
    expect(await store.replyExecution(id, state.id, reply, 'owner')).toEqual(done);
    expect(() => store.chooseExecutionHost(id, state.id, step, '0', {}, 'owner')).toThrow();
  } finally {
    await store.closeExecutions();
    rmSync(f.root, { recursive: true, force: true });
  }
});
