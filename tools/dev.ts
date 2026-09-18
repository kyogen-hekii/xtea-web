import { createServer, type ViteDevServer } from 'vite';
import { startServer } from '../apps/server/src/start';

const api = startServer({ development: true });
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
