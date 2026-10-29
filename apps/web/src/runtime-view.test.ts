import { expect, test } from 'vitest';
import { sourceField } from '@xtea/model';
import { runtimePresentation } from '../../server/src/runtime-presentation';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';
import { adaptRuntimeView } from './runtime-view';

for (const prefix of ['AlphaDisplay', 'DifferentDisplay'])
  test(`render-only adapter preserves explicit grants, fields and child distinction (${prefix})`, () => {
    const f = rowAdditionFixture(prefix);
    f.document.attributes.SystemPassword = 'private-system-secret';
    f.document.sourceTree = JSON.stringify({ attributes: { Password: 'private-system-secret' } });
    f.document.menus = [
      { id: 'FIRST', name: 'Allowed', functions: [f.edit.id], helpUrl: 'docs/help.html' },
      { id: 'SECOND', name: 'Private', functions: [f.child.id] },
    ];
    const view = runtimePresentation(
      f.document,
      7,
      { role: 'runtime', menuGrant: 'FIRST' },
      {
        skipped: false,
        requested: [f.edit.id],
        prepared: [{ functionId: f.edit.id, type: 'XF310' }],
        diagnostics: [],
      },
      [f.child.id],
    );
    // Unknown future fields must not be copied into the locally adapted model.
    Reflect.set(view, 'sourceTree', 'DO_NOT_COPY');
    Reflect.set(view.functions[0]!, 'scripts', [{ text: 'DO_NOT_COPY' }]);
    Reflect.set(view.functions[0]!.attributes, 'Password', 'DO_NOT_COPY');
    Reflect.set(view.tables[0]!, 'sourceTree', 'DO_NOT_COPY');
    Reflect.set(view.tables[0]!.fields[0]!, 'script', 'DO_NOT_COPY');
    view.menus[0]!.options.push({ functionId: f.child.id });
    const result = adaptRuntimeView(view);
    expect(result.revision).toBe(7);
    expect(result.menus.map((menu) => menu.id)).toEqual(['FIRST']);
    expect(result.menus[0]!.help).toEqual({ kind: 'project' });
    expect(result.document.menus[0]!.functions).toEqual([f.edit.id]);
    expect(result.access.get(f.edit.id)).toBe('direct');
    expect(result.access.get(f.child.id)).toBe('child');
    expect(result.document.functions.map((fn) => fn.id)).toEqual([f.edit.id, f.child.id]);
    const edit = result.document.functions.find((fn) => fn.id === f.edit.id)!;
    expect(edit.fields.map((field) => field.source)).toEqual(
      f.edit.fields.map((field) => field.source),
    );
    expect(edit.details[0]!.columns).toEqual(view.functions[0]!.details[0]!.columns);
    expect(edit.addRowList?.mapping).toEqual(view.functions[0]!.addRowList?.mapping);
    const source = result.document.tables.find((table) => table.id === f.source.id)!;
    expect(sourceField(result.document, source, 'category.DESCRIPTION')?.table.id).toBe(
      f.dictionary.id,
    );
    expect(result.preload.prepared).toEqual([{ functionId: f.edit.id, type: 'XF310' }]);
    expect(result.document.functions.every((fn) => fn.scripts.length === 0)).toBe(true);
    expect(result.document.tables.every((table) => table.scripts.length === 0)).toBe(true);
    expect(result.document.sourceTree).toBe('');
    expect(JSON.stringify(result.document)).not.toContain('DO_NOT_COPY');
    expect(JSON.stringify(result.document)).not.toContain('private-system-secret');
  });

test('adapter refuses owner-shaped and ambiguous projections and never invents a menu-less launch', () => {
  const f = rowAdditionFixture('EmptyDisplay');
  f.document.menus = [{ id: 'ONLY', name: 'Only', functions: [f.edit.id] }];
  const preload = { skipped: false, requested: [], prepared: [], diagnostics: [] };
  const empty = runtimePresentation(f.document, 1, { role: 'runtime', menuGrant: '' }, preload);
  const adapted = adaptRuntimeView(empty);
  expect(adapted.document.menus).toEqual([]);
  expect(adapted.document.functions).toEqual([]);
  expect(adapted.access.size).toBe(0);
  expect(() =>
    adaptRuntimeView(runtimePresentation(f.document, 1, { role: 'owner' }, preload)),
  ).toThrow();
  const duplicate = runtimePresentation(
    f.document,
    1,
    { role: 'runtime', menuGrant: 'ONLY' },
    preload,
  );
  duplicate.functions.push(structuredClone(duplicate.functions[0]!));
  expect(() => adaptRuntimeView(duplicate)).toThrow('重複');
});
