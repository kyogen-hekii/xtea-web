import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  changeClassification,
  classificationEntries,
  classificationKinds,
  newDocument,
} from '@xtea/model';
import { ProjectStore } from './index';

test('all four classification dictionaries save/reopen as one design draft and stale PUT cannot partially update', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xtea-classifications-'));
  const store = new ProjectStore(dir);
  const id = store.create({ name: 'classification draft' }).id;
  let doc = newDocument('design', 'design', 'design');
  for (const kind of classificationKinds)
    doc = changeClassification(doc, kind, {
      ID: '1',
      Name: kind,
      SortKey: '01',
      Descriptions: 'details',
    });
  const saved = store.saveApplication(id, store.application(id).revision, {
    formatVersion: 2,
    documents: [doc],
    mappings: [],
  });
  const recovered = new ProjectStore(dir).application(id);
  for (const kind of classificationKinds)
    expect(
      classificationEntries(recovered.definition.documents[0]!, kind)[0]!.attributes.Name,
    ).toBe(kind);
  expect(recovered.activeRevision).toBeNull();
  const changed = changeClassification(
    doc,
    'Department',
    { ID: '2', Name: 'renamed', SortKey: '02', Descriptions: '' },
    classificationEntries(doc, 'Department')[0]!.id,
  );
  const later = store.saveApplication(id, saved.revision, {
    ...saved.definition,
    documents: [changed],
  });
  expect(() => store.saveApplication(id, saved.revision, saved.definition)).toThrow();
  expect(new ProjectStore(dir).application(id).revision).toBe(later.revision);
  expect(
    classificationEntries(store.application(id).definition.documents[0]!, 'Department')[0]!
      .attributes.ID,
  ).toBe('2');
});
