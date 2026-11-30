import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { sqlTokensSource, type sqlTokens } from '@xtea/model';
import { consoleStatement, type ConsoleResult } from './sql-console-statement';
import { StorageError } from './errors';
import { sqlitePath, sqlitePathSource } from './sqlite-path';

export const CONSOLE_SQL_BUDGET_MS = 5000;
/** A success reply proves COMMIT; without it, commit admission is only a possibility. */
export class ConsoleProcessError extends StorageError {
  constructor(
    message: string,
    status: 422 | 503,
    public readonly outcome: 'committed' | 'rolled-back' | 'commit-uncertain',
  ) {
    super(message, status);
  }
}
export type ConsoleModule = { physical: string; name: string; rows: string; archive: boolean };
export type ConsoleJob = {
  file: string;
  remote: boolean;
  integrity?: { sha256: string; size: number };
} & (
  | { kind: 'execute'; sql: string; confirmed: boolean }
  | { kind: 'modules'; names: [string, string][] }
);
export type ConsoleJobOptions = {
  signal?: AbortSignal;
  authorize?: () => boolean;
  onStarted?: () => void;
  budgetMs?: number;
};

/** Embedded, dependency-local program. The watchdog is a separate thread in the
 * disposable child PROCESS: Worker.terminate alone cannot interrupt native SQLite. */
