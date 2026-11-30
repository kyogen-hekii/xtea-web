#!/usr/bin/env node
import { mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { Cloud, executable, identity } from './cloud.mjs';
import { Jobs, dispatch, inventory, publicJob, scopeOf, recover } from './worker.mjs';

const help = [
  'devin-free list',
  'devin-free enqueue TASK_ID [--session SESSION_ID] [--file UTF8_FILE]',
  'devin-free run TASK_ID [--session SESSION_ID] [--file UTF8_FILE] [--resume-free] [--timeout-minutes N]',
  'devin-free next [--resume-free] [--timeout-minutes N]',
  'devin-free result TASK_ID',
  'devin-free recover TASK_ID',
  'devin-free release TASK_ID',
  'Use node devin-free.mjs COMMAND. Task text comes from UTF-8 stdin or --file.',
  'run enqueues and attempts dispatch once; next tries one queued task. No schedule is installed.',
  '--resume-free opts into loading and waking an eligible sleeping Teams Free session.',
  'result reads the journal; recover reads an awake Free session. Neither sends a prompt.',
  'release closes an unresolved local reservation after manual reconciliation.',
].join('\n');

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      help: { type: 'boolean' },
      session: { type: 'string' },
      file: { type: 'string' },
      'resume-free': { type: 'boolean' },
      'timeout-minutes': { type: 'string' },
    },
  });
  const [command, id] = positionals;
  if (values.help || command === 'help' || !command) {
    console.log(help);
    return;
  }
  const commands = ['list', 'enqueue', 'run', 'next', 'result', 'recover', 'release'];
  if (!commands.includes(command)) throw new Error('Unknown command. See --help.');
  const needId = !['list', 'next'].includes(command);
  if (positionals.length !== (needId ? 2 : 1) || (needId && !/^[\w][\w.-]{0,127}$/.test(id))) {
    throw new Error('Invalid command arguments or task ID. See --help.');
  }
  const takesText = ['run', 'enqueue'].includes(command);
  const sends = ['run', 'next'].includes(command);
  if (
    (!takesText && (values.session !== undefined || values.file !== undefined)) ||
    (!sends && (values['resume-free'] || values['timeout-minutes'] !== undefined))
  ) {
    throw new Error('Option is not supported by this command.');
  }
  if (values.session !== undefined && !/^devin-[a-zA-Z0-9_-]+$/.test(values.session))
    throw new Error('Use the full session ID from list.');
  const minutes = Number(values['timeout-minutes'] ?? 60);
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440)
    throw new Error('Timeout must be 1–1440 minutes.');
  const opts = { resume: values['resume-free'] === true, timeout: minutes * 60_000 };
  const bin = executable();
  const who = await identity(bin);
  const scope = scopeOf(who);
  const base =
    process.platform === 'win32'
      ? process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
      : process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state');
  const dir = join(base, 'devin-free-worker');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const jobs = new Jobs(join(dir, 'jobs.sqlite'));
  let cloud;
  try {
    let job, output;
    if (takesText) {
      if (!values.file && process.stdin.isTTY)
        throw new Error('Provide --file or pipe a task on stdin.');
      const prompt = readFileSync(values.file ?? 0, 'utf8')
        .replace(/^\uFEFF/, '')
        .trim();
      job = jobs.enqueue(scope, id, prompt, values.session ?? null);
    }
    if (command === 'enqueue' || (command === 'run' && job.state !== 'queued'))
      output = publicJob(job);
    else if (command === 'release') output = publicJob(jobs.release(scope, id));
    else if (command === 'result') {
      const existing = jobs.get(scope, id);
      if (!existing) throw new Error('Unknown task.');
      output = publicJob(existing);
    } else {
      cloud = new Cloud(bin);
      await cloud.initialize();
      if (command === 'list')
        output = { sessions: inventory(await cloud.list(), who, jobs.leases(scope)) };
      else if (command === 'recover') output = await recover(cloud, jobs, who, id);
      else output = await dispatch(cloud, jobs, who, id, opts);
    }
    console.log(JSON.stringify(output, null, 2));
    if (output.state === 'uncertain') process.exitCode = 3;
    else if (sends && output.state === 'queued') process.exitCode = 2;
  } finally {
    cloud?.close();
    jobs.db.close();
  }
}
main().catch((e) => {
  console.error(JSON.stringify({ error: e.message }));
  process.exitCode = 1;
});
