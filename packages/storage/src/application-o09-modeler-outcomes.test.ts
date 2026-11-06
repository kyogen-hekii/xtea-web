import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import {
  definitionHistory,
  recordDefinition,
  travelDefinition,
  generateModelerDdl,
} from '@xtea/model';
import {
  editO09Modeler,
  invalidO09Modeler,
  o09ModelerDefinition,
  o09ModelerItems,
  o09ModelerProjection,
  o09ExpectedModeler,
} from '../../../tests/fixtures/o09-modeler-outcomes';
import { ProjectStore } from './index';

const cases = (['Web', 'imported'] as const).flatMap((route) =>
  o09ModelerItems.map((item) => [route, item] as const),
);
test.each(cases)(
  'O09 Modeler %s %s edit, rejection, history cancellation and optimistic conflict preserve the design',
  (route, item) => {
    const definition = o09ModelerDefinition(route === 'imported');
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-modeler-')));
    const id = store.create({ name: route }).id;
    store.saveApplication(id, 0, definition);
    const before = store.application(id),
      original = before.definition.documents[0]!;
    const originalText = JSON.stringify(original);
    const changed = editO09Modeler(original, item);
    expect(o09ModelerProjection(changed, item)).toEqual(o09ExpectedModeler[item]);
    expect(JSON.stringify(original)).toBe(originalText);
    const history = recordDefinition(definitionHistory(original), changed);
    const undone = travelDefinition(history, 'undo');
    expect(undone.present).toEqual(original);
    expect(travelDefinition(undone, 'redo').present).toEqual(changed);
    expect(store.application(id)).toEqual(before);
    const invalid = invalidO09Modeler(changed, item);
    expect(() =>
      store.saveApplication(id, before.revision, { ...before.definition, documents: [invalid] }),
    ).toThrow();
    expect(store.application(id)).toEqual(before);
    const saved = store.saveApplication(id, before.revision, {
      ...before.definition,
      documents: [changed],
    });
    expect(o09ModelerProjection(saved.definition.documents[0]!, item)).toEqual(
      o09ExpectedModeler[item],
    );
    expect(saved.definition.documents[0]!.sourceTree).toBe(original.sourceTree);
    expect(saved.revision).toBe(before.revision + 1);
    const winner = store.application(id);
    expect(() => store.saveApplication(id, before.revision, before.definition)).toThrow('別の画面');
    expect(store.application(id)).toEqual(winner);
    expect(winner.activeRevision).toBeNull();
  },
);

test.each(['Web', 'imported'] as const)(
  'O09 M35 %s generates SQL and diagnoses invalid definitions without applying DB changes',
  (route) => {
    const definition = o09ModelerDefinition(route === 'imported');
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-ddl-')));
    const id = store.create({ name: route }).id;
    store.saveApplication(id, 0, definition);
    const before = store.application(id),
      doc = before.definition.documents[0]!;
    const generated = generateModelerDdl(doc);
    expect(generated.diagnostics).toEqual([]);
    expect(generated.sql).toContain('VARCHAR(10)');
    expect(generated.sql).toContain('PRIMARY KEY');
    expect(generateModelerDdl(doc).sql).toBe(generated.sql);
    const invalid = structuredClone(doc);
    invalid.domains!.entries.push(structuredClone(invalid.domains!.entries[0]!));
    const rejected = generateModelerDdl(invalid);
    expect(rejected.sql).toBe('');
    expect(rejected.diagnostics.length).toBeGreaterThan(0);
    expect(store.application(id)).toEqual(before);
    expect(before.activeRevision).toBeNull();
  },
);
