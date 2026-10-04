import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, test } from 'vitest';
import { deleteSubsystem, saveSubsystem } from '@xtea/model';
import {
  applicationFromLegacy,
  exportNativeDefinitionTree,
  importLegacyFiles,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

test('pre-M06 saved revision is projected without rewriting history; edit/reload/export retain source metadata and unsafe deletion fails', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-old-subsystems-'));
  const store = new ProjectStore(directory);
  const project = store.create({ name: 'previous revision' });
  const { bundle, sources } = importLegacyFiles({
    name: 'old',
    files: [
      {
        name: 'old.xead',
        base64: Buffer.from(
          '<System><Subsystem ID="A" Name="Original" SortKey="010" Descriptions="first#EOL#second" Future="retain"><Unrecognized Key="child"/></Subsystem><Subsystem ID="B" Name="Empty" SortKey="020"/></System>',
        ).toString('base64'),
      },
    ],
  });
  const imported = applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
  // Seed a historical version at the SQLite boundary, before the M06 group projection existed.
  const saved = store.saveApplication(project.id, 0, {
    formatVersion: 2,
    documents: [imported],
    mappings: [],
  });
  const db = new DatabaseSync(join(directory, project.id, 'data.sqlite3'));
  const raw = structuredClone(saved.definition);
  raw.documents[0]!.groups = raw.documents[0]!.groups.map(({ id, name }) => ({ id, name }));
  db.prepare('UPDATE xtea_definition_versions SET definition = ? WHERE revision = ?').run(
    JSON.stringify(raw),
    saved.revision,
  );
  db.close();
  const loaded = new ProjectStore(directory).application(project.id);
  const doc = loaded.definition.documents[0]!;
  expect(doc.groups[0]).toMatchObject({
    description: 'first\nsecond',
    sortKey: '010',
    attributes: { Future: 'retain' },
    sourceNodeId: imported.groups[0]!.sourceNodeId,
  });
  expect(() => deleteSubsystem(raw.documents[0]!, 'A')).toThrow('未知の子要素');
  expect(
    exportNativeDefinitionTree(raw.documents[0]!).children.find(
      (node) => node.attributes.ID === 'A',
    )?.attributes.Descriptions,
  ).toBe('first#EOL#second');
  const changed = saveSubsystem(doc, { ...doc.groups[0]!, name: 'Changed' }, 'A');
  const next = store.saveApplication(project.id, loaded.revision, {
    ...loaded.definition,
    documents: [changed],
  });
  expect(next.definition.documents[0]!.groups[0]).toMatchObject({
    name: 'Changed',
    description: 'first\nsecond',
    sortKey: '010',
  });
  const exported = exportNativeDefinitionTree(next.definition.documents[0]!);
  expect(exported.children.find((node) => node.attributes.ID === 'A')).toMatchObject({
    attributes: {
      Name: 'Changed',
      Descriptions: 'first#EOL#second',
      SortKey: '010',
      Future: 'retain',
    },
    children: [expect.objectContaining({ name: 'Unrecognized' })],
  });
  const historical = new DatabaseSync(join(directory, project.id, 'data.sqlite3'));
  expect(
    JSON.parse(
      String(
        historical
          .prepare('SELECT definition FROM xtea_definition_versions WHERE revision = ?')
          .get(saved.revision)!.definition,
      ),
    ).documents[0].groups[0],
  ).toEqual({ id: 'A', name: 'Original' });
  historical.close();
  expect(
    deleteSubsystem(next.definition.documents[0]!, 'B').groups.map((group) => group.id),
  ).toEqual(['A']);
  const removed = store.saveApplication(project.id, next.revision, {
    ...next.definition,
    documents: [deleteSubsystem(next.definition.documents[0]!, 'B')],
  });
  expect(
    new ProjectStore(directory)
      .application(project.id)
      .definition.documents[0]!.groups.map((group) => group.id),
  ).toEqual(['A']);
  expect(
    exportNativeDefinitionTree(removed.definition.documents[0]!)
      .children.filter((node) => node.name === 'Subsystem')
      .map((node) => node.attributes.ID),
  ).toEqual(['A']);
});
