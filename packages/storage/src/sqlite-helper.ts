import {
  isMainThread,
  MessageChannel,
  receiveMessageOnPort,
  Worker,
  type MessagePort,
} from 'node:worker_threads';
import {
  closeSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join, toNamespacedPath } from 'node:path';
import { randomUUID } from 'node:crypto';
import { operatorReadSource } from './application-operator-child';
import { sqlitePathSource } from './sqlite-path';

// The child has a separate input/watchdog thread: unlike its main thread it can
// observe EOF and kill the process even while synchronous SQLite is blocked.
// Using stdin as the lifeline also works when the proxy Worker or owner exits.
const guardSource = `
const { parentPort, workerData } = require('node:worker_threads');
const { createReadStream } = require('node:fs');
const { createInterface } = require('node:readline');
function stop() { try { process.kill(process.pid, 'SIGKILL'); } catch { process.exit(1); } }
setTimeout(() => {
  const input = createReadStream(null, { fd: 0, autoClose: false });
  const lines = createInterface({ input, crlfDelay: Infinity });
  input.on('error', stop);
  lines.on('close', stop);
  lines.on('line', line => parentPort.postMessage({ line }));
  parentPort.postMessage({ ready: true });
}, workerData.delay);
`;

// Both sources are embedded, not resolved relative to a TS file or the bundle.
// A (ack) follows request and snapshot decoding, before SQL prepare/execute;
// D marks completed result production. Subsequent transfer is outside the budget.
function childSource() {
  // sqlite.ts also uses this transport. Resolve the read program lazily, after
  // its SQL dependencies and the storage modules have completed initialization.
  return `
${sqlitePathSource()}
${operatorReadSource}
const { Worker } = require('node:worker_threads');
const guard = new Worker(${JSON.stringify(guardSource)}, {
  eval: true, workerData: { delay: Number(process.argv[1]) || 0 }
});
let busy = false;
let continueBackup;
guard.on('error', () => process.exit(1));
guard.on('message', async message => {
  if (message.ready) { process.stdout.write('H\\n'); return; }
  if (busy && message.line === 'G' && continueBackup) { continueBackup(); return; }
  if (busy) { process.exit(1); return; }
  busy = true;
  let input;
  try { input = JSON.parse(message.line); } catch { process.exit(1); return; }
  let acknowledged = false;
  function acknowledge() {
    if (!acknowledged) {
      acknowledged = true;
      process.stdout.write('A' + process.hrtime.bigint() + '\\n');
    }
  }
  let result;
  try {
    if (input.kind === 'read') result = operatorRead(input.data, acknowledge);
    else if (input.kind === 'backup') {
      // No destination is touched until the blocked owner receives the ack and
      // explicitly permits execution. Pre-ack failure is therefore safe to retry.
      acknowledge();
      await new Promise(resolve => { continueBackup = resolve; });
      continueBackup = undefined;
      const reader = new DatabaseSync(sqlitePath(input.data.from), { readOnly: true, timeout: 5000 });
      try {
        // Check the source can be read before backup creates the destination.
        // This uses the same read-only connection and existing SQLite timeout.
        reader.prepare('PRAGMA schema_version').get();
        const backup = require('node:sqlite').backup;
        if (input.testSlowBackup) {
          let announced = false;
          const wait = new Int32Array(new SharedArrayBuffer(4));
          await backup(reader, sqlitePath(input.data.to), { rate: 1, progress: () => {
            if (!announced) { announced = true; process.stdout.write('B\\n'); }
            Atomics.wait(wait, 0, 0, 1000);
          } });
        } else await backup(reader, sqlitePath(input.data.to));
      } finally { reader.close(); }
      result = { ok: true };
    } else throw new Error('Unknown SQLite helper request');
  } catch (error) {
    acknowledge();
    result = { error: input.kind === 'backup' && error instanceof Error ? error.message : String(error) };
  }
  const output = JSON.stringify(result);
  const completed = process.hrtime.bigint();
  process.stdout.write('D' + completed + '\\n');
  if (Buffer.byteLength(output) > 24000000) process.stdout.write('O\\n');
  else process.stdout.write('R' + output + '\\n');
  busy = false;
});
`;
}

