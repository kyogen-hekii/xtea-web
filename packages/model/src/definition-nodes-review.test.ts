import { expect, test } from 'vitest';
import {
  modelDocumentSchema,
  newDocument,
  newField,
  newFunction,
  newTable,
  type ModelDocument,
} from './application';
import { changeDefinitionNodes, definitionNodes, editDefinitionNodes } from './definition-nodes';
import { removeSystemChild } from './editor-system';
import { assertNativeXmlTree } from './native-xml';
import { definitionHistory, recordDefinition, travelDefinition } from './definition-history';
import { menuEntries } from './menu';
import { newReference } from './reference-editing';
import type { XmlNode } from './legacy';

const key = (...path: (string | number)[]) => JSON.stringify(path);
function fixture() {
  const document = newDocument('runtime', 'D', 'Review regressions');
  document.tables = ['A', 'B', 'C'].map((id) => {
    const table = newTable(id, id);
    table.fields = [newField('V', 'Value'), newField('ID', 'Id')];
    table.keys = [{ type: 'PK', fields: ['ID'] }];
    return table;
  });
  return document;
}
function expectUndo(document: ModelDocument, next: ModelDocument) {
  const history = recordDefinition(definitionHistory(document), next);
  expect(travelDefinition(history, 'undo').present).toEqual(document);
  expect(travelDefinition(travelDefinition(history, 'undo'), 'redo').present).toEqual(next);
}

test.each([false, true])(
  'RV-01 mixed-depth/owner multi-delete pins original objects (reverse=%s)',
  (reverse) => {
    const document = fixture();
    const before = structuredClone(document);
    const paths = [key('tables', 0), key('tables', 1, 'fields', 0)];
    const next = changeDefinitionNodes(document, reverse ? paths.reverse() : paths, 'delete');
    expect(next.tables.map((table) => [table.id, table.fields.map((field) => field.id)])).toEqual([
      ['B', ['ID']],
      ['C', ['V', 'ID']],
    ]);
    expect(document).toEqual(before);
    expectUndo(document, next);
  },
);

test('RV-01 multiple sibling deletes stay pinned when an earlier owner disappears', () => {
  const document = fixture();
  document.tables[1]!.fields.unshift(newField('OTHER', 'Other'));
  const next = changeDefinitionNodes(
    document,
    [key('tables', 1, 'fields', 0), key('tables', 0), key('tables', 1, 'fields', 1)],
    'delete',
  );
  expect(next.tables[0]!.fields.map((field) => field.id)).toEqual(['ID']);
  expect(next.tables[1]).toEqual(document.tables[2]);
  expectUndo(document, next);
});

test.each([false, true])(
  'RV-02 menu movement updates slots and execution projection (unsorted=%s)',
  (unsorted) => {
    const document = fixture();
    document.functions = [
      newFunction('FIRST', document.tables[0]!, 'XF100'),
      newFunction('SECOND', document.tables[0]!, 'XF100'),
    ];
    const options = [
      { functionId: 'FIRST', index: '0', attributes: { Future: 'first' } },
      { functionId: 'SECOND', index: '1', attributes: { Future: 'second' } },
    ];
    document.menus = [
      {
        id: 'M',
        name: 'Menu',
        functions: ['FIRST', 'SECOND'],
        options: unsorted ? options.reverse() : options,
      },
    ];
    const next = changeDefinitionNodes(
      document,
      [key('menus', 0, 'options', unsorted ? 0 : 1)],
      'up',
    );
    expect(menuEntries(next.menus[0]!).map((entry) => [entry.functionId, entry.index])).toEqual([
      ['SECOND', '0'],
      ['FIRST', '1'],
    ]);
    expect(next.menus[0]!.functions).toEqual(['SECOND', 'FIRST']);
    expect(next.menus[0]!.options![0]!.attributes).toEqual({ Future: 'second' });
    expectUndo(document, next);
  },
);

