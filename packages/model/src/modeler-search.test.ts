import { describe, expect, it } from 'vitest';
import {
  caseInsensitiveSpans,
  newDocument,
  newField,
  newTable,
  modelerSearch,
  modelerSearchTexts,
  resolveModelerSearchMatch,
  maintenanceLogsOf,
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
  it('indexes new and source-only history through the common backfill, not native duplicate IDs', () => {
    const doc = newDocument('design', 'D', '設計');
    delete (doc as { maintenanceLogs?: unknown }).maintenanceLogs;
    doc.sourceTree = JSON.stringify({
      children: [
        {
          id: 'internal-a',
          name: 'MaintenanceLog',
          attributes: {
            ID: '7',
            SortKey: '20',
            Headder: 'İ東京',
            Descriptions: '一#EOL#東京',
            Secret: '秘密',
          },
        },
        {
          id: 'internal-b',
          name: 'MaintenanceLog',
          attributes: { ID: '7', SortKey: '10', Headder: '東京', Descriptions: '二' },
        },
      ],
    });
    const match = modelerSearch(doc, '東京').find(
      (entry) => entry.owner.kind === 'maintenance' && entry.attribute === 'description',
    )!;
    expect(match).toMatchObject({
      owner: { kind: 'maintenance', id: 'internal-a' },
      start: 2,
      end: 4,
      matched: '東京',
    });
    expect(modelerSearch(doc, '秘密')).toEqual([]);
    expect(
      modelerSearch(doc, 'İ').filter((entry) => entry.owner.kind === 'maintenance'),
    ).toMatchObject([{ start: 0, end: 1 }]);
    expect(
      modelerSearch(doc, '東京')
        .filter((entry) => entry.owner.kind === 'maintenance')
        .map((entry) => entry.owner),
    ).toEqual([
      { kind: 'maintenance', id: 'internal-b' },
      { kind: 'maintenance', id: 'internal-a' },
      { kind: 'maintenance', id: 'internal-a' },
    ]);
    const logs = maintenanceLogsOf(doc);
    expect(resolveModelerSearchMatch({ ...doc, maintenanceLogs: logs }, '東京', match)).toBe(true);
    expect(
      resolveModelerSearchMatch({ ...doc, maintenanceLogs: [...logs].reverse() }, '東京', match),
    ).toBe(true);
    expect(
      resolveModelerSearchMatch(
        { ...doc, maintenanceLogs: logs.filter((log) => log.id !== 'internal-a') },
        '東京',
        match,
      ),
    ).toBe(false);
    expect(
      resolveModelerSearchMatch(
        {
          ...doc,
          maintenanceLogs: logs.map((log) =>
            log.id === 'internal-a' ? { ...log, description: '改訂' } : log,
          ),
        },
        '東京',
        match,
      ),
    ).toBe(false);
    expect(resolveModelerSearchMatch({ ...doc, id: 'other' }, '東京', match)).toBe(false);
    expect(
      modelerSearch({ ...doc, maintenanceLogs: [...logs, logs[0]!] }, '東京')
        .filter((entry) => entry.owner.kind === 'maintenance')
        .map((entry) => entry.owner),
    ).toEqual([
      { kind: 'maintenance', id: 'internal-a' },
      { kind: 'maintenance', id: 'internal-a' },
    ]);
    expect(
      modelerSearch(
        { ...doc, maintenanceLogs: [{ ...logs[0]!, description: 42 } as never] },
        '東京',
      ).filter((entry) => entry.owner.kind === 'maintenance'),
    ).toEqual([]);
    expect(
      modelerSearch({ ...doc, sourceTree: '{' }, '東京').filter(
        (entry) => entry.owner.kind === 'maintenance',
      ),
    ).toEqual([]);
    const fresh = newDocument('design', 'fresh', '設計');
    fresh.maintenanceLogs = [
      {
        id: 'uuid',
        sortKey: '東京',
        headder: '見出し',
        description: '新規',
        attributes: { ID: '7' },
      },
    ];
    expect(modelerSearch(fresh, '東京')[0]).toMatchObject({
      owner: { kind: 'maintenance', id: 'uuid' },
      attribute: 'sortKey',
    });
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