// The proxy owns asynchronous pipes while the caller is in Atomics.wait. It
// never does SQLite work itself. The 24 MB bound is enforced before buffering a
// complete reply. The caller distinguishes pre-ack failure from an acknowledged
// backup failure, which must never be retried.
const proxySource = `
const { workerData } = require('node:worker_threads');
const { spawn } = require('node:child_process');
const { existsSync } = require('node:fs');
const port = workerData.port;
const signal = new Int32Array(workerData.signal);
function emit(message) {
  port.postMessage(message);
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
}
let failed = false;
let silentExit = false;
let raceReap = false;
let fault;
function fail(exited = false) {
  if (failed) return;
  failed = true;
  emit({ type: 'failure', exited });
}
process.on('uncaughtException', () => fail());
process.on('unhandledRejection', () => fail());
process.on('exit', () => { if (!silentExit) fail(); });
// The owner watches this independently of replies, even during an async backup.
Atomics.add(signal, 1, 1);
const heartbeat = setInterval(() => Atomics.add(signal, 1, 1), workerData.heartbeatMs);
heartbeat.unref();
// Windows limits the complete command line to 32,767 UTF-16 units. Keep only
// a fixed loader in argv; fd 3 carries reviewed program code, while stdin keeps
// its existing request/watchdog lifeline semantics. No host code file is opened.
const bootstrap = 'let source="";const input=require("node:fs").createReadStream(null,{fd:3});input.setEncoding("utf8");input.on("data",part=>{source+=part;});input.on("error",()=>process.exit(1));input.on("end",()=>{(0,eval)(source);});';
const child = spawn(workerData.execPath, ['--no-warnings', '-e', bootstrap, String(workerData.delay)], {
  stdio: ['pipe', 'pipe', 'pipe', 'pipe'], windowsHide: true
});
child.unref();
// POSIX reaps a child only through the ChildProcess handle in this thread. If
// this worker's loop ends or is terminated before exit is observed, the killed
// child stays a zombie while kill(pid, 0) keeps succeeding, so the owner's
// no-deadline backup waits would never clear. Stay alive until it is reaped.
const reapGuard = setInterval(() => {}, 1 << 30);
const stopReapGuard = () => clearInterval(reapGuard);
child.on('error', () => { stopReapGuard(); fail(); });
child.stdio[3].on('error', () => fail());
child.stdio[3].end(workerData.source);
child.on('exit', () => {
  stopReapGuard();
  if (fault === 'reap-silent') {
    // Test-only: the reap already happened in this loop, but no report is
    // sent, so the owner must confirm the exit from the empty PID entry.
    failed = true;
    return;
  }
  if (raceReap) {
    // Test-only ordering: failure is already queued, and exit precedes owner handling.
    Atomics.store(signal, 2, 1);
    Atomics.notify(signal, 2);
  }
  if (failed) emit({ type: 'exit' }); else fail(true);
});
child.stdin.on('error', () => fail());
child.stdout.on('error', () => fail());
child.stderr.on('error', () => fail());
child.stderr.resume();
if (child.pid) emit({ type: 'spawn', pid: child.pid });
let ready = false;
let request;
let killOnAck = false;
let reapGate;
function send() {
  if (ready && request !== undefined && !failed) {
    const value = request;
    request = undefined;
    killOnAck = value.killOnAck;
    reapGate = value.reapGate;
    fault = value.fault;
    if (fault === 'before-ack') { silentExit = true; process.exit(1); }
    if (fault === 'failure-reap') {
      failed = true;
      raceReap = true;
      port.postMessage({ type: 'failure', exited: false });
      try { child.kill('SIGKILL'); } catch {}
      return;
    }
    child.stdin.write(value.body + '\\n');
  }
}
port.on('message', message => {
  if (message.type === 'stop') {
    if (fault === 'stop-notice') {
      // Test-only ordering: report this child's exit without killing it, the
      // state a reap notice presents when the PID was reused by another
      // process, so the notice alone must confirm.
      emit({ type: 'exit' });
      return;
    }
    // Only this ChildProcess handle may signal the child. Node will not signal
    // a recycled PID after its handle has observed exit.
    try { child.kill('SIGKILL'); } catch {}
    if (fault !== 'reap-silent' && (child.exitCode !== null || child.signalCode !== null))
      emit({ type: 'exit' });
  } else if (message.type === 'abandon') {
    silentExit = true;
    process.exit(1);
  } else if (message.type === 'continue') {
    if (!failed) child.stdin.write('G\\n');
    if (fault === 'pause-proxy') {
      const pause = new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(pause, 0, 0, 12000);
    }
  } else { request = message; send(); }
});
let parts = [];
let length = 0;
function line(buffer) {
  const type = String.fromCharCode(buffer[0]);
  const body = buffer.subarray(1).toString('utf8');
  if (type === 'H') { ready = true; send(); }
  else if (type === 'A') {
    emit({ type: 'ack', at: body });
    if (fault === 'read-after-ack') { silentExit = true; process.exit(1); }
    if (killOnAck) {
      killOnAck = false;
      try { child.kill('SIGKILL'); } catch {}
      if (fault === 'delay-reap' && reapGate) {
        // Test-only ordering: report the pipe failure a still-running proxy
        // produces, then hold this loop on the test's gate file, so the child
        // is an unreaped zombie before this loop observes and reaps its exit.
        fail();
        const pause = new Int32Array(new SharedArrayBuffer(4));
        const until = Date.now() + 30000;
        while (!existsSync(reapGate) && Date.now() < until)
          Atomics.wait(pause, 0, 0, 50);
      }
    }
  }
  else if (type === 'B' && fault === 'during-backup') { silentExit = true; process.exit(1); }
  else if (type === 'D') emit({ type: 'done', at: body });
  else if (type === 'R') emit({ type: 'result', body });
  else fail();
}
child.stdout.on('data', chunk => {
  let start = 0;
  for (;;) {
    const end = chunk.indexOf(10, start);
    const piece = chunk.subarray(start, end < 0 ? chunk.length : end);
    parts.push(piece);
    length += piece.length;
    if (length > 24000001) { try { child.kill('SIGKILL'); } catch {} fail(); return; }
    if (end < 0) break;
    line(Buffer.concat(parts, length));
    parts = [];
    length = 0;
    start = end + 1;
    if (start === chunk.length) break;
  }
});
`;

