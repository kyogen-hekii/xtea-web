import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';

const executive = promisify(execFile);

export function executable() {
  if (process.env.DEVIN_FREE_EXECUTABLE) return process.env.DEVIN_FREE_EXECUTABLE;
  if (process.platform === 'win32') {
    const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local');
    const installed = join(local, 'Devin', 'cli', 'bin', 'devin.exe');
    if (existsSync(installed)) return installed;
  }
  return 'devin';
}

export async function identity(bin) {
  const opts = { timeout: 15_000, windowsHide: true, encoding: 'utf8' };
  let auth, org;
  try {
    [auth, org] = await Promise.all([
      executive(bin, ['auth', 'status'], opts),
      executive(bin, ['cloud', 'drs', 'whoami'], opts),
    ]);
  } catch {
    throw new Error('Cannot identify the signed-in Devin CLI account. Check devin auth status.');
  }
  const plain = auth.stdout.replace(/\x1b\[[0-9;]*m/g, '');
  const user = plain.match(/^\s*User ID\s*:\s*(\S+)\s*$/im)?.[1];
  const organization = JSON.parse(org.stdout).org_id;
  if (!user || !organization) throw new Error('Missing CLI user or organization ID.');
  return { user, organization };
}

export class Cloud {
  constructor(bin) {
    this.child = spawn(bin, ['acp', '--cloud'], {
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      shell: false,
    });
    this.nextId = 0;
    this.pending = new Map();
    this.onUpdate = () => {};
    this.dead = false;
    const fail = () => {
      this.dead = true;
      for (const entry of this.pending.values()) entry.reject(new Error('Cloud ACP disconnected.'));
      this.pending.clear();
    };
    this.child.on('error', fail);
    this.child.on('exit', fail);
    this.child.stdin.on('error', fail);
    const lines = createInterface({ input: this.child.stdout });
    lines.on('line', (line) => {
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.close();
        return;
      }
      if (message.method) {
        if (message.id != null) {
          // This client exposes no local tools, filesystem, credentials, or approvals.
          const reply =
            message.method === 'session/request_permission'
              ? { result: { outcome: { outcome: 'cancelled' } } }
              : { error: { code: -32601, message: 'Client operation unavailable' } };
          this.write({ id: message.id, ...reply });
        } else if (message.method === 'session/update') {
          this.onUpdate(message.params);
        }
        return;
      }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id);
      if (message.error)
        request.reject(new Error(request.method + ' returned ACP error ' + message.error.code));
      else request.resolve(message.result);
    });
  }

  write(message) {
    this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
  }

  call(method, params, timeout = 30_000) {
    if (this.dead) return Promise.reject(new Error('Cloud ACP is offline.'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(method + ' timed out.'));
      }, timeout);
      this.pending.set(id, {
        method,
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.write({ id, method, params });
    });
  }

  async initialize() {
    const r = await this.call('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'devin-free-worker', version: '1' },
    });
    if (
      r.protocolVersion !== 1 ||
      !r.agentCapabilities?.sessionCapabilities?.list ||
      !r.agentCapabilities?.loadSession
    )
      throw new Error('Required Cloud ACP capabilities unavailable.');
  }

  async list() {
    const all = [];
    const cursors = new Set();
    const ids = new Set();
    let cursor;
    do {
      const r = await this.call('session/list', cursor ? { cursor } : {});
      if (!Array.isArray(r.sessions)) throw new Error('Incomplete session list.');
      for (const item of r.sessions) {
        if (!item.sessionId || ids.has(item.sessionId))
          throw new Error('Session list changed. Try listing again.');
        ids.add(item.sessionId);
        all.push(item);
      }
      cursor = r.nextCursor;
      if (cursor != null && (typeof cursor !== 'string' || !cursor || cursors.has(cursor))) {
        throw new Error('Invalid session list cursor.');
      }
      cursors.add(cursor);
    } while (cursor);
    return all;
  }

  load(item) {
    return this.call('session/load', {
      sessionId: item.sessionId,
      cwd: item.cwd || process.cwd(),
      mcpServers: [],
    });
  }

  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}
