import { expect, test } from 'vite-plus/test';
import { applicationSchema } from './application';
import { definitionDiagnostics } from './definition-diagnostics';
import { diagnosticFixture } from './definition-diagnostics.fixture';

test('all structured targets, menu root, cycles and self references are counted without running scripts', () => {
  const doc = diagnosticFixture();
  const before = JSON.stringify(doc);
  const result = definitionDiagnostics(doc);
  expect(result.filter((item) => item.kind === 'missing')).toEqual([]);
  expect(result.filter((item) => item.kind === 'advisory').map((item) => item.location.id)).toEqual(
    ['ISOLATED'],
  );
  expect(
    result.some((item) => item.kind === 'limited' && item.message.includes('スクリプト')),
  ).toBe(true);
  expect(result.some((item) => item.path === 'details[TAB].buttons[1]')).toBe(true);
  expect(
    result.some(
      (item) =>
        item.location.kind === 'table' && item.location.id === 'TABLE' && item.path === 'scripts',
    ),
  ).toBe(true);
  expect((globalThis as Record<string, unknown>).__diagnosticsExecuted).toBeUndefined();
  expect(JSON.stringify(doc)).toBe(before);
});

test('missing references, malformed call, renamed IDs and imported/created definitions share scan', () => {
  const doc = diagnosticFixture();
  const imported = applicationSchema.parse({ formatVersion: 2, documents: [doc], mappings: [] })
    .documents[0]!;
  imported.functions[0]!.id = 'RENAMED';
  imported.functions[0]!.buttons.push({ caption: '', action: 'CALL(' });
  imported.functions[0]!.buttons.push({ caption: '', action: 'CALL(UNKNOWN)' });
  imported.functions[0]!.fields.push({
    source: 'TABLE.ID',
    caption: '',
    visible: true,
    options: 'PROMPT_CALL(UNKNOWN)',
  });
  imported.functions[0]!.filters[0]!.options = 'PROMPT_CALL(UNKNOWN)';
  imported.menus[0]!.options![0]!.functionId = 'MISSING_MENU';
  imported.functions[1]!.attributes.HeaderFunction = 'UNKNOWN';
  imported.functions[2]!.attributes.FunctionAfterInsert = 'UNKNOWN';
  imported.functions[1]!.details[0]!.attributes.DetailFunction = 'UNKNOWN';
  imported.functions[1]!.details[0]!.buttons[0]!.action = 'CALL(UNKNOWN)';
  const issues = definitionDiagnostics(imported);
  expect(
    issues
      .filter((item) => item.kind === 'missing')
      .map((item) => `${item.location.kind}:${item.location.id}/${item.path}`),
  ).toEqual([
    'menu:MENU/options[1]',
    'function:RENAMED/function.buttons[3]',
    'function:RENAMED/fields[1] (TABLE.ID)',
    'function:RENAMED/filters[1] (TABLE.SEARCH)',
    'function:CHILD/HeaderFunction',
    'function:CHILD/details[TAB].DetailFunction',
    'function:CHILD/details[TAB].buttons[1]',
    'function:AFTER/FunctionAfterInsert',
  ]);
  expect(
    issues.some((item) => item.kind === 'malformed' && item.path === 'function.buttons[2]'),
  ).toBe(true);
  expect(issues.some((item) => item.kind === 'missing' && item.message.includes('ROOT'))).toBe(
    false,
  );
  expect(imported.menus[0]!.options![0]!.attributes?.Future).toBe('keep');
});

test('empty definitions disclose scope; NONE tab and blank targets are not missing', () => {
  const doc = diagnosticFixture();
  doc.functions = [];
  doc.menus = [];
  doc.tables[0]!.scripts = [];
  expect(definitionDiagnostics(doc).map((item) => item.kind)).toEqual(['limited']);
  const next = diagnosticFixture();
  next.functions[1]!.details[0]!.attributes.DetailFunction = 'NONE';
  expect(
    definitionDiagnostics(next).some((item) => item.path === 'details[TAB].DetailFunction'),
  ).toBe(false);
});