// This is a liveness bound for startup, transfer, or a lost proxy, NOT an SQL
// execution budget. Once a backup acknowledges, it has no execution deadline.
const LIVENESS_NS = 30_000_000_000n;
const READ_BUDGET_NS = 2_000_000_000n;
// A proxy pulses every 250 ms. After a backup ack, a 10 s stall only triggers a
// child-existence check; it is never a backup execution or scheduling budget.
const HEARTBEAT_MS = 250;
const PROXY_LIVENESS_NS = 10_000_000_000n;
// Detect a lost proxy before a read's 2 s deadline, so it uses the existing
// side-effect-free fallback instead of incorrectly reporting a SQL timeout.
const READ_PROXY_LIVENESS_NS = 1_500_000_000n;
const STOP_REQUEST_MS = 200;
const CHILD_EXIT_WAIT_MS = 5_000;
type Client = { worker: Worker; port: MessagePort; signal: Int32Array; pid?: number };
type HelperMessage = { type: string; pid?: number; at?: string; body?: string; exited?: boolean };
type HelperResult =
  | { kind: 'reply'; body: string }
  | { kind: 'fallback' }
  | { kind: 'deadline' }
  | { kind: 'failed'; message: string; childExitConfirmed: boolean; childPid?: number };

/** The child did not exit within the bounded wait. Private copy directories
 * must not be removed while it may still be writing into them. */
export class SQLiteHelperExitUnconfirmed extends Error {
  constructor(
    message: string,
    readonly childPid?: number,
  ) {
    super(message);
  }
}
// Each importing JS thread owns its helper. It permits only one request at a
// time in that thread; separate worker_threads do not share module instances.
let client: Client | undefined;
let inFlight = false;
let readinessDelay = 0;
let sourcePadding = 0;
let forcedFallbacks = 0;
let killOnAckOnce = false;
let faultOnce:
  | 'before-ack'
  | 'read-after-ack'
  | 'before-go'
  | 'during-backup'
  | 'pause-proxy'
  | 'failure-reap'
  | 'delay-reap'
  | 'reap-silent'
  | 'stop-notice'
  | undefined;
let reapGateOnce: string | undefined;
let forceUnconfirmedOnce = false;
let lastDisposeConfirmed = false;
let reclaimProbe: ((pid: number) => boolean) | undefined;
let raceOrderObserved = false;
let testAckObserved = false;
let starts = 0;
let fallbacks = 0;
// These are paths created by this process, never advertised backup paths.
// Unknown or reused PIDs remain retained rather than risking a live writer.
type DirectoryIdentity = { dev: bigint; ino: bigint };
type RetainedPending = {
  childPid: number | undefined;
  identity?: DirectoryIdentity;
  markerId?: string;
};
type ReclaimHook = (path: string, tombstone: string, mode: 'sweep' | 'process') => void;
const retainedPending = new Map<string, RetainedPending>();
let beforeReclaimClaim: ReclaimHook | undefined;
let afterReclaimVerification: ReclaimHook | undefined;
const RETAINED_MARKER = '.xtea-retained.json';
const RETAINED_CLAIM = /^\.xtea-retained-claim-(\d+)-[0-9a-f-]{36}\.json$/;
const PRIVATE_COPY_NAME = /^(?:\.pending-checkpoint-|\.backup-export-|\.subdb-)[A-Za-z0-9]{6}$/;
const positivePid = (pid: unknown): pid is number =>
  typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0;

