import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('./devin-free.mjs', import.meta.url));

// An isolated CLI substitute runs real ACP over pipes and never opens a network connection.
async function mockAcp() {
  const { appendFileSync, existsSync, readFileSync } = await import('node:fs');
  const { createInterface } = await import('node:readline');
  const out = (o) => console.log(JSON.stringify({ jsonrpc: '2.0', ...o }));
  const sid = 'devin-example';
  for await (const l of createInterface({ input: process.stdin })) {
    const r = JSON.parse(l);
    appendFileSync('calls', r.method + '\n');
    const reply = (result) => out({ id: r.id, result });
    switch (r.method) {
      case 'initialize':
        reply({
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, sessionCapabilities: { list: {} } },
        });
        break;
      case 'session/list': {
        if (!r.params.cursor) {
          reply({ sessions: [], nextCursor: 'second' });
          break;
        }
        const ran = existsSync('sent');
        const m = {
          orgId: 'org',
          creatorUserId: 'user',
          devinVersionOverride: 'devin-free-for-teams',
          isArchived: false,
          readonly: false,
          writeCappedByPolicy: false,
          pendingRequest: null,
          inputDisabledReason: null,
          sessionStatus: ran ? 'running' : 'suspended',
          statusEnum: ran ? 'blocked' : 'finished',
          statusReason: 'user_inactivity',
          resumeExpiresAt: '2100-01-01',
        };
        reply({
          sessions: [
            {
              sessionId: sid,
              cwd: '',
              title: 'fixture',
              _meta: Object.fromEntries(
                Object.entries(m).map(([k, v]) => ['cognition.ai/' + k, v]),
              ),
            },
          ],
        });
        break;
      }
      case 'session/load': {
        if (!r.params.cwd || r.params.sessionId !== sid) throw new Error('invalid load');
        const update = (sessionUpdate, text) =>
          out({
            method: 'session/update',
            params: { sessionId: sid, update: { sessionUpdate, content: { type: 'text', text } } },
          });
        if (existsSync('sent')) {
          update('user_message_chunk', readFileSync('sent', 'utf8'));
          update('agent_message_chunk', '調査結果');
        }
        reply({ configOptions: [{ id: 'devin_version', currentValue: 'devin-free-for-teams' }] });
        break;
      }
      case 'session/prompt':
        if (existsSync('sent')) throw new Error('duplicate prompt');
        appendFileSync('sent', r.params.prompt[0].text);
        reply({ stopReason: 'end_turn' });
        break;
      default:
        throw new Error('unexpected RPC ' + r.method);
    }
  }
}

test('CLI discovers, queues, dispatches, reads history and survives separate process invocations', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'devin-free-cli-'));
  try {
    writeFileSync(join(dir, 'auth'), "console.log('User ID: user')");
    writeFileSync(join(dir, 'cloud'), "console.log(JSON.stringify({org_id:'org'}))");
    writeFileSync(join(dir, 'acp'), '(' + mockAcp.toString() + ')()');
    writeFileSync(join(dir, 'task.txt'), '確認用の依頼', 'utf8');
    const options = {
      cwd: dir,
      env: {
        ...process.env,
        DEVIN_FREE_EXECUTABLE: process.execPath,
        LOCALAPPDATA: dir,
        XDG_STATE_HOME: dir,
      },
      windowsHide: true,
      timeout: 20000,
    };
    const invoke = async (args) =>
      JSON.parse((await exec(process.execPath, [cli, ...args], options)).stdout);
    const { sessions } = await invoke(['list']);
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].ready, false);
    assert.equal(sessions[0].readyWithResume, true);
    await assert.rejects(
      invoke(['run', 'probe', '--file', 'task.txt']),
      (e) => e.code === 2 && JSON.parse(e.stdout).state === 'queued',
    );
    assert.equal((await invoke(['result', 'probe'])).state, 'queued');
    const res = await invoke(['next', '--resume-free']);
    assert.equal(res.session, 'devin-example');
    assert.equal(res.answer, '調査結果');
    assert.deepEqual(await invoke(['result', 'probe']), res);
    assert.deepEqual(await invoke(['run', 'probe', '--file', 'task.txt', '--resume-free']), res);
    assert.equal((await invoke(['next'])).state, 'empty');
    const calls = readFileSync(join(dir, 'calls'), 'utf8').split('\n');
    assert.equal(calls.filter((x) => x === 'session/prompt').length, 1);
    assert.ok(!calls.includes('session/new'));
    assert.ok(readFileSync(join(dir, 'sent'), 'utf8').endsWith('確認用の依頼'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
