#!/usr/bin/env node
// Project routing only. delegate-pi owns process/session validation and raw logs.
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const trees = path.resolve(repo, '../../worktrees/xtea-web');
const root = path.join(trees, '.orchestration');
const wrapper = path.join(repo, '.agents/skills/delegate-pi/scripts/delegate-pi.mjs');
const planFile = path.join(root, 'run-plan.json');
const emit = (value) => process.stdout.write(JSON.stringify(value) + '\n');
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};
const save = (file, value) => {
  const temp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n');
  fs.renameSync(temp, file);
};
const targets = {
  e09: { cwd: path.join(trees, 'e09-script-syntax'), task: 'docs/orchestration/e09-restart.md' },
  m09: { cwd: path.join(trees, 'm09-key-metadata'), task: 'docs/orchestration/m09-restart.md' },
};

function runPlan() {
  if (!fs.existsSync(planFile)) return null;
  const plan = read(planFile);
  if (!plan.control_id || !Array.isArray(plan.allowed_tasks) || !plan.instruction)
    throw Error(`Invalid run plan: ${planFile}`);
  return plan;
}

function enforcePlan(taskId) {
  const plan = runPlan();
  if (!plan) return;
  if (
    plan.acknowledged?.control_id !== plan.control_id ||
    plan.acknowledged?.session_id !== plan.coordinator_session_id
  ) {
    throw Error(
      `USER INSTRUCTION CHANGED (${plan.control_id}). ${plan.instruction} Read ${planFile}, then explicitly acknowledge with: node tools/xtea-agents.mjs acknowledge-plan ${plan.control_id} ${plan.coordinator_session_id}. No new delegation has started. After acknowledging, continue only the permitted review/fix work.`,
    );
  }
  if (plan.mode === 'batch' && !plan.allowed_tasks.includes(taskId))
    throw Error(`Task ${taskId} is outside the current batch. ${plan.instruction}`);
}

// Two implementation slots across concurrent invocations, independent of model.
function claim(file) {
  const token = randomUUID();
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' });
    return () => {
      if (fs.existsSync(file) && read(file).token === token) fs.unlinkSync(file);
    };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    // A dead parent may have live pi/tool descendants; never reclaim by PID alone.
    return null;
  }
}