export function retainSQLitePending(error: SQLiteHelperExitUnconfirmed, path: string) {
  // Record the directory identity before persisting the marker, so the
  // in-process fast path remains safe even if the marker cannot be written.
  const pending: RetainedPending = { childPid: error.childPid };
  try {
    pending.identity = directoryIdentity(toNamespacedPath(path));
  } catch {
    /* retain without identity */
  }
  retainedPending.set(path, pending);
  if (!positivePid(error.childPid)) {
    error.message += ' Retained-copy marker unavailable: missing child PID.';
    return;
  }
  const marker = toNamespacedPath(join(path, RETAINED_MARKER));
  let created = false;
  try {
    const markerId = randomUUID();
    const fd = openSync(marker, 'wx', 0o600);
    created = true;
    try {
      writeFileSync(
        fd,
        JSON.stringify({
          format: 'xtea-retained-copy',
          version: 1,
          ownerPid: process.pid,
          childPid: error.childPid,
          retentionId: markerId,
        }) + '\n',
      );
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    pending.markerId = markerId;
  } catch (cause) {
    if (created) {
      try {
        rmSync(marker, { force: true });
      } catch {
        /* retain the private directory */
      }
    }
    error.message += ' Retained-copy marker could not be written: ' + String(cause);
  }
}

function definitelyMissing(path: string) {
  try {
    lstatSync(path);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}

function directoryIdentity(path: string): DirectoryIdentity | undefined {
  const info = lstatSync(path, { bigint: true });
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Not a private directory');
  // Some filesystems do not report an inode; a unique retained marker is then
  // required for the in-process identity check.
  return info.ino === 0n ? undefined : { dev: info.dev, ino: info.ino };
}
function sameIdentity(expected: DirectoryIdentity, actual: DirectoryIdentity | undefined) {
  return actual !== undefined && expected.dev === actual.dev && expected.ino === actual.ino;
}
function readRetainedMarker(marker: string) {
  const info = lstatSync(marker);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 1024) return undefined;
  const bytes = readFileSync(marker);
  const value = JSON.parse(bytes.toString('utf8')) as Record<string, unknown>;
  if (
    value.format !== 'xtea-retained-copy' ||
    value.version !== 1 ||
    !positivePid(value.ownerPid) ||
    !positivePid(value.childPid)
  )
    return undefined;
  return { bytes, ownerPid: value.ownerPid, childPid: value.childPid, markerId: value.retentionId };
}

// The random suffix is deliberately outside PRIVATE_COPY_NAME, so neither a
// later sweep nor another helper can claim a quarantine. Never rename back: a
// check-then-rename could overwrite a newly created file or directory.
function claimAndRemove(
  path: string,
  mode: 'sweep' | 'process',
  matches: (tombstone: string) => boolean,
) {
  let tombstone: string;
  try {
    tombstone = path + '.xtea-quarantine-' + randomUUID();
    const before = beforeReclaimClaim;
    beforeReclaimClaim = undefined;
    before?.(path, tombstone, mode);
    renameSync(path, tombstone);
  } catch {
    return false;
  }
  try {
    if (!matches(tombstone)) throw new Error('identity or liveness mismatch');
    const after = afterReclaimVerification;
    afterReclaimVerification = undefined;
    after?.(path, tombstone, mode);
    // The test hook also checks that a replacement between validation and
    // deletion is not mistaken for the directory just claimed.
    if (!matches(tombstone)) throw new Error('identity or liveness changed');
  } catch (error) {
    console.warn(
      '[sqlite-helper] Retained copy quarantined at ' + tombstone + ': ' + String(error),
    );
    return true;
  }
  try {
    rmSync(tombstone, { recursive: true, force: true });
  } catch (error) {
    console.warn(
      '[sqlite-helper] Retained copy cleanup failed at ' + tombstone + ': ' + String(error),
    );
  }
  return true;
}

/** Only marked, known private siblings can be removed. Both PID probes must
 * confirm death; an unmarked/in-flight directory or a reused PID is kept. */
export function sweepRetainedSQLitePending(parent: string) {
  let entries;
  try {
    entries = readdirSync(toNamespacedPath(parent), { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !PRIVATE_COPY_NAME.test(entry.name)) continue;
    const path = toNamespacedPath(join(parent, entry.name));
    try {
      const identity = directoryIdentity(path);
      // Without a stable inode, a copied legacy marker alone cannot establish
      // that the directory renamed later is the one inspected here.
      if (!identity) continue;
      // Even a private-looking name is protected if it is a published checkpoint.
      if (!definitelyMissing(join(path, 'checkpoint.json'))) continue;
      const markers = readdirSync(path).filter(
        (name) => name === RETAINED_MARKER || RETAINED_CLAIM.test(name),
      );
      if (markers.length !== 1) continue;
      const markerName = markers[0]!;
      const previousClaim = RETAINED_CLAIM.exec(markerName);
      const previousPid = previousClaim ? Number(previousClaim[1]) : undefined;
      if (previousClaim && (!positivePid(previousPid) || !reclaimGone(previousPid))) continue;
      const marker = readRetainedMarker(join(path, markerName));
      if (!marker || !reclaimGone(marker.ownerPid) || !reclaimGone(marker.childPid)) continue;
      claimAndRemove(path, 'sweep', (tombstone) => {
        const currentIdentity = directoryIdentity(tombstone);
        if (!sameIdentity(identity, currentIdentity)) return false;
        if (!definitelyMissing(join(tombstone, 'checkpoint.json'))) return false;
        const current = readRetainedMarker(join(tombstone, markerName));
        return (
          !!current &&
          current.bytes.equals(marker.bytes) &&
          reclaimGone(current.ownerPid) &&
          reclaimGone(current.childPid) &&
          (previousPid === undefined || reclaimGone(previousPid))
        );
      });
    } catch {
      // Missing/malformed markers and transient filesystem failures are kept.
    }
  }
}
function reclaimRetainedPending() {
  for (const [path, pending] of retainedPending) {
    if (!reclaimGone(pending.childPid) || (!pending.identity && !pending.markerId)) continue;
    const namespaced = toNamespacedPath(path);
    const claimed = claimAndRemove(namespaced, 'process', (tombstone) => {
      const currentIdentity = directoryIdentity(tombstone);
      if (pending.identity && !sameIdentity(pending.identity, currentIdentity)) return false;
      if (!definitelyMissing(join(tombstone, 'checkpoint.json'))) return false;
      if (pending.markerId) {
        const marker = readRetainedMarker(join(tombstone, RETAINED_MARKER));
        if (
          !marker ||
          marker.markerId !== pending.markerId ||
          marker.ownerPid !== process.pid ||
          marker.childPid !== pending.childPid
        )
          return false;
      }
      return reclaimGone(pending.childPid);
    });
    if (claimed) retainedPending.delete(path);
  }
}

/** The child's PID is known to the owner only through the proxy's spawn
 * report; record the Linux spawn identity at that moment, once. */
function noteSpawn(value: Client, pid: number | undefined) {
  if (!positivePid(pid)) return;
  value.pid = pid;
  observeProcIdentity(pid);
}

function startClient(): Client {
  const { port1, port2 } = new MessageChannel();
  const signal = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 3));
  const worker = new Worker(proxySource, {
    eval: true,
    workerData: {
      port: port2,
      signal: signal.buffer,
      source: childSource() + '\n' + ' '.repeat(sourcePadding),
      execPath: process.execPath,
      delay: readinessDelay,
      heartbeatMs: HEARTBEAT_MS,
    },
    transferList: [port2],
  });
  // A late Worker error must not become an unhandled event in the owner.
  worker.on('error', () => {});
  worker.unref();
  port1.unref();
  starts++;
  return { worker, port: port1, signal };
}

