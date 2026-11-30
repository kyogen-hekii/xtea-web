// Local, unsigned macOS arm64/x64 installation. Target-native dependencies
// must already be installed from the lock on the Mac that built the stage.
import { runLocalInstaller } from './install-windows.mjs';

await runLocalInstaller('darwin', process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
