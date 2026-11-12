/** Fixed unit-owned Node child. No external program, Java, network or user DB. */
import { mkdtempSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { o09ProducerDefinition } from './o09-producer';
import { ProjectStore } from '../../packages/storage/src/index';
import { openDatabase } from '../../packages/storage/src/sqlite';
import { physicalTable } from '../../packages/storage/src/application-store';
const [mode, parent, ready] = process.argv.slice(2);
if (!['normal', 'cancel'].includes(mode ?? '') || !parent || !ready)
  throw Error('Fixture arguments required');
const model = o09ProducerDefinition(false, mode === 'cancel' ? 'cancel' : 'normal'),
  root = mkdtempSync(join(parent, 'child-')),
  store = new ProjectStore(root),
  id = store.create({ name: 'Fixture child' }).id;
try {
  store.saveApplication(id, 0, model.definition);
  store.applyApplication(id, 1, model.document.id);
  const state = await store.startExecution(
    id,
    model.root,
    { requestId: randomUUID(), definitionRevision: 1, parameters: {} },
    'owner',
  );
  const file = join(root, id, 'data.sqlite3'),
    db = openDatabase(file);
  let physical: string, rows: unknown;
  try {
    physical = physicalTable(db, model.document.id, model.table);
    rows = db.prepare('SELECT ID FROM "' + physical.replaceAll('"', '""') + '" ORDER BY ID').all();
  } finally {
    db.close();
  }
  const observation = { state: state.status, file, physical, rows };
  writeFileSync(ready + '.tmp', JSON.stringify(observation));
  renameSync(ready + '.tmp', ready);
  if (mode === 'cancel') {
    if (state.status !== 'waiting') throw Error('Expected real definition wait');
    await new Promise(() => setInterval(() => {}, 1000));
  }
  process.stdout.write(JSON.stringify(observation) + '\n');
} finally {
  await store.closeExecutions();
}
