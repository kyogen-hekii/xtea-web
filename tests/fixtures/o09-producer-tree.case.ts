import { test, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { writeFileSync, renameSync } from 'node:fs';
import { resolve, join, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { ProjectStore } from '../../packages/storage/src/index';
import { physicalTable } from '../../packages/storage/src/application-store';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { o09ProducerDefinition } from './o09-producer';
test('fixed active real definition plus descendant writer awaits tree termination', async () => {
  const lab = resolve(process.env.XTEA_O09_READER_LAB ?? '');
  if (!lab.startsWith(resolve('.scratch') + sep)) throw Error('Fixture lab outside scratch');
  const model = o09ProducerDefinition(false, 'cancel'),
    store = new ProjectStore(join(lab, 'active-project')),
    id = store.create({ name: 'Tree fixture' }).id;
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const state = await store.startExecution(
    id,
    model.root,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  expect(state.status, state.error).toBe('waiting');
  const file = join(store.root, id, 'data.sqlite3'),
    db = openDatabase(file);
  let physical: string;
  try {
    physical = physicalTable(db, model.document.id, model.table);
  } finally {
    db.close();
  }
  const child = spawn(
    process.execPath,
    [
      '--import',
      'tsx',
      resolve('tests/fixtures/o09-producer-descendant.ts'),
      join(lab, 'descendant.sqlite3'),
    ],
    { cwd: resolve('.'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] },
  );
  try {
    const descendant = await new Promise<{ pid: number; file: string }>((resolveReady, reject) => {
      child.once('message', (value) => resolveReady(value as { pid: number; file: string }));
      child.once('error', reject);
      child.once('exit', (code) => reject(Error('Descendant exited before readiness: ' + code)));
    });
    const publication = {
      workerPid: process.pid,
      vitestPid: process.ppid,
      descendant,
      file,
      physical,
    };
    writeFileSync(join(lab, 'ready.tmp'), JSON.stringify(publication));
    renameSync(join(lab, 'ready.tmp'), join(lab, 'ready.json'));
    // Do not turn this live-worker fixture into a fabricated passing unit result.
    await new Promise(() => setInterval(() => {}, 1000));
  } finally {
    child.kill('SIGKILL');
    await store.closeExecutions();
  }
});
