import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { definitionHistory, recordDefinition, travelDefinition } from '@xtea/model';
import {
  editO09Definition,
  invalidO09Definition,
  o09EditorDefinition,
  o09EditorItems,
  o09EditorProjection,
} from '../../../tests/fixtures/o09-editor-outcomes';
import { ProjectStore } from './index';

const cases = (['Web', 'imported'] as const).flatMap((route) =>
  o09EditorItems.map((item) => [route, item] as const),
);
test.each(cases)(
  'O09 editor %s %s edits, failed validation, history cancellation and stale saves share canonical definitions',
  (route, item) => {
    const definition = o09EditorDefinition(route === 'imported');
    const store = new ProjectStore(mkdtempSync(join(tmpdir(), 'xtea-o09-editor-')));
    const id = store.create({ name: route }).id;
    store.saveApplication(id, 0, definition);
    const before = store.application(id),
      original = before.definition.documents[0]!;
    const changed = editO09Definition(original, item);
    const projected = o09EditorProjection(changed, item);
    if (item === 'E05')
      expect(projected).toEqual(['Edited menu', [...original.menus[0]!.functions].reverse()]);
    else if (item === 'E08')
      expect(projected).toEqual(
        [...original.tables[1]!.references]
          .reverse()
          .map((ref, index) => [
            index === 0 ? 'edited' : ref.alias,
            String((index + 1) * 10).padStart(4, '0'),
            ref.target,
            ref.fields,
            ref.targetFields,
          ]),
      );
    else if (item === 'E09')
      expect(projected).toEqual([
        ['Edited rule', 'AR', 'AR()', '//var value=1;', ''],
        ['second', 'AR', 'AR()', 'var value=1;', ''],
      ]);
    else if (item === 'E10')
      expect(projected).toEqual([
        ['second', 'BC,BU', 'AR()', 'var value=1;', 'T'],
        ['first', 'AR', 'AR()', 'var value=1;', ''],
      ]);
    else if (item === 'E11')
      expect(projected).toEqual(
        original.functions.map((fn) => [
          fn.type,
          'Edited ' + fn.type,
          fn.fields.length,
          fn.details.length,
          fn.phrases?.length ?? 0,
        ]),
      );
    else
      expect(projected).toEqual(
        original.tables[0]!.fields.map((field) => [field.id, 'Bulk ' + field.id]),
      );
    // The Editor's actual history operation cancels the edit without publishing a save.
    const history = recordDefinition(definitionHistory(original), changed);
    const cancelled = travelDefinition(history, 'undo');
    expect(cancelled.present).toEqual(original);
    expect(store.application(id)).toEqual(before);
    expect(travelDefinition(cancelled, 'redo').present).toEqual(changed);
    const invalid = invalidO09Definition(changed, item);
    expect(() =>
      store.saveApplication(id, before.revision, { ...before.definition, documents: [invalid] }),
    ).toThrow();
    expect(store.application(id)).toEqual(before);
    const saved = store.saveApplication(id, before.revision, {
      ...before.definition,
      documents: [changed],
    });
    expect(o09EditorProjection(saved.definition.documents[0]!, item)).toEqual(
      o09EditorProjection(changed, item),
    );
    expect(saved.revision).toBe(before.revision + 1);
    const winner = store.application(id);
    expect(() => store.saveApplication(id, before.revision, before.definition)).toThrow('別の画面');
    expect(store.application(id)).toEqual(winner);
    expect(winner.activeRevision).toBeNull(); // Definition-only work does not need business activation.
  },
);
