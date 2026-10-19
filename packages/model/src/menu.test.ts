import { expect, test } from 'vite-plus/test';
import {
  applicationSchema,
  newDocument,
  newFunction,
  newTable,
  validateApplication,
} from './application';
import {
  menuEntries,
  menuHelpReferenceNotice,
  moveMenuEntry,
  safeMenuHelpUrl,
  type ModelMenu,
} from './menu';

test.each([
  'help/guide.html',
  '<CURRENT>\\help\\guide.pdf',
  'javascript:alert(1)',
  'file:///secret',
  '../private',
])(
  'help diagnostic retains authorization/download policy without promising access: %s',
  (helpUrl) => {
    const document = newDocument('runtime', 'HelpPolicy', 'Help');
    document.menus = [{ id: 'HELP', name: 'Help', functions: [], helpUrl }];
    const definition = { formatVersion: 2 as const, documents: [document], mappings: [] };
    expect(validateApplication(definition).filter((issue) => issue.target === 'HELP')).toEqual([
      expect.objectContaining({
        severity: 'warning',
        message: menuHelpReferenceNotice + ': ' + helpUrl,
      }),
    ]);
    expect(menuHelpReferenceNotice).toContain('相対パスは認可後');
    expect(menuHelpReferenceNotice).toContain('絶対パス・親参照・非http(s) URLは開きません');
    expect(menuHelpReferenceNotice).not.toContain('保持していますが開けません');
    expect(safeMenuHelpUrl(helpUrl)).toBeUndefined();
    expect(applicationSchema.parse(definition).documents[0]!.menus[0]!.helpUrl).toBe(helpUrl);
  },
);

test('legacy empty/single menus do not move; moving native options keeps metadata and slot indices', () => {
  const empty = { id: 'M', name: 'Menu', functions: [] };
  expect(moveMenuEntry(empty, 0, 1)).toBe(empty);
  const single = { ...empty, functions: ['F'] };
  expect(moveMenuEntry(single, 0, -1)).toBe(single);
  expect(moveMenuEntry(single, 0, 1)).toBe(single);
  const menu: ModelMenu = {
    ...empty,
    functions: ['A', 'B'],
    options: [
      { functionId: 'A', index: '05', attributes: { Future: 'keep' } },
      { functionId: 'B', index: '09', optionName: 'Alias', attributes: { Unknown: 'yes' } },
    ],
  };
  const moved = moveMenuEntry(menu, 1, -1);
  expect(moved.functions).toEqual(['B', 'A']);
  expect(moved.options).toEqual([
    { ...menu.options![1], index: '05', identity: expect.any(String) },
    { ...menu.options![0], index: '09', identity: expect.any(String) },
  ]);
  expect(moved.options![0]!.identity).not.toBe(moved.options![1]!.identity);
  expect(menuEntries(menu)).toEqual(menu.options);
  expect(menuEntries(single)).toEqual([{ functionId: 'F' }]);
});

test('safe links only; invalid links and missing function links are diagnosed but preserved on schema round trip', () => {
  for (const url of [
    'javascript:alert(1)',
    'file:///C:/secret',
    'https://user:pass@host/',
    'http://',
    'https://a.test/\nscript',
  ])
    expect(safeMenuHelpUrl(url)).toBeUndefined();
  expect(safeMenuHelpUrl('https://example.org/help')).toBe('https://example.org/help');
  const document = newDocument('runtime', 'D', 'App');
  const table = newTable('T', 'Table');
  table.keys.push({ type: 'PK', fields: ['ID'] });
  table.fields.push({
    id: 'ID',
    name: 'ID',
    type: 'CHAR',
    size: 8,
    scale: 0,
    nullable: false,
    virtual: false,
    description: '',
    attributes: {},
  });
  document.tables.push(table);
  document.functions.push(newFunction('A', table, 'XF100'));
  document.menus.push({
    id: 'M',
    name: 'Menu',
    functions: ['missing'],
    options: [{ functionId: 'missing', index: '3', attributes: { Future: 'yes' } }],
    helpUrl: 'file:///secret',
  });
  const definition = applicationSchema.parse({
    formatVersion: 2,
    documents: [document],
    mappings: [],
  });
  expect(
    validateApplication(definition)
      .filter((issue) => issue.target === 'M')
      .map((issue) => issue.message),
  ).toEqual(
    expect.arrayContaining([
      expect.stringContaining('http(s)'),
      expect.stringContaining('missing'),
    ]),
  );
  expect(
    applicationSchema.parse(JSON.parse(JSON.stringify(definition))).documents[0]!.menus[0],
  ).toEqual(document.menus[0]);
});
