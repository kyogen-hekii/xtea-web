import { expect, test } from 'vitest';
import { modelDocumentSchema, newDocument, newFunction, newTable } from './application';
import { recordDeletedDefinitionSources } from './definition-source';
import { definitionNodes } from './definition-nodes';
import { definitionHistory, recordDefinition, travelDefinition } from './definition-history';
import { removeSystemChild } from './editor-system';
import type { XmlNode } from './legacy';

function fixture() {
  const document = newDocument('runtime', 'doc', 'Shared change boundary');
  document.tables = [newTable('T', 'Table')];
  document.functions = [
    { ...newFunction('PRINT', document.tables[0]!, 'XF290'), sourceNodeId: 'print' },
  ];
  document.sourceTree = JSON.stringify({
    id: 'root',
    name: 'System',
    path: '',
    text: '',
    attributes: {},
    children: [
      {
        id: 'print',
        name: 'Function',
        path: '',
        text: '',
        attributes: { ID: 'PRINT', Type: 'XF290' },
        children: [
          {
            id: 'phrase',
            name: 'Phrase',
            path: '',
            text: '',
            attributes: { FontID: 'FONT' },
            children: [],
          },
        ],
      },
    ],
  } satisfies XmlNode);
  document.editorSystem!.printFonts = [{ id: 'FONT', attributes: { ID: 'FONT' } }];
  return document;
}

test('shared boundary records plain owner deletion immutably before history/draft persistence', () => {
  const before = fixture();
  // The existing owner button submits a plain collection edit, without using node commands.
  const input = { ...before, functions: [] };
  const snapshot = structuredClone(input);
  const next = recordDeletedDefinitionSources(before, input);
  expect(next).toMatchObject({ deletedDefinitionSources: { format: 1, ownerIds: ['print'] } });
  expect(input).toEqual(snapshot);
  expect(before.deletedDefinitionSources).toBeUndefined();
  expect(next.sourceTree).toBe(before.sourceTree);
  expect(recordDeletedDefinitionSources(before, next)).toBe(next);
  const history = recordDefinition(definitionHistory(before), next);
  expect(history.present).toEqual(next);
  const undone = travelDefinition(history, 'undo');
  expect(undone.present).toEqual(before);
  expect(removeSystemChild(undone.present, 'printFonts', 'FONT')).toBeNull();
  expect(definitionNodes(undone.present).some((node) => node.nativeId === 'phrase')).toBe(true);
  const redone = travelDefinition(undone, 'redo');
  expect(redone.present).toEqual(next);
  const loaded = modelDocumentSchema.parse(JSON.parse(JSON.stringify(redone.present)));
  expect(definitionNodes(loaded).some((node) => node.nativeId === 'phrase')).toBe(false);
  const noFont = recordDeletedDefinitionSources(
    loaded,
    removeSystemChild(loaded, 'printFonts', 'FONT')!,
  );
  const fontHistory = recordDefinition(definitionHistory(loaded), noFont);
  expect(noFont.editorSystem!.printFonts).toEqual([]);
  expect(travelDefinition(fontHistory, 'undo').present).toEqual(loaded);
  expect(travelDefinition(travelDefinition(fontHistory, 'undo'), 'redo').present).toEqual(noFont);
});

test('shared boundary uses stable source ownership, not duplicate/renamed business IDs or absent projections', () => {
  const before = fixture();
  before.functions.push({ ...before.functions[0]!, sourceNodeId: 'other' });
  const root = JSON.parse(before.sourceTree) as XmlNode;
  root.children.push({
    id: 'other',
    name: 'Function',
    path: '',
    text: '',
    attributes: { ID: 'PRINT', Type: 'XF290' },
    children: [],
  });
  root.children.push({
    id: 'unprojected',
    name: 'Function',
    path: '',
    text: '',
    attributes: { ID: 'PRINT', FontID: 'FONT' },
    children: [],
  });
  before.sourceTree = JSON.stringify(root);
  const renamed = {
    ...before,
    functions: before.functions.map((fn) => ({ ...fn, id: 'RENAMED' })),
  };
  expect(recordDeletedDefinitionSources(before, renamed)).toBe(renamed);
  const next = recordDeletedDefinitionSources(before, {
    ...before,
    functions: before.functions.slice(1),
  });
  expect(next.deletedDefinitionSources!.ownerIds).toEqual(['print']);
  expect(next.functions[0]!.sourceNodeId).toBe('other');
  expect(removeSystemChild(next, 'printFonts', 'FONT')).toBeNull(); // Unprojected owner still protects it.
  expect(() =>
    recordDeletedDefinitionSources(before, { ...before, id: 'different-document' }),
  ).toThrow('mismatch');
});

test('shared boundary carries earlier deletions and leaves no-op/edit node identities alone', () => {
  const before = fixture();
  before.deletedDefinitionSources = { format: 1, ownerIds: ['earlier'] };
  const edited = { ...before, name: 'edited' };
  expect(recordDeletedDefinitionSources(before, edited)).toBe(edited);
  expect(recordDeletedDefinitionSources(before, before)).toBe(before);
  const input = { ...before, functions: [], deletedDefinitionSources: undefined };
  const next = recordDeletedDefinitionSources(before, input);
  expect(next.deletedDefinitionSources!.ownerIds).toEqual(['earlier', 'print']);
  expect(input.deletedDefinitionSources).toBeUndefined();
  expect(before.deletedDefinitionSources!.ownerIds).toEqual(['earlier']);
});
