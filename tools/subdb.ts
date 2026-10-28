import { ProjectStore } from '../packages/storage/src/index';
import { defaultDataDirectory } from '../apps/server/src/start';

const args = process.argv.slice(2);
const option = args.indexOf('--document');
const document = option >= 0 && option === args.length - 2 ? args[option + 1] : undefined;
if (document) args.splice(option, 2);
const [command, project, id, source, ...extra] = args;
if (
  !project ||
  extra.length ||
  (option !== -1 && (!document || args.includes('--document'))) ||
  (command === 'list' && document !== undefined) ||
  (command === 'bind' && (!id || !source)) ||
  (command === 'unbind' && (!id || source)) ||
  (command === 'list' && (id || source)) ||
  !['bind', 'unbind', 'list'].includes(command ?? '')
) {
  console.error(
    'Usage: npm run subdb -- bind <project> <subdb-id> <sqlite-path> [--document <system-id>] | unbind <project> <subdb-id> [--document <system-id>] | list <project>',
  );
  process.exitCode = 2;
} else {
  try {
    const store = new ProjectStore(process.env.XTEA_DATA_DIR ?? defaultDataDirectory());
    if (command === 'bind') {
      const result = store.bindSubDb(project, id!, source!, document);
      console.log(
        JSON.stringify({
          document: result.document,
          id: result.id,
          file: 'subdb/' + result.sha256 + '.sqlite3',
          size: result.size,
        }),
      );
    } else if (command === 'unbind') {
      console.log(JSON.stringify({ id, removed: store.unbindSubDb(project, id!, document) }));
    } else console.log(JSON.stringify(store.subDbs(project)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
