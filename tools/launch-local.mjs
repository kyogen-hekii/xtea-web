// Installed verbatim. Node 24.x is supplied separately; no checkout is needed.
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

function canonical(path) {
  if (!isAbsolute(path)) throw new Error('Use absolute install and data root paths.');
  const absolute = resolve(path);
  if (existsSync(absolute)) return realpathSync.native(absolute);
  return join(canonical(dirname(absolute)), relative(dirname(absolute), absolute));
}

export function separateRoots(install, data) {
  const paths = [canonical(install), canonical(data)];
  // Refuse case-only aliases on macOS as well as Windows. APFS is usually
  // case-insensitive, including for paths whose final components do not exist yet.
  const [a, b] = paths.map((path) =>
    ['win32', 'darwin'].includes(process.platform) ? path.normalize('NFC').toLowerCase() : path,
  );
  if (
    a === b ||
    a.startsWith(b.endsWith(sep) ? b : b + sep) ||
    b.startsWith(a.endsWith(sep) ? a : a + sep)
  )
    throw new Error('Install and data roots must not contain one another.');
  return paths;
}

export function assertNode() {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major !== 24 || minor < 19) throw new Error('Use Node >=24.19.0 <25.');
}

export async function withInstallLock(root, operation) {
  const lock = join(root, 'operation.lock');
  let fd;
  try {
    fd = openSync(lock, 'wx');
  } catch (error) {
    if (error.code === 'EEXIST')
      throw new Error(
        'Install is in use or was interrupted. Stop the server before updating; see the recovery runbook.',
      );
    throw error;
  }
  try {
    writeFileSync(fd, String(process.pid) + '\n');
    return await operation();
  } finally {
    closeSync(fd);
    rmSync(lock);
  }
}

export function releaseDirectory(root, id) {
  if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw new Error('Invalid release ID.');
  const releases = join(root, 'releases');
  const directory = join(releases, id);
  for (const path of [releases, directory]) {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink())
      throw new Error(`Not a plain release directory: ${path}`);
  }
  return directory;
}

export function selectRelease(root, id) {
  releaseDirectory(root, id);
  const pending = join(root, '.active-' + randomUUID());
  try {
    writeFileSync(pending, id + '\n', { flag: 'wx', flush: true });
    // One same-volume rename; do not delete the old pointer first.
    renameSync(pending, join(root, 'active.txt'));
  } finally {
    rmSync(pending, { force: true });
  }
}

export function serverEnvironment(data, port) {
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535)
    throw new Error('Port must be an integer from 1 to 65535.');
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !/^(XTEA_|NODE_OPTIONS$|NODE_PATH$)/i.test(key)),
  );
  return { ...env, XTEA_DATA_DIR: data, XTEA_PORT: port, XTEA_HOST: '127.0.0.1' };
}

export async function launch(root, args, candidate, allowActive = false) {
  assertNode();
  const [action, dataRoot, port = '4317', ...rest] = args;
  if (!['start', 'owner-setup', 'owner-recover'].includes(action) || !dataRoot || rest.length)
    throw new Error(
      'Usage: node launch-local.mjs start|owner-setup|owner-recover <absolute data root> [port]',
    );
  const [install, data] = separateRoots(root, dataRoot);
  const env = serverEnvironment(data, port);
  await withInstallLock(install, async () => {
    const active = readFileSync(join(install, 'active.txt'), 'utf8').trim();
    const release = releaseDirectory(install, candidate ?? active);
    if (candidate) {
      if (active === candidate && !allowActive)
        throw new Error('The rehearsal release is already active.');
      const marker = lstatSync(join(release, 'LOCAL-INSTALL.json'));
      if (!marker.isFile() || marker.isSymbolicLink())
        throw new Error('Not a completed local install.');
    }
    mkdirSync(data, { recursive: true });
    const params =
      action === 'start' ? [] : ['owner', action === 'owner-setup' ? 'setup' : 'recover'];
    // On Windows the foreground console sends Ctrl+C to both processes. Keep
    // the interlock until the server has actually exited and closed SQLite.
    const interrupt = () => {
      if (process.platform !== 'win32') child.kill('SIGINT');
    };
    const terminate = () => {
      child.kill('SIGTERM');
    };
    const child = spawn(process.execPath, [join(release, 'server', 'index.mjs'), ...params], {
      cwd: release,
      env,
      stdio: 'inherit',
    });
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', terminate);
    try {
      process.exitCode = await new Promise((done, fail) => {
        child.once('error', fail);
        child.once('close', (code) => done(code ?? 1));
      });
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', terminate);
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await launch(dirname(fileURLToPath(import.meta.url)), process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
