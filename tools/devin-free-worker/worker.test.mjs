import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { FREE, Jobs, dispatch, inventory, recover, scopeOf } from './worker.mjs';

const who = { organization: 'org', user: 'member' };
const scope = scopeOf(who);
function session(id, state = 'suspended', extra = {}) {
  const meta = {
    orgId: 'org',
    creatorUserId: 'member',
    devinVersionOverride: FREE,
    sessionStatus: state,
    isArchived: false,
    readonly: false,
    writeCappedByPolicy: false,
    pendingRequest: null,
    inputDisabledReason: null,
    statusEnum: state === 'suspended' ? 'finished' : 'blocked',
    statusReason: state === 'suspended' ? 'user_inactivity' : null,
    resumeExpiresAt: '2100-01-01T00:00:00Z',
    latestTurnEndEventId: 'old',
    ...extra,
  };
  return {
    sessionId: id,
    cwd: '/workspace',
    _meta: Object.fromEntries(Object.entries(meta).map(([k, v]) => ['cognition.ai/' + k, v])),
  };
}

class FakeCloud {
  constructor(rows) {
    this.rows = rows;
    this.history = [];
    this.sent = 0;
    this.loaded = 0;
    this.mode = FREE;
  }
  list() {
    return this.rows;
  }
  load(item) {
    this.loaded++;
    for (const [sessionUpdate, text] of this.history)
      this.onUpdate({
        sessionId: item.sessionId,
        update: { sessionUpdate, content: { type: 'text', text } },
      });
    return { configOptions: [{ id: 'devin_version', currentValue: this.mode }] };
  }
  call(method, params) {
    assert.equal(method, 'session/prompt');
    this.sent++;
    this.history.push(
      ['user_message_chunk', params.prompt[0].text],
      ['agent_message_chunk', 'actual answer'],
    );
    this.rows = [session(params.sessionId, 'running')];
    return { stopReason: 'end_turn' };
  }
}

test('only owned Free sessions qualify; missing flags, expiry, pending work and write limits block use', () => {
  const valid = session('valid');
  const opts = (r) => inventory([r], who, [])[0];
  assert.equal(opts(valid).ready, false);
  assert.equal(opts(valid).readyWithResume, true);
  assert.equal(opts({ ...valid, cwd: '' }).readyWithResume, true);
  for (const fields of [
    { orgId: 'other' },
    { creatorUserId: 'other' },
    { devinVersionOverride: 'swe-2-high' },
  ]) {
    assert.equal(opts(session('id', 'suspended', fields)), undefined);
  }
  for (const fields of [
    { isArchived: true },
    { readonly: undefined },
    { writeCappedByPolicy: true },
    { pendingRequest: {} },
    { inputDisabledReason: 'approval' },
    { resumeExpiresAt: 'invalid' },
    { statusReason: 'usage_limit_exceeded' },
  ]) {
    assert.equal(opts(session('id', 'suspended', fields)).readyWithResume, false);
  }
  assert.equal(opts(session('id', 'running', { statusEnum: 'working' })).ready, false);
});

test('one submit, result linked to the echoed job marker, repeat is idempotent', async () => {
  const db = new Jobs(':memory:');
  const cloud = new FakeCloud([session('free')]);
  db.enqueue(scope, 'job', 'review');
  cloud.history = [
    ['user_message_chunk', 'older request'],
    ['agent_message_chunk', 'private old answer'],
  ];
  assert.equal((await dispatch(cloud, db, who, 'job')).state, 'queued');
  assert.equal(cloud.loaded, 0);
  const done = await dispatch(cloud, db, who, 'job', { resume: true });
  assert.equal(done.answer, 'actual answer');
  assert.equal(done.state, 'done');
  assert.equal((await dispatch(cloud, db, who, 'job', { resume: true })).answer, 'actual answer');
  assert.equal(cloud.sent, 1);
  assert.throws(() => db.enqueue(scope, 'job', 'other'));
  db.db.close();
});

