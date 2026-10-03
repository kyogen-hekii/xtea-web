import { describe, expect, it } from 'vitest';
import {
  newDocument,
  newTable,
  newField,
  caseInsensitiveSpans,
  previewModelerNameReplacement,
  applyModelerNameReplacement,
} from './index';

function fixture() {
  const doc = newDocument('design', 'D', 'system');
  const table = newTable('T', 'İ東京東京', 0);
  table.fields = [
    { ...newField('F', '東京東京'), description: '東京', attributes: { Alias: '東京' } },
  ];
  table.description = '東京';
  table.references = [
    {
      id: 'R',
      target: 'T',
      alias: '',
      fields: ['F'],
      targetFields: ['F'],
      displayFields: [],
      enforce: true,
      attributes: {},
    },
  ];
  doc.tables = [table];
  doc.sourceTree = '<Table Name="東京"/>';
  doc.domains = { format: 1, entries: [] };
  return doc;
}
describe('bounded Modeler name replacement', () => {
  it('previews all name attributes, counts repetitions, treats $ literally, leaves non-names and source intact', () => {
    const doc = fixture();
    const original = structuredClone(doc);
    const preview = previewModelerNameReplacement(doc, '東京', '$&')!;
    expect(
      preview.changes.map(({ owner, before, after, occurrences }) => [
        owner,
        before,
        after,
        occurrences,
      ]),
    ).toEqual([
      [{ kind: 'table', id: 'T' }, 'İ東京東京', 'İ$&$&', 2],
      [{ kind: 'field', tableId: 'T', id: 'F' }, '東京東京', '$&$&', 2],
    ]);
    const next = applyModelerNameReplacement(doc, preview, '東京', '$&')!;
    expect(next.tables[0]?.fields[0]?.name).toBe('$&$&');
    expect(next.tables[0]?.name).toBe('İ$&$&');
    expect({ ...next, tables: doc.tables }).toEqual(doc);
    expect(doc).toEqual(original);
  });
  it('keeps original Unicode spans, consumes overlapping source spans only once and supports deletion', () => {
    const doc = fixture();
    doc.tables[0]!.name = '😀İİİ';
    expect(caseInsensitiveSpans('İİİ', '\u0307i')).toEqual([
      { start: 0, end: 2 },
      { start: 1, end: 3 },
    ]);
    const preview = previewModelerNameReplacement(doc, '\u0307i', 'X')!;
    expect(preview.changes[0]).toMatchObject({ after: '😀Xİ', occurrences: 1 });
    expect(applyModelerNameReplacement(doc, preview, '\u0307i', 'X')?.tables[0]?.name).toBe('😀Xİ');
    expect(previewModelerNameReplacement(doc, 'i\u0307', '')?.changes[0]).toMatchObject({
      after: '😀',
      occurrences: 3,
    });
  });
  it('rejects invalid results, empty queries and ambiguous matching IDs', () => {
    const doc = fixture();
    expect(previewModelerNameReplacement(doc, '', 'x')).toBeNull();
    expect(previewModelerNameReplacement(doc, '東京', '')).toBeNull(); // field becomes blank
    expect(previewModelerNameReplacement(doc, '東京', 'x'.repeat(241))).toBeNull();
    expect(
      previewModelerNameReplacement(
        { ...doc, tables: [...doc.tables, { ...doc.tables[0]! }] },
        '東京',
        'X',
      ),
    ).toBeNull();
    const table = doc.tables[0]!;
    expect(
      previewModelerNameReplacement(
        { ...doc, tables: [{ ...table, fields: [...table.fields, { ...table.fields[0]! }] }] },
        '東京',
        'X',
      ),
    ).toBeNull();
    const runtime = { ...doc, kind: 'runtime' as const };
    expect(previewModelerNameReplacement(runtime, '東京', 'X')?.changes).toHaveLength(2);
  });
  it('rejects stale full draft, query, replacement, document and tampered previews atomically', () => {
    const doc = fixture();
    const preview = previewModelerNameReplacement(doc, '東京', 'X')!;
    for (const changed of [
      { ...doc, id: 'other' },
      { ...doc, sourceTree: 'changed' },
      { ...doc, tables: [{ ...doc.tables[0]!, description: 'edited' }] },
      { ...doc, tables: [] },
    ])
      expect(applyModelerNameReplacement(changed, preview, '東京', 'X')).toBeNull();
    expect(applyModelerNameReplacement(doc, preview, '東', 'X')).toBeNull();
    expect(applyModelerNameReplacement(doc, preview, '東京', 'Y')).toBeNull();
    expect(
      applyModelerNameReplacement(
        doc,
        { ...preview, changes: preview.changes.slice(1) },
        '東京',
        'X',
      ),
    ).toBeNull();
    expect(applyModelerNameReplacement(doc, { ...preview, changes: [] }, '東京', 'X')).toBeNull();
  });
});
