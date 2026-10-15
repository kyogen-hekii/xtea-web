import { expect, test } from 'vitest';
import {
  definitionHistory,
  definitionOperationLabel,
  identifyDefinitionHistory,
  recordDefinition,
  travelDefinition,
} from './definition-history';
import { newDocument, newFunction, newTable } from './application';
import { newNativeDefinition } from './native-definitions';
import { createTable, copyTable, deleteTable, tableIdentity } from './modeler-tables';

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

test('Modeler snapshots restore all canonical children, identities and unknown provenance atomically', () => {
  const initial = newDocument('design', 'doc', 'Model');
  initial.sourceTree = '{"unknown":"verbatim","children":[{"id":"future"}]}';
  initial.attributes.Future = 'preserve';
  const created = createTable(initial, '').document;
  let history = recordDefinition(definitionHistory(initial), created);
  const copy = copyTable(history.present, tableIdentity(history.present.tables[0]!)).document;
  history = recordDefinition(history, copy);
  const compound = structuredClone(copy);
  compound.domains = {
    format: 1,
    entries: [
      {
        id: 'D',
        name: 'Shared',
        type: 'String',
        size: 12,
        scale: 0,
        sqlExpression: '',
        attributes: { Future: 'keep' },
      },
    ],
  };
  for (const table of compound.tables) {
    table.fields[0]!.domainId = 'D';
    table.fields[0]!.size = 12;
    table.keys[0]!.attributes = { Future: 'key' };
  }
  compound.diagrams = [
    {
      id: 'S',
      name: 'Diagram',
      attributes: { Future: 'box' },
      relations: [],
      nodes: compound.tables.map((table, i) => ({
        table: table.id,
        x: i * 200,
        y: 20,
        visible: true,
        instance: '',
        attributes: {},
      })),
    },
  ];
  compound.relationships = [
    {
      id: 'R',
      from: compound.tables[0]!.id,
      to: compound.tables[1]!.id,
      type: 'FAMILY',
      attributes: {},
    },
  ];
  const role = newNativeDefinition('Role', '$system', { ID: 'R', Name: 'Role' });
  const task = newNativeDefinition('Task', '$system', { ID: 'T', RoleID: 'R' });
  compound.nativeDefinitions = {
    format: 1,
    entries: [role, task, newNativeDefinition('TaskAction', task.id, { Label: 'Action' })],
  };
  history = recordDefinition(history, compound);
  expect(definitionOperationLabel(history, 'undo')).toContain('ほか');
  const journal = structuredClone(history.journal);
  history = travelDefinition(history, 'undo');
  expect(history.present).toEqual(copy);
  history = travelDefinition(history, 'redo');
  expect(history.present).toEqual(compound);
  expect(history.journal).toEqual(journal);
  history = travelDefinition(history, 'undo');
  const removed = deleteTable(history.present, tableIdentity(history.present.tables[1]!));
  history = recordDefinition(history, removed);
  expect(history.future).toEqual([]);
  history = travelDefinition(history, 'undo');
  expect(history.present).toEqual(copy);
  history = travelDefinition(history, 'undo');
  expect(history.present).toEqual(created);
  history = travelDefinition(history, 'undo');
  expect(history.present).toEqual(initial);
  expect(history.journal).toEqual([]);
  expect(history.present.sourceTree).toBe(initial.sourceTree);
});

test('no-op, cancelled focus sessions, immutable snapshots and journal cursor do not create phantom operations', () => {
  const initial = newDocument('design', 'doc', 'Initial');
  const empty = definitionHistory(initial);
  expect(recordDefinition(empty, structuredClone(initial))).toBe(empty);
  let history = recordDefinition(empty, { ...initial, name: 'Typed' }, 'focus');
  expect(history.journal[0]?.label).toContain('Typed');
  history = recordDefinition(history, initial, 'focus');
  expect(history.past).toEqual([]);
  // A manual reverse edit is still an ordinary maintenance action, not an Undo.
  expect(history.journal[0]?.label).toContain('Initial');
  expect(travelDefinition(history, 'undo')).toBe(history);
  history = recordDefinition(empty, { ...initial, name: 'Committed' });
  expect(definitionOperationLabel(history, 'undo')).toContain('Committed');
  const undone = travelDefinition(history, 'undo');
  expect(undone.journal).toEqual([]);
  expect(definitionOperationLabel(undone, 'redo')).toContain('Committed');
  expect(travelDefinition(undone, 'redo').journal).toEqual(history.journal);
});