test('two clients cannot claim the same worker, active workers count once, pinned jobs cannot block the queue', () => {
  const dir = mkdtempSync(join(tmpdir(), 'devin-worker-test-'));
  const filename = join(dir, 'state.sqlite');
  const a = new Jobs(filename),
    b = new Jobs(filename);
  try {
    const rows = ['a', 'b', 'c'].map((id) => session(id));
    const options = { resume: true };
    a.enqueue(scope, 'x', 'p', 'missing');
    a.enqueue(scope, 'y', 'p');
    a.enqueue(scope, 'z', 'p');
    a.enqueue(scope, 'w', 'p');
    const first = a.take(who, rows, undefined, options);
    assert.equal(first.job.job, 'y');
    const second = b.take(who, rows, undefined, options);
    assert.equal(second.job.job, 'z');
    assert.notEqual(first.item.sessionId, second.item.sessionId);
    assert.equal(b.take(who, rows, 'w', options).item, undefined);
    assert.equal(a.take(who, rows, 'y', options).item, undefined);
  } finally {
    a.db.close();
    b.db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('capacity, mode changes and concurrent work prevent a prompt', async () => {
  const busy = (id) => session(id, 'running', { statusEnum: 'working' });
  for (const scenario of ['full', 'mode', 'changed', 'turn', 'limit']) {
    const db = new Jobs(':memory:');
    const free = session('free');
    const cloud = new FakeCloud([free]);
    if (scenario === 'full') cloud.rows.push(busy('a'), busy('b'));
    if (scenario === 'mode') cloud.mode = 'normal';
    if (['changed', 'turn', 'limit'].includes(scenario)) {
      let count = 0;
      cloud.list = () =>
        ++count === 1
          ? [free]
          : scenario === 'changed'
            ? [session('free', 'suspended', { devinVersionOverride: 'normal' })]
            : scenario === 'turn'
              ? [session('free', 'suspended', { latestTurnEndEventId: 'new' })]
              : [free, busy('a'), busy('b')];
    }
    db.enqueue(scope, 'job', 'work');
    assert.equal(
      (await dispatch(cloud, db, who, 'job', { resume: true })).state,
      'queued',
      scenario,
    );
    assert.equal(cloud.sent, 0, scenario);
    assert.equal(cloud.loaded, scenario === 'full' ? 0 : 1);
    db.db.close();
  }
});

test('timeout retains lease; recover never wakes a sleeper or replays a prompt; release preserves idempotence', async () => {
  const db = new Jobs(':memory:');
  const cloud = new FakeCloud([session('free', 'running')]);
  cloud.call = function (method, params) {
    FakeCloud.prototype.call.call(this, method, params);
    throw new Error('timeout');
  };
  db.enqueue(scope, 'job', 'work');
  assert.equal((await dispatch(cloud, db, who, 'job')).state, 'uncertain');
  assert.deepEqual(db.leases(scope), ['free']);
  cloud.rows = [session('free')];
  const count = cloud.loaded;
  await recover(cloud, db, who, 'job');
  assert.equal(cloud.loaded, count);
  cloud.rows = [session('free', 'running')];
  const read = await recover(cloud, db, who, 'job');
  assert.equal(read.answer, 'actual answer');
  assert.equal(read.state, 'uncertain');
  assert.equal(db.release(scope, 'job').state, 'closed');
  assert.equal((await dispatch(cloud, db, who, 'job')).state, 'closed');
  assert.equal(cloud.sent, 1);
  db.db.close();
});

test('after end_turn, failure reading history is recoverable without re-sending and excludes later conversations', async () => {
  const db = new Jobs(':memory:');
  const cloud = new FakeCloud([session('free', 'running')]);
  const load = cloud.load.bind(cloud);
  cloud.load = (item) => {
    if (cloud.sent) throw new Error('disconnected');
    return load(item);
  };
  db.enqueue(scope, 'check', 'request');
  assert.equal((await dispatch(cloud, db, who, 'check')).state, 'uncertain');
  cloud.load = load;
  cloud.history.push(
    ['user_message_chunk', 'other user request'],
    ['agent_message_chunk', 'unrelated output'],
  );
  const done = await recover(cloud, db, who, 'check');
  assert.equal(done.answer, 'actual answer');
  assert.equal(done.state, 'done');
  assert.equal(cloud.sent, 1);
  db.db.close();
});
