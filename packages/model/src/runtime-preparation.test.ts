import { expect, test } from 'vitest';
import { FunctionPreparation, menuPreloadReferences } from './runtime-preparation';
import { functionTypes } from './function-definitions';
import { newDetail, newFunction } from './application';
import { runtimePreloadFixture } from '../../../tests/fixtures/runtime-preload';

test('C7 exact native semicolon tokens deduplicate across menus; skip keeps references but does not prepare', () => {
  const { document } = runtimePreloadFixture();
  document.menus.push({
    id: 'SPACE',
    name: '',
    functions: [],
    attributes: { FunctionsToBeLoaded: '; ROOT;ROOT;;' },
  });
  expect(menuPreloadReferences(document)).toEqual([
    'ROOT',
    'CHILD',
    'MISSING',
    'BAD',
    'FUTURE',
    'LIST',
    ' ROOT',
  ]);
  document.attributes.WebSkipPreload = 'T';
  const registry = new FunctionPreparation(document);
  expect(registry.summary).toMatchObject({ skipped: true, prepared: [], diagnostics: [] });
  expect(registry.prepare('ROOT')).toHaveProperty('kind', 'script'); // lazy launch still works
  expect(registry.summary.prepared).toEqual([]); // preload evidence is not lazy execution evidence
});

test('C8 all eight native types prepare through shared dispatch, reports retain interpreted plans, no definitions change', () => {
  const { document, table } = runtimePreloadFixture();
  document.functions = functionTypes.map((type) => {
    const fn = newFunction(type, table, type);
    if (['XF300', 'XF310', 'XF390'].includes(type))
      fn.details = [newDetail('detail', table, table)];
    return fn;
  });
  document.menus = [
    {
      id: 'ALL',
      name: '',
      functions: [],
      attributes: { FunctionsToBeLoaded: functionTypes.join(';') },
    },
  ];
  const before = structuredClone(document);
  const registry = new FunctionPreparation(document);
  expect(registry.summary.diagnostics).toEqual([]);
  expect(registry.summary.prepared.map((entry) => entry.type)).toEqual([...functionTypes]);
  expect(functionTypes.map((type) => registry.prepare(type))).toMatchObject([
    { kind: 'script' },
    { kind: 'list' },
    { kind: 'batch' },
    { kind: 'record' },
    { kind: 'report', report: { keys: ['ID'] } },
    { kind: 'header' },
    { kind: 'aggregate' },
    { kind: 'header-report', headerReport: { blocks: [{ detail: { id: 'detail' } }] } },
  ]);
  for (const type of functionTypes) {
    const prepared = registry.prepare(type);
    expect(registry.prepare(type)).toBe(prepared);
    expect(registry.resolve(type)).toBe(document.functions.find((fn) => fn.id === type));
  }
  expect(document).toEqual(before);
});

test('C9/C10 missing, unsupported and failed preparation are explicit, never poison ordinary definition resolution', () => {
  const { document, bad } = runtimePreloadFixture();
  const before = structuredClone(document);
  const registry = new FunctionPreparation(document);
  expect(registry.summary.diagnostics).toMatchObject([
    { functionId: 'MISSING', status: 'missing' },
    { functionId: 'BAD', status: 'failed', message: expect.stringContaining('PDFキーワード') },
    { functionId: 'FUTURE', status: 'unsupported' },
  ]);
  expect(registry.resolve('BAD')).toBe(bad);
  expect(registry.resolve('ROOT')?.id).toBe('ROOT');
  expect(registry.resolve('MISSING')).toBeUndefined();
  expect(document).toEqual(before);
  const edited = structuredClone(document);
  edited.functions[0]!.name = 'new definition';
  const next = new FunctionPreparation(edited);
  expect(next.prepare('ROOT')).not.toBe(registry.prepare('ROOT'));
  expect(next.resolve('ROOT')?.name).toBe('new definition');
  document.functions.push(structuredClone(document.functions[0]!));
  expect(new FunctionPreparation(document).summary.diagnostics).toContainEqual({
    functionId: 'ROOT',
    status: 'failed',
    message: '機能IDが重複しています: ROOT',
  });
});
