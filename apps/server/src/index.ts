import { defaultDataDirectory, startServer } from './start';
import { OwnerCommandError, runOwnerCommand } from './owner-cli';
import { OwnerCredentialError } from './owner-credentials';
import { SQLitePathError } from '@xtea/storage';

// A host injection seam, not an HTTP/guest setting. The normal CLI leaves the
// production monotonic clock intact; test bootstrap can control the built scan.
export { listReadScanClock } from '../../../packages/storage/src/application-list-scan-clock';

const args = process.argv.slice(2);
const ownerMode = args[0] === 'owner';
try {
  if (ownerMode) {
    await runOwnerCommand(args.slice(1), process.env.XTEA_DATA_DIR ?? defaultDataDirectory());
  } else if (args.length > 1 || (args.length === 1 && args[0] !== '--dev-skip-login')) {
    throw new Error('使い方: 引数なし、--dev-skip-login、または owner setup / owner recover');
  } else {
    const { close, ready } = startServer({ devSkipLogin: args[0] === '--dev-skip-login' });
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
  }
} catch (error) {
  console.error(
    ownerMode &&
      !(error instanceof OwnerCommandError) &&
      !(error instanceof OwnerCredentialError) &&
      !(error instanceof SQLitePathError)
      ? '所有者の認証情報を保存できませんでした。保存先を確認してください。'
      : error instanceof Error
        ? error.message
        : '起動に失敗しました。',
  );
  process.exitCode = 1;
}
