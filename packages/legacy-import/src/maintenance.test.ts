import { expect, test } from 'vitest';
import { applicationFromLegacy, importLegacyFiles } from './index';

test('projects MaintenanceLog with native sort order and stable source-node identity', () => {
  const xml = `<System Name="設計"><MaintenanceLog ID="7" SortKey="Z" Headder="後" Descriptions="一#EOL#二" Custom="残す"/><MaintenanceLog ID="7" SortKey="A" Headder="前"/><MaintenanceLog SortKey="A" Headder="同順"/></System>`;
  const { bundle, sources } = importLegacyFiles({
    name: '履歴',
    files: [{ name: 'test.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  const document = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((s) => [s.document.id, s.tree])),
  ).documents[0]!;
  expect(document.maintenanceLogs!.map((log) => log.headder)).toEqual(['前', '同順', '後']);
  expect(new Set(document.maintenanceLogs!.map((log) => log.id)).size).toBe(3);
  expect(document.maintenanceLogs![2]).toMatchObject({
    description: '一\n二',
    attributes: { ID: '7', Custom: '残す' },
  });
  expect(document.sourceTree).toContain('一#EOL#二');
});