function consoleChildProgram(
  load: NodeRequire,
  run: typeof consoleStatement,
  tokenize: typeof sqlTokens,
  pathForSQLite: typeof sqlitePath,
) {
  const { DatabaseSync } = load('node:sqlite') as typeof import('node:sqlite');
  const { Worker } = load('node:worker_threads') as typeof import('node:worker_threads');
  const fs = load('node:fs') as typeof import('node:fs');
  const signal = new Int32Array(new SharedArrayBuffer(8));
  const guard = new Worker(
    `
    const { workerData, parentPort } = require('node:worker_threads');
    const fs = require('node:fs'); const { createInterface } = require('node:readline');
    const signal = new Int32Array(workerData.signal); let deadline = 0n; let received = false;
    function kill(marker) { if (marker) fs.writeSync(1, marker + '\\n'); process.kill(process.pid, 'SIGKILL'); }
    const input = fs.createReadStream(null, { fd: 0, autoClose: false });
    const lines = createInterface({ input, crlfDelay: Infinity });
    input.on('error', () => kill('')); lines.on('close', () => { const phase = Atomics.load(signal,0); if (phase < 2) kill(''); else if (phase === 3) process.exit(0); });
    lines.on('line', line => {
      if (!received) {
        received = true; let job; try { job = JSON.parse(line); } catch { kill(''); return; }
        deadline = process.hrtime.bigint() + BigInt(job.budgetMs) * 1000000n;
        setTimeout(() => {
          const phase = Atomics.load(signal,0);
          if (phase < 2 && Atomics.compareExchange(signal,0,phase,4) === phase) kill('T');
        }, job.budgetMs);
        parentPort.postMessage({ job, deadline }); return;
      }
      if (line === 'COMMIT') {
        if (process.hrtime.bigint() > deadline || Atomics.compareExchange(signal,0,1,2) !== 1) { kill('T'); return; }
        Atomics.store(signal,1,1); Atomics.notify(signal,1);
        // COMMIT contains no user SQL; a stuck native I/O is still bounded, but
        // must be reported as uncertain rather than falsely promising rollback.
        setTimeout(() => { if (Atomics.load(signal,0) === 2) kill('U'); }, 3000);
      } else if (Atomics.load(signal,0) !== 2) kill('');
    });
    parentPort.postMessage({ ready: true });
  `,
    { eval: true, workerData: { signal: signal.buffer } },
  );
  guard.on('error', () => process.exit(1));
  guard.on('message', (message) => {
    if (message.ready) {
      process.stdout.write('R\n');
      return;
    }
    let db: import('node:sqlite').DatabaseSync | undefined;
    let reply: { result?: ConsoleResult | ConsoleModule[]; error?: string };
    try {
      const input = message.job as ConsoleJob & { budgetMs: number };
      input.file = pathForSQLite(input.file);
      if (input.integrity) {
        if (!fs.lstatSync(input.file).isFile())
          throw new Error('副DBは通常ファイルではありません。');
        const hash = (load('node:crypto') as typeof import('node:crypto')).createHash('sha256');
        const fd = fs.openSync(input.file, 'r');
        const buffer = Buffer.allocUnsafe(1024 * 1024);
        let size = 0;
        try {
          let n;
          while ((n = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) {
            size += n;
            hash.update(buffer.subarray(0, n));
          }
        } finally {
          fs.closeSync(fd);
        }
        if (size !== input.integrity.size || hash.digest('hex') !== input.integrity.sha256)
          throw new Error('副DBのサイズまたはハッシュが一致しません。');
      }
      db = new DatabaseSync(pathForSQLite(input.file), {
        readOnly: input.remote,
        timeout: 1000,
        enableForeignKeyConstraints: true,
      });
      fs.writeSync(1, 'S\n');
      if (input.kind === 'execute') {
        tokenize(input.sql);
        const beforeCommit = () => {
          if (
            process.hrtime.bigint() > message.deadline ||
            Atomics.compareExchange(signal, 0, 0, 1) !== 0
          )
            throw new Error('SQL実行の制限時間を超えました。');
          fs.writeSync(1, 'P\n');
          Atomics.wait(signal, 1, 0, 5000);
          if (Atomics.load(signal, 1) !== 1) throw new Error('SQLの確定が許可されませんでした。');
        };
        reply = { result: run(db, input.sql, input.confirmed, input.remote, beforeCommit, load) };
      } else {
        db.exec('BEGIN');
        const names = new Map(input.names);
        const archived = new Set(
          !input.remote &&
            db
              .prepare(
                "SELECT 1 FROM sqlite_schema WHERE type='table' AND name='xtea_schema_archives'",
              )
              .get()
            ? db
                .prepare('SELECT physical FROM xtea_schema_archives')
                .all()
                .map((row) => String(row.physical).toLowerCase())
            : [],
        );
        const modules: ConsoleModule[] = [];
        for (const row of db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
          )
          .iterate()) {
          if (modules.length >= 20000) throw new Error('モジュール一覧は20000表までです。');
          const physical = String(row.name);
          const quote = '"' + physical.replaceAll('"', '""') + '"';
          const count = db.prepare('SELECT COUNT(*) AS n FROM ' + quote);
          count.setReadBigInts(true);
          modules.push({
            physical,
            name: names.get(physical.toLowerCase()) ?? 'N/A',
            rows: String(count.get()!.n),
            archive: archived.has(physical.toLowerCase()),
          });
        }
        db.exec('ROLLBACK');
        reply = { result: modules };
      }
    } catch (error) {
      reply = { error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (db?.isOpen) {
        if (db.isTransaction) db.exec('ROLLBACK');
        db.close();
      }
    }
    Atomics.store(signal, 0, 3);
    // Node handles partial/backpressured writes; the parent closes stdin as
    // soon as the complete reply arrives, releasing the guard before exit.
    process.stdout.write('D' + JSON.stringify(reply) + '\n', () => process.exit(0));
  });
}

/** Inspectable closed program boundary, shared by execution and serialization guard. */
export function consoleProcessSource(): string {
  return `const __name=(fn,name)=>Object.defineProperty(fn,'name',{value:name,configurable:true}); ${sqlitePathSource()} (${consoleChildProgram.toString()})(require,${consoleStatement.toString()},${sqlTokensSource()},sqlitePath);`;
}

export function runConsoleProcess(
  job: ConsoleJob,
  options: ConsoleJobOptions = {},
): Promise<ConsoleResult | ConsoleModule[]> {
  const budgetMs = options.budgetMs ?? CONSOLE_SQL_BUDGET_MS;
  if (!Number.isInteger(budgetMs) || budgetMs < 50 || budgetMs > CONSOLE_SQL_BUDGET_MS)
    throw new Error('Invalid console execution budget.');
  const source = consoleProcessSource();
  // This fixed program needs only OS temporary/system paths and locale. In
  // particular, never pass service secrets or Node startup/preload options.
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'TZ', 'LANG', 'LC_ALL'])
    if (process.env[key] !== undefined) env[key] = process.env[key];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--no-warnings', '-e', source], {
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      env,
    });
    let tail = '';
    let size = 0;
    let commitAdmitted = false;
    let timeout = false;
    let uncertain = false;
    let error = '';
    let reply: { result?: ConsoleResult | ConsoleModule[]; error?: string } | undefined;
    const decoder = new StringDecoder('utf8');
    const stop = (message: string) => {
      error ||= message;
      if (commitAdmitted) uncertain = true;
      child.kill('SIGKILL');
    };
    // Once commit is admitted, drain its bounded native phase rather than
    // reporting a false rollback on logout/disconnect.
    const abort = () => {
      if (!commitAdmitted) stop('SQL実行を中止しました。未確定の変更は取り消されました。');
    };
    let fuse = setTimeout(() => stop('SQL実行プロセスの準備が完了しませんでした。'), 5000);
    const deadlineFailure = () => {
      if (commitAdmitted) uncertain = true;
      else timeout = true;
      stop('SQL実行プロセスの応答がありません。');
    };
    child.stderr.resume();
    child.stdin.on('error', () => {
      if (!reply) stop('SQL実行プロセスとの通信に失敗しました。');
    });
    child.on('error', () => stop('SQL実行プロセスを起動できません。'));
    options.signal?.addEventListener('abort', abort, { once: true });
    if (options.signal?.aborted) abort();
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > 4_000_000) {
        stop('SQL応答が大きすぎます。');
        return;
      }
      tail += decoder.write(chunk);
      let at;
      while ((at = tail.indexOf('\n')) >= 0) {
        const line = tail.slice(0, at);
        tail = tail.slice(at + 1);
        if (line === 'R') {
          clearTimeout(fuse);
          fuse = setTimeout(deadlineFailure, budgetMs + 5000);
          child.stdin.write(JSON.stringify({ ...job, budgetMs }) + '\n');
        } else if (line === 'S') {
          try {
            options.onStarted?.();
          } catch {
            stop('SQL実行状態を確認できません。');
          }
        } else if (line === 'T') {
          timeout = true;
          child.kill('SIGKILL');
        } else if (line === 'U') {
          uncertain = true;
          child.kill('SIGKILL');
        } else if (line === 'P') {
          try {
            if (error || options.signal?.aborted || options.authorize?.() === false) {
              stop('SQLの確定前に認証または実行許可が終了しました。');
              continue;
            }
            commitAdmitted = true;
            child.stdin.write('COMMIT\n');
          } catch {
            stop('SQLの確定前に実行許可を確認できません。');
          }
        } else if (line.startsWith('D')) {
          try {
            reply = JSON.parse(line.slice(1));
            // Release the watchdog's fd-0 read before awaiting process exit;
            // otherwise Windows can retain a native read during Worker teardown.
            child.stdin.end();
          } catch {
            stop('SQL実行プロセスの応答が不正です。');
          }
        }
      }
    });
    // Never report timeout/cancellation before the OS has reaped the process:
    // SQLite's journal recovery and lock release are then safe for the successor.
    child.on('close', (code) => {
      clearTimeout(fuse);
      options.signal?.removeEventListener('abort', abort);
      child.stdin.destroy();
      // D is emitted only after COMMIT/rollback and connection cleanup. A
      // complete success reply remains authoritative even if teardown then
      // exits abnormally; never tell the owner that a committed update rolled back.
      if (reply?.result) resolve(reply.result);
      else if (reply?.error) reject(new ConsoleProcessError(reply.error, 422, 'rolled-back'));
      else if (uncertain || commitAdmitted)
        reject(
          new ConsoleProcessError(
            'SQL確定の結果を確認できません。変更が確定した可能性があります。データを確認してから再実行してください。',
            503,
            'commit-uncertain',
          ),
        );
      else if (timeout)
        reject(
          new ConsoleProcessError(
            'SQL実行の制限時間（' +
              budgetMs +
              'ms）を超えたため終了しました。未確定の変更は取り消されました。',
            422,
            'rolled-back',
          ),
        );
      else
        reject(
          new ConsoleProcessError(
            error ||
              (code !== 0 || !reply
                ? 'SQL実行プロセスが終了しました。未確定の変更は取り消されました。'
                : 'SQL実行結果を確認できません。未確定の変更は取り消されました。'),
            422,
            'rolled-back',
          ),
        );
    });
  });
}
