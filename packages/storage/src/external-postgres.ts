import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ExternalAdapter, ExternalResult } from './external-database';
import { StorageError } from './errors';

export class PostgreSqlFailure extends StorageError {
  constructor(readonly code: string) {
    super(
      'PostgreSQL: ' +
        (code ? '処理が失敗しました (' + code + ')。' : '接続または応答が失敗しました。'),
      422,
    );
  }
}

let worker: Worker | undefined;
function bridge() {
  if (worker) return worker;
  const source = import.meta.url.endsWith('.ts');
  const entry = new URL(
    source ? './external-postgres-worker.ts' : './external-postgres-worker.mjs',
    import.meta.url,
  );
  const child = source
    ? new Worker(
        `const { loader, entry } = require('node:worker_threads').workerData; require(loader); require(entry);`,
        {
          eval: true,
          workerData: {
            loader: createRequire(import.meta.url).resolve('tsx/cjs'),
            entry: fileURLToPath(entry),
          },
          execArgv: [],
        },
      )
    : new Worker(entry, { execArgv: [], resourceLimits: { maxOldGenerationSizeMb: 128 } });
  worker = child;
  child.unref();
  const clear = () => {
    if (worker === child) worker = undefined;
  };
  child.on('error', clear);
  child.on('exit', clear);
  return child;
}

/** Runtime host/SQLite callbacks are synchronous. Network, PostgreSQL deadlines
 * and the bounded pool live off-thread; never send driver messages or secrets to guests. */
export const postgresAdapter: ExternalAdapter = {
  query(connection, sql, params = [], tx) {
    const child = bridge();
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    try {
      child.postMessage({ connection, sql, params, tx, signal, port: port2 }, [port2]);
      if (Atomics.wait(signal, 0, 0, 8500) === 'timed-out') {
        if (worker === child) worker = undefined;
        void child.terminate();
        throw new PostgreSqlFailure('57014');
      }
      const reply = receiveMessageOnPort(port1)?.message as
        | { ok: true; result: ExternalResult }
        | { ok: false; code: string }
        | undefined;
      if (!reply?.ok) throw new PostgreSqlFailure(reply?.code ?? '');
      return reply.result;
    } finally {
      port1.close();
    }
  },
};
