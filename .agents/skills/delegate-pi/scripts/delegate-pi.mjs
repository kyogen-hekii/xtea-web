#!/usr/bin/env node
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const efforts = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']);
const defaultRoot = path.join(homedir(), '.pi', 'delegate-pi');
const canonical = (p) => {
  const v = fs.realpathSync(p);
  return process.platform === 'win32' ? v.toLowerCase() : v;
};
const json = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));
const writeJSON = (p, v) => fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n');
const entries = (b) => {
  try {
    return b
      .toString('utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch {
    throw Error('Invalid session JSONL.');
  }
};
function options(argv) {
  const [mode, ...rest] = argv;
  if (!['read', 'write'].includes(mode))
    throw Error(
      'Usage: delegate-pi.mjs <read|write> --model MODEL --effort LEVEL [--resume UUID] [--state-dir ABS] [--heartbeat-seconds N]',
    );
  const o = { mode, 'heartbeat-seconds': '300' },
    seen = new Set();
  for (let i = 0; i < rest.length; i += 2) {
    const key = rest[i]?.slice(2),
      value = rest[i + 1];
    if (
      !rest[i].startsWith('--') ||
      !['model', 'effort', 'resume', 'state-dir', 'heartbeat-seconds'].includes(key) ||
      !value ||
      seen.has(key)
    )
      throw Error('Unknown, duplicate, or missing option value.');
    o[key] = value;
    seen.add(key);
  }
  if (o.model && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(o.model))
    throw Error(
      'Use an exact model ID or provider/model; patterns and thinking suffixes are unsupported.',
    );
  if (o.effort && !efforts.has(o.effort)) throw Error('Unsupported effort.');
  if (o.resume && !uuid.test(o.resume)) throw Error('--resume requires a session UUID.');
  if (o.resume) o.resume = o.resume.toLowerCase();
  if (o['state-dir'] && !path.isAbsolute(o['state-dir']))
    throw Error('--state-dir must be absolute.');
  if (!/^\d+$/.test(o['heartbeat-seconds']) || +o['heartbeat-seconds'] > 86400)
    throw Error('Heartbeat must be 0 through 86400 seconds.');
  return o;
}
function lock(root, name, data) {
  fs.mkdirSync(root, { recursive: true });
  const target = path.join(root, name + '.lock');
  let fd;
  try {
    fd = fs.openSync(target, 'wx');
  } catch (e) {
    if (e.code === 'EEXIST')
      throw Error(`Delegation locked: ${target}. Inspect its owner before removing a stale lock.`);
    throw e;
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, ...data }));
  fs.closeSync(fd);
  return () => fs.unlinkSync(target);
}
function sumUsage(records) {
  const sum = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { total: 0 },
  };
  for (const u of records) {
    for (const [k, v] of Object.entries(u ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v)) sum[k] = (sum[k] ?? 0) + v;
      else if (k === 'cost')
        for (const [ck, cv] of Object.entries(v ?? {}))
          if (typeof cv === 'number' && Number.isFinite(cv))
            sum.cost[ck] = (sum.cost[ck] ?? 0) + cv;
    }
  }
  return sum;
}

