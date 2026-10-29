import { request, type FullConfig } from '@playwright/test';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { resolve } from 'node:path';
import { ownerIdentity } from '../../../apps/server/src/owner-credentials';
import { e2eDataRoot } from './data-root';
import {
  loginTestOwner,
  ownerSecretPath,
  ownerStatePath,
  testOwnerId,
  testOwnerPassword,
} from './owner-auth';

/** Provision ONLY the selected disposable test root, then use the same login as a real client. */
export default async function ownerAuthSetup(config: FullConfig) {
  const baseURL = config.projects[0]?.use.baseURL;
  if (!baseURL) throw Error('Test owner requires the allocated browser server URL.');
  const root = e2eDataRoot();
  const existing = ownerIdentity(root);
  if (existing && existing.id !== testOwnerId)
    throw Error('The disposable E2E root already has a different owner; refusing to replace it.');
  const stateDirectory = resolve('.scratch/e2e-auth');
  const state = ownerStatePath(baseURL);
  mkdirSync(stateDirectory, { recursive: true, mode: 0o700 });
  const directory = lstatSync(stateDirectory);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    (process.platform !== 'win32' && (directory.mode & 0o077) !== 0)
  )
    throw Error('The E2E auth-state directory is not private.');
  // The disposable owner has a random test-only credential, not a tracked
  // password or platform default. Keep it across runs so simultaneous test
  // servers do not recover and revoke one another's sessions.
  let generated = false;
  try {
    const fd = openSync(ownerSecretPath, 'wx', 0o600);
    try {
      writeFileSync(fd, randomBytes(32).toString('base64url'), 'utf8');
    } finally {
      closeSync(fd);
    }
    generated = true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  }
  const secret = lstatSync(ownerSecretPath);
  if (
    !secret.isFile() ||
    secret.isSymbolicLink() ||
    secret.nlink !== 1 ||
    (process.platform !== 'win32' && (secret.mode & 0o077) !== 0)
  )
    throw Error('The disposable E2E owner secret is not private.');
  const password = testOwnerPassword();
  if (!/^[A-Za-z0-9_-]{43}$/.test(password)) throw Error('The E2E owner secret is invalid.');
  if (!existing || generated) {
    const action = existing ? 'recover' : 'setup';
    const child = spawn(process.execPath, [resolve('dist/server/index.mjs'), 'owner', action], {
      env: { ...process.env, XTEA_DATA_DIR: root, XTEA_PORT: '0' },
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    const exited = new Promise<number | null>((done, fail) => {
      child.once('error', fail);
      child.once('close', done);
    });
    child.stdin.on('error', () => {});
    child.stdin.end((existing ? '' : `${testOwnerId}\n`) + `${password}\n${password}\n`);
    if ((await exited) !== 0) throw Error('Could not locally provision the disposable E2E owner.');
  }
  if (existsSync(state)) {
    const old = lstatSync(state);
    if (!old.isFile() || old.isSymbolicLink() || old.nlink !== 1)
      throw Error('The previous E2E auth state is not a private regular file.');
    rmSync(state);
  }
  closeSync(openSync(state, 'wx', 0o600));
  let complete = false;
  const api = await request.newContext({ baseURL }).catch((error: unknown) => {
    rmSync(state, { force: true });
    throw error;
  });
  try {
    await loginTestOwner(api, baseURL);
    await api.storageState({ path: state });
    complete = true;
  } finally {
    try {
      await api.dispose();
    } finally {
      if (!complete) rmSync(state, { force: true });
    }
  }
  return () => rmSync(state, { force: true });
}
