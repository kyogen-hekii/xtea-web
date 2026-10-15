import { describe, expect, it } from 'vitest';
import {
  importedScanNodes,
  newScanNodes,
  webDuplicateScanNodes,
} from '../../../tests/fixtures/definition-scan-nodes';
import {
  newDocument,
  newTable,
  newFunction,
  moveMenuEntry,
  identifyScanScreenFields,
  modelDocumentSchema,
} from '@xtea/model';
import {
  bookmarkButtonIdentity,
  editorBookmarkNodes,
  resolveEditorBookmarkNode,
} from './editor-bookmark-targets';

describe('Editor bookmark identities', () => {
  for (const [fnId, collection] of [
    ['L', 'filters'],
    ['R', 'fields'],
  ] as const) {
    it(`RV-01: duplicate Web ${collection} bookmarks survive rename/reorder/save/reload and sibling deletion`, () => {
      let doc = identifyScanScreenFields(webDuplicateScanNodes().documents[0]!);
      let fields = doc.functions.find((fn) => fn.id === fnId)![collection];
      const owners = fields.map(
        (field) => editorBookmarkNodes(doc).find((node) => node.value === field)!.owner,
      );
      expect(new Set(owners).size).toBe(2);
      fields[0]!.caption = 'Renamed';
      fields.reverse();
      doc = modelDocumentSchema.parse(JSON.parse(JSON.stringify(doc)));
      fields = doc.functions.find((fn) => fn.id === fnId)![collection];
      expect(resolveEditorBookmarkNode(doc, owners[0]!)?.value).toBe(fields[1]);
      expect(resolveEditorBookmarkNode(doc, owners[1]!)?.value).toBe(fields[0]);
      fields.splice(1, 1);
      expect(resolveEditorBookmarkNode(doc, owners[0]!)).toBeUndefined();
      expect(resolveEditorBookmarkNode(doc, owners[1]!)?.value).toBe(fields[0]);
      expect(fields[0]!.sourceNodeId).toBeUndefined();
    });
  }
  for (const [kind, fixture] of [
    ['native', importedScanNodes],
    ['new', newScanNodes],
  ] as const) {
    it(`${kind}: E11 batch/tab/tabfield/phrase/report/candidate bookmarks follow current objects, not slots`, () => {
      const doc = fixture().documents[0]!;
      const nodes = editorBookmarkNodes(doc);
      for (const fragment of [
        '/batchFields:',
        '/tab:',
        '/fields:',
        '/phrase:',
        '/detail:',
        '/addRowList',
        '/addRowList/columns:',
        '/addRowList/button:',
      ])
        expect(nodes.some((node) => node.owner.includes(fragment))).toBe(true);
      for (const id of ['B', 'R', 'P', 'H', 'A']) {
        const fn = doc.functions.find((row) => row.id === id)!;
        for (const list of [
          fn.batchFields,
          fn.fields,
          fn.tabs,
          fn.phrases,
          fn.details,
          fn.addRowList?.columns,
          fn.addRowList?.buttons,
        ]) {
          if (!list?.length) continue;
          const first = list[0]!;
          const owner = nodes.find((node) => node.value === first)!.owner;
          list.reverse();
          if ('caption' in first) first.caption = 'renamed';
          if ('attributes' in first && first.attributes && 'Value' in first.attributes)
            first.attributes.Value = 'renamed';
          expect(resolveEditorBookmarkNode(doc, owner)?.value).toBe(first);
          list.splice(list.indexOf(first as never), 1);
          expect(resolveEditorBookmarkNode(doc, owner)).toBeUndefined();
        }
      }
    });
  }
  it('uses source identity for duplicate DataSources/buttons and keeps it after sibling deletion', () => {
    const doc = importedScanNodes().documents[0]!;
    const fn = doc.functions.find((row) => row.id === 'R')!;
    const fields = fn.fields.filter((field) => field.source === 'T.V');
    expect(fields).toHaveLength(2);
    const owner = editorBookmarkNodes(doc).find((node) => node.value === fields[0])!.owner;
    fn.fields.splice(fn.fields.indexOf(fields[1]!), 1);
    expect(resolveEditorBookmarkNode(doc, owner)?.value).toBe(fields[0]);
    fn.fields.push(structuredClone(fields[0]!));
    expect(resolveEditorBookmarkNode(doc, owner)).toBeUndefined();
  });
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
