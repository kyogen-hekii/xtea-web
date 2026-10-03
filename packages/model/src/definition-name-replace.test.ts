import { describe, expect, it } from 'vitest';
import {
  applyDefinitionNameReplacement,
  previewDefinitionNameReplacement,
  newDocument,
  newFunction,
  newTable,
  caseInsensitiveSpans,
} from './index';

function fixture() {
  const doc = newDocument('runtime', 'runtime-id', 'runtime');
  const table = newTable('T', 'table', 0);
  const one = newFunction('F1', table, 'XF100');
  one.name = 'İ 東京 tOkYo 東京';
  one.attributes.FixedWhere = '東京';
  one.scripts = [{ id: 'S', name: '東京', event: 'BC', phase: '', text: '東京', attributes: {} }];
  const two = newFunction('F2', table, 'XF100');
  two.name = '東京';
  doc.tables = [table];
  doc.functions = [one, two];
  doc.menus = [{ id: 'M', name: '東京東京', helpUrl: 'https://example/東京', functions: ['F1'] }];
  doc.sourceTree = '<Function Name="東京"/>';
  doc.attributes = { ...doc.attributes, Unknown: '東京' };
  return doc;
}

describe('bounded definition name replacement', () => {
  it('previews every owner and occurrence, keeps unknowns, IDs, source and other text unchanged', () => {
    const doc = fixture();
    const original = structuredClone(doc);
    const preview = previewDefinitionNameReplacement(doc, '東京', '$&')!;
    expect(
      preview.changes.map(({ owner, before, after, occurrences }) => [
        owner,
        before,
        after,
        occurrences,
      ]),
    ).toEqual([
      [{ kind: 'function', id: 'F1' }, 'İ 東京 tOkYo 東京', 'İ $& tOkYo $&', 2],
      [{ kind: 'function', id: 'F2' }, '東京', '$&', 1],
      [{ kind: 'menu', id: 'M' }, '東京東京', '$&$&', 2],
    ]);
    expect(doc).toEqual(original);
    const next = applyDefinitionNameReplacement(doc, preview, '東京', '$&')!;
    expect(next.functions.map((fn) => fn.name)).toEqual(['İ $& tOkYo $&', '$&']);
    expect(next.menus[0]?.name).toBe('$&$&');
    expect({ ...next, functions: doc.functions, menus: doc.menus }).toEqual(doc);
    expect(doc).toEqual(original);
  });
  it('uses original UTF-16 spans for expanded folds, and allows deletion but rejects empty query', () => {
    const doc = fixture();
    doc.functions[0]!.name = '😀İİ!';
    const preview = previewDefinitionNameReplacement(doc, 'i\u0307', '')!;
    expect(preview.changes).toEqual([
      {
        owner: { kind: 'function', id: 'F1' },
        order: 0,
        before: '😀İİ!',
        after: '😀!',
        occurrences: 2,
      },
    ]);
    expect(applyDefinitionNameReplacement(doc, preview, 'i\u0307', '')?.functions[0]?.name).toBe(
      '😀!',
    );
    expect(previewDefinitionNameReplacement(doc, '', 'x')).toBeNull();
    expect(previewDefinitionNameReplacement({ ...doc, kind: 'design' }, 'İ', '')).toBeNull();
  });
  it('consumes only leftmost nonoverlapping original spans after Unicode expansion', () => {
    const doc = fixture();
    doc.functions[0]!.name = 'İİİ';
    const query = '\u0307i';
    // Read-only search still reports both overlapping source spans.
    expect(caseInsensitiveSpans(doc.functions[0]!.name, query)).toEqual([
      { start: 0, end: 2 },
      { start: 1, end: 3 },
    ]);
    for (const [replacement, after] of [
      ['X', 'Xİ'],
      ['', 'İ'],
    ] as const) {
      const preview = previewDefinitionNameReplacement(doc, query, replacement)!;
      expect(preview.changes).toEqual([
        {
          owner: { kind: 'function', id: 'F1' },
          order: 0,
          before: 'İİİ',
          after,
          occurrences: 1,
        },
      ]);
      expect(
        applyDefinitionNameReplacement(doc, preview, query, replacement)?.functions[0]?.name,
      ).toBe(after);
      expect(doc.functions[0]?.name).toBe('İİİ');
    }
  });
  it('rejects stale document/snapshot/query/replacement/reorder/delete and tampered rows atomically', () => {
    const doc = fixture();
    const preview = previewDefinitionNameReplacement(doc, '東京', 'X')!;
    const reject = (next: typeof doc, q = '東京', r = 'X') =>
      expect(applyDefinitionNameReplacement(next, preview, q, r)).toBeNull();
    reject({ ...doc, id: 'other' });
    reject({ ...doc, functions: [...doc.functions].reverse() });
    reject({ ...doc, functions: doc.functions.slice(1) });
    reject({ ...doc, sourceTree: 'changed' });
    reject({
      ...doc,
      functions: [
        {
          ...doc.functions[0]!,
          attributes: { ...doc.functions[0]!.attributes, FixedWhere: 'unsaved' },
        },
        doc.functions[1]!,
      ],
    });
    reject(doc, 'tokyo');
    reject(doc, '東京', 'Y');
    expect(
      applyDefinitionNameReplacement(
        doc,
        { ...preview, changes: preview.changes.slice(1) },
        '東京',
        'X',
      ),
    ).toBeNull();
    expect(
      applyDefinitionNameReplacement(doc, { ...preview, changes: [] }, '東京', 'X'),
    ).toBeNull();
  });
  it('excludes ambiguous IDs, and rejects a preview when a duplicate appears later', () => {
    const doc = fixture();
    const preview = previewDefinitionNameReplacement(doc, '東京', 'x')!;
    const duplicate = {
      ...doc,
      functions: [...doc.functions, { ...doc.functions[0]! }],
      menus: [...doc.menus, { ...doc.menus[0]! }],
    };
    expect(previewDefinitionNameReplacement(duplicate, '東京', 'x')?.changes).toEqual([
      {
        owner: { kind: 'function', id: 'F2' },
        order: 1,
        before: '東京',
        after: 'x',
        occurrences: 1,
      },
    ]);
    expect(applyDefinitionNameReplacement(duplicate, preview, '東京', 'x')).toBeNull();
    expect(previewDefinitionNameReplacement(doc, 'absent', 'x')?.changes).toEqual([]);
  });
});