/** Stop through the proxy's ChildProcess handle; the owner never signals a PID.
 * The proxy's closed pipe trips the child's watchdog if it cannot respond. The
 * numeric PID is used only for a bounded best-effort existence probe that also
 * recognizes an unreaped child. A backup caller must retain its private files if
 * exit is unconfirmed. */
function dispose(value: Client, alreadyExited = false, alreadyReaped = false): boolean {
  if (client === value) client = undefined;
  const forceUnconfirmed = forceUnconfirmedOnce;
  forceUnconfirmedOnce = false;
  let exited = alreadyExited;
  let reaped = alreadyReaped;
  if (!exited) {
    try {
      value.port.postMessage({ type: 'stop' });
    } catch {
      /* proxy unavailable */
    }
    const until = process.hrtime.bigint() + BigInt(STOP_REQUEST_MS) * 1_000_000n;
    while (!exited && process.hrtime.bigint() < until) {
      const sequence = Atomics.load(value.signal, 0);
      let received;
      while ((received = receiveMessageOnPort(value.port))) {
        const message = received.message as HelperMessage;
        if (message.type === 'spawn') noteSpawn(value, message.pid);
        else if (message.type === 'exit' || (message.type === 'failure' && message.exited)) {
          exited = true;
          reaped = true;
        }
      }
      if (!exited) Atomics.wait(value.signal, 0, sequence, 20);
    }
  }
  // Z means dead but not reaped. Only two observations complete a reap: the
  // proxy's exit report (authoritative even if the PID was reused) or the PID
  // leaving the table (ESRCH, which is a confirmed exit without a notice).
  // When only a zombie is known, keep waiting within the bounded grace for one
  // of those, so a child the proxy could still reap is not left behind as a
  // zombie once this thread (and then the proxy) is torn down.
  if (!reaped && value.pid) {
    const until = process.hrtime.bigint() + BigInt(CHILD_EXIT_WAIT_MS) * 1_000_000n;
    while (process.hrtime.bigint() < until) {
      let received;
      while ((received = receiveMessageOnPort(value.port))) {
        const message = received.message as HelperMessage;
        if (message.type === 'spawn') noteSpawn(value, message.pid);
        else if (message.type === 'exit' || (message.type === 'failure' && message.exited)) {
          exited = true;
          reaped = true;
        }
      }
      if (reaped) break;
      if (pidLeftTable(value.pid)) {
        exited = true;
        break;
      }
      // Signal 0 only probes existence; it never signals the PID. childGone
      // also resolves an unreaped zombie, which waiting alone cannot clear.
      if (!exited && childGone(value.pid)) exited = true;
      Atomics.wait(value.signal, 0, Atomics.load(value.signal, 0), 25);
    }
  }
  value.port.close();
  // Only the proxy's ChildProcess handle can reap the child. Terminating its
  // worker first would orphan an unreaped child forever, so stop it only once
  // the PID has left the process table entirely; otherwise the unref'd proxy
  // stays as the reaper and ends by itself once the child has exited.
  if (exited && !pidEntryRemains(value.pid)) void value.worker.terminate();
  // A confirmed exit with an empty PID entry leaves the record useless; an
  // unconfirmed exit or a remaining entry keeps it for later reclamation.
  if (exited && value.pid !== undefined && pidLeftTable(value.pid))
    procIdentities.delete(value.pid);
  reclaimRetainedPending();
  lastDisposeConfirmed = exited;
  return !forceUnconfirmed && (exited || value.pid === undefined);
}

// Each importing JS thread owns its helper. When a worker thread's event loop
// ends normally, Node emits this thread's 'exit' while nested workers are still
// running: the proxy answers the stop request and observes the child's exit
// from inside the handler (verified with the exact dispose() mechanics). This
// is the only point where the thread's helper can still be reaped; abrupt
// terminate() runs no 'exit' handler and cannot (see docs/tasks/FIX-1124a.md).
// The main thread registers nothing, so its behavior does not change.
if (!isMainThread)
  process.on('exit', () => {
    if (client) dispose(client);
  });