test('RV-02 independent references move with native Order and metadata', () => {
  const document = fixture();
  const owner = document.tables[0]!;
  owner.references = ['one', 'two'].map((alias, index) => ({
    ...newReference(alias, owner, document.tables[1]!),
    alias,
    targetFields: ['ID'],
    attributes: { Order: String((index + 1) * 10).padStart(4, '0'), Future: alias },
  }));
  const next = changeDefinitionNodes(document, [key('tables', 0, 'references', 1)], 'up');
  expect(
    next.tables[0]!.references.map((ref) => [
      ref.alias,
      ref.attributes.Order,
      ref.attributes.Future,
    ]),
  ).toEqual([
    ['two', '0010', 'two'],
    ['one', '0020', 'one'],
  ]);
  expectUndo(document, next);
});

test('RV-03 SubDB dependency is checked on the final state, not command order', () => {
  const document = fixture();
  document.editorSystem!.subDBs = [{ id: 'DB', attributes: { ID: 'DB' } }];
  document.tables[0]!.attributes.DB = 'DB';
  expect(() =>
    changeDefinitionNodes(document, [key('editorSystem', 'subDBs', 0)], 'delete'),
  ).toThrow();
  const next = changeDefinitionNodes(
    document,
    [key('editorSystem', 'subDBs', 0), key('tables', 0)],
    'delete',
  );
  expect(next.editorSystem!.subDBs).toEqual([]);
  expect(next.tables.map((table) => table.id)).toEqual(['B', 'C']);
  expectUndo(document, next);
});

test.each(['FontID', 'TableFontID'])(
  'RV-03 canonical %s dependency is protected, simultaneous owner deletion is legal',
  (attribute) => {
    const document = fixture();
    document.editorSystem!.printFonts = [{ id: 'FONT', attributes: { ID: 'FONT' } }];
    document.functions = [newFunction('PRINT', document.tables[0]!, 'XF390')];
    document.functions[0]!.attributes[attribute] = 'FONT';
    expect(() =>
      changeDefinitionNodes(document, [key('editorSystem', 'printFonts', 0)], 'delete'),
    ).toThrow();
    const next = changeDefinitionNodes(
      document,
      [key('editorSystem', 'printFonts', 0), key('functions', 0)],
      'delete',
    );
    expect(next.editorSystem!.printFonts).toEqual([]);
    expect(next.functions).toEqual([]);
    expectUndo(document, next);
  },
);

function native(
  id: string,
  name: string,
  attributes: Record<string, string> = {},
  children: XmlNode[] = [],
): XmlNode {
  return {
    id,
    name,
    attributes,
    children,
    text: '',
    path: '',
    content: children.map((child) => ({ nodeId: child.id })),
  };
}
test('RV-03 retained Phrase font protection respects final owner/phrase removal without erasing source provenance', () => {
  const document = fixture();
  document.editorSystem!.printFonts = [
    { id: 'FONT', sourceId: 'font', attributes: { ID: 'FONT' } },
  ];
  document.functions = [
    { ...newFunction('PRINT', document.tables[0]!, 'XF290'), sourceNodeId: 'print' },
  ];
  const phrase = native('phrase', 'Phrase', { FontID: 'FONT', Value: 'x' });
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [
      native('font', 'PrintFont', { ID: 'FONT' }),
      native('print', 'Function', { ID: 'PRINT', Type: 'XF290' }, [phrase]),
    ]),
  );
  expect(() =>
    changeDefinitionNodes(document, [key('editorSystem', 'printFonts', 0)], 'delete'),
  ).toThrow();
  expect(() =>
    editDefinitionNodes(
      document,
      [key('editorSystem', 'printFonts', 0)],
      [{ ...document.editorSystem!.printFonts[0], sourceId: undefined }],
    ),
  ).toThrow('識別子');
  const removedOwner = changeDefinitionNodes(
    document,
    [key('editorSystem', 'printFonts', 0), key('functions', 0)],
    'delete',
  );
  expect(removedOwner.editorSystem!.printFonts).toEqual([]);
  expect(removedOwner.sourceTree).toBe(document.sourceTree);
  const removedPhrase = changeDefinitionNodes(
    document,
    [key('editorSystem', 'printFonts', 0), 'native:phrase'],
    'delete',
  );
  expect(removedPhrase.editorSystem!.printFonts).toEqual([]);
  expectUndo(document, removedOwner);
  expectUndo(document, removedPhrase);
});

