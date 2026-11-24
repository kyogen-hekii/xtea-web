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

type ProcReader = { readSelfStatus: () => string; readStat: (pid: number) => string };

// Self-contained so the proxy's spawn snapshot and the owner's probes use
// the same namespace check. The first NStgid is relative to this procfs mount;
// a second value means an ancestor mount, even if both numbers are equal.
function readProcSnapshot(proc: ProcReader, pid: number, ownPid: number): string | undefined {
  try {
    const fields = proc
      .readSelfStatus()
      .split('\n')
      .filter((line) => line.startsWith('NStgid:'));
    if (fields.length === 1 && fields[0]!.slice('NStgid:'.length).trim() === String(ownPid))
      return proc.readStat(pid);
  } catch {
    // An unreadable status or stat is not proof of exit.
  }
  return undefined;
}

// The proxy owns asynchronous pipes while the caller is in Atomics.wait. It
// never does SQLite work itself. The 24 MB bound is enforced before buffering a
// complete reply. The caller distinguishes pre-ack failure from an acknowledged
// backup failure, which must never be retried.
const proxySource = `
const { parentPort, workerData } = require('node:worker_threads');
const { spawn } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const readProcSnapshot = (${readProcSnapshot.toString()});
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
  // The owner's request port closes after its synchronous grace. Notify on
  // the worker channel as well so a late reap can retire its exact generation.
  parentPort.postMessage('reaped');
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
if (child.pid) {
  // Snapshot in the spawning turn, before this proxy can reap the child.
  // The owner may not read the report until the numeric PID has been reused.
  let stat;
  if (process.platform === 'linux') {
    stat = readProcSnapshot({
      readSelfStatus: () => readFileSync('/proc/self/status', 'utf8'),
      readStat: (pid) => readFileSync('/proc/' + pid + '/stat', 'utf8'),
    }, child.pid, process.pid);
  }
  emit({ type: 'spawn', pid: child.pid, stat });
}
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
      if (reapGate) {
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
// Object identity, not the numeric PID, distinguishes successive children.
type ChildGeneration = { readonly pid: number; owners: number };
type ChildExit = 'zombie' | 'reaped';
type Client = { worker: Worker; port: MessagePort; signal: Int32Array; child?: ChildGeneration };
type HelperMessage = {
  type: string;
  pid?: number;
  stat?: string;
  at?: string;
  body?: string;
  exited?: boolean;
};
type HelperResult =
  | { kind: 'reply'; body: string }
  | { kind: 'fallback' }
  | { kind: 'deadline' }
  | { kind: 'failed'; message: string; childExitConfirmed: boolean; childPid?: number };

// copySQLiteSnapshotSync constructs the error synchronously from the failed
// result. Capture the generation there, so a later retain of that error can't
// pick up a new child just because its PID is the same.
let retentionOffer: { child: ChildGeneration; claimed: boolean } | undefined;
const errorChildren = new WeakMap<SQLiteHelperExitUnconfirmed, ChildGeneration>();

/** The child did not exit within the bounded wait. Private copy directories
 * must not be removed while it may still be writing into them. */
export class SQLiteHelperExitUnconfirmed extends Error {
  constructor(
    message: string,
    readonly childPid?: number,
  ) {
    super(message);
    const offer = retentionOffer;
    if (offer && !offer.claimed && offer.child.pid === childPid) {
      offer.claimed = true;
      errorChildren.set(this, offer.child);
    }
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
  | 'reap-silent'
  | 'stop-notice'
  | undefined;
let reapGateOnce: string | undefined;
let reapGraceOnceMs: number | undefined;
let onZombieGrace: (() => void) | undefined;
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
  child?: ChildGeneration;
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

function releaseChild(child: ChildGeneration | undefined) {
  if (child && --child.owners === 0) procIdentities.delete(child);
}

function releaseRetentionOffer(offer = retentionOffer) {
  if (!offer || retentionOffer !== offer) return;
  retentionOffer = undefined;
  releaseChild(offer.child);
}

function releasePending(path: string) {
  releaseChild(retainedPending.get(path)?.child);
  retainedPending.delete(path);
}

export function retainSQLitePending(error: SQLiteHelperExitUnconfirmed, path: string) {
  // Record the directory identity before persisting the marker, so the
  // in-process fast path remains safe even if the marker cannot be written.
  const pending: RetainedPending = { childPid: error.childPid };
  const child = errorChildren.get(error);
  if (child && procIdentities.has(child)) {
    child.owners++;
    pending.child = child;
    if (retentionOffer?.child === child) releaseRetentionOffer();
  }
  // Transfer the reference before releasing any earlier entry at this path.
  releasePending(path);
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
    const namespaced = toNamespacedPath(path);
    if (definitelyMissing(namespaced)) {
      releasePending(path);
      continue;
    }
    if (!reclaimGone(pending.childPid, pending.child) || (!pending.identity && !pending.markerId))
      continue;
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
      return reclaimGone(pending.childPid, pending.child);
    });
    if (claimed) releasePending(path);
  }
}

function noteSpawn(value: Client, { pid, stat }: HelperMessage) {
  if (value.child || !positivePid(pid)) return;
  const snapshot =
    posixStateSource?.kind === 'linux'
      ? procStat(posixStateSource.proc, pid)
      : stat === undefined
        ? undefined
        : parseProcStat(stat, pid);
  value.child = recordChild(pid, snapshot);
}

function noteReap(child: ChildGeneration | undefined) {
  if (child) procIdentities.delete(child);
}

function isReapNotice(message: HelperMessage) {
  return message.type === 'exit' || (message.type === 'failure' && message.exited === true);
}

// Used when the request cannot continue, and only lifecycle messages matter.
function drainForReap(value: Client) {
  let received;
  while ((received = receiveMessageOnPort(value.port))) {
    const message = received.message as HelperMessage;
    if (message.type === 'spawn') noteSpawn(value, message);
    else if (isReapNotice(message)) {
      noteReap(value.child);
      return true;
    }
  }
  return false;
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
  const value: Client = { worker, port: port1, signal };
  // A late Worker error must not become an unhandled event in the owner.
  worker.on('error', () => {});
  worker.on('message', (message) => {
    if (message === 'reaped') noteReap(value.child);
  });
  worker.unref();
  port1.unref();
  starts++;
  return value;
}

/** Stop through the proxy's ChildProcess handle; the owner never signals a PID.
 * The proxy's closed pipe trips the child's watchdog if it cannot respond. The
 * numeric PID is used only for a bounded best-effort existence probe that also
 * recognizes an unreaped child. A backup caller must retain its private files if
 * exit is unconfirmed. */
function dispose(value: Client, observed?: ChildExit, mayRetain = false): boolean {
  if (client === value) client = undefined;
  const forceUnconfirmed = forceUnconfirmedOnce;
  forceUnconfirmedOnce = false;
  const graceMs = reapGraceOnceMs ?? CHILD_EXIT_WAIT_MS;
  reapGraceOnceMs = undefined;
  if (!observed) {
    try {
      value.port.postMessage({ type: 'stop' });
    } catch {
      /* proxy unavailable */
    }
    const until = process.hrtime.bigint() + BigInt(STOP_REQUEST_MS) * 1_000_000n;
    while (process.hrtime.bigint() < until) {
      const sequence = Atomics.load(value.signal, 0);
      if (drainForReap(value)) {
        observed = 'reaped';
        break;
      }
      Atomics.wait(value.signal, 0, sequence, 20);
    }
  }
  const child = value.child;
  // Z means dead but not reaped. Keep waiting within the bounded grace for
  // the proxy's report or the first ESRCH, even after confirming a zombie.
  if (observed !== 'reaped' && child) {
    let signalledZombieGrace = false;
    const until = process.hrtime.bigint() + BigInt(graceMs) * 1_000_000n;
    while (process.hrtime.bigint() < until) {
      const sequence = Atomics.load(value.signal, 0);
      if (drainForReap(value)) {
        observed = 'reaped';
        break;
      }
      observed = probeChildExit(child.pid, child, observed !== 'zombie') ?? observed;
      if (observed === 'reaped') break;
      if (observed === 'zombie' && !signalledZombieGrace) {
        signalledZombieGrace = true;
        onZombieGrace?.();
      }
      Atomics.wait(value.signal, 0, sequence, 25);
    }
  }
  value.port.close();
  // Only the proxy can reap the child. If a PID entry remains, let the unref'd
  // proxy finish on its own. This last probe is for worker teardown only, not
  // a condition on retiring a generation from an earlier notice or ESRCH.
  if (observed && (!child || probeChildExit(child.pid, child, false) === 'reaped'))
    void value.worker.terminate();
  const confirmed = !forceUnconfirmed && (observed !== undefined || !child);
  if (!confirmed && mayRetain && child && procIdentities.has(child)) {
    // Lend the client reference to the synchronous backup error/retain path.
    // An ignored failure is not an owner beyond the current turn.
    const offer = (retentionOffer = { child, claimed: false });
    queueMicrotask(() => releaseRetentionOffer(offer));
  } else releaseChild(child);
  reclaimRetainedPending();
  lastDisposeConfirmed = observed !== undefined;
  return confirmed;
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

type PsProbe = { command: string; prefix: string[] };
type PosixStateSource = { kind: 'linux'; proc: ProcReader } | { kind: 'darwin'; ps: PsProbe };
let posixStateSource: PosixStateSource | undefined;
const linuxProc: ProcReader = {
  readSelfStatus: () => readFileSync('/proc/self/status', 'utf8'),
  readStat: (pid) => readFileSync(`/proc/${pid}/stat`, 'utf8'),
};

type ProcIdentity = { ppid: number; starttime: string };
const procIdentities = new Map<ChildGeneration, ProcIdentity>();

type ProcStat = ProcIdentity & { state: string; numThreads: number };

function procStat(proc: ProcReader, pid: number): ProcStat | undefined {
  const stat = readProcSnapshot(proc, pid, process.pid);
  return stat === undefined ? undefined : parseProcStat(stat, pid);
}

function parseProcStat(stat: string, pid: number): ProcStat | undefined {
  // "pid (comm) state ppid ..."; comm can contain spaces and parentheses.
  const endOfComm = stat.lastIndexOf(')');
  if (endOfComm < 0 || !stat.startsWith(`${pid} (`)) return undefined;
  const fields = stat
    .slice(endOfComm + 1)
    .trim()
    .split(/\s+/);
  // state(3), ppid(4) ... num_threads(20), starttime(22) follow the comm field.
  if (fields.length < 20 || !/^\d+$/.test(fields[19]!)) return undefined;
  const ppid = Number(fields[1]);
  const numThreads = Number(fields[17]);
  if (!Number.isSafeInteger(ppid) || ppid <= 0 || !Number.isSafeInteger(numThreads))
    return undefined;
  return { state: fields[0]!, ppid, numThreads, starttime: fields[19]! };
}

function posixProc(): ProcReader | undefined {
  if (posixStateSource)
    return posixStateSource.kind === 'linux' ? posixStateSource.proc : undefined;
  return process.platform === 'linux' ? linuxProc : undefined;
}

function recordChild(pid: number, stat?: ProcStat): ChildGeneration {
  const child: ChildGeneration = { pid, owners: 1 };
  if (stat?.ppid === process.pid)
    procIdentities.set(child, { ppid: stat.ppid, starttime: stat.starttime });
  return child;
}

function zombieFromProc(proc: ProcReader, child: ChildGeneration | undefined): boolean {
  if (!child) return false;
  const identity = procIdentities.get(child);
  if (!identity) return false;
  const stat = procStat(proc, child.pid);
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

function zombieConfirmed(pid: number, child: ChildGeneration | undefined): boolean {
  const proc = posixProc();
  if (proc) return zombieFromProc(proc, child);
  const source = posixStateSource;
  if (source?.kind === 'darwin') return zombieFromPs(source.ps, pid);
  return process.platform === 'darwin' && zombieFromPs({ command: '/bin/ps', prefix: [] }, pid);
}

/** A notice or ESRCH ends the generation's record; Z alone does not. An
 * unknown PID, failed state read, or permission error proves nothing. */
function probeChildExit(
  pid: number | undefined,
  child?: ChildGeneration,
  checkZombie = true,
): ChildExit | undefined {
  if (!positivePid(pid)) return undefined;
  try {
    // Signal 0 only probes existence; it never sends a signal to this PID.
    process.kill(pid, 0);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return undefined;
    noteReap(child);
    return 'reaped';
  }
  return checkZombie && zombieConfirmed(pid, child) ? 'zombie' : undefined;
}

// Test injection applies only to retained-copy reclamation, never to the
// helper's live-backup protocol or disposal.
function reclaimGone(pid: number | undefined, child?: ChildGeneration) {
  return positivePid(pid) && (reclaimProbe ? reclaimProbe(pid) : !!probeChildExit(pid, child));
}

/** Internal synchronous transport. A failure is deliberately distinguished from
 * a completed operation error so callers can use their unchanged one-shot path. */
export function callSQLiteHelper(kind: 'read' | 'backup', data: unknown): HelperResult {
  if (inFlight) throw new Error('SQLite helper does not permit re-entrant requests.');
  inFlight = true;
  try {
    releaseRetentionOffer();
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
    const failed = (observed?: ChildExit): HelperResult => {
      const mayRetain = kind === 'backup' && acknowledged;
      const childExitConfirmed = dispose(value, observed, mayRetain);
      if (mayRetain)
        return {
          kind: 'failed',
          message: 'SQLite backup helper exited after acknowledgment.',
          childExitConfirmed,
          childPid: value.child?.pid,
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
          if (message.type === 'spawn') noteSpawn(value, message);
          else if (isReapNotice(message)) {
            noteReap(value.child);
            return failed('reaped');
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
            // A transport/pipe failure is not proof that a backup writer died.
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
            const observed = probeChildExit(value.child?.pid, value.child);
            if (observed) return failed(observed);
          } else return failed();
        }
        // There is no backup deadline after acknowledgement, even after result
        // production. Probe after a pipe error too, but keep waiting while alive.
        if (kind === 'backup' && acknowledged && backupPipeFailure) {
          const observed = probeChildExit(value.child?.pid, value.child);
          if (observed) return failed(observed);
        }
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
        // Still accept an authoritative reap report even after PID reuse.
        for (;;) {
          const sequence = Atomics.load(value.signal, 0);
          if (drainForReap(value)) return failed('reaped');
          const observed = probeChildExit(value.child?.pid, value.child);
          if (observed) return failed(observed);
          Atomics.wait(value.signal, 0, sequence, HEARTBEAT_MS);
        }
      }
      return failed();
    }
  } finally {
    inFlight = false;
  }
}

/** Explicit internal test hook, not a product configuration surface. */
export const __sqliteHelperTest = {
  pid: () => client?.child?.pid,
  childGone: (pid: number | undefined) => !!probeChildExit(pid),
  observeProcIdentity: (pid: number) => {
    const proc = posixProc();
    const child = recordChild(pid, proc && procStat(proc, pid));
    return {
      gone: () => !!probeChildExit(pid, child),
      reap: () => noteReap(child),
      release: () => releaseChild(child),
    };
  },
  procIdentityCount: () => procIdentities.size,
  observeZombieGrace: (observer: (() => void) | undefined) => {
    onZombieGrace = observer;
  },
  shortenReapGraceOnce: () => {
    reapGraceOnceMs = 250;
  },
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
    reapGraceOnceMs = undefined;
    onZombieGrace = undefined;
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
