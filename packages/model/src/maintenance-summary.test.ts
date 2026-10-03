import { expect, test } from 'vitest';
import { newDocument, newField, newTable } from './application';
import {
  appendMaintenanceChanges,
  maintenanceOverview,
  maintenanceTimestamp,
} from './maintenance-summary';
import { moveTableField } from './modeler-field-order';
import { copyMaintenanceLog, newMaintenanceLog, maintenanceLogsOf } from './model-maintenance';

test('records target operations by action, including normal reversals and deleted target names', () => {
  const saved = newDocument('design', 'doc', '設計');
  saved.tables = [newTable('T', '元の表', 0)];
  saved.tables[0]!.fields = [newField('F', '元の項目')];
  saved.groups = [{ id: 'G', name: '元のアプリケーション' }];
  saved.domains = { format: 1, entries: [] };
  const edited = structuredClone(saved);
  edited.tables[0]!.name = '改名した表';
  edited.tables[0]!.fields = [];
  edited.tables.push(newTable('N', '追加表', 1));
  edited.groups = [];
  edited.domains!.entries.push({
    id: 'D',
    name: '追加タイプ',
    type: 'CHAR',
    size: 1,
    scale: 0,
    sqlExpression: '',
    attributes: {},
  });
  edited.system = { ...edited.system!, version: '2.0' };
  let journal = appendMaintenanceChanges([], saved, edited);
  let overview = maintenanceOverview(journal);
  expect(overview).toContain('テーブル「改名した表」：変更');
  expect(overview).toContain('テーブル「追加表」：追加');
  expect(overview).toContain('項目「元の表 / 元の項目」：削除');
  expect(overview).toContain('アプリケーション「元のアプリケーション」：削除');
  expect(overview).toContain('共有データタイプ「追加タイプ」：追加');
  expect(overview).toContain('システム「設計」：変更');
  const log = newMaintenanceLog([], '2.0', 'u', overview, new Date(2026, 0, 2, 3, 4, 5));
  expect(log).toMatchObject({ headder: '2.0', sortKey: '20260102_030405', description: overview });
  const withHistory = { ...edited, maintenanceLogs: [log] };
  expect(appendMaintenanceChanges(journal, edited, withHistory)).toEqual(journal);
  journal = appendMaintenanceChanges(journal, withHistory, saved);
  overview = maintenanceOverview(journal);
  expect(overview).toContain('テーブル「追加表」：削除');
  expect(overview).toContain('項目「元の表 / 元の項目」：追加');
  // Modify on the way back is deduplicated, not cancelled.
  expect(overview.match(/テーブル「元の表」：変更/g)).toHaveLength(1);
  expect(maintenanceTimestamp(new Date(2026, 9, 31, 23, 59, 58))).toBe('20261031_235958');
});

test('add/remove and normal edit back to original are not undo; identical operations deduplicate; save resets', () => {
  const base = newDocument('design', 'd', '設計');
  const changed = { ...base, name: '改名' };
  const added = { ...changed, tables: [newTable('N', '新規', 0)] };
  let journal = appendMaintenanceChanges([], base, changed);
  journal = appendMaintenanceChanges(journal, changed, base);
  journal = appendMaintenanceChanges(journal, base, changed);
  journal = appendMaintenanceChanges(journal, changed, added);
  journal = appendMaintenanceChanges(journal, added, changed);
  expect(maintenanceOverview(journal)).toContain('テーブル「新規」：追加\nテーブル「新規」：削除');
  expect(
    journal.filter((entry) => entry.target === JSON.stringify(['システム', 'system'])),
  ).toHaveLength(1);
  expect(maintenanceOverview(journal)).toContain('システム「改名」：変更');
  expect(maintenanceOverview(appendMaintenanceChanges([], changed, changed))).toBe('');
});

test('Web field reorder records changed fields without native SortKey, even if moved back', () => {
  const before = newDocument('design', 'd', '設計');
  const table = newTable('T', '表', 0);
  table.fields = [newField('A', '甲'), newField('B', '乙')];
  before.tables = [table];
  const moved = { ...before, tables: [moveTableField(table, 'B', 'up', 'SortKey')] };
  expect(moved.tables[0]!.fields.map((field) => field.id)).toEqual(['B', 'A']);
  expect(moved.tables[0]!.fields.every((field) => !('SortKey' in field.attributes))).toBe(true);
  const journal = appendMaintenanceChanges([], before, moved);
  expect(maintenanceOverview(journal)).toContain('項目「表 / 甲」：変更');
  expect(maintenanceOverview(journal)).toContain('項目「表 / 乙」：変更');
  const restored = { ...moved, tables: [moveTableField(moved.tables[0]!, 'B', 'down', 'SortKey')] };
  expect(appendMaintenanceChanges(journal, moved, restored)).toEqual(journal);
});

test('journal labels follow sequential typing and parent renames, retaining removed target names', () => {
  let before = newDocument('design', 'd', '設計');
  before.tables = [newTable('T', 'Original', 0)];
  before.tables[0]!.fields = [newField('F', 'Field')];
  let after = structuredClone(before);
  after.tables[0]!.fields[0]!.name = 'Changed field';
  let journal = appendMaintenanceChanges([], before, after);
  before = after;
  for (const name of ['', 'C', 'Cu', 'Customer']) {
    after = structuredClone(before);
    after.tables[0]!.name = name;
    journal = appendMaintenanceChanges(journal, before, after);
    before = after;
  }
  expect(maintenanceOverview(journal)).toContain('テーブル「Customer」：変更');
  expect(maintenanceOverview(journal)).toContain('項目「Customer / Changed field」：変更');
  expect(journal).toHaveLength(2);
  after = { ...before, tables: [] };
  journal = appendMaintenanceChanges(journal, before, after);
  expect(maintenanceOverview(journal)).toContain('項目「Customer / Changed field」：削除');
  expect(maintenanceOverview(journal)).toContain('テーブル「Customer」：削除');
});

test('valid IDs with separators cannot merge distinct nested targets', () => {
  const before = newDocument('design', 'd', '設計');
  const first = newTable('A/B', 'First', 0);
  first.fields = [newField('C', 'One')];
  const second = newTable('A', 'Second', 1);
  second.fields = [newField('B/C', 'Two')];
  before.tables = [first, second];
  const after = structuredClone(before);
  after.tables[0]!.fields[0]!.name = 'Edited one';
  let journal = appendMaintenanceChanges([], before, after);
  expect(maintenanceOverview(journal)).toBe('項目「First / Edited one」：変更');
  const last = structuredClone(after);
  last.tables[1]!.fields[0]!.name = 'Edited two';
  journal = appendMaintenanceChanges(journal, after, last);
  expect(journal).toHaveLength(2);
  expect(new Set(journal.map((entry) => entry.target)).size).toBe(2);
  expect(maintenanceOverview(journal)).toContain('項目「Second / Edited two」：変更');
});

test('copy preserves unknown metadata but changes both IDs; source-only backfill remains untouched', () => {
  const sourceTree = JSON.stringify({
    children: [
      { name: 'MaintenanceLog', id: 'node', attributes: { ID: '3', Headder: '旧', Keep: '保存' } },
    ],
  });
  const logs = maintenanceLogsOf({ sourceTree });
  const copied = copyMaintenanceLog(logs, 'node', 'copy');
  expect(copied).toMatchObject({
    id: 'copy',
    headder: '旧',
    attributes: { ID: '4', Keep: '保存' },
  });
  expect(logs[0]!.attributes.ID).toBe('3');
  expect(sourceTree).toContain('"ID":"3"');
});
