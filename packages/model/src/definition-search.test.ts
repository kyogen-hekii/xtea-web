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
  it('indexes only editable menu values in the live runtime draft with stable ID addresses', () => {
    const doc = fixture();
    doc.menus = [
      { id: 'M1', name: '共通 İ東京', helpUrl: 'javascript:東京', functions: [] },
      { id: 'M2', name: '共通 İ東京', helpUrl: 'https://example.org/東京', functions: [] },
    ];
    doc.sourceTree = '<Menu Name="sourceOnly" OptionName="hidden"/>';
    const hits = definitionSearch(doc, '東京').filter((hit) => hit.owner.kind === 'menu');
    expect(hits.map((hit) => [hit.owner, hit.attribute, hit.matched])).toEqual([
      [{ kind: 'menu', id: 'M1' }, 'name', '東京'],
      [{ kind: 'menu', id: 'M1' }, 'helpUrl', '東京'],
      [{ kind: 'menu', id: 'M2' }, 'name', '東京'],
      [{ kind: 'menu', id: 'M2' }, 'helpUrl', '東京'],
    ]);
    expect(definitionSearch(doc, 'sourceOnly')).toEqual([]);
    expect(definitionSearch(doc, 'hidden')).toEqual([]);
    expect(definitionSearch(doc, '東京', 'tables').some((hit) => hit.owner.kind === 'menu')).toBe(
      false,
    );
    expect(definitionSearch({ ...doc, kind: 'design' }, '東京')).toEqual([]);
    expect(
      definitionSearch(doc, 'i\u0307')
        .filter((hit) => hit.owner.kind === 'menu')
        .map((hit) => [hit.start, hit.end, hit.matched]),
    ).toEqual([
      [3, 4, 'İ'],
      [3, 4, 'İ'],
    ]);
    const hit = hits[0]!;
    expect(resolveDefinitionSearchMatch(doc, '東京', hit)).toBe(true);
    expect(
      resolveDefinitionSearchMatch({ ...doc, menus: [...doc.menus].reverse() }, '東京', hit),
    ).toBe(false);
    expect(resolveDefinitionSearchMatch({ ...doc, menus: doc.menus.slice(1) }, '東京', hit)).toBe(
      false,
    );
    expect(resolveDefinitionSearchMatch({ ...doc, id: 'other' }, '東京', hit)).toBe(false);
    expect(
      resolveDefinitionSearchMatch(
        { ...doc, menus: [{ ...doc.menus[0]!, name: '共通 東京+' }, doc.menus[1]!] },
        '東京',
        hit,
      ),
    ).toBe(false);
    expect(resolveDefinitionSearchMatch(doc, 'other', hit)).toBe(false);
    const urlHit = hits[1]!;
    expect(
      resolveDefinitionSearchMatch(
        { ...doc, menus: [{ ...doc.menus[0]!, helpUrl: 'https://東京' }, doc.menus[1]!] },
        '東京',
        urlHit,
      ),
    ).toBe(false);
    expect(
      definitionSearch(
        { ...doc, menus: [doc.menus[0]!, { ...doc.menus[1]!, id: 'M1' }] },
        '東京',
      ).some((item) => item.owner.kind === 'menu'),
    ).toBe(false);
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
