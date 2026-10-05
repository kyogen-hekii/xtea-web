import { ProjectStore } from '../../packages/storage/src/index';
import { ensureNumberingJournal } from '../../packages/storage/src/numbering-journal';
import { DatabaseSync } from 'node:sqlite';

const [mode, root, id] = process.argv.slice(2);
if (mode === 'apply') {
  new ProjectStore(root!).applyApplication(id!, 1, process.argv[5]!);
} else {
  const db = new DatabaseSync(root!, { timeout: 10000 });
  try {
    ensureNumberingJournal(db);
  } finally {
    db.close();
  }
}
