import { expect, test } from 'vitest';
import {
  definitionHistory,
  identifyDefinitionHistory,
  recordDefinition,
  travelDefinition,
} from './definition-history';
import { newDocument, newFunction, newTable } from './application';

test('first Editor edit identifies older history snapshots before a colliding business-ID change', () => {
  const document = newDocument('runtime', 'doc', 'initial');
  document.functions = ['A', 'B'].map((id) => newFunction(id, newTable('T', 'Rows'), 'XF100'));
  let history = recordDefinition(definitionHistory(document), {
    ...document,
    name: 'Modeler edit',
  });
  const baseline = {
    ...history.present,
    functions: history.present.functions.map((fn, index) => ({
      ...fn,
      editorIdentity: 'owner-' + index,
    })),
  };
  const oldHistory = JSON.stringify(history);
  history = identifyDefinitionHistory(history, baseline);
  history = recordDefinition(history, {
    ...baseline,
    functions: baseline.functions.map((fn, index) => (index === 1 ? { ...fn, id: 'A' } : fn)),
  });
  history = travelDefinition(history, 'undo');
  expect(history.present.functions.map((fn) => [fn.id, fn.editorIdentity])).toEqual([
    ['A', 'owner-0'],
    ['B', 'owner-1'],
  ]);
  history = travelDefinition(history, 'undo');
  expect(history.present.name).toBe('initial');
  expect(history.present.functions[1]!.editorIdentity).toBe('owner-1');
  expect(document.functions[1]!.editorIdentity).toBeUndefined();
  expect(oldHistory).not.toContain('editorIdentity');
});

test('focus transactions, undo/redo, branch invalidation, bounded snapshots and scope guard', () => {
  const document = newDocument('runtime', 'doc', 'initial');
  let history = definitionHistory(document);
  history = recordDefinition(history, { ...document, name: 'a' }, 'focus');
  history = recordDefinition(history, { ...document, name: 'abc' }, 'focus');
  expect(history.past).toHaveLength(1);
  history = recordDefinition(history, { ...document, name: 'second control' }, 'other-focus');
  expect(history.past).toHaveLength(2);
  history = travelDefinition(history, 'undo');
  expect(history.present.name).toBe('abc');
  history = travelDefinition(history, 'undo');
  expect(history.present.name).toBe('initial');
  history = travelDefinition(history, 'redo');
  expect(history.present.name).toBe('abc');
  history = recordDefinition(history, { ...document, name: 'branched' });
  expect(history.future).toHaveLength(0);
  expect(travelDefinition(history, 'redo')).toBe(history);
  expect(() => recordDefinition(history, { ...document, id: 'other' })).toThrow('mismatch');
  document.name = 'mutated input';
  expect(history.past[0]!.name).toBe('initial');
  for (let n = 0; n < 120; n++)
    history = recordDefinition(history, { ...document, name: String(n) });
  expect(history.past).toHaveLength(100);
});
