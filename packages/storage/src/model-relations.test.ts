import { expect, test } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { addModelRelation, newDocument, newField, newTable } from '@xtea/model';
import { ProjectStore } from './index';

test('design-only relation round trips through draft storage without applying business DB', () => {
  const root = mkdtempSync(join(tmpdir(), 'xtea-relations-'));
  const store = new ProjectStore(root);
  const project = store.create({ name: '関連' });
  const doc = newDocument('design', 'D', '図');
  doc.domains = {
    format: 1,
    entries: [
      {
        id: 'D1',
        name: '共通',
        type: 'VARCHAR',
        size: 10,
        scale: 0,
        sqlExpression: '',
        attributes: {},
      },
    ],
  };
  for (const id of ['A', 'B']) {
    const table = newTable(id, id);
    // A declared domain owns physical dimensions; field saves now enforce correspondence.
    table.fields = [{ ...newField('K', 'キー'), domainId: 'D1', size: 10 }];
    table.keys = [{ id: '1', type: id === 'A' ? 'PK' : 'FK', fields: ['K'] }];
    doc.tables.push(table);
  }
  doc.relationships.push({
    id: 'legacy',
    from: 'A',
    to: 'B',
    type: 'UNKNOWN',
    attributes: { ExistWhen1: 'x', Extra: 'keep' },
  });
  const next = addModelRelation(doc, 'A', '1', 'B', '1', 'R');
  store.saveApplication(project.id, 0, { formatVersion: 2, documents: [next], mappings: [] });
  const reloaded = new ProjectStore(root).application(project.id);
  expect(reloaded.activeDocument).toBeFalsy();
  expect(reloaded.definition.documents[0]!.relationships).toEqual(next.relationships);
  expect(reloaded.definition.documents[0]!.tables).toEqual(next.tables);
});