/** Whether any process-table entry for the PID remains, which for one of our
 * killed children means it has not been reaped yet. An error other than a
 * successful probe means the entry cannot still be this child's zombie: PID
 * reuse requires the original child to have been fully reaped first. */
function pidEntryRemains(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    // Signal 0 only probes existence; it never sends a signal to this PID.
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** ESRCH only: the PID has left the process table, so nothing can still be
 * reaped. A permission error keeps a possibly recycled entry conservatively
 * present, exactly like childGone. */
function pidLeftTable(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ESRCH';
  }
}

/** An unreaped POSIX child remains in the table as a zombie while kill(pid, 0)
 * still succeeds. Such an entry has already exited, cannot run or write again,
 * and its PID cannot be recycled while it exists, so it is confirmed gone.
 * Windows has no zombie state and is left unchanged. */
type PsProbe = { command: string; prefix: string[] };
type PosixStateSource = { kind: 'linux' | 'darwin'; procRoot?: string; ps?: PsProbe };
let posixStateSource: PosixStateSource | undefined;

// The Linux classification is conclusive only for our own children: the
// identity recorded at spawn (parent and start time) cannot be satisfied by a
// numeric coincidence, and only the recorded child's own proxy can reap it.
type ProcIdentity = { ppid: number; starttime: string };
const procIdentities = new Map<number, ProcIdentity>();

type ProcStat = { state: string; ppid: number; numThreads: number; starttime: string };

function procStat(root: string, entry: string): ProcStat | undefined {
  let stat: string;
  try {
    // "pid (comm) state ppid ..."; comm may contain spaces and parentheses, so
    // the fields are parsed after the final closing parenthesis.
    stat = readFileSync(`${root}/${entry}/stat`, 'utf8');
  } catch {
    // A missing entry is not proof of exit (for example a chroot without a
    // mounted /proc); the next signal-0 probe observes ESRCH once it is gone.
    return undefined;
  }
  const fields = stat
    .slice(stat.lastIndexOf(')') + 1)
    .trim()
    .split(/\s+/);
  // state(3), ppid(4) ... num_threads(20), starttime(22) follow the comm field.
  if (fields.length < 20) return undefined;
  const ppid = Number(fields[1]);
  const numThreads = Number(fields[17]);
  if (!Number.isSafeInteger(ppid) || ppid <= 0 || !Number.isSafeInteger(numThreads))
    return undefined;
  return { state: fields[0]!, ppid, numThreads, starttime: fields[19]! };
}

function posixProcRoot(): string | undefined {
  const source = posixStateSource;
  const linux = source ? source.kind === 'linux' : process.platform === 'linux';
  return linux ? (source?.procRoot ?? '/proc') : undefined;
}

/** Record the spawn identity of a helper child. Only the child's own proxy can
 * reap it, so a zombie we confirm must be our own child: the parent recorded
 * here is this process, and a failed read or a foreign parent disables zombie
 * confirmation for that child, which is conservatively "alive". */
function observeProcIdentity(pid: number) {
  const root = posixProcRoot();
  if (!root) return;
  const stat = procStat(root, String(pid));
  if (!stat || stat.ppid !== process.pid) {
    procIdentities.delete(pid);
    return;
  }
  procIdentities.set(pid, { ppid: stat.ppid, starttime: stat.starttime });
}

function zombieFromProc(root: string, pid: number): boolean {
  // A separate namespace preflight is redundant here: the recorded parent is
  // this process and the start time identifies one process instance, so a
  // foreign /proc can only satisfy both by describing the very same process,
  // while a chroot without /proc simply leaves no record at all.
  const identity = procIdentities.get(pid);
  if (!identity) return false;
  const stat = procStat(root, String(pid));
  if (!stat) return false;
  return (
    stat.state === 'Z' &&
    stat.numThreads === 1 &&
    stat.ppid === identity.ppid &&
    stat.starttime === identity.starttime
  );
}

function zombieFromPs(probe: PsProbe, pid: number): boolean {
  let stdout = '';
  try {
    // The absolute path avoids a different ps earlier on PATH, and SIGKILL on
    // timeout bounds a probe that would ignore the default signal.
    const result = spawnSync(probe.command, [...probe.prefix, '-o', 'stat=', '-p', String(pid)], {
      timeout: 1_000,
      killSignal: 'SIGKILL',
      windowsHide: true,
    });
    if (result.error || result.status !== 0) return false;
    stdout = result.stdout.toString();
  } catch {
    /* a failed probe keeps the child conservatively alive */
  }
  // Judge exactly one state field: a leading capital Z, modifiers allowed.
  const fields = stdout.trim().split(/\s+/);
  return fields.length === 1 && /^Z[+<>slLW]*$/.test(fields[0]!);
}

