import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  newDocument,
  newField,
  newTable,
  assignFieldDomain,
  previewDomainChange,
  type ApplicationDefinition,
} from '@xtea/model';
import {
  applicationFromLegacy,
  importLegacyFiles,
  exportNativeDefinitionsXml,
} from '@xtea/legacy-import';
import { ProjectStore } from './index';

function imported(xml: string) {
  const { bundle, sources } = importLegacyFiles({
    name: 'domains',
    files: [{ name: 'domains.xead', base64: Buffer.from(xml).toString('base64') }],
  });
  return applicationFromLegacy(
    bundle,
    Object.fromEntries(sources.map((source) => [source.document.id, source.tree])),
  ).documents[0]!;
}

test('domain changes save and reload on the design draft without DB apply; conflict preserves committed version', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-domains-')));
  const id = store.create({ name: 'shared types' }).id;
  const doc = newDocument('design', 'design', 'design');
  const table = newTable('T', 'T');
  table.fields = [newField('F', 'F')];
  doc.tables = [table];
  doc.domains!.entries = [
    {
      id: 'd1',
      name: 'Text',
      type: 'String',
      size: 15,
      scale: 0,
      sqlExpression: 'VARCHAR(15)',
      attributes: { Unknown: 'yes' },
    },
  ];
  const linked = assignFieldDomain(doc, 'T', 'F', 'd1');
  const definition: ApplicationDefinition = { formatVersion: 2, documents: [linked], mappings: [] };
  const original = store.application(id);
  const saved = store.saveApplication(id, original.revision, definition);
  const updated = previewDomainChange(
    saved.definition.documents[0]!,
    {
      ...doc.domains!.entries[0]!,
      size: 5,
    },
    'edit',
  ).document;
  const next = store.saveApplication(id, saved.revision, {
    ...saved.definition,
    documents: [updated],
  });
  expect(next.activeRevision).toBeNull();
  expect(store.application(id).definition.documents[0]).toMatchObject({
    domains: { entries: [{ size: 5, attributes: { Unknown: 'yes' } }] },
    tables: [{ fields: [{ size: 5, domainId: 'd1' }] }],
  });
  expect(() => store.saveApplication(id, saved.revision, definition)).toThrow();
  expect(store.application(id).revision).toBe(next.revision);
});

test('RV-04 pre-dictionary read/save/export recovers shared provenance without rewriting historical versions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'xtea-source-only-domain-'));
  const store = new ProjectStore(directory);
  const id = store.create({ name: 'old model' }).id;
  const doc = imported(
    '<System Name="Old" Custom="keep"><DataType ID="D" Name="Shared" BasicType="String" Length="010" Decimal="0" SQLExpression="VARCHAR(10)" Unknown="retain"><Future Value="keep"/></DataType><Table ID="T" Name="T"><TableField ID="A" Name="A" DataTypeID="D" Unknown="preserved"/><TableField ID="B" Name="B" DataTypeID="D"/></Table></System>',
  );
  const first = store.saveApplication(id, 0, { formatVersion: 2, documents: [doc], mappings: [] });
  const legacy = structuredClone(first.definition);
  const old = legacy.documents[0]!;
  delete old.domains;
  delete old.fieldIdentityVersion;
  for (const field of old.tables[0]!.fields) {
    delete field.domainId;
    delete field.sourceNodeId;
  }
  const raw = JSON.stringify(legacy);
  const db = new DatabaseSync(join(directory, id, 'data.sqlite3'));
  // Seed an actual earlier on-disk format, bypassing the current write-through projection.
  db.prepare('UPDATE xtea_definition_versions SET definition=? WHERE revision=?').run(
    raw,
    first.revision,
  );
  const loaded = new ProjectStore(directory).application(id);
  expect(loaded.revision).toBe(first.revision);
  expect(loaded.definition.documents[0]).toMatchObject({
    sourceTree: doc.sourceTree,
    domains: {
      format: 1,
      entries: [
        {
          id: 'D',
          sourceId: doc.domains!.entries[0]!.sourceId,
          sqlExpression: 'VARCHAR(10)',
          attributes: { Unknown: 'retain' },
        },
      ],
    },
    tables: [
      { fields: [{ domainId: 'D', attributes: { Unknown: 'preserved' } }, { domainId: 'D' }] },
    ],
  });
  const round = imported(exportNativeDefinitionsXml(loaded.definition.documents[0]!));
  expect(round.domains!.entries).toHaveLength(1);
  expect(round.domains!.entries[0]).toMatchObject({
    id: 'D',
    sqlExpression: 'VARCHAR(10)',
    attributes: { Unknown: 'retain', Length: '010' },
  });
  expect(round.tables[0]!.fields.map((field) => field.domainId)).toEqual(['D', 'D']);
  expect(round.sourceTree).toContain('Future');
  // Mutating a legacy document directly must recover the old dictionary before creating another.
  const created = previewDomainChange(
    old,
    {
      id: 'new',
      name: 'new',
      type: 'String',
      size: 10,
      scale: 0,
      sqlExpression: 'CHAR(10)',
      attributes: { Extra: 'retained' },
    },
    'create',
  ).document;
  const saved = store.saveApplication(id, loaded.revision, {
    ...loaded.definition,
    documents: [created],
  });
  const reloaded = new ProjectStore(directory).application(id);
  expect(reloaded.revision).toBe(saved.revision);
  expect(reloaded.definition.documents[0]!.domains!.entries.map((domain) => domain.id)).toEqual([
    'D',
    'new',
  ]);
  expect(
    reloaded.definition.documents[0]!.tables[0]!.fields.map((field) => field.domainId),
  ).toEqual(['D', 'D']);
  expect(exportNativeDefinitionsXml(reloaded.definition.documents[0]!)).toContain(
    '<Future Value="keep"',
  );
  expect(
    String(
      db
        .prepare('SELECT definition FROM xtea_definition_versions WHERE revision=?')
        .get(first.revision)!.definition,
    ),
  ).toBe(raw);
  db.close();
});
