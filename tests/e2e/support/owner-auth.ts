import type { APIRequestContext } from '@playwright/test';
import { spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { mkdir, rmdir } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep, toNamespacedPath } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { e2eDataRoot } from './data-root';

// Only used for the selected disposable E2E data root. Never a platform default.
export const testOwnerId = 'e2e-owner';
export const ownerSecretPath = resolve('.scratch/e2e-auth/owner-secret');
export const testOwnerPassword = () => readFileSync(ownerSecretPath, 'utf8');
export const ownerStatePath = (baseURL: string) =>
  resolve('.scratch/e2e-auth', `owner-${new URL(baseURL).port}.json`);

/** Browser tests always obtain a real server-issued session, never a fabricated identity. */
export async function loginOwner(
  request: APIRequestContext,
  baseURL: string,
  id: string,
  password: string,
) {
  const origin = new URL(baseURL).origin;
  const response = await request.post(origin + '/api/auth/login', {
    headers: { Origin: origin },
    data: { id, password },
  });
  if (!response.ok()) throw Error('Test owner login failed: ' + response.status());
  const body = await response.json();
  if (!body.authenticated || body.user?.id !== id)
    throw Error('Test owner login did not return an authenticated owner.');
}
/** Four workers can initialize together, but the server admits only two concurrent
 * derivations. Queue fixture logins before sending a request; never retry a 429.
 * The lock is scoped to the disposable server's run root, shared by all workers. */
export async function loginTestOwner(request: APIRequestContext, baseURL: string) {
  const lock = join(e2eDataRoot(), '.e2e-owner-login');
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      await mkdir(lock);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      if (Date.now() >= deadline) throw Error('Timed out waiting for the test owner login lock.');
      await delay(50);
    }
  }
  try {
    await loginOwner(request, baseURL, testOwnerId, testOwnerPassword());
  } finally {
    await rmdir(lock);
  }
}

/** Absence of a live login is a successful anonymous response, not an HTTP error.
 * Do not turn a transport/auth service failure or a wrong principal into a new login. */
async function testOwnerIsAuthenticated(request: APIRequestContext, baseURL: string) {
  const origin = new URL(baseURL).origin;
  const response = await request.get(origin + '/api/auth/session', { headers: { Origin: origin } });
  try {
    if (!response.ok()) throw Error('Test owner session check failed: ' + response.status());
    const status = await response.json();
    if (status.authenticated === false && status.protection === 'enforced') return false;
    if (
      status.authenticated === true &&
      status.protection === 'enforced' &&
      status.user?.id === testOwnerId &&
      status.user.role === 'owner'
    )
      return true;
    throw Error('Test owner session check returned an unexpected principal or status.');
  } finally {
    await response.dispose();
  }
}

export async function checkedTestOwnerState(request: APIRequestContext, baseURL: string) {
  if (!(await testOwnerIsAuthenticated(request, baseURL))) await loginTestOwner(request, baseURL);
  return request.storageState();
}

/** Packaged CLI provisioning/recovery is permitted only in an isolated scratch directory. */
export async function localOwner(
  root: string,
  action: 'setup' | 'recover',
  id: string,
  password: string,
) {
  const path = resolve(root);
  const child = relative(resolve('.scratch'), path);
  if (
    !child ||
    toNamespacedPath(path).toLowerCase() === toNamespacedPath(e2eDataRoot()).toLowerCase() ||
    child.toLowerCase() === 'e2e-runs' ||
    child.toLowerCase() === 'e2e-projects' ||
    child.startsWith('..') ||
    isAbsolute(child) ||
    child.includes(sep)
  )
    throw Error('Owner fixture requires a dedicated direct scratch directory.');
  const parent = lstatSync(resolve('.scratch'));
  const directory = lstatSync(path);
  if (
    !parent.isDirectory() ||
    parent.isSymbolicLink() ||
    !directory.isDirectory() ||
    directory.isSymbolicLink()
  )
    throw Error('Owner fixture requires a real directory.');
  const processChild = spawn(
    process.execPath,
    [resolve('dist/server/index.mjs'), 'owner', action],
    {
      env: { ...process.env, XTEA_DATA_DIR: path, XTEA_PORT: '0' },
      windowsHide: true,
      stdio: ['pipe', 'ignore', 'ignore'],
    },
  );
  const exited = new Promise<number | null>((done, fail) => {
    processChild.once('error', fail);
    processChild.once('close', done);
  });
  processChild.stdin.on('error', () => {});
  processChild.stdin.end((action === 'setup' ? id + '\n' : '') + password + '\n' + password + '\n');
  if ((await exited) !== 0) throw Error('Could not provision the isolated test owner.');
}