function zombieConfirmed(pid: number): boolean {
  const source = posixStateSource;
  const linux = source ? source.kind === 'linux' : process.platform === 'linux';
  const darwin = source ? source.kind === 'darwin' : process.platform === 'darwin';
  if (linux) return zombieFromProc(source?.procRoot ?? '/proc', pid);
  if (darwin) return zombieFromPs(source?.ps ?? { command: '/bin/ps', prefix: [] }, pid);
  return false;
}

/** Only a confirmed exit counts: ESRCH, or an unreaped zombie which is equally
 * dead. Permission errors and PID reuse must conservatively keep a potentially
 * live writer's backup pending. */
function childGone(pid: number | undefined): boolean {
  if (!pid) return false;
  try {
    // Signal 0 only probes existence; it never sends a signal to this PID.
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false;
    // The PID left the table entirely: any future probe confirms through
    // ESRCH without a record, so the identity is of no further use.
    procIdentities.delete(pid);
    return true;
  }
  // Signal 0 also succeeds for an unreaped zombie on POSIX. The identity is
  // deliberately kept so repeated probes of the same dead child stay
  // conclusive and idempotent: a stale record cannot confirm a foreign
  // process (its parent differs), and a new child of ours at the same PID
  // re-records its own identity at spawn.
  return zombieConfirmed(pid);
}

// Test injection applies only to retained-copy reclamation, never to the
// helper's live-backup protocol or disposal.
function reclaimGone(pid: number | undefined) {
  return positivePid(pid) && (reclaimProbe ? reclaimProbe(pid) : childGone(pid));
}

/** Internal synchronous transport. A failure is deliberately distinguished from
 * a completed operation error so callers can use their unchanged one-shot path. */
export function callSQLiteHelper(kind: 'read' | 'backup', data: unknown): HelperResult {
  if (inFlight) throw new Error('SQLite helper does not permit re-entrant requests.');
  inFlight = true;
  try {
    reclaimRetainedPending();
    if (forcedFallbacks > 0) {
      forcedFallbacks--;
      fallbacks++;
      return { kind: 'fallback' };
    }
    let value: Client;
    try {
      value = client ?? (client = startClient());
    } catch {
      fallbacks++;
      return { kind: 'fallback' };
    }
    let deadline: bigint | undefined;
    let acknowledged = false;
    let finished = false;
    let liveness = process.hrtime.bigint() + LIVENESS_NS;
    let heartbeat = Atomics.load(value.signal, 1);
    let heartbeatAt = process.hrtime.bigint();
    let backupPipeFailure = false;
    const fault = faultOnce;
    faultOnce = undefined;
    const failed = (exited = false, reaped = exited): HelperResult => {
      const childExitConfirmed = dispose(value, exited, reaped);
      if (kind === 'backup' && acknowledged)
        return {
          kind: 'failed',
          message: 'SQLite backup helper exited after acknowledgment.',
          childExitConfirmed,
          childPid: value.pid,
        };
      fallbacks++;
      return { kind: 'fallback' };
    };
    try {
      value.port.postMessage({
        body: JSON.stringify({ kind, data, testSlowBackup: fault === 'during-backup' }),
        killOnAck: killOnAckOnce,
        reapGate: reapGateOnce,
        fault,
      });
      killOnAckOnce = false;
      reapGateOnce = undefined;
      if (fault === 'failure-reap') {
        // Test hook: the proxy queues failure, reaps the child, then releases us.
        const until = process.hrtime.bigint() + PROXY_LIVENESS_NS;
        while (!Atomics.load(value.signal, 2) && process.hrtime.bigint() < until)
          Atomics.wait(value.signal, 2, 0, 250);
        raceOrderObserved = Atomics.load(value.signal, 2) === 1;
      }
      for (;;) {
        const sequence = Atomics.load(value.signal, 0);
        let received;
        while ((received = receiveMessageOnPort(value.port))) {
          const message = received.message as HelperMessage;
          if (message.type === 'spawn') noteSpawn(value, message.pid);
          else if (message.type === 'failure') {
            // A pipe error is not proof that an acknowledged backup's child died.
            if (kind === 'backup' && acknowledged && !message.exited) {
              backupPipeFailure = true;
              continue;
            }
            // An observed exit is already reaped; never signal a possibly reused PID.
            return failed(message.exited);
          } else if (message.type === 'exit' && kind === 'backup' && acknowledged) {
            return failed(true);
          } else if (message.type === 'ack' && !acknowledged && message.at) {
            acknowledged = true;
            if (fault === 'read-after-ack') testAckObserved = true;
            if (kind === 'read') deadline = BigInt(message.at) + READ_BUDGET_NS;
            else value.port.postMessage({ type: fault === 'before-go' ? 'abandon' : 'continue' });
          } else if (message.type === 'done' && acknowledged && !finished && message.at) {
            if (deadline !== undefined && BigInt(message.at) > deadline) {
              dispose(value);
              return { kind: 'deadline' };
            }
            finished = true;
            liveness = process.hrtime.bigint() + LIVENESS_NS;
          } else if (message.type === 'result' && finished && message.body !== undefined) {
            return { kind: 'reply', body: message.body };
          } else {
            if (kind === 'backup' && acknowledged) backupPipeFailure = true;
            else return failed();
          }
        }
        const now = process.hrtime.bigint();
        const currentHeartbeat = Atomics.load(value.signal, 1);
        if (currentHeartbeat !== heartbeat) {
          heartbeat = currentHeartbeat;
          heartbeatAt = now;
        } else if (
          now - heartbeatAt >=
          (kind === 'read' && acknowledged && !finished
            ? READ_PROXY_LIVENESS_NS
            : PROXY_LIVENESS_NS)
        ) {
          if (kind === 'backup' && acknowledged) {
            // A stalled proxy can be healthy but unscheduled. A recycled PID can
            // only make this probe conservatively report alive and keep waiting.
            if (childGone(value.pid)) return failed(true, false);
          } else return failed();
        }
        // There is no backup deadline after acknowledgement, even after result
        // production. Probe after a pipe error too, but keep waiting while alive.
        if (kind === 'backup' && acknowledged && backupPipeFailure && childGone(value.pid))
          return failed(true, false);
        const remaining =
          kind === 'backup' && acknowledged
            ? PROXY_LIVENESS_NS
            : (deadline !== undefined && !finished ? deadline : liveness) - now;
        if (remaining <= 0n) {
          if (deadline !== undefined && !finished) {
            dispose(value);
            return { kind: 'deadline' };
          }
          return failed();
        }
        Atomics.wait(
          value.signal,
          0,
          sequence,
          Math.min(HEARTBEAT_MS, Number((remaining + 999_999n) / 1_000_000n)),
        );
      }
    } catch {
      if (kind === 'backup' && acknowledged) {
        // Do not turn a transport exception into an inferred backup failure.
        // If its PID was reused, this safely waits rather than deleting a writer.
        while (!childGone(value.pid))
          Atomics.wait(value.signal, 0, Atomics.load(value.signal, 0), HEARTBEAT_MS);
        return failed(true, false);
      }
      return failed();
    }
  } finally {
    inFlight = false;
  }
}

