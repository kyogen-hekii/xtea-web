import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectStore } from '@xtea/storage';
import { primaryKey } from '@xtea/model';

// Read-only source assets; every import, schema application and query uses a new disposable project.
const [runtimePath, dataPath, reportPath, designPath] = process.argv.slice(2);
if (!runtimePath || !dataPath || !reportPath)
  throw new Error(
    'Usage: tsx tools/verify-application.ts <runtime.xeaf> <data.json> <report.json> [design.xead]',
  );
const paths = [runtimePath, dataPath, ...(designPath ? [designPath] : [])];
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const originals = paths.map(hash);
const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-platform-check-')));
const project = store.importLegacy({
  name: '共通基盤の互換性検証',
  files: [runtimePath, ...(designPath ? [designPath] : [])].map((path) => ({
    name: basename(path),
    base64: readFileSync(path).toString('base64'),
  })),
});
const { report } = store.importLegacyData(project.id, {
  base64: readFileSync(dataPath).toString('base64'),
});
const draft = store.application(project.id);
const document = draft.definition.documents.find((item) => item.kind === 'runtime')!;
store.saveApplication(project.id, 0, draft.definition);
store.applyApplication(project.id, 1, document.id);
const started = store.activeApplication(project.id);
const readSmoke = document.functions
  .filter((fn) => ['XF100', 'XF200'].includes(fn.type))
  .map((fn) => {
    try {
      const page = store.applicationList(project.id, fn.id, {});
      return { id: fn.id, type: fn.type, status: 'read-succeeded', total: page.total };
    } catch (error) {
      return {
        id: fn.id,
        type: fn.type,
        status: 'blocked',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  });
const headerDetailSmoke = document.functions
  .filter((fn) => ['XF300', 'XF310'].includes(fn.type))
  .map((fn) => {
    try {
      const first = store.applicationList(project.id, fn.id, {}).records[0];
      if (!first) return { id: fn.id, type: fn.type, status: 'no-data' };
      const table = document.tables.find((table) => table.id === fn.table)!;
      const keys = fn.headerKeys.length ? fn.headerKeys : primaryKey(table);
      const key = Object.fromEntries(
        keys.map((key) => [key, first.values[table.id + '.' + key] ?? null]),
      );
      if (fn.type === 'XF310') {
        const aggregate = store.applicationAggregate(project.id, fn.id, key);
        return { id: fn.id, type: fn.type, status: 'read-succeeded', rows: aggregate.rows.length };
      }
      store.applicationRecord(project.id, fn.id, key);
      const tabs = fn.details.map((detail) => {
        try {
          return {
            id: detail.id,
            table: detail.table,
            status: 'read-succeeded',
            total: store.applicationDetail(project.id, fn.id, detail.id, key, {}).total,
          };
        } catch (error) {
          return {
            id: detail.id,
            table: detail.table,
            status: 'blocked',
            reason: error instanceof Error ? error.message : String(error),
          };
        }
      });
      return {
        id: fn.id,
        type: fn.type,
        status: tabs.every((tab) => tab.status === 'read-succeeded') ? 'read-succeeded' : 'partial',
        tabs,
      };
    } catch (error) {
      return {
        id: fn.id,
        type: fn.type,
        status: 'blocked',
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  });
if (paths.some((path, index) => hash(path) !== originals[index]))
  throw new Error('Source assets changed during verification.');
const result = {
  verifiedAt: new Date().toISOString(),
  scope:
    'Import, value equality, schema activation, session startup and first-page reads only. Not full application compatibility.',
  sessionStartup: {
    succeeded: true,
    loginScripts: document.scripts.filter((script) => script.event === 'LoginScript').length,
    attributeNames: Object.keys(started.session.attributes).sort(),
  },
  sourceHashes: {
    runtime: originals[0],
    data: originals[1],
    ...(designPath ? { design: originals[2] } : {}),
  },
  sourceFilesUnchanged: true,
  tables: report.tables.length,
  rows: report.tables.reduce((sum, table) => sum + table.rowCount, 0),
  valuesMatched: report.verified,
  documents: draft.definition.documents.map((document) => ({
    kind: document.kind,
    tables: document.tables.length,
    functions: document.functions.length,
    diagrams: document.diagrams.length,
  })),
  readSmoke,
  readSummary: {
    withRows: readSmoke.filter((item) => item.status === 'read-succeeded' && item.total! > 0)
      .length,
    empty: readSmoke.filter((item) => item.status === 'read-succeeded' && item.total === 0).length,
    blocked: readSmoke.filter((item) => item.status === 'blocked').length,
  },
  headerDetailSmoke,
  notCoveredByReadSmoke: document.functions
    .filter((fn) => !['XF100', 'XF200', 'XF300', 'XF310'].includes(fn.type))
    .reduce<Record<string, number>>(
      (counts, fn) => ({ ...counts, [fn.type]: (counts[fn.type] ?? 0) + 1 }),
      {},
    ),
  unimplementedFunctionTypes: document.functions
    .filter((fn) => !['XF000', 'XF100', 'XF200', 'XF300', 'XF310'].includes(fn.type))
    .reduce<Record<string, number>>(
      (counts, fn) => ({ ...counts, [fn.type]: (counts[fn.type] ?? 0) + 1 }),
      {},
    ),
};
writeFileSync(reportPath, JSON.stringify(result, null, 2) + '\n');
console.log(
  JSON.stringify({
    tables: result.tables,
    rows: result.rows,
    readsSucceeded: readSmoke.filter((fn) => fn.status === 'read-succeeded').length,
    readsBlocked: readSmoke.filter((fn) => fn.status === 'blocked').length,
    headerDetailReads: headerDetailSmoke.reduce<Record<string, number>>(
      (counts, item) => ({ ...counts, [item.status]: (counts[item.status] ?? 0) + 1 }),
      {},
    ),
    report: reportPath,
  }),
);
