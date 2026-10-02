import { expect, test } from 'vitest';
import { spawnSync } from 'node:child_process';
import {
  maintenanceLogsOf,
  newMaintenanceLog,
  updateMaintenanceLog,
  deleteMaintenanceLog,
  modelDocumentSchema,
  newDocument,
} from './index';

test('old imported tree backfill retains duplicate native IDs, unknown attrs, Japanese lines and native ordering', () => {
  const document = newDocument('design', 'd', '設計');
  delete (document as { maintenanceLogs?: unknown }).maintenanceLogs;
  document.sourceTree = JSON.stringify({
    children: [
      {
        id: 'node-A',
        name: 'MaintenanceLog',
        attributes: {
          ID: '7',
          SortKey: '20',
          Headder: '後',
          Descriptions: '一#EOL#二',
          Extra: '保存',
        },
      },
      {
        id: 'node-B',
        name: 'MaintenanceLog',
        attributes: { ID: '7', SortKey: '10', Headder: '前' },
      },
    ],
  });
  const logs = maintenanceLogsOf(document);
  expect(logs.map((log) => log.id)).toEqual(['node-B', 'node-A']);
  expect(logs[1]).toMatchObject({ description: '一\n二', attributes: { ID: '7', Extra: '保存' } });
  const updated = updateMaintenanceLog(logs, { ...logs[1]!, description: '改訂\n次行' });
  expect(updated[0]).toEqual(logs[0]);
  expect(deleteMaintenanceLog(updated, 'node-A')).toEqual([logs[0]]);
  expect(document.sourceTree).toContain('一#EOL#二');
});

test('refuses an imported maximum safe native ID with a colliding unsafe ID without losing the dirty draft', () => {
  const document = newDocument('design', 'd', '設計');
  document.sourceTree = JSON.stringify({
    children: [
      {
        id: 'native-a',
        name: 'MaintenanceLog',
        attributes: {
          ID: '9007199254740991',
          Headder: '原文A',
          SortKey: '0010',
          Descriptions: '元の説明',
        },
      },
      {
        id: 'native-b',
        name: 'MaintenanceLog',
        attributes: {
          ID: '9007199254740992',
          Headder: '原文B',
          SortKey: '0020',
          Descriptions: '残す',
        },
      },
    ],
  });
  document.maintenanceLogs = maintenanceLogsOf({ sourceTree: document.sourceTree });
  document.maintenanceLogs[0] = {
    ...document.maintenanceLogs[0]!,
    description: '保存前の編集\n二行目',
  };
  const before = JSON.stringify(document);
  // Isolate the potentially nonterminating original allocator; on the old code the
  // subprocess times out rather than hanging Vitest's event loop indefinitely.
  const script = `import { readFileSync } from 'node:fs';
import { newMaintenanceLog } from './packages/model/src/model-maintenance.ts';
const document = JSON.parse(readFileSync(0, 'utf8'));
const before = JSON.stringify(document);
try { newMaintenanceLog(document.maintenanceLogs, '1.0', 'next'); process.stdout.write('unexpected success'); }
catch (error) {
  if (String(error).includes('No available native maintenance ID') && JSON.stringify(document) === before)
    process.stdout.write('refused; draft intact');
  else process.stdout.write('unexpected error: ' + String(error));
}`;
  const result = spawnSync(
    process.execPath,
    ['--import', 'tsx', '--input-type=module', '-e', script],
    {
      cwd: process.cwd(),
      input: before,
      encoding: 'utf8',
      timeout: 5_000,
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(0);
  expect(result.stdout).toBe('refused; draft intact');
  expect(JSON.stringify(document)).toBe(before);
  expect(document.maintenanceLogs.map((log) => log.attributes.ID)).toEqual([
    '9007199254740991',
    '9007199254740992',
  ]);
});

test('rejects malformed source, duplicate internal identities, and collisions without partial changes', () => {
  expect(() => maintenanceLogsOf({ sourceTree: '{' })).toThrow();
  const sourceTree = JSON.stringify({
    children: [
      { id: 'same', name: 'MaintenanceLog', attributes: {} },
      { id: 'same', name: 'MaintenanceLog', attributes: {} },
    ],
  });
  expect(() => maintenanceLogsOf({ sourceTree })).toThrow(/Duplicate/);
  const log = newMaintenanceLog([], '1.0', 'uuid');
  expect(() => newMaintenanceLog([log], '1.0', 'uuid')).toThrow(/Duplicate/);
  expect(() => updateMaintenanceLog([log], { ...log, id: 'missing' })).toThrow();
  expect(() => deleteMaintenanceLog([log], 'missing')).toThrow();
  expect(
    modelDocumentSchema.safeParse({
      ...newDocument('design', 'd', '設計'),
      maintenanceLogs: [log, log],
    }).success,
  ).toBe(false);
});
