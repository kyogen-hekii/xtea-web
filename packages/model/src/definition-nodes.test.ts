import { expect, test } from 'vitest';
import { newDocument, newTable, newField, newFunction } from './application';
import {
  changeDefinitionNodes,
  copyDefinitionNode,
  definitionNodes,
  editDefinitionNodes,
} from './definition-nodes';
import { definitionHistory, recordDefinition, travelDefinition } from './definition-history';
import type { XmlNode } from './legacy';

function fixture() {
  const document = newDocument('runtime', 'D', 'Fixture');
  const table = newTable('OWNER', 'Owner');
  table.fields = [newField('ID', 'ID'), newField('VALUE', 'Value')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  table.scripts = [
    {
      id: 'script-id',
      name: 'Rule',
      event: 'BR',
      phase: 'BR(OWNER)',
      text: 'OWNER_VALUE.setValue(1);',
      attributes: { Future: 'yes', Text: 'OWNER_VALUE.setValue(1);', EventR: 'BR(OWNER)' },
    },
  ];
  document.tables = [table];
  document.functions = [newFunction('LIST', table, 'XF100')];
  document.menus = [{ id: 'M', name: 'Menu', functions: ['LIST'], attributes: { Future: 'keep' } }];
  return document;
}
const key = (path: (string | number)[]) => JSON.stringify(path);

test('new definitions copy Menu/Function/Table with scoped identity and retained call targets', () => {
  const document = fixture();
  const before = structuredClone(document);
  const menu = copyDefinitionNode(document, key(['menus', 0]), 'M2').document;
  expect(menu.menus[1]).toMatchObject({
    id: 'M2',
    functions: ['LIST'],
    attributes: { Future: 'keep' },
  });
  const fn = copyDefinitionNode(document, key(['functions', 0]), 'LIST2').document.functions[1]!;
  expect(fn.id).toBe('LIST2');
  expect(fn.table).toBe('OWNER');
  expect(fn.columns[0]!.source).toBe('OWNER.ID');
  const copy = copyDefinitionNode(document, key(['tables', 0]), 'owner2').document;
  expect(copy.tables[1]!.id).toBe('OWNER2');
  expect(copy.tables[1]!.scripts[0]!.text).toBe('OWNER2_VALUE.setValue(1);');
  expect(copy.tables[1]!.scripts[0]!.id).not.toBe(document.tables[0]!.scripts[0]!.id);
  expect(copy.functions[0]!.table).toBe('OWNER');
  expect(document).toEqual(before);
  expect(() => copyDefinitionNode(document, key(['tables', 0]), 'OWNER')).toThrow('重複');
  expect(() => copyDefinitionNode(document, key(['menus', 0]), 'LONG')).toThrow('1〜2');
});

test('bulk menu nodes retain raw positions when slot order and legacy captions are projected', () => {
  const document = fixture();
  const menu = document.menus[0]!;
  menu.options = [
    { functionId: 'LIST', index: '10', sourceNodeId: 'a', attributes: { Name: 'Older caption' } },
    { functionId: 'LIST', index: '2', sourceNodeId: 'b', attributes: {} },
  ];
  const later = key(['menus', 0, 'options', 0]);
  const earlier = key(['menus', 0, 'options', 1]);
  expect(
    definitionNodes(document)
      .filter((node) => node.kind === 'options')
      .map((node) => node.key),
  ).toEqual([earlier, later]);
  const moved = changeDefinitionNodes(document, [later], 'up');
  expect(moved.menus[0]!.options).toMatchObject([
    { sourceNodeId: 'a', index: '2', optionName: 'Older caption' },
    { sourceNodeId: 'b', index: '10' },
  ]);
  expect(menu.options[0]!.index).toBe('10');
});

test('field/script copying; failed dependency deletion and bulk edits are atomic; selection guards', () => {
  const document = fixture();
  const before = JSON.stringify(document);
  const fieldCopy = copyDefinitionNode(document, key(['tables', 0, 'fields', 1]), 'NEW').document;
  expect(fieldCopy.tables[0]!.fields.map((field) => field.id)).toEqual(['ID', 'VALUE', 'NEW']);
  const scriptCopy = copyDefinitionNode(document, key(['tables', 0, 'scripts', 0]), '').document
    .tables[0]!.scripts[1]!;
  expect(scriptCopy.id).not.toBe('script-id');
  expect(scriptCopy.phase).toBe('BR()');
  expect(() => changeDefinitionNodes(document, [key(['tables', 0])], 'delete')).toThrow();
  expect(() =>
    changeDefinitionNodes(document, [key(['tables', 0, 'fields', 0])], 'delete'),
  ).toThrow();
  expect(() =>
    changeDefinitionNodes(
      document,
      [key(['tables', 0]), key(['tables', 0, 'fields', 0])],
      'delete',
    ),
  ).toThrow('親と子');
  expect(() =>
    editDefinitionNodes(
      document,
      [key(['functions', 0])],
      [{ ...document.functions[0], id: 'WRONG' }],
    ),
  ).toThrow('識別子');
  expect(() =>
    editDefinitionNodes(
      document,
      [key(['functions', 0])],
      [{ ...document.functions[0], table: 'MISSING' }],
    ),
  ).toThrow();
  const paths = [key(['menus', 0]), key(['functions', 0])];
  const edited = editDefinitionNodes(document, paths, [
    { ...document.menus[0], name: 'bulk menu' },
    { ...document.functions[0], name: 'bulk fn' },
  ]);
  let history = recordDefinition(definitionHistory(document), edited);
  history = travelDefinition(history, 'undo');
  expect(history.present).toEqual(document);
  expect(travelDefinition(history, 'redo').present).toEqual(edited);
  expect(JSON.stringify(document)).toBe(before);
  const reordered = changeDefinitionNodes(document, [key(['tables', 0, 'fields', 1])], 'up');
  expect(reordered.tables[0]!.fields[0]!.id).toBe('VALUE');
  // Delete a function and its sole incoming menu together: validation sees the final state.
  const removed = changeDefinitionNodes(document, paths, 'delete');
  expect(removed.functions).toEqual([]);
  expect(removed.menus).toEqual([]);
});

function native(
  id: string,
  name: string,
  attributes: Record<string, string> = {},
  children: XmlNode[] = [],
): XmlNode {
  return {
    id,
    name,
    path: '',
    attributes,
    text: '',
    children,
    content: children.map((child) => ({ nodeId: child.id })),
  };
}

test('imported owners deep-clone unknown metadata and mixed content with fresh XML IDs', () => {
  const document = fixture();
  const unknown = native('unknown', 'Future', { Ref: 'OWNER', Verbatim: 'keep', id: 'unknown' });
  const script = native('script-id', 'Script', {
    Text: 'OWNER_VALUE.setValue(1);',
    EventR: 'BR(OWNER)',
  });
  const refer = native('ref-id', 'Refer', { WithKeyFields: 'OWNER.ID' });
  document.tables[0]!.sourceNodeId = 'table-owner';
  document.tables[0]!.references = [
    {
      id: 'ref-id',
      target: 'OWNER',
      alias: 'parent',
      fields: ['OWNER.ID'],
      targetFields: ['ID'],
      displayFields: ['VALUE'],
      enforce: false,
      attributes: { WithKeyFields: 'OWNER.ID' },
    },
  ];
  const table = native('table-owner', 'Table', { ID: 'OWNER', Name: 'Owner' }, [
    unknown,
    script,
    refer,
  ]);
  table.content!.unshift('before');
  table.content!.push({ comment: 'tail' });
  document.sourceTree = JSON.stringify(native('root', 'System', {}, [table]));
  const original = document.sourceTree;
  const next = copyDefinitionNode(document, key(['tables', 0]), 'COPY').document;
  const root = JSON.parse(next.sourceTree) as XmlNode;
  expect(root.children[0]).toEqual(table);
  const cloned = root.children[1]!;
  expect(cloned.id).not.toBe(table.id);
  expect(next.tables[1]!.sourceNodeId).toBe(cloned.id);
  expect(next.tables[1]!.scripts[0]!.id).toBe(cloned.children[1]!.id);
  expect(next.tables[1]!.references[0]!.id).toBe(cloned.children[2]!.id);
  expect(next.tables[1]!.references[0]).toMatchObject({ target: 'OWNER', fields: ['COPY.ID'] });
  expect(cloned.children[0]!.attributes).toEqual(unknown.attributes);
  expect(cloned.children[2]!.attributes.WithKeyFields).toBe('COPY.ID');
  expect(cloned.content).toEqual([
    'before',
    ...cloned.children.map((child) => ({ nodeId: child.id })),
    { comment: 'tail' },
  ]);
  expect(document.sourceTree).toBe(original);
});

test('native print phrase inventory, copy, order, edit, delete and malformed recovery', () => {
  const document = fixture();
  const phrase = native('p1', 'Phrase', { Value: 'x', Order: '0010', Future: 'retain' }, [
    native('ext', 'Extra'),
  ]);
  const second = native('p2', 'Phrase', { Value: 'y', Order: '0020' });
  const fn = native('print', 'Function', { ID: 'PRINT', Type: 'XF290' }, [phrase, second]);
  document.sourceTree = JSON.stringify(native('root', 'System', {}, [fn]));
  const entry = definitionNodes(document).find((node) => node.nativeId === 'p1')!;
  const copied = copyDefinitionNode(document, entry.key, '').document;
  const phrases = (JSON.parse(copied.sourceTree) as XmlNode).children[0]!.children;
  expect(phrases).toHaveLength(3);
  expect(phrases[0]).toEqual(phrase); // Copy must not renumber or mutate its source.
  expect(phrases[1]!.attributes.Future).toBe('retain');
  expect(phrases[1]!.children[0]!.id).not.toBe('ext');
  const moved = changeDefinitionNodes(copied, ['native:p2'], 'up');
  const owner = (JSON.parse(moved.sourceTree) as XmlNode).children[0]!;
  expect(owner.children.map((node) => node.id)).toEqual(['p1', 'p2', phrases[1]!.id]);
  expect(owner.content).toEqual(owner.children.map((node) => ({ nodeId: node.id })));
  const changed = editDefinitionNodes(
    document,
    ['native:p1'],
    [{ ...phrase, attributes: { ...phrase.attributes, Value: 'changed' } }],
  );
  expect(
    (JSON.parse(changed.sourceTree) as XmlNode).children[0]!.children[0]!.attributes.Value,
  ).toBe('changed');
  expect(() =>
    editDefinitionNodes(document, ['native:p1'], [{ ...phrase, attributes: { Value: 4 } }]),
  ).toThrow();
  const deleted = changeDefinitionNodes(document, ['native:p1'], 'delete');
  expect((JSON.parse(deleted.sourceTree) as XmlNode).children[0]!.children).toHaveLength(1);
});