test.each([false, true])(
  'RV-05 sequential owner/font deletion survives serialization (reload=%s)',
  (reload) => {
    const document = fixture();
    document.editorSystem!.printFonts = [
      { id: 'FONT', sourceId: 'font', attributes: { ID: 'FONT' } },
    ];
    document.functions = [
      { ...newFunction('PRINT', document.tables[0]!, 'XF290'), sourceNodeId: 'print' },
    ];
    document.sourceTree = JSON.stringify(
      native('root', 'System', {}, [
        native('font', 'PrintFont', { ID: 'FONT' }),
        native('print', 'Function', { ID: 'PRINT', Type: 'XF290' }, [
          native('phrase', 'Phrase', { FontID: 'FONT' }),
        ]),
      ]),
    );
    const before = structuredClone(document);
    let removedOwner = changeDefinitionNodes(document, [key('functions', 0)], 'delete');
    if (reload) removedOwner = modelDocumentSchema.parse(JSON.parse(JSON.stringify(removedOwner)));
    const removedFont = changeDefinitionNodes(
      removedOwner,
      [key('editorSystem', 'printFonts', 0)],
      'delete',
    );
    expect(removedFont.editorSystem!.printFonts).toEqual([]);
    expect(removeSystemChild(removedOwner, 'printFonts', 'FONT')!.editorSystem!.printFonts).toEqual(
      [],
    );
    expect(definitionNodes(removedOwner).some((node) => node.nativeId === 'phrase')).toBe(false);
    expect(removedFont.sourceTree).toBe(document.sourceTree);
    expect(document).toEqual(before);
    expectUndo(document, removedOwner);
    expectUndo(removedOwner, removedFont);
  },
);

test('RV-05 deleting a known owner never suppresses an unprojected same-business-ID owner', () => {
  const document = fixture();
  document.editorSystem!.printFonts = [{ id: 'FONT', attributes: { ID: 'FONT' } }];
  document.functions = [
    { ...newFunction('PRINT', document.tables[0]!, 'XF290'), sourceNodeId: 'print' },
  ];
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [
      native('print', 'Function', { ID: 'PRINT', Type: 'XF290', FontID: 'FONT' }),
      native('unprojected', 'Function', { ID: 'PRINT', Type: 'Future', FontID: 'FONT' }),
    ]),
  );
  const next = changeDefinitionNodes(document, [key('functions', 0)], 'delete');
  expect(() =>
    changeDefinitionNodes(next, [key('editorSystem', 'printFonts', 0)], 'delete'),
  ).toThrow('削除できません');
  expect(removeSystemChild(next, 'printFonts', 'FONT')).toBeNull();
  expect(next.sourceTree).toBe(document.sourceTree);
});

test('RV-05 live canonical provenance overrides stale deletion markers', () => {
  const document = fixture();
  document.editorSystem!.printFonts = [{ id: 'FONT', attributes: { ID: 'FONT' } }];
  document.functions = [
    { ...newFunction('PRINT', document.tables[0]!, 'XF290'), sourceNodeId: 'print' },
  ];
  document.deletedDefinitionSources = { format: 1, ownerIds: ['print'] };
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [
      native('print', 'Function', { Type: 'XF290' }, [
        native('phrase', 'Phrase', { FontID: 'FONT' }),
      ]),
    ]),
  );
  expect(() =>
    changeDefinitionNodes(document, [key('editorSystem', 'printFonts', 0)], 'delete'),
  ).toThrow('削除できません');
  expect(definitionNodes(document).some((node) => node.nativeId === 'phrase')).toBe(true);
});

test.each(['subDBs', 'printFonts'] as const)(
  'adjacent loss safety: %s deletion protects native comments/instructions/mixed text',
  (kind) => {
    const document = fixture();
    document.editorSystem![kind] = [{ id: 'ITEM', sourceId: 'item', attributes: { ID: 'ITEM' } }];
    for (const content of [
      [{ comment: 'unknown' }],
      [{ instruction: { target: 'keep', body: 'unknown' } }],
      ['unknown'],
    ]) {
      const item = native('item', kind === 'subDBs' ? 'SubDB' : 'PrintFont', { ID: 'ITEM' });
      item.content = content;
      document.sourceTree = JSON.stringify(native('root', 'System', {}, [item]));
      expect(() =>
        changeDefinitionNodes(document, [key('editorSystem', kind, 0)], 'delete'),
      ).toThrow('削除できません');
      expect(removeSystemChild(document, kind, 'ITEM')).toBeNull();
    }
  },
);