// Dependencies are injectable for offline process tests; production always directly spawns pi.
export async function run(argv, task, deps = {}) {
  const emit = deps.emit ?? ((v) => process.stdout.write(JSON.stringify(v) + '\n'));
  const releases = [];
  let sessionId = null,
    sessionPath = null,
    logDir = null,
    code = null,
    signal = null,
    requested = null,
    effective = { model: null, effort: null },
    usage = null;
  let child, heartbeat, stdoutFD, stderrFD;
  let signalHandler;
  const base = () => ({
    session_id: sessionId,
    session_path: sessionPath,
    log_dir: logDir,
    requested,
    effective,
    exit_code: code,
    signal,
    usage,
  });
  try {
    const o = options(argv),
      cwd = canonical(deps.cwd ?? process.cwd());
    if (!task.trim()) throw Error('Task is empty.');
    const root = path.resolve(o['state-dir'] ?? defaultRoot);
    fs.mkdirSync(path.join(root, 'sessions'), { recursive: true });
    logDir = path.join(
      root,
      'turns',
      new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID(),
    );
    fs.mkdirSync(logDir, { recursive: true });
    writeJSON(path.join(logDir, 'request.json'), { cwd, ...o, task });
    stdoutFD = fs.openSync(path.join(logDir, 'stdout.jsonl'), 'wx');
    stderrFD = fs.openSync(path.join(logDir, 'stderr.log'), 'wx');
    const lockRoot = deps.lockRoot ?? path.join(defaultRoot, 'locks');
    releases.push(
      lock(lockRoot, 'cwd-' + createHash('sha256').update(cwd).digest('hex'), {
        cwd,
        log_dir: logDir,
      }),
    );
    let before = Buffer.alloc(0),
      metadata;
    if (o.resume) {
      releases.push(lock(lockRoot, 'session-' + o.resume, { cwd, log_dir: logDir }));
      try {
        metadata = json(path.join(root, 'sessions', o.resume + '.json'));
      } catch {
        throw Error('Resume metadata missing or invalid; refusing to create a new conversation.');
      }
      if (
        metadata.session_id !== o.resume ||
        metadata.cwd !== cwd ||
        !path.isAbsolute(metadata.session_path ?? '')
      )
        throw Error('Resume metadata session/cwd mismatch.');
      sessionPath = metadata.session_path;
      try {
        before = fs.readFileSync(sessionPath);
      } catch {
        throw Error('Resume session file missing; refusing to create a new conversation.');
      }
      const header = entries(before)[0];
      if (header?.type !== 'session' || header.id !== o.resume || canonical(header.cwd) !== cwd)
        throw Error('Resume session header/cwd mismatch.');
    } else sessionPath = path.join(logDir, 'session.jsonl');
    const model = o.model ?? metadata?.model,
      effort = o.effort ?? metadata?.effort;
    if (!model || !effort) throw Error('New sessions require explicit --model and --effort.');
    requested = { model, effort };
    const prompt = `You are a delegated coding worker. Complete only the bounded task below. Do not delegate recursively unless this task expressly assigns you coordination and authorizes specific child workers. Respect repository instructions and scope. Report result, changes/findings, verification and concrete blockers concisely.\n${o.mode === 'read' ? 'READ mode: inspect/review only; do not change files. Your available tools are restricted, not an OS sandbox.' : 'WRITE mode: implement requested changes and run relevant checks.'}\nIf blocked, return useful partial findings and the blocker without repeated retries.\n\nTASK\n${task.trim()}`;
    fs.writeFileSync(path.join(logDir, 'prompt.txt'), prompt);
    const args = [
      '-p',
      '--mode',
      'json',
      '--session',
      sessionPath,
      '--model',
      model,
      '--thinking',
      effort,
      '--no-extensions',
      '--no-skills',
      '--no-prompt-templates',
      '--no-themes',
      '--tools',
      o.mode === 'read'
        ? 'read,grep,find,ls'
        : `read,grep,find,ls,${process.platform === 'win32' ? 'powershell' : 'bash'},edit,write`,
    ];
    writeJSON(path.join(logDir, 'invocation.json'), {
      cwd,
      executable: process.platform === 'win32' ? 'pi.exe' : 'pi',
      args,
      requested,
    });
    child = (deps.spawn ?? spawn)(process.platform === 'win32' ? 'pi.exe' : 'pi', args, {
      cwd,
      shell: false,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let failure = null,
      ended = false,
      final = null,
      accepted = false,
      processExited = false;
    let lastEvent = Date.now();
    const started = lastEvent;
    const streamUsage = [];
    const fail = (message) => {
      failure ??= message;
    };
    const checkModel = (m) => {
      const actual = `${m.provider}/${m.model}`;
      effective.model = actual;
      if (model !== m.model && model !== actual) fail('Pi returned an unexpected model.');
      if (efforts.has(m.providerThinkingLevel)) {
        effective.effort = m.providerThinkingLevel;
        if (m.providerThinkingLevel !== effort)
          fail('Pi returned an unexpected thinking level (possible clamp).');
      }
    };
    child.stdout.on('data', (b) => fs.writeSync(stdoutFD, b));
    child.stderr.on('data', (b) => fs.writeSync(stderrFD, b));
    child.stdin.on('error', () => fail('Failed to send the complete task to pi.'));
    child.on('error', () => fail('Failed to start pi; verify the executable is on PATH.'));
    child.on('exit', () => {
      processExited = true;
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      if (!line.trim()) return;
      try {
        const e = JSON.parse(line);
        lastEvent = Date.now();
        if (!e || typeof e !== 'object') throw Error('Invalid event');
        if (e.type === 'session') {
          if (
            accepted ||
            !uuid.test(e.id ?? '') ||
            canonical(e.cwd) !== cwd ||
            (o.resume && e.id !== o.resume)
          ) {
            fail('Pi session header mismatch.');
            child.kill();
            return;
          }
          sessionId = e.id;
          writeJSON(path.join(root, 'sessions', sessionId + '.json'), {
            session_id: sessionId,
            session_path: sessionPath,
            cwd,
            model,
            effort,
          });
          accepted = true;
          emit({ type: 'accepted', ...base() });
        } else if (e.type === 'agent_start') {
          ended = false;
          final = null;
        } else if (e.type === 'message_end' && e.message?.role === 'assistant') {
          checkModel(e.message);
          streamUsage.push(e.message.usage);
          if (['error', 'aborted'].includes(e.message.stopReason))
            fail('Pi returned an error or aborted assistant message.');
          final = e.message;
        } else if (e.type === 'agent_end') {
          ended = true;
          // Only the last message in this turn may be a final answer, never replayed history.
          const last = e.messages?.at(-1);
          if (
            !final ||
            last?.role !== 'assistant' ||
            JSON.stringify(last) !== JSON.stringify(final)
          )
            fail('Pi agent_end did not confirm the terminal assistant message.');
        } else if (e.type === 'error' || e.type === 'abort')
          fail('Pi emitted a failed execution event.');
      } catch {
        fail('Pi returned invalid JSONL or session metadata.');
      }
    });
    if (+o['heartbeat-seconds'])
      heartbeat = setInterval(
        () =>
          emit({
            type: 'status',
            session_id: sessionId,
            log_dir: logDir,
            state: processExited
              ? 'closing_streams'
              : failure
                ? 'failed_waiting_exit'
                : ended
                  ? 'finishing'
                  : 'running',
            elapsed_seconds: Math.floor((Date.now() - started) / 1000),
            idle_seconds: Math.floor((Date.now() - lastEvent) / 1000),
          }),
        +o['heartbeat-seconds'] * 1000,
      );
    signalHandler = () => {
      fail('Delegation interrupted.');
      child.kill();
    };
    process.on('SIGINT', signalHandler);
    process.on('SIGTERM', signalHandler);
    const closed = new Promise((resolve) =>
      child.once('close', (c, s) => {
        code = c;
        signal = s;
        resolve();
      }),
    );
    child.stdin.end(prompt);
    await closed;
    usage = {
      source: 'stream',
      assistant: sumUsage(streamUsage),
      compaction: sumUsage([]),
      other: sumUsage([]),
      total: sumUsage(streamUsage),
    };
    try {
      const saved = fs.readFileSync(sessionPath);
      if (saved.length < before.length || !saved.subarray(0, before.length).equals(before))
        throw Error('Session history was unexpectedly rewritten.');
      const all = entries(saved),
        fresh = entries(saved.subarray(before.length));
      if (all[0]?.id !== sessionId || all[0]?.type !== 'session' || canonical(all[0].cwd) !== cwd)
        throw Error('Persisted session header mismatch.');
      const level = all.filter((e) => e.type === 'thinking_level_change').at(-1)?.thinkingLevel;
      if (level) {
        effective.effort = level;
        if (level !== effort)
          fail('Persisted thinking level differs from requested effort (possible clamp).');
      }
      const persistedFinal = fresh
        .filter((e) => e.type === 'message' && e.message?.role === 'assistant')
        .at(-1)?.message;
      if (!persistedFinal || JSON.stringify(persistedFinal) !== JSON.stringify(final))
        fail('Terminal answer was not confirmed in the persisted session.');
      const assistant = fresh
        .filter((e) => e.type === 'message' && e.message?.role === 'assistant')
        .map((e) => e.message.usage);
      const compaction = fresh.filter((e) => e.type === 'compaction').map((e) => e.usage);
      const other = fresh
        .filter((e) => ['usage', 'branch_summary'].includes(e.type))
        .map((e) => e.usage)
        .concat(
          fresh
            .filter((e) => e.type === 'message' && e.message?.role === 'toolResult')
            .map((e) => e.message.usage),
        );
      usage = {
        source: 'session_delta',
        assistant: sumUsage(assistant),
        compaction: sumUsage(compaction),
        other: sumUsage(other),
        total: sumUsage([...assistant, ...compaction, ...other]),
      };
    } catch (e) {
      fail(`Cannot validate persisted session: ${e.message}`);
    }
    if (code !== 0) fail(`Pi exited with code ${code ?? 'null'}${signal ? ` (${signal})` : ''}.`);
    const answer = final?.content
      ?.filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('\n')
      .trim();
    if (
      !accepted ||
      !ended ||
      final?.stopReason !== 'stop' ||
      final?.content?.some((b) => b.type === 'toolCall') ||
      !answer
    )
      fail('Pi did not return a completed terminal answer.');
    if (failure) throw Error(failure);
    const result = { type: 'result', ...base(), result: answer };
    writeJSON(path.join(logDir, 'result.json'), result);
    emit(result);
    return 0;
  } catch (e) {
    const result = { type: 'error', ...base(), error: e.message };
    if (logDir) writeJSON(path.join(logDir, 'result.json'), result);
    emit(result);
    return code > 0 ? code : 1;
  } finally {
    clearInterval(heartbeat);
    if (signalHandler) {
      process.off('SIGINT', signalHandler);
      process.off('SIGTERM', signalHandler);
    }
    if (stdoutFD !== undefined) fs.closeSync(stdoutFD);
    if (stderrFD !== undefined) fs.closeSync(stderrFD);
    for (const release of releases.reverse()) release();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  let task = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) task += chunk;
  process.exitCode = await run(process.argv.slice(2), task);
}