async function run(kind, taskId, taskFile) {
  if (kind !== 'coordinator') enforcePlan(taskId);
  const target = targets[taskId];
  if (kind !== 'coordinator' && !target) throw Error('Task must be e09 or m09.');
  const mode = kind === 'review' ? 'read' : 'write';
  const model =
    kind === 'review'
      ? 'openai-codex/gpt-6-astra'
      : kind === 'worker'
        ? 'zai/glm-5.3-flash'
        : 'openai-codex/gpt-6-sol';
  const effort =
    kind === 'review' ? 'low' : kind === 'assist' ? 'high' : kind === 'worker' ? 'max' : 'xhigh';
  const job = kind === 'coordinator' ? kind : `${kind}-${taskId}`;
  const cwd = kind === 'coordinator' ? repo : target.cwd;
  const defaultTask = kind === 'coordinator' ? 'docs/handoff/orchestrator-prompt.md' : target.task;
  if ((kind === 'review' || kind === 'assist') && !taskFile)
    throw Error(`${kind} requires --task-file with a bounded request.`);
  const promptPath = path.resolve(repo, taskFile ?? defaultTask);
  let prompt = fs.readFileSync(promptPath, 'utf8');
  const plan = runPlan();
  if (kind === 'coordinator' && plan)
    prompt += `\n\nCURRENT USER RUN PLAN (${plan.control_id}):\n${plan.instruction}\nRead ${planFile} and acknowledge it before delegating. This overrides older continuous-run instructions.`;
  if (!prompt.trim()) throw Error('Task is empty.');
  fs.mkdirSync(root, { recursive: true });
  const releaseJob = claim(path.join(root, `${job}.lock`));
  if (!releaseJob) throw Error(`Job already active: ${job}`);
  let releaseSlot;
  try {
    if (kind === 'worker' || kind === 'assist') {
      releaseSlot =
        claim(path.join(root, 'implementation-1.lock')) ??
        claim(path.join(root, 'implementation-2.lock'));
      if (!releaseSlot) throw Error('Both implementation slots are occupied. Wait for completion.');
    }
    const stateFile = path.join(root, `${job}.json`);
    const previous = fs.existsSync(stateFile) ? read(stateFile) : {};
    const state = {
      job,
      cwd,
      model,
      effort,
      state: 'starting',
      pid: process.pid,
      started: new Date().toISOString(),
      session_id: previous.session_id ?? null,
    };
    save(stateFile, state);
    const args = [
      wrapper,
      mode,
      '--model',
      model,
      '--effort',
      effort,
      '--state-dir',
      path.join(root, 'delegations'),
      '--heartbeat-seconds',
      '300',
    ];
    if (state.session_id) args.push('--resume', state.session_id);
    const child = spawn(process.execPath, args, {
      cwd,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    let final;
    let protocolError;
    const onSignal = () => child.kill('SIGTERM');
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
    lines.on('line', (line) => {
      try {
        const record = JSON.parse(line);
        if (record.session_id) state.session_id = record.session_id;
        if (record.session_path) state.session_path = record.session_path;
        if (record.log_dir) state.log_dir = record.log_dir;
        if (record.type === 'accepted') state.state = 'running';
        if (
          record.type === 'result' ||
          record.type === 'error' ||
          'result' in record ||
          'error' in record
        ) {
          final = record;
          state.result = record;
          state.state = record.error ? 'failed' : 'completed';
        }
        save(stateFile, state);
        emit({ job, ...record });
      } catch (error) {
        protocolError = error.message;
      }
    });
    child.stderr.on('data', (chunk) => process.stderr.write(chunk));
    child.stdin.on('error', () => {});
    child.stdin.end(prompt);
    const code = await new Promise((resolve) => {
      child.once('error', (error) => {
        protocolError = error.message;
      });
      child.once('close', (value) => resolve(value ?? 1));
    });
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    state.ended = new Date().toISOString();
    state.exit_code = code;
    if (code !== 0 || !final || final.error || protocolError) {
      state.state = 'failed';
      state.error = protocolError ?? final?.error ?? 'Child exited without a successful result.';
      save(stateFile, state);
      throw Error(`${job}: ${state.error}; state: ${stateFile}`);
    }
    save(stateFile, state);
    return { job, session_id: state.session_id, log_dir: state.log_dir, exit_code: code };
  } finally {
    releaseSlot?.();
    releaseJob();
  }
}

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'acknowledge-plan' && rest.length === 2) {
    const plan = runPlan();
    const coordinator = read(path.join(root, 'coordinator.json'));
    if (
      !plan ||
      rest[0] !== plan.control_id ||
      rest[1] !== plan.coordinator_session_id ||
      rest[1] !== coordinator.session_id
    )
      throw Error('Plan or coordinator identity mismatch.');
    plan.acknowledged = {
      control_id: plan.control_id,
      session_id: rest[1],
      at: new Date().toISOString(),
    };
    save(planFile, plan);
    emit({
      type: 'plan_acknowledged',
      control_id: plan.control_id,
      session_id: rest[1],
      mode: plan.mode,
      stop_after: plan.stop_after,
      instruction: plan.instruction,
    });
  } else if (command === 'status' && rest.length === 0) {
    const jobs = fs.existsSync(root)
      ? fs
          .readdirSync(root)
          .filter((name) => name.endsWith('.json'))
          .map((name) => {
            const value = read(path.join(root, name));
            return {
              job: value.job,
              model: value.model,
              effort: value.effort,
              state: value.state,
              process_alive: Number.isInteger(value.pid) && alive(value.pid),
              session_id: value.session_id,
              started: value.started,
              ended: value.ended,
              log_dir: value.log_dir,
              exit_code: value.exit_code,
            };
          })
      : [];
    emit({ worktree_root: trees, run_plan: runPlan(), jobs });
  } else if (command === 'pair' && rest.length === 0) {
    // Waiting occurs in Node, with no model calls. One completion does not abandon the other child.
    const results = await Promise.allSettled([run('worker', 'e09'), run('worker', 'm09')]);
    emit({
      type: 'pair_completed',
      results: results.map((r) =>
        r.status === 'fulfilled' ? r.value : { error: r.reason.message },
      ),
    });
    if (results.some((r) => r.status === 'rejected')) process.exitCode = 1;
  } else if (['worker', 'review', 'assist', 'coordinator'].includes(command)) {
    const taskId = command === 'coordinator' ? null : rest.shift();
    if (rest.length && (rest.length !== 2 || rest[0] !== '--task-file'))
      throw Error('Expected --task-file PATH.');
    await run(command, taskId, rest[1]);
  } else {
    throw Error(
      'Usage: node tools/xtea-agents.mjs status | pair | coordinator [--task-file PATH] | worker|review|assist e09|m09 [--task-file PATH]',
    );
  }
} catch (error) {
  emit({ type: 'error', error: error.message });
  process.exitCode = 1;
}
