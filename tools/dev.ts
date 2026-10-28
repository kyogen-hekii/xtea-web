import { createServer, type ViteDevServer } from 'vite';
import { startServer } from '../apps/server/src/start';

const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && args[0] !== '--dev-skip-login'))
  throw new Error('使い方: npm run dev または npm run dev:nologin');
const api = startServer({ development: true, devSkipLogin: args[0] === '--dev-skip-login' });
let web: ViteDevServer | undefined;
let stopping = false;
const shutdown = async () => {
  if (stopping) return;
  stopping = true;
  await Promise.allSettled([web?.close(), api.close()]);
};
process.on('SIGINT', () => {
  void shutdown();
});
process.on('SIGTERM', () => {
  void shutdown();
});
try {
  await api.ready;
  if (!stopping) web = await createServer();
  if (!web) throw new Error('開発サーバーの起動を中止しました。');
  if (stopping) await web.close();
  else {
    await web.listen();
    web.printUrls();
  }
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  await shutdown();
}
