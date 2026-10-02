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
