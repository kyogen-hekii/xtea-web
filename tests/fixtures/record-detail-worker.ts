import { ProjectStore } from '../../packages/storage/src/index';
const [root, id, functionId, worker] = process.argv.slice(2);
const store = new ProjectStore(root!);
const saved: string[] = [];
for (let i = 0; i < 6; i++) {
  const row = store.writeApplicationRecord(id!, functionId!, 'create', {
    definitionRevision: 1,
    values: { ORG: 'O', GROUP: 'G', LABEL: worker + '-' + i },
  });
  saved.push(row!.key.LINE!);
}
process.stdout.write(JSON.stringify(saved));
