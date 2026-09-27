import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { run } from './delegate-pi.mjs';
const fake = fileURLToPath(new URL('./fake-pi.mjs', import.meta.url));
function setup(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), 'delegate-pi-test-'));
  const cwd = path.join(root, 'worktree'),
    state = path.join(root, 'state'),
    lockRoot = path.join(root, 'locks');
  fs.mkdirSync(cwd);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const launch = async (scenario = {}, extra = [], config = {}) => {
    const events = [];
    let invocation;
    const status = await run(
      [
        'read',
        '--model',
        'fake/test-model',
        '--effort',
        'xhigh',
        '--state-dir',
        state,
        '--heartbeat-seconds',
        '0',
        ...extra,
      ],
      'Inspect the bounded task.',
      {
        cwd,
        lockRoot,
        ...config,
        emit: (e) => {
          events.push(e);
          config.onEvent?.(e);
        },
        spawn: (exe, args, opts) => {
          invocation = { exe, args, opts };
          return spawn(process.execPath, [fake, JSON.stringify(scenario), ...args], opts);
        },
      },
    );
    return { status, events, final: events.at(-1), invocation };
  };
  return { root, cwd, state, lockRoot, launch };
}
test('new session: compact output, confirmed identity, exact path, raw logs and tool restrictions', async (t) => {
  const s = setup(t),
    r = await s.launch({ stderr: true, progress: true });
  assert.equal(r.status, 0);
  assert.deepEqual(
    r.events.map((e) => e.type),
    ['accepted', 'result'],
  );
  const f = r.final,
    header = JSON.parse(fs.readFileSync(f.session_path, 'utf8').split('\n')[0]);
  assert.equal(f.session_id, header.id);
  assert.equal(f.effective.model, 'fake/test-model');
  assert.equal(f.effective.effort, 'xhigh');
  assert.equal(f.result, 'Completed bounded task.');
  assert.equal(f.usage.total.totalTokens, 30);
  assert(!JSON.stringify(r.events).includes('private'));
  assert(
    fs.readFileSync(path.join(f.log_dir, 'stderr.log'), 'utf8').includes('private diagnostics'),
  );
  assert(
    fs.readFileSync(path.join(f.log_dir, 'stdout.jsonl'), 'utf8').includes('private reasoning'),
  );
  assert.equal(r.invocation.opts.shell, false);
  assert.equal(r.invocation.opts.windowsHide, true);
  assert.equal(r.invocation.args[r.invocation.args.indexOf('--tools') + 1], 'read,grep,find,ls');
  for (const flag of ['--no-extensions', '--no-skills', '--no-prompt-templates'])
    assert(r.invocation.args.includes(flag));
});
test('resume preserves UUID/path/settings and counts only invocation usage including compaction', async (t) => {
  const s = setup(t),
    first = await s.launch({ compaction: true });
  const firstLog = fs.readFileSync(path.join(first.final.log_dir, 'stdout.jsonl'));
  const events = [];
  const status = await run(
    [
      'write',
      '--resume',
      first.final.session_id,
      '--state-dir',
      s.state,
      '--heartbeat-seconds',
      '0',
    ],
    'Continue the same conversation.',
    {
      cwd: s.cwd,
      lockRoot: s.lockRoot,
      emit: (e) => events.push(e),
      spawn: (_exe, args, opts) =>
        spawn(
          process.execPath,
          [fake, JSON.stringify({ compaction: true, otherUsage: true }), ...args],
          opts,
        ),
    },
  );
  const f = events.at(-1);
  assert.equal(status, 0);
  assert.equal(f.session_id, first.final.session_id);
  assert.equal(f.session_path, first.final.session_path);
  assert.deepEqual(f.requested, { model: 'fake/test-model', effort: 'xhigh' });
  assert.equal(f.usage.assistant.totalTokens, 15);
  assert.equal(f.usage.compaction.totalTokens, 25);
  assert.equal(f.usage.other.totalTokens, 35);
  assert.equal(f.usage.total.totalTokens, 75);
  assert.notEqual(f.log_dir, first.final.log_dir);
  assert.deepEqual(fs.readFileSync(path.join(first.final.log_dir, 'stdout.jsonl')), firstLog);
});
test('explicit resume model/effort changes are persisted for future handoff', async (t) => {
  const s = setup(t),
    first = await s.launch();
  const events = [];
  assert.equal(
    await run(
      [
        'read',
        '--resume',
        first.final.session_id,
        '--model',
        'fake/sol',
        '--effort',
        'high',
        '--state-dir',
        s.state,
        '--heartbeat-seconds',
        '0',
      ],
      'Handoff',
      {
        cwd: s.cwd,
        lockRoot: s.lockRoot,
        emit: (e) => events.push(e),
        spawn: (_e, a, o) => spawn(process.execPath, [fake, '{}', ...a], o),
      },
    ),
    0,
  );
  assert.deepEqual(events.at(-1).effective, { model: 'fake/sol', effort: 'high' });
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(s.state, 'sessions', first.final.session_id + '.json')))
      .model,
    'fake/sol',
  );
});
test('missing resume metadata/file and mismatched cwd/header cannot start pi', async (t) => {
  const s = setup(t),
    first = await s.launch(),
    id = first.final.session_id;
  const other = path.join(s.root, 'other');
  fs.mkdirSync(other);
  for (const [resume, cwd] of [
    ['00000000-0000-0000-0000-000000000000', s.cwd],
    [id, other],
  ]) {
    const r = await s.launch({}, ['--resume', resume], { cwd });
    assert.equal(r.status, 1);
    assert.equal(r.invocation, undefined);
  }
  const original = fs.readFileSync(first.final.session_path, 'utf8');
  fs.writeFileSync(
    first.final.session_path,
    original.replace(id, '00000000-0000-0000-0000-000000000000'),
  );
  assert.equal((await s.launch({}, ['--resume', id])).invocation, undefined);
  fs.unlinkSync(first.final.session_path);
  assert.equal((await s.launch({}, ['--resume', id])).invocation, undefined);
});
test('same cwd and session lock reject concurrent work, distinct worktrees run concurrently', async (t) => {
  const s = setup(t);
  let accepted;
  const ready = new Promise((r) => {
    accepted = r;
  });
  const pending = s.launch({ delay: 500 }, [], {
    onEvent: (e) => {
      if (e.type === 'accepted') accepted(e);
    },
  });
  const start = await ready;
  assert.match((await s.launch()).final.error, /locked/);
  assert.match((await s.launch({}, ['--resume', start.session_id])).final.error, /locked/);
  const other = path.join(s.root, 'other');
  fs.mkdirSync(other);
  assert.equal((await s.launch({}, [], { cwd: other })).status, 0);
  assert.equal((await pending).status, 0);
  assert.equal((await s.launch()).status, 0);
});
test('cwd locks span state directories and resumed UUID lock is independently enforced', async (t) => {
  const s = setup(t);
  let accepted;
  const ready = new Promise((r) => {
    accepted = r;
  });
  const pending = s.launch({ delay: 500 }, [], {
    onEvent: (e) => {
      if (e.type === 'accepted') accepted(e);
    },
  });
  const first = await ready,
    events = [];
  const status = await run(
    [
      'write',
      '--model',
      'fake/test-model',
      '--effort',
      'xhigh',
      '--state-dir',
      path.join(s.root, 'different-state'),
    ],
    'Task',
    {
      cwd: s.cwd,
      lockRoot: s.lockRoot,
      emit: (e) => events.push(e),
      spawn: () => assert.fail('Locked invocation must not spawn'),
    },
  );
  assert.equal(status, 1);
  assert.match(events.at(-1).error, /locked/);
  await pending;
  const sessionLock = path.join(s.lockRoot, 'session-' + first.session_id + '.lock');
  fs.writeFileSync(sessionLock, JSON.stringify({ pid: process.pid }));
  assert.match((await s.launch({}, ['--resume', first.session_id])).final.error, /locked/);
  fs.unlinkSync(sessionLock);
});
test('executable launch failure reports one final error and releases cwd lock', async (t) => {
  const s = setup(t),
    events = [];
  assert.equal(
    await run(
      [
        'read',
        '--model',
        'fake/test-model',
        '--effort',
        'xhigh',
        '--state-dir',
        s.state,
        '--heartbeat-seconds',
        '0',
      ],
      'Task',
      {
        cwd: s.cwd,
        lockRoot: s.lockRoot,
        emit: (e) => events.push(e),
        spawn: (_e, _a, opts) => spawn(path.join(s.root, 'missing-pi-executable'), [], opts),
      },
    ),
    1,
  );
  assert.deepEqual(
    events.map((e) => e.type),
    ['error'],
  );
  assert.match(events[0].error, /start pi/);
  assert.equal(fs.readdirSync(s.lockRoot).length, 0);
});
for (const [name, scenario] of Object.entries({
  nonzero: { exit: 7, stderr: true },
  noFinal: { noFinal: true },
  noAgentEnd: { noAgentEnd: true },
  error: { error: true },
  abort: { abort: true },
  toolOnly: { toolOnly: true },
  wrongModel: { wrongModel: true },
  clamp: { clamp: true },
  wrongSession: { wrongSession: true },
  wrongCwd: { wrongCwd: true },
  invalidJSON: { invalid: true },
  unpersistedAnswer: { skipPersist: true },
})) {
  test(`reject ${name} with one compact final error`, async (t) => {
    const s = setup(t),
      first = name === 'wrongSession' ? await s.launch() : null;
    const r = await s.launch(scenario, first ? ['--resume', first.final.session_id] : []);
    assert(r.status > 0);
    assert.equal(r.final.type, 'error');
    assert.equal(r.events.filter((e) => ['result', 'error'].includes(e.type)).length, 1);
    assert.equal(r.final.result, undefined);
    assert(fs.existsSync(path.join(r.final.log_dir, 'result.json')));
    if (scenario.exit) {
      assert.equal(r.final.exit_code, 7);
      assert.equal(r.status, 7);
    }
  });
}
