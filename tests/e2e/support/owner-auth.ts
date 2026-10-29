import type { APIRequestContext } from '@playwright/test';
import { spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { isAbsolute, relative, resolve, sep, toNamespacedPath } from 'node:path';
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
export const loginTestOwner = (request: APIRequestContext, baseURL: string) =>
  loginOwner(request, baseURL, testOwnerId, testOwnerPassword());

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
