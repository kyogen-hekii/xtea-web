import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  newDocument,
  newField,
  newTable,
  assignFieldDomain,
  previewDomainChange,
  type ApplicationDefinition,
} from '@xtea/model';
import { ProjectStore } from './index';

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

test('pre-dictionary source-only design round trips with its original tree and can add a dictionary', () => {
  const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-source-only-domain-')));
  const id = store.create({ name: 'old model' }).id;
  const doc = newDocument('design', 'old', 'old');
  const raw =
    '<System Custom="keep"><DataType ID="old" Unknown="retain"/><Table ID="T"><TableField ID="F" DataTypeID="old"/></Table></System>';
  doc.sourceTree = raw;
  const table = newTable('T', 'older table');
  table.fields = [{ ...newField('F', 'older field'), attributes: { Unknown: 'preserved' } }];
  doc.tables = [table];
  delete doc.domains; // version before optional shared dictionary was introduced
  const original = store.application(id);
  const saved = store.saveApplication(id, original.revision, {
    formatVersion: 2,
    documents: [doc],
    mappings: [],
  });
  expect(saved.definition.documents[0]!.domains).toBeUndefined();
  expect(store.application(id).definition.documents[0]!.sourceTree).toBe(raw);
  const created = previewDomainChange(
    saved.definition.documents[0]!,
    {
      id: 'new',
      name: 'new',
      type: 'String',
      size: 10,
      scale: 0,
      sqlExpression: 'VARCHAR(10)',
      attributes: { Extra: 'retained' },
    },
    'create',
  ).document;
  store.saveApplication(id, saved.revision, { ...saved.definition, documents: [created] });
  expect(store.application(id).definition.documents[0]).toMatchObject({
    sourceTree: raw,
    domains: { entries: [{ id: 'new', attributes: { Extra: 'retained' } }] },
    tables: [{ fields: [{ id: 'F', attributes: { Unknown: 'preserved' } }] }],
  });
  expect(
    store.application(id).definition.documents[0]!.tables[0]!.fields[0]!.domainId,
  ).toBeUndefined();
});
