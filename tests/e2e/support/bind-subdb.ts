import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { e2eDataRoot } from './data-root';

const exec = promisify(execFile);

/** Exercise the real local control plane without transpiling the server for each bind. */
export async function bindSubDb(project: string, id: string, source: string, document: string) {
  const { stdout } = await exec(
    process.execPath,
    [resolve('dist/server/subdb.mjs'), 'bind', project, id, source, '--document', document],
    { env: { ...process.env, XTEA_DATA_DIR: e2eDataRoot() }, windowsHide: true },
  );
  return JSON.parse(stdout) as { document: string; id: string; file: string; size: number };
}
