import { randomUUID } from 'node:crypto';
import { ProjectStore } from '../../packages/storage/src/index';

const [root, id, functionId] = process.argv.slice(2);
const store = new ProjectStore(root!);
const state = await store.startExecution(
  id!,
  functionId!,
  {
    requestId: randomUUID(),
    definitionRevision: 1,
    parameters: {},
  },
  'crashed-tab',
);
process.send?.(state);
// The parent kills this process with the SQLite transaction still open.
setInterval(() => {}, 1000);
