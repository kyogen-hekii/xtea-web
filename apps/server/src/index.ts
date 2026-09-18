import { startServer } from './start';

try {
  const { close, ready } = startServer();
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    const deadline = setTimeout(() => process.exit(1), 5000);
    deadline.unref();
    void close()
      .catch((error) => {
        console.error(error);
        process.exitCode = 1;
      })
      .finally(() => clearTimeout(deadline));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  await ready;
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