test.each(['Phrase', 'HeaderPhrase'])(
  'RV-06 %s moves only same-kind effective Order slots, preserving mixed siblings',
  (kind) => {
    const document = fixture();
    // Physical B comes first; lexical Order (not numeric Order) makes A first.
    const a = native('a', kind, { Order: '10', Value: 'A' }, [
      native('extra', 'Extra', { Keep: 'yes' }),
    ]);
    const b = native('b', kind, { Order: '2', Value: 'B' });
    const script = native('script', 'Script', { Future: 'keep' });
    const other = native('other', kind === 'Phrase' ? 'HeaderPhrase' : 'Phrase', { Order: '7777' });
    const owner = native('print', 'Function', { Type: kind === 'Phrase' ? 'XF290' : 'XF390' }, [
      b,
      script,
      other,
      a,
    ]);
    owner.content = [
      'prefix',
      { nodeId: 'b' },
      { comment: 'keep' },
      { nodeId: 'script' },
      { instruction: { target: 'keep', body: 'body' } },
      { nodeId: 'other' },
      'middle',
      { nodeId: 'a' },
      'tail',
    ];
    document.sourceTree = JSON.stringify(native('root', 'System', {}, [owner]));
    const before = structuredClone(document);
    expect(
      definitionNodes(document)
        .filter((node) => node.kind === kind)
        .map((node) => node.nativeId),
    ).toEqual(['a', 'b']);
    const next = changeDefinitionNodes(document, ['native:b'], 'up');
    const moved = (JSON.parse(next.sourceTree) as XmlNode).children[0]!;
    expect(moved.children.map((child) => child.id)).toEqual(['b', 'script', 'other', 'a']);
    expect(
      moved.children.filter((child) => child.name === kind).map((child) => child.attributes.Order),
    ).toEqual(['0000', '0010']);
    expect(moved.content).toEqual(owner.content);
    expect(moved.children[1]).toEqual(script);
    expect(moved.children[2]).toEqual(other);
    expect(moved.children[3]!.children).toEqual(a.children);
    expect(() => changeDefinitionNodes(next, ['native:b'], 'up')).toThrow('これ以上');
    expect(() => changeDefinitionNodes(document, ['native:a'], 'up')).toThrow('これ以上');
    const down = changeDefinitionNodes(document, ['native:a'], 'down');
    expect(down).toEqual(next);
    const deleted = changeDefinitionNodes(document, ['native:b'], 'delete');
    expect((JSON.parse(deleted.sourceTree) as XmlNode).children[0]!.children.at(-1)).toEqual(a);
    expect(document).toEqual(before);
    expectUndo(document, next);
  },
);

test.each(['Phrase', 'HeaderPhrase'])(
  'RV-06 interleaved %s siblings actually exchange phrase slots',
  (kind) => {
    const document = fixture();
    const owner = native('print', 'Function', { Type: 'XF290' }, [
      native('a', kind, { Order: '0010' }),
      native('script', 'Script'),
      native('b', kind, { Order: '0020' }),
    ]);
    owner.content!.splice(1, 0, 'between', { comment: 'keep' });
    document.sourceTree = JSON.stringify(native('root', 'System', {}, [owner]));
    const next = changeDefinitionNodes(document, ['native:b'], 'up');
    const moved = (JSON.parse(next.sourceTree) as XmlNode).children[0]!;
    expect(moved.children.map((child) => child.id)).toEqual(['b', 'script', 'a']);
    expect(moved.content).toEqual([
      { nodeId: 'b' },
      'between',
      { comment: 'keep' },
      { nodeId: 'script' },
      { nodeId: 'a' },
    ]);
    expectUndo(document, next);
  },
);

