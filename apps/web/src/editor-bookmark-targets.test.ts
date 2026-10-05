import { describe, expect, it } from 'vitest';
import { newDocument, newTable, newFunction, moveMenuEntry } from '@xtea/model';
import {
  bookmarkButtonIdentity,
  editorBookmarkNodes,
  resolveEditorBookmarkNode,
} from './editor-bookmark-targets';

describe('Editor bookmark identities', () => {
  it('keeps logical menu option on reorder/rename, and fails closed for duplicates/deletion', () => {
    const doc = newDocument('runtime', 'doc', 'draft');
    doc.menus = [
      {
        id: 'M',
        name: 'menu',
        functions: ['A', 'B'],
        options: [
          { functionId: 'A', index: '1', optionName: 'first' },
          { functionId: 'B', index: '2', optionName: 'second' },
        ],
      },
    ];
    const owner = 'menu:M/option:A';
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toMatchObject({ optionName: 'first' });
    doc.menus[0] = moveMenuEntry(doc.menus[0]!, 0, 1);
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toMatchObject({
      optionName: 'first',
      index: '2',
    });
    doc.menus[0]!.options![1]!.optionName = 'renamed';
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toMatchObject({ optionName: 'renamed' });
    doc.menus[0]!.options!.push({ functionId: 'A', optionName: 'duplicate' });
    expect(resolveEditorBookmarkNode(doc, owner)).toBeUndefined();
    doc.menus[0]!.options!.pop();
    doc.menus[0]!.options!.splice(1, 1);
    expect(resolveEditorBookmarkNode(doc, owner)).toBeUndefined();
  });
  it('addresses imported and authored duplicate/blank menu options independently through edits and deletion', () => {
    const doc = newDocument('runtime', 'doc', 'draft');
    doc.menus = [
      {
        id: 'M',
        name: 'menu',
        functions: ['A', 'A'],
        options: [
          { functionId: 'A', sourceNodeId: 'source:1', index: '10' },
          { functionId: 'A', sourceNodeId: 'source:2', index: '20' },
          { functionId: '', identity: '13304fd4-4d6e-4d6b-b724-7a90b8510cf9', index: '30' },
        ],
      },
    ];
    const owner = 'menu:M/option:source:source:2';
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toBe(doc.menus[0]!.options![1]);
    expect(
      resolveEditorBookmarkNode(doc, 'menu:M/option:web:13304fd4-4d6e-4d6b-b724-7a90b8510cf9')
        ?.value,
    ).toBe(doc.menus[0]!.options![2]);
    doc.menus[0]!.options![1]!.functionId = '';
    doc.menus[0]!.options!.reverse();
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toBe(doc.menus[0]!.options![1]);
    doc.menus[0]!.options!.splice(1, 1);
    expect(resolveEditorBookmarkNode(doc, owner)).toBeUndefined();
  });
  it('bookmarks unnumbered buttons by stable action/metadata through caption rename, reorder and deletion', () => {
    const doc = newDocument('runtime', 'doc', 'draft');
    const table = newTable('T', 'table', 0);
    const fn = newFunction('F', table, 'XF100');
    fn.buttons = [
      { caption: '実行', action: 'EXIT' },
      { caption: '追加', action: 'ADD' },
    ];
    doc.tables = [table];
    doc.functions = [fn];
    const owner = 'function:F/button:action:EXIT';
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toMatchObject({ caption: '実行' });
    fn.buttons[0]!.caption = '改名';
    fn.buttons.reverse();
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toMatchObject({ caption: '改名' });
    fn.buttons.splice(1, 1);
    expect(resolveEditorBookmarkNode(doc, owner)).toBeUndefined();
    fn.buttons = [
      { caption: 'A', action: 'EXIT' },
      { caption: 'B', action: 'EXIT' },
    ];
    expect(bookmarkButtonIdentity(fn.buttons, fn.buttons[0]!)).toBeUndefined();
    fn.buttons[0]!.attributes = { Future: 'stable' };
    expect(
      resolveEditorBookmarkNode(doc, 'function:F/button:metadata-action:{"Future":"stable"}:EXIT')
        ?.value,
    ).toMatchObject({ caption: 'A' });
  });
  it('retains a distinct-action bookmark when a sibling with identical metadata is deleted', () => {
    const doc = newDocument('runtime', 'doc', 'draft');
    const fn = newFunction('F', newTable('T', 'table', 0), 'XF100');
    fn.buttons = [
      { caption: 'first', action: 'EXIT', attributes: { Future: 'shared' } },
      { caption: 'second', action: 'ADD', attributes: { Future: 'shared' } },
    ];
    doc.functions = [fn];
    const owner = editorBookmarkNodes(doc).find(
      (node) =>
        node.owner.includes('/button:') && (node.value as { caption: string }).caption === 'first',
    )!.owner;
    fn.buttons.splice(1, 1);
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toBe(fn.buttons[0]);
    expect(editorBookmarkNodes(doc).filter((node) => node.owner === owner)).toHaveLength(1);
  });
  it('resolves key and join from current draft, never a stale index', () => {
    const doc = newDocument('runtime', 'doc', 'draft');
    const table = newTable('T', 'table', 0);
    table.keys = [
      { id: 'K1', type: 'PK', fields: ['F'] },
      { id: 'K2', type: 'XK', fields: ['F'] },
    ];
    table.references = [
      {
        id: 'J1',
        target: 'T',
        alias: 'A',
        fields: [],
        targetFields: [],
        displayFields: [],
        enforce: false,
        attributes: {},
      },
    ];
    doc.tables = [table];
    const keyOwner = 'table:T/key:K2';
    const joinOwner = 'table:T/join:J1';
    expect(editorBookmarkNodes(doc).map((node) => node.owner)).toContain(joinOwner);
    table.keys.reverse();
    table.references[0]!.alias = 'renamed';
    expect(resolveEditorBookmarkNode(doc, keyOwner)?.value).toMatchObject({ id: 'K2' });
    expect(resolveEditorBookmarkNode(doc, joinOwner)?.value).toMatchObject({ alias: 'renamed' });
    table.keys.pop();
    table.references = [];
    expect(resolveEditorBookmarkNode(doc, joinOwner)).toBeUndefined();
    expect(resolveEditorBookmarkNode(doc, 'table:T/key:K1')).toBeUndefined();
    const fn = newFunction('F', table, 'XF100');
    doc.functions = [fn];
    expect(editorBookmarkNodes(doc).map((node) => node.owner)).toContain('function:F');
  });
});
