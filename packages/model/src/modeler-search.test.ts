import { describe, expect, it } from 'vitest';
import {
  caseInsensitiveSpans,
  newDocument,
  newField,
  newTable,
  modelerSearch,
  modelerSearchTexts,
  resolveModelerSearchMatch,
} from './index';

describe('modeler read-only text search', () => {
  it('indexes projected editable text, separate occurrences and UTF-16 positions, never retained XML', () => {
    const doc = newDocument('design', 'D', '設計');
    doc.sourceTree = '<Terms Header="秘密検索"/>';
    doc.system = {
      format: 1,
      description: '語句\n語句',
      version: '',
      refFiles: '',
      docFileFormat: '',
      terms: [
        {
          id: 'a',
          header: '同名',
          description: '語句',
          sortKey: '',
          htmlFileName: '',
          attributes: {},
        },
        {
          id: 'b',
          header: '同名',
          description: '語句',
          sortKey: '',
          htmlFileName: '',
          attributes: {},
        },
      ],
    };
    doc.tables = [newTable('T1', '同名', 0), newTable('T2', '同名', 1)];
    doc.tables[0]!.fields = [newField('F1', '語句')];
    expect(modelerSearch(doc, '')).toEqual([]);
    expect(modelerSearch(doc, '秘密検索')).toEqual([]);
    expect(modelerSearch(doc, '語句').map(({ owner, start }) => [owner, start])).toEqual([
      [{ kind: 'system' }, 0],
      [{ kind: 'system' }, 3],
      [{ kind: 'term', id: 'a' }, 0],
      [{ kind: 'term', id: 'b' }, 0],
      [{ kind: 'field', tableId: 'T1', id: 'F1' }, 0],
    ]);
    expect(modelerSearch(doc, '語句\n語句')[0]?.end).toBe(5);
    expect(modelerSearchTexts(doc).some((entry) => entry.attribute === 'sourceTree')).toBe(false);
  });
  it('maps expanding Unicode folds back to original UTF-16 selections and matched text', () => {
    const doc = newDocument('design', 'D', '設計');
    doc.system!.description = 'İ東京 i\u0307東京';
    const description = (query: string) =>
      modelerSearch(doc, query)
        .filter((match) => match.owner.kind === 'system' && match.attribute === 'description')
        .map(({ start, end, matched }) => ({ start, end, matched }));
    expect(description('東京')).toEqual([
      { start: 1, end: 3, matched: '東京' },
      { start: 6, end: 8, matched: '東京' },
    ]);
    expect(description('İ')).toEqual([
      { start: 0, end: 1, matched: 'İ' },
      { start: 4, end: 6, matched: 'i\u0307' },
    ]);
    expect(description('i\u0307')).toEqual(description('İ'));
    expect(description('i')).toEqual([
      { start: 0, end: 1, matched: 'İ' },
      { start: 4, end: 5, matched: 'i' },
    ]);
    expect(caseInsensitiveSpans('😀İ東京', '東京')).toEqual([{ start: 3, end: 5 }]);
    expect(
      resolveModelerSearchMatch(
        doc,
        '東京',
        modelerSearch(doc, '東京').find((m) => m.attribute === 'description')!,
      ),
    ).toBe(true);
  });
  it('rejects stale document/offset/deleted owner while keeping stable IDs after reorder or rename', () => {
    const doc = newDocument('design', 'D', '設計');
    doc.tables = [newTable('A', '検索', 0), newTable('B', '検索', 1)];
    const match = modelerSearch(doc, '検索').find(
      (entry) => entry.owner.kind === 'table' && entry.owner.id === 'B',
    )!;
    expect(
      resolveModelerSearchMatch({ ...doc, tables: [...doc.tables].reverse() }, '検索', match),
    ).toBe(true);
    expect(resolveModelerSearchMatch({ ...doc, tables: [doc.tables[0]!] }, '検索', match)).toBe(
      false,
    );
    expect(
      resolveModelerSearchMatch(
        { ...doc, tables: [doc.tables[0]!, { ...doc.tables[1]!, name: '変更' }] },
        '検索',
        match,
      ),
    ).toBe(false);
    expect(resolveModelerSearchMatch({ ...doc, id: 'other' }, '検索', match)).toBe(false);
  });
});