/** Explicit internal test hook, not a product configuration surface. */
export const __sqliteHelperTest = {
  pid: () => client?.pid,
  childGone: (pid: number | undefined) => childGone(pid),
  observeProcIdentity: (pid: number) => observeProcIdentity(pid),
  setPosixStateSource: (source: PosixStateSource | undefined) => {
    posixStateSource = source;
  },
  lastDisposeConfirmed: () => lastDisposeConfirmed,
  setReclaimProbe: (probe: ((pid: number) => boolean) | undefined) => {
    reclaimProbe = probe;
  },
  beforeReclaimClaimOnce: (hook: ReclaimHook) => {
    beforeReclaimClaim = hook;
  },
  afterReclaimVerificationOnce: (hook: ReclaimHook) => {
    afterReclaimVerification = hook;
  },
  reset: () => {
    if (client) dispose(client);
    reclaimRetainedPending();
    reclaimProbe = undefined;
    beforeReclaimClaim = undefined;
    afterReclaimVerification = undefined;
    posixStateSource = undefined;
    readinessDelay = 0;
    sourcePadding = 0;
    forcedFallbacks = 0;
    killOnAckOnce = false;
    reapGateOnce = undefined;
    faultOnce = undefined;
    forceUnconfirmedOnce = false;
    raceOrderObserved = false;
    testAckObserved = false;
  },
  padSource: (length: number) => {
    if (!Number.isSafeInteger(length) || length < 0 || length > 1_000_000)
      throw new Error('Invalid SQLite helper test source padding.');
    if (client) dispose(client);
    sourcePadding = length;
  },
  delayReadiness: (ms: number) => {
    if (client) dispose(client);
    readinessDelay = ms;
  },
  fallbackOnce: () => {
    forcedFallbacks = 1;
  },
  fallbackFor: (count: number) => {
    forcedFallbacks = count;
  },
  killOnAckOnce: () => {
    killOnAckOnce = true;
  },
  loseProxyBeforeAckOnce: () => {
    faultOnce = 'before-ack';
  },
  loseProxyAfterReadAckOnce: () => {
    testAckObserved = false;
    faultOnce = 'read-after-ack';
  },
  testAckObserved: () => testAckObserved,
  loseProxyBeforeGoOnce: () => {
    faultOnce = 'before-go';
  },
  loseProxyDuringBackupOnce: () => {
    faultOnce = 'during-backup';
  },
  pauseProxyDuringBackupOnce: () => {
    faultOnce = 'pause-proxy';
  },
  delayReapGateOnce: (gate: string) => {
    faultOnce = 'delay-reap';
    reapGateOnce = gate;
  },
  reapSilentOnce: () => {
    faultOnce = 'reap-silent';
  },
  stopNoticeOnce: () => {
    faultOnce = 'stop-notice';
  },
  failureThenReapOnce: () => {
    raceOrderObserved = false;
    faultOnce = 'failure-reap';
  },
  raceOrderObserved: () => raceOrderObserved,
  forceExitUnconfirmedOnce: () => {
    forceUnconfirmedOnce = true;
  },
  counts: () => ({ starts, fallbacks }),
};
