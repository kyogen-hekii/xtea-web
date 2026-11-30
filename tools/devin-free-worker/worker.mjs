import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

export const FREE = 'devin-free-for-teams';
const get = (row, name) => row?._meta?.['cognition.ai/' + name];
const terminal = new Set(['suspended', 'exit', 'error']);
const activeJobs = "('loading','sent','uncertain')";
export const scopeOf = (who) => JSON.stringify([who.organization, who.user]);

function owned(row, who) {
  return get(row, 'orgId') === who.organization && get(row, 'creatorUserId') === who.user;
}

export function modeOf(row) {
  return get(row, 'devinVersionOverride');
}

export function eligible(row, who, resume, now = Date.now()) {
  if (
    !owned(row, who) ||
    modeOf(row) !== FREE ||
    typeof row.cwd !== 'string' ||
    get(row, 'isArchived') !== false ||
    get(row, 'readonly') !== false ||
    get(row, 'writeCappedByPolicy') !== false ||
    get(row, 'pendingRequest') !== null ||
    get(row, 'inputDisabledReason') !== null
  )
    return false;
  const state = get(row, 'sessionStatus');
  const detail = get(row, 'statusEnum');
  if (state === 'running') return detail === 'finished' || detail === 'blocked';
  return (
    resume &&
    state === 'suspended' &&
    detail === 'finished' &&
    get(row, 'statusReason') === 'user_inactivity' &&
    Date.parse(get(row, 'resumeExpiresAt')) > now
  );
}

function choose(rows, who, leases, { resume = false, session } = {}) {
  const held = new Set(leases);
  const busy = new Set(held);
  for (const row of rows) {
    // Missing attribution or lifecycle must not create apparent spare capacity.
    const org = get(row, 'orgId');
    const user = get(row, 'creatorUserId');
    if (
      (!org || org === who.organization) &&
      (!user || user === who.user) &&
      !terminal.has(get(row, 'sessionStatus'))
    )
      busy.add(row.sessionId);
  }
  return rows
    .filter(
      (row) =>
        (!session || row.sessionId === session) &&
        !held.has(row.sessionId) &&
        eligible(row, who, resume) &&
        new Set([...busy, row.sessionId]).size <= 2,
    )
    .sort(
      (a, b) =>
        Number(get(b, 'sessionStatus') === 'running') -
          Number(get(a, 'sessionStatus') === 'running') || a.sessionId.localeCompare(b.sessionId),
    )[0];
}

export function inventory(rows, who, leases) {
  return rows
    .filter((r) => owned(r, who) && modeOf(r) === FREE)
    .map((r) => ({
      session: r.sessionId,
      title: r.title,
      mode: FREE,
      state: get(r, 'sessionStatus'),
      detail: get(r, 'statusEnum'),
      reason: get(r, 'statusReason'),
      ready: !!choose(rows, who, leases, { session: r.sessionId }),
      readyWithResume: !!choose(rows, who, leases, { session: r.sessionId, resume: true }),
    }));
}

