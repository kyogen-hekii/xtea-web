import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { existsSync } from 'node:fs';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { ProjectStore } from '@xtea/storage';
import { createApp } from './app';
import { RuntimeSessions } from './runtime-auth';

export function defaultDataDirectory(): string {
  if (process.platform === 'win32')
    return join(
      process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local'),
      'XTeaWeb',
      'projects',
    );
  if (process.platform === 'darwin')
    return join(homedir(), 'Library', 'Application Support', 'XTeaWeb', 'projects');
  return join(
    process.env.XDG_DATA_HOME ?? join(homedir(), '.local', 'share'),
    'xtea-web',
    'projects',
  );
}

export function startServer(
  options: {
    development?: boolean;
    webRoot?: string;
    devSkipLogin?: boolean;
    hostname?: string;
  } = {},
) {
  const hostname = options.hostname ?? '127.0.0.1';
  const devSkipLogin = options.devSkipLogin === true || process.env.XTEA_DEV_SKIP_LOGIN === '1';
  // Keep this separate from the current loopback-only restriction: a future
  // remote transport must still refuse the explicit development bypass.
  if (devSkipLogin && hostname !== '127.0.0.1')
    throw new Error('開発ログイン省略は127.0.0.1のループバック接続でのみ利用できます。');
  if (hostname !== '127.0.0.1') throw new Error('現在は127.0.0.1でのみ待ち受けできます。');
  const port = Number(process.env.XTEA_PORT ?? 4317);
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    throw new Error('XTEA_PORTには1〜65535の整数を指定してください。');
  const origins = ['http://127.0.0.1:' + port, 'http://localhost:' + port];
  if (options.development) origins.push('http://127.0.0.1:5173', 'http://localhost:5173');
  const root = process.env.XTEA_DATA_DIR ?? defaultDataDirectory();
  const webRoot = options.webRoot ?? fileURLToPath(new URL('../web/', import.meta.url));
  if (!options.development && !existsSync(join(webRoot, 'index.html')))
    throw new Error('画面のビルドがありません。先に npm run build を実行してください。');
  const store = new ProjectStore(root);
  const runtimeSessions = new RuntimeSessions(store);
  void runtimeSessions.prepareRecoveryAtStartup();
  const app = createApp(store, origins, { devSkipLogin, runtimeSessions });
  if (!options.development) {
    app.get('/assets/*', serveStatic({ root: webRoot }));
    app.get('/favicon.svg', serveStatic({ path: join(webRoot, 'favicon.svg') }));
    app.get('/', serveStatic({ path: join(webRoot, 'index.html') }));
  }
  let resolveReady!: () => void;
  let rejectReady!: (error: Error) => void;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  const server = serve({ fetch: app.fetch, hostname, port }, () => {
    if (devSkipLogin)
      console.warn('警告: 開発モードでログインを省略しています。このPCでのみ使用してください。');
    console.log('X-TEA Web: http://127.0.0.1:' + port);
    console.log('データ保存先: ' + root);
    resolveReady();
  });
  // Outlast browsers' 5-minute idle sockets so clients close idle connections first. A server close races
  // reuse by pools that ignore the Keep-Alive hint, and its TIME_WAIT can refuse a new connection on Windows.
  if ('keepAliveTimeout' in server) server.keepAliveTimeout = 10 * 60_000;
  server.on('error', (error: NodeJS.ErrnoException) => {
    rejectReady(
      new Error(
        error.code === 'EADDRINUSE'
          ? 'ポート ' +
              port +
              ' は使用中です。既存のX-TEA Webを開くか、XTEA_PORTを変更してください。'
          : error.message,
      ),
    );
  });
  const close = async () => {
    // Stop accepting requests before releasing transaction owners.
    const closed = new Promise<void>((resolve, reject) => {
      if (!server.listening) {
        resolve();
        return;
      }
      server.close((error) => (error ? reject(error) : resolve()));
      if ('closeIdleConnections' in server) server.closeIdleConnections();
    });
    const results = await Promise.allSettled([store.closeExecutions(), closed]);
    try {
      const errors = results.flatMap((result) =>
        result.status === 'rejected' ? [result.reason] : [],
      );
      if (errors.length) throw new AggregateError(errors, 'Server connection disposal failed.');
    } finally {
      runtimeSessions.closeRecovery(results.every((result) => result.status === 'fulfilled'));
    }
  };
  return { server, close, ready };
}