test('RV-07 native bulk JSON cannot change child-link topology or content presence', () => {
  const document = fixture();
  const phrase = native('phrase', 'Phrase', {}, [native('a', 'Extra'), native('b', 'Extra')]);
  phrase.content!.splice(1, 0, 'middle', { comment: 'keep' });
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [native('print', 'Function', { Type: 'XF290' }, [phrase])]),
  );
  const before = structuredClone(document);
  const variants = [
    [{ nodeId: 'a' }, 'middle', { comment: 'keep' }, { nodeId: 'a' }],
    [{ nodeId: 'b' }, 'middle', { comment: 'keep' }, { nodeId: 'a' }],
    [{ nodeId: 'a' }, { nodeId: 'b' }, { comment: 'keep' }, 'middle'],
    [{ nodeId: 'a' }, 'middle', { instruction: { target: 'keep', body: '' } }, { nodeId: 'b' }],
    undefined,
  ];
  for (const content of variants)
    expect(() =>
      editDefinitionNodes(document, ['native:phrase'], [{ ...phrase, content }]),
    ).toThrow('識別子');
  const withoutContent = { ...phrase, content: undefined };
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [
      native('print', 'Function', { Type: 'XF290' }, [withoutContent]),
    ]),
  );
  expect(() => editDefinitionNodes(document, ['native:phrase'], [phrase])).toThrow('識別子');
  document.sourceTree = before.sourceTree;
  expect(document).toEqual(before);
});

test('RV-07 mixed-content guards do not mistake unknown XML attribute names for link discriminants', () => {
  const document = fixture();
  const phrase = native('phrase', 'Phrase', {}, [native('a', 'Extra'), native('b', 'Extra')]);
  phrase.content!.splice(
    1,
    0,
    { comment: 'before' },
    { instruction: { target: 'keep', body: 'before' } },
  );
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [native('print', 'Function', { Type: 'XF290' }, [phrase])]),
  );
  const next = editDefinitionNodes(
    document,
    ['native:phrase'],
    [
      {
        ...phrase,
        attributes: { comment: 'metadata', instruction: 'metadata', nodeId: 'metadata' },
        content: [
          { nodeId: 'a' },
          { comment: 'after' },
          { instruction: { target: 'keep', body: 'after' } },
          { nodeId: 'b' },
        ],
      },
    ],
  );
  const edited = (JSON.parse(next.sourceTree) as XmlNode).children[0]!.children[0]!;
  expect(edited.children).toEqual(phrase.children);
  expect(edited.attributes).toEqual({
    comment: 'metadata',
    instruction: 'metadata',
    nodeId: 'metadata',
  });
  expectUndo(document, next);
});

test('RV-07 XML validation requires a bijection between children and content links; old content-less trees remain supported', () => {
  const children = [native('a', 'Extra'), native('b', 'Extra')];
  const root = native('root', 'System', {}, children);
  for (const content of [
    [],
    [{ nodeId: 'a' }],
    [{ nodeId: 'a' }, { nodeId: 'a' }],
    [{ nodeId: 'a' }, { nodeId: 'b' }, { nodeId: 'b' }],
  ])
    expect(() => assertNativeXmlTree({ ...root, content })).toThrow('mixed-content reference');
  expect(() => assertNativeXmlTree({ ...root, children: [children[0]!, children[0]!] })).toThrow();
  expect(() =>
    assertNativeXmlTree({
      ...root,
      content: [{ nodeId: 'a', comment: 'lost' }, { nodeId: 'b' }],
    } as XmlNode),
  ).toThrow();
  expect(() => assertNativeXmlTree(root)).not.toThrow();
  expect(() => assertNativeXmlTree({ ...root, content: undefined })).not.toThrow();
});

test('RV-04 invalid native attribute names fail atomically, valid Unicode extension names survive', () => {
  const document = fixture();
  const phrase = native('phrase', 'Phrase', { Value: 'x' });
  document.sourceTree = JSON.stringify(
    native('root', 'System', {}, [native('print', 'Function', { Type: 'XF290' }, [phrase])]),
  );
  const before = structuredClone(document);
  expect(() =>
    editDefinitionNodes(
      document,
      ['native:phrase'],
      [{ ...phrase, attributes: { ...phrase.attributes, 'bad name': 'x' } }],
    ),
  ).toThrow('Invalid native XML name');
  const next = editDefinitionNodes(
    document,
    ['native:phrase'],
    [{ ...phrase, attributes: { ...phrase.attributes, 拡張: 'kept' } }],
  );
  expect(JSON.parse(next.sourceTree).children[0].children[0].attributes.拡張).toBe('kept');
  expect(document).toEqual(before);
});