export class Jobs {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec('PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL');
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS jobs (scope TEXT NOT NULL, job TEXT NOT NULL, prompt TEXT NOT NULL, digest TEXT NOT NULL, marker TEXT NOT NULL, state TEXT NOT NULL, pin TEXT, session TEXT, pid INTEGER, ended INTEGER NOT NULL DEFAULT 0, answer TEXT, detail TEXT, PRIMARY KEY(scope,job))',
    );
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      this.db.exec('COMMIT');
      return value;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }

  get(scope, id) {
    return this.db.prepare('SELECT * FROM jobs WHERE scope=? AND job=?').get(scope, id);
  }

  enqueue(scope, id, prompt, pin = null) {
    if (!prompt.trim()) throw new Error('A UTF-8 task on stdin is required.');
    const digest = createHash('sha256').update(prompt).digest('hex');
    this.db
      .prepare(
        "INSERT INTO jobs(scope,job,prompt,digest,marker,pin,state) VALUES(?,?,?,?,?,?,'queued') ON CONFLICT(scope,job) DO NOTHING",
      )
      .run(scope, id, prompt, digest, randomUUID(), pin);
    const row = this.get(scope, id);
    if (row.digest !== digest || row.pin !== pin)
      throw new Error('This task ID already has different input or target.');
    return row;
  }

  leases(scope, except = '') {
    return this.db
      .prepare('SELECT session FROM jobs WHERE scope=? AND job<>? AND state IN ' + activeJobs)
      .all(scope, except)
      .map((x) => x.session);
  }

  take(who, rows, id, opts) {
    const scope = scopeOf(who);
    return this.transaction(() => {
      const queue = id
        ? [this.get(scope, id)].filter(Boolean)
        : this.db
            .prepare("SELECT * FROM jobs WHERE scope=? AND state='queued' ORDER BY rowid")
            .iterate(scope);
      const leases = this.leases(scope);
      let first;
      for (const job of queue) {
        first ??= job;
        if (job.state !== 'queued') return { job };
        const item = choose(rows, who, leases, { ...opts, session: job.pin });
        if (!item) continue;
        this.db
          .prepare(
            "UPDATE jobs SET session=?, pid=?, state='loading',detail=NULL WHERE scope=? AND job=?",
          )
          .run(item.sessionId, process.pid, scope, job.job);
        return { job: this.get(scope, job.job), item };
      }
      return { job: first };
    });
  }

  set(job, state, answer = null, detail = null) {
    this.db
      .prepare(
        "UPDATE jobs SET state=?, answer=?, detail=?, pid=NULL, session=CASE WHEN ?='queued' THEN NULL ELSE session END WHERE scope=? AND job=?",
      )
      .run(state, answer, detail, state, job.scope, job.job);
  }

  markSent(who, job, rows, opts) {
    return this.transaction(() => {
      const live = this.get(job.scope, job.job);
      if (live?.state !== 'loading' || live.pid !== process.pid)
        throw new Error('Lost local reservation.');
      if (!choose(rows, who, this.leases(job.scope, job.job), { ...opts, session: job.session })) {
        throw new Error('Free eligibility, capacity or availability changed before send.');
      }
      this.db
        .prepare("UPDATE jobs SET state='sent' WHERE scope=? AND job=?")
        .run(job.scope, job.job);
    });
  }

  release(scope, id) {
    return this.transaction(() => {
      const row = this.get(scope, id);
      if (!row) throw new Error('Unknown task.');
      if (!['loading', 'sent', 'uncertain'].includes(row.state)) return row;
      assertStopped(row);
      this.set(row, 'closed', row.answer, 'Manually closed locally. Remote work may still exist.');
      return this.get(scope, id);
    });
  }
}

