import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newMaintenanceLog,
  appendMaintenanceChanges,
  maintenanceOverview,
  updateMaintenanceLog,
  deleteMaintenanceLog,
  type ApplicationDefinition,
} from '@xtea/model';
import { ProjectStore } from './index';

test('generated overview persists without apply and conflict does not advance saved baseline', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-maintenance-interval-')));
  const id = store.create({ name: '変更区間' }).id;
  const saved = store.application(id);
  const doc = newDocument('design', 'design', '設計');
  doc.system!.version = '2.0';
  const journal = appendMaintenanceChanges([], undefined, doc);
  const overview = maintenanceOverview(journal);
  doc.maintenanceLogs = [
    newMaintenanceLog([], doc.system!.version, 'first', overview, new Date(2026, 0, 2, 3, 4, 5)),
  ];
  const definition: ApplicationDefinition = { formatVersion: 2, documents: [doc], mappings: [] };
  expect(() => store.saveApplication(id, saved.revision + 1, definition)).toThrow();
  expect(maintenanceOverview(journal)).toBe(overview);
  const result = store.saveApplication(id, saved.revision, definition);
  expect(result.activeRevision).toBeNull();
  const reloaded = store.application(id);
  expect(reloaded.definition.documents[0]!.maintenanceLogs![0]).toMatchObject({
    description: overview,
    headder: '2.0',
    sortKey: '20260102_030405',
  });
  expect(
    maintenanceOverview(
      appendMaintenanceChanges(
        [],
        reloaded.definition.documents[0],
        reloaded.definition.documents[0]!,
      ),
    ),
  ).toBe('');
});

test('manually maintained design history survives save/reload without DB apply, preserving unrelated definitions', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-maintenance-')));
  const id = store.create({ name: '設計の履歴' }).id;
  const doc = newDocument('design', 'design', '設計');
  doc.sourceTree = JSON.stringify({
    children: [{ name: 'unknown', id: 'n', attributes: { Keep: 'yes' } }],
  });
  doc.system!.terms = [
    {
      id: 'term',
      header: '語',
      description: '保持',
      htmlFileName: '',
      sortKey: '',
      attributes: {},
    },
  ];
  const original = JSON.stringify({
    system: doc.system,
    sourceTree: doc.sourceTree,
    tables: doc.tables,
    functions: doc.functions,
  });
  const first = {
    ...newMaintenanceLog([], '1.0', 'a'),
    sortKey: '0020',
    description: '初回\n日本語',
  };
  const second = {
    ...newMaintenanceLog([first], '1.0', 'b'),
    sortKey: '0010',
    attributes: { ID: '2', Extra: '残す' },
  };
  doc.maintenanceLogs = [second, first];
  const definition: ApplicationDefinition = { formatVersion: 2, documents: [doc], mappings: [] };
  const before = store.application(id);
  store.saveApplication(id, before.revision, definition);
  const saved = store.application(id);
  expect(saved.activeRevision).toBeNull();
  expect(saved.definition.documents[0]!.maintenanceLogs).toEqual([second, first]);
  const changed = saved.definition;
  const design = changed.documents[0]!;
  design.maintenanceLogs = deleteMaintenanceLog(
    updateMaintenanceLog(design.maintenanceLogs!, { ...first, description: '更新\n二行' }),
    'b',
  );
  store.saveApplication(id, saved.revision, changed);
  const reloaded = store.application(id);
  expect(reloaded.definition.documents[0]!.maintenanceLogs).toEqual([
    { ...first, description: '更新\n二行' },
  ]);
  expect(
    JSON.stringify({
      system: reloaded.definition.documents[0]!.system,
      sourceTree: reloaded.definition.documents[0]!.sourceTree,
      tables: reloaded.definition.documents[0]!.tables,
      functions: reloaded.definition.documents[0]!.functions,
    }),
  ).toBe(original);
  expect(reloaded.activeRevision).toBeNull();
  expect(() =>
    store.saveApplication(id, reloaded.revision, {
      ...changed,
      documents: [{ ...design, maintenanceLogs: [first, first] }],
    }),
  ).toThrow();
  expect(store.application(id).revision).toBe(reloaded.revision);
});
