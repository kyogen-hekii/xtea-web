import { describe, expect, it } from 'vitest';
import {
  definitionSearch,
  definitionSearchTexts,
  newDetail,
  newDocument,
  newFunction,
  newTable,
  resolveDefinitionSearchMatch,
} from './index';

function fixture() {
  const doc = newDocument('runtime', 'doc', 'runtime');
  const table = newTable('T', 'table', 0);
  doc.tables = [table];
  const first = newFunction('F1', table, 'XF300');
  first.name = '同名 İ東京';
  first.attributes.FixedWhere = 'value=東京';
  const detail = newDetail('D1', table, table);
  detail.name = 'detail 東京';
  detail.attributes.OrderBy = '東京(A)';
  detail.attributes.FixedWhere = '東京=1';
  first.details = [detail];
  const script = {
    id: 'S',
    name: '東京のルール',
    event: '東京',
    phase: '東京()',
    text: 'İ東京\n東京',
    attributes: {},
  };
  first.scripts = [script];
  detail.scripts = [{ ...script }];
  table.scripts = [{ ...script }];
  const second = newFunction('F2', table, 'XF200');
  second.name = first.name;
  second.attributes.InitialMsg = '案内 東京';
  doc.functions = [first, second];
  doc.sourceTree = '<Function Name="sourceOnly 東京"/>';
  return doc;
}

describe('bounded execution definition search', () => {
  it('covers every advertised control and only editable projected values', () => {
    const doc = fixture();
    const hits = definitionSearch(doc, '東京');
    expect(
      hits.filter((hit) => hit.attribute === 'name' && hit.owner.kind === 'function'),
    ).toHaveLength(2);
    expect(new Set(hits.map((hit) => hit.attribute))).toEqual(
      new Set(['name', 'FixedWhere', 'OrderBy', 'InitialMsg', 'event', 'phase', 'text']),
    );
    expect(
      hits.filter((hit) => hit.owner.kind === 'script' && hit.attribute === 'text'),
    ).toHaveLength(4);
    expect(definitionSearchTexts(doc).filter((item) => item.owner.kind === 'script')).toHaveLength(
      8,
    );
    expect(definitionSearch(doc, 'sourceOnly')).toEqual([]);
    expect(definitionSearch(doc, 'F1')).toEqual([]);
    expect(
      definitionSearch(doc, '東京', 'tables').filter((item) => item.attribute === 'text'),
    ).toHaveLength(2);
    expect(definitionSearch({ ...doc, kind: 'design' }, '東京')).toEqual([]);
  });
  it('maps folded scalar positions to original UTF-16 in scripts', () => {
    const doc = fixture();
    const textHits = definitionSearch(doc, '東京').filter(
      (hit) =>
        hit.owner.kind === 'script' && hit.owner.parent === 'function' && hit.attribute === 'text',
    );
    expect(textHits.map(({ start, end, matched }) => [start, end, matched])).toEqual([
      [1, 3, '東京'],
      [4, 6, '東京'],
    ]);
    const fold = definitionSearch(doc, 'i\u0307').find(
      (hit) => hit.owner.kind === 'script' && hit.attribute === 'text',
    )!;
    expect([fold.start, fold.end, fold.matched]).toEqual([0, 1, 'İ']);
  });
  it('keeps duplicate names independent and rejects duplicate IDs and stale addresses', () => {
    const doc = fixture();
    const match = definitionSearch(doc, '東京').find(
      (hit) => hit.owner.kind === 'function' && hit.owner.id === 'F2',
    )!;
    expect(resolveDefinitionSearchMatch(doc, '東京', match)).toBe(true);
    expect(
      resolveDefinitionSearchMatch(
        { ...doc, functions: [...doc.functions].reverse() },
        '東京',
        match,
      ),
    ).toBe(false);
    expect(
      resolveDefinitionSearchMatch({ ...doc, functions: doc.functions.slice(0, 1) }, '東京', match),
    ).toBe(false);
    expect(resolveDefinitionSearchMatch({ ...doc, id: 'another' }, '東京', match)).toBe(false);
    expect(
      resolveDefinitionSearchMatch(
        { ...doc, functions: [doc.functions[0]!, { ...doc.functions[1]!, name: '東京 rename' }] },
        '東京',
        match,
      ),
    ).toBe(false);
    expect(
      resolveDefinitionSearchMatch(
        { ...doc, functions: [doc.functions[0]!, { ...doc.functions[1]!, id: 'F1' }] },
        '東京',
        match,
      ),
    ).toBe(false);
    expect(resolveDefinitionSearchMatch(doc, '別の検索', match)).toBe(false);
    const scriptHit = definitionSearch(doc, '東京').find(
      (hit) => hit.owner.kind === 'script' && hit.attribute === 'text',
    )!;
    const changed = structuredClone(doc);
    changed.functions[0]!.scripts[0]!.text += ' changed';
    expect(resolveDefinitionSearchMatch(changed, '東京', scriptHit)).toBe(false);
    changed.functions[0]!.scripts.push({ ...changed.functions[0]!.scripts[0]! });
    expect(
      definitionSearch(changed, '東京').some(
        (hit) => hit.owner.kind === 'script' && hit.owner.parent === 'function',
      ),
    ).toBe(false);
  });
});