function assertStopped(job) {
  if (!job.pid) return;
  try {
    process.kill(job.pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return;
    throw error;
  }
  throw new Error('Worker process still active.');
}

export function publicJob(job) {
  return job
    ? {
        job: job.job,
        state: job.state,
        session: job.session,
        answer: job.answer,
        detail: job.detail,
      }
    : { state: 'empty' };
}

function taskMessage(job) {
  return (
    '[task ' +
    job.marker +
    ']\nWork only in this existing Teams Free session. Keep its mode unchanged. Do not start other sessions, bots, or paid services.\n\n' +
    job.prompt
  );
}

function transcript(expected) {
  let ours = false,
    found = false,
    pendingUser = '',
    answer = '';
  return {
    update({ update: u }) {
      if (u.sessionUpdate === 'user_message_chunk') {
        if (u.content?.type !== 'text') {
          ours = false;
          pendingUser = '';
          return;
        }
        if (ours || !expected.startsWith(pendingUser + u.content.text)) pendingUser = '';
        pendingUser += u.content.text;
        ours = pendingUser === expected;
        if (ours) found = true;
      } else if (u.sessionUpdate === 'agent_message_chunk') {
        pendingUser = '';
        if (ours && u.content?.type === 'text') answer += u.content.text;
      } else if (u.sessionUpdate === 'agent_thought_chunk' || u.sessionUpdate === 'tool_call') {
        pendingUser = '';
      }
    },
    answer: () => (found ? answer.trim() : ''),
  };
}

async function replay(cloud, row, expected) {
  const log = transcript(expected);
  cloud.onUpdate = (u) => {
    if (u.sessionId === row.sessionId) log.update(u);
  };
  let loaded;
  try {
    loaded = await cloud.load(row);
  } finally {
    cloud.onUpdate = () => {};
  }
  if (loaded.configOptions?.find((x) => x.id === 'devin_version')?.currentValue !== FREE) {
    throw new Error('Loaded session did not confirm the Teams Free configuration.');
  }
  return log.answer();
}

export async function dispatch(cloud, jobs, who, id, opts = {}) {
  const { job, item } = jobs.take(who, await cloud.list(), id, opts);
  if (!item) {
    const result = publicJob(job);
    if (result.state === 'queued')
      result.detail ??= 'Waiting for an eligible, unreserved Teams Free session.';
    return result;
  }
  const message = taskMessage(job);
  let sent = false;
  try {
    await replay(cloud, item, message);
    const fresh = await cloud.list();
    const selected = fresh.find((r) => r.sessionId === item.sessionId);
    if (get(selected, 'latestTurnEndEventId') !== get(item, 'latestTurnEndEventId'))
      throw new Error('Another turn changed the session.');
    jobs.markSent(who, job, fresh, opts);
    sent = true;
    const result = await cloud.call(
      'session/prompt',
      {
        sessionId: item.sessionId,
        prompt: [{ type: 'text', text: message }],
      },
      opts.timeout ?? 3_600_000,
    );
    if (result.stopReason !== 'end_turn')
      throw new Error('Turn stopped: ' + String(result.stopReason));
    jobs.db.prepare('UPDATE jobs SET ended=1 WHERE scope=? AND job=?').run(job.scope, job.job);

    // Live ACP can emit end_turn before delivering the final answer. Read the exact turn from history.
    const after = (await cloud.list()).find((r) => r.sessionId === item.sessionId);
    if (!owned(after, who) || modeOf(after) !== FREE || get(after, 'sessionStatus') !== 'running') {
      throw new Error('Cannot read back the result without risking another wake.');
    }
    const answer = await replay(cloud, after, message);
    if (!answer) throw new Error('No answer for the submitted task in session history.');
    jobs.set(job, 'done', answer);
  } catch (e) {
    jobs.set(job, sent ? 'uncertain' : 'queued', null, e.message);
  }
  return publicJob(jobs.get(job.scope, job.job));
}

export async function recover(cloud, jobs, who, id) {
  const scope = scopeOf(who);
  const job = jobs.get(scope, id);
  if (!job) throw new Error('Unknown task.');
  if (!['sent', 'uncertain'].includes(job.state)) return publicJob(job);
  assertStopped(job);
  const row = (await cloud.list()).find((x) => x.sessionId === job.session);
  if (
    !owned(row, who) ||
    modeOf(row) !== FREE ||
    get(row, 'sessionStatus') !== 'running' ||
    !['finished', 'blocked'].includes(get(row, 'statusEnum'))
  ) {
    return { ...publicJob(job), detail: 'Read-back requires an awake, settled Free session.' };
  }
  const answer = await replay(cloud, row, taskMessage(job));
  if (answer)
    jobs.transaction(() => {
      const latest = jobs.get(scope, id);
      if (latest.state !== job.state) return;
      jobs.set(
        job,
        job.ended ? 'done' : 'uncertain',
        answer,
        job.ended ? null : 'History recovered; original end_turn was not observed.',
      );
    });
  return publicJob(jobs.get(scope, id));
}
