import { expect, test } from 'vitest';
import { definitionHistory, recordDefinition, travelDefinition } from './definition-history';
import { newDocument } from './application';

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
