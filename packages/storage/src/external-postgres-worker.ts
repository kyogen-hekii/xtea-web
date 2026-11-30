import { createHash } from 'node:crypto';
import { parentPort, type MessagePort } from 'node:worker_threads';
import { checkServerIdentity } from 'node:tls';
import pg from 'pg';
import type { Pool, PoolClient } from 'pg';
import type { SQLInputValue } from 'node:sqlite';
import type { ExternalConnection, ExternalResult, ExternalRow } from './external-database';

const pools = new Map<string, Pool>();
const active = new Map<
  string,
  { key: string; client: PoolClient; idle: boolean; detach: () => void }
>();
const budget = 8_000_000;
pg.types.setTypeParser(pg.types.builtins.DATE, String);
pg.types.setTypeParser(pg.types.builtins.TIMESTAMP, String);
pg.types.setTypeParser(pg.types.builtins.TIMESTAMPTZ, String);

function pool(key: string, config: ExternalConnection) {
  const existing = pools.get(key);
  if (existing) return existing;
  if (pools.size >= 16) {
    const free = [...pools].find(([, item]) => item.totalCount === item.idleCount);
    if (!free) throw Object.assign(new Error(), { code: '53300' });
    pools.delete(free[0]);
    void free[1].end();
  }
  const created = new pg.Pool({
    host: config.host,
    port: config.port,
    database: config.database,
    user: config.user,
    password: config.password,
    ssl: config.tls
      ? {
          rejectUnauthorized: true,
          checkServerIdentity: (_hostname, cert) => checkServerIdentity(config.host, cert),
        }
      : false,
    max: 4,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 2000,
    statement_timeout: 2500,
    lock_timeout: 2000,
    idle_in_transaction_session_timeout: 30000,
    options: '-c search_path=pg_catalog -c timezone=UTC -c DateStyle=ISO,YMD',
    application_name: 'xtea-web',
  });
  created.on('error', () => {
    /* Idle connection was already removed by pg. */
  });
  pools.set(key, created);
  return created;
}

type Request = {
  connection: ExternalConnection;
  sql: string;
  params: SQLInputValue[];
  tx?: string;
  port: MessagePort;
  signal: Int32Array;
};
async function run(request: Request): Promise<ExternalResult> {
  const { connection, sql, params, tx } = request;
  const key = createHash('sha256').update(JSON.stringify(connection)).digest('hex');
  const current = tx ? active.get(tx) : undefined;
  if (tx && (sql === 'BEGIN' ? current : current?.key !== key))
    throw Object.assign(new Error(), { code: '25000' });
  const client = current?.client ?? (await pool(key, connection).connect());
  if (current) current.idle = false;
  let broken = true;
  const finishes = sql === 'ROLLBACK' || sql.startsWith('PREPARE TRANSACTION ');
  client.on('error', ignoreClientError);
  try {
    const result = await new Promise<ExternalResult>((resolve, reject) => {
      // Event mode avoids pg's unbounded accumulation of result rows.
      const rows: ExternalRow[] = [];
      let length = 0;
      const query = new pg.Query({
        text: sql,
        values: params.map((value) =>
          value instanceof Uint8Array
            ? Buffer.from(value)
            : typeof value === 'bigint'
              ? String(value)
              : value,
        ),
      });
      query.on('row', (row: ExternalRow) => {
        if (length > budget) return;
        length += Object.entries(row).reduce(
          (n, [key, value]) =>
            n +
            key.length * 2 +
            (typeof value === 'string'
              ? value.length * 2
              : value instanceof Uint8Array
                ? value.length
                : 8),
          16,
        );
        if (length <= budget) rows.push(row);
      });
      query.once('error', reject);
      query.once('end', (output) => {
        if (length > budget || Array.isArray(output))
          reject(Object.assign(new Error(), { code: '54000' }));
        // PostgreSQL can answer PREPARE in an aborted transaction with a
        // successful ROLLBACK command tag. That is not a durable participant.
        else if (sql.startsWith('PREPARE TRANSACTION ') && output.command !== 'PREPARE')
          reject(Object.assign(new Error(), { code: '25P02' }));
        else resolve({ rows, count: output.rowCount ?? 0 });
      });
      client.query(query);
    });
    if (tx && sql === 'BEGIN') {
      const onIdleError = () => {
        if (active.get(tx)?.idle) {
          active.delete(tx);
          client.off('error', onIdleError);
          client.release(true);
        }
      };
      client.on('error', onIdleError);
      active.set(tx, { key, client, idle: false, detach: () => client.off('error', onIdleError) });
    }
    broken = false;
    return result;
  } catch (error) {
    // A PostgreSQL statement error inside an enlisted transaction requires
    // rollback; leave the client checked out for that rollback. Connection
    // faults/timeouts destroy it even when the caller was already enlisted.
    const code = (error as { code?: string }).code ?? '';
    broken =
      finishes || !/^[0-9A-Z]{5}$/.test(code) || code.startsWith('08') || code.startsWith('57P');
    throw error;
  } finally {
    const retained = tx ? active.get(tx) : undefined;
    client.off('error', ignoreClientError);
    if (!retained || broken || finishes) {
      retained?.detach();
      if (tx) active.delete(tx);
      client.release(broken);
    } else retained.idle = true;
  }
}
function ignoreClientError() {
  /* The enclosing operation/recovery owns the outcome. */
}

parentPort?.on('message', (request: Request) => {
  void run(request)
    .then(
      (result) => request.port.postMessage({ ok: true, result }),
      (error: { code?: string }) =>
        request.port.postMessage({
          ok: false,
          code: /^[0-9A-Z]{5}$/.test(error?.code ?? '') ? error.code : '',
        }),
    )
    .finally(() => {
      request.port.close();
      Atomics.store(request.signal, 0, 1);
      Atomics.notify(request.signal, 0);
    });
});
