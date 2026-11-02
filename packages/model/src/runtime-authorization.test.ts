import { expect, test } from 'vitest';
import { newDocument, newFunction, newTable } from './application';
import { directlyLaunchableFunctions, grantedMenus } from './runtime-authorization';
import { menuGrantSchema } from './project-users';

function fixture(prefix: string) {
  const document = newDocument('runtime', prefix, 'Grant test');
  const table = newTable(prefix + 'Table', 'Table');
  document.tables = [table];
  document.functions = ['A', 'B', 'Child', 'Unlisted'].map((id) =>
    newFunction(prefix + id, table, 'XF000'),
  );
  document.menus = [
    {
      id: prefix + 'MenuA',
      name: 'A',
      functions: [prefix + 'A'],
      attributes: { FunctionsToBeLoaded: prefix + 'Child' },
    },
    {
      id: prefix + 'MenuB',
      name: 'B',
      functions: [prefix + 'Unlisted'],
      options: [{ functionId: prefix + 'B' }, { functionId: prefix + 'Missing' }],
      attributes: {},
    },
  ];
  return document;
}

test.each(['First', 'Other'])(
  'exact source grant tokens select menus and canonical option functions (%s)',
  (prefix) => {
    const document = fixture(prefix);
    const select = (grant: unknown) => grantedMenus(document, grant).map((menu) => menu.id);
    const direct = (grant: unknown) => [
      ...directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: grant }),
    ];
    expect(select('ALL')).toEqual([prefix + 'MenuA', prefix + 'MenuB']);
    expect(direct('ALL')).toEqual([prefix + 'A', prefix + 'B']);
    expect(select(prefix + 'MenuA,' + prefix + 'MenuA,unknown')).toEqual([prefix + 'MenuA']);
    expect(direct(prefix + 'MenuA,' + prefix + 'MenuA,unknown')).toEqual([prefix + 'A']);
    expect(select(prefix + 'MenuA, ' + prefix + 'MenuB')).toEqual([prefix + 'MenuA']);
    expect(select(' ' + prefix + 'MenuA')).toEqual([]);
    expect(direct(prefix + 'MenuB')).toEqual([prefix + 'B']); // options, not stale functions projection
    expect(direct(prefix + 'MenuA')).not.toContain(prefix + 'Child'); // preload is not a grant
    expect([...directlyLaunchableFunctions(document, { role: 'owner' })]).toEqual([
      prefix + 'A',
      prefix + 'B',
      prefix + 'Child',
      prefix + 'Unlisted',
    ]);
    const before = structuredClone(document);
    grantedMenus(document, 'ALL');
    expect(document).toEqual(before);
  },
);

test('blank, malformed and absent grants do not silently become ALL', () => {
  const document = fixture('X');
  for (const grant of [
    undefined,
    null,
    '',
    ' ',
    'ALL,XMenuA',
    'XMenuA,,XMenuB',
    'XMenuA,',
    ',XMenuA',
    'XMenuA,\nXMenuB',
    '\ud800',
  ]) {
    expect(grantedMenus(document, grant), JSON.stringify(grant)).toEqual([]);
    expect(directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: grant }).size).toBe(
      0,
    );
  }
  expect(menuGrantSchema.safeParse('XMenuA, XMenuB').success).toBe(true);
  expect(grantedMenus(document, 'UNKNOWN')).toEqual([]);
});

test('ambiguous menu or function IDs cannot manufacture a direct grant', () => {
  const document = fixture('X');
  document.menus.push({ ...document.menus[0]!, functions: ['XUnlisted'] });
  expect(grantedMenus(document, 'XMenuA')).toEqual([]);
  expect(directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: 'XMenuA' }).size).toBe(
    0,
  );
  expect(grantedMenus(document, 'ALL').map((menu) => menu.id)).toEqual(['XMenuB']);
  expect([...directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: 'ALL' })]).toEqual(
    ['XB'],
  );
  expect([...directlyLaunchableFunctions(document, { role: 'owner' })]).toContain('XUnlisted');
  document.functions.push({ ...document.functions.find((fn) => fn.id === 'XB')! });
  expect(directlyLaunchableFunctions(document, { role: 'runtime', menuGrant: 'XMenuB' }).size).toBe(
    0,
  );
});
