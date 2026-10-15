import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import {
  functionAttributeMatrix,
  functionHelpAttributes,
  functionTypes,
  functionAttributeKind,
  functionAttributeValue,
  editFunctionAttribute,
  functionDefinitionProblems,
} from './function-definitions';
import {
  newDocument,
  newField,
  newFunction,
  newTable,
  newDetail,
  validateApplication,
  screenFieldWithOptions,
} from './application';
import { definitionInspection } from './definition-diagnostics';

function fixture() {
  const document = newDocument('runtime', 'test', 'Editing');
  const table = newTable('H', 'Header');
  table.fields = [newField('ID', 'ID')];
  table.keys = [{ type: 'PK', fields: ['ID'] }];
  document.tables = [table];
  return { document, table };
}
test('RV-04: shared FieldOptions edits synchronize CAPTION/HIDDEN, removal and empty captions without mutating imported snapshots', () => {
  const original = {
    source: 'H.ID',
    caption: 'Old',
    visible: true,
    options: 'CAPTION(Old),EQ',
    attributes: { FieldOptions: 'CAPTION(Old),EQ', Future: 'retain' },
  };
  const edited = screenFieldWithOptions(original, 'CAPTION(New),HIDDEN,EQ');
  expect(edited).toMatchObject({
    caption: 'New',
    visible: false,
    options: 'CAPTION(New),HIDDEN,EQ',
  });
  expect(edited.attributes).toEqual(original.attributes);
  expect(original.caption).toBe('Old');
  expect(
    screenFieldWithOptions({ ...original, caption: 'Authored label' }, 'NON_EDITABLE'),
  ).toMatchObject({ caption: 'Authored label', visible: true });
  expect(screenFieldWithOptions(edited, 'EQ')).toMatchObject({ caption: '', visible: true });
  expect(screenFieldWithOptions(edited, 'CAPTION()')).toMatchObject({ caption: '', visible: true });
  expect(screenFieldWithOptions({ ...original, options: 'EQ' }, 'HIDDEN')).toMatchObject({
    caption: 'Old',
    visible: false,
  });
});

test('the editable descriptor matrix covers every scoped PDF attribute and child for all eight types', () => {
  const inventory = JSON.parse(
    readFileSync(new URL('../../../docs/inventory/details.json', import.meta.url), 'utf8'),
  );
  const expected: Record<string, string[]> = {};
  for (const entry of inventory.xmlAttributes as { scope: string; attribute: string }[]) {
    if (!entry.scope.startsWith('System/Function[XF')) continue;
    const scope = entry.scope.replace('System/Function[', '').replace(']', '');
    (expected[scope] ??= []).push(entry.attribute);
  }
  expect(Object.keys(functionAttributeMatrix).sort()).toEqual(Object.keys(expected).sort());
  for (const [scope, attributes] of Object.entries(expected))
    expect([...functionAttributeMatrix[scope]!].sort(), scope).toEqual(
      [...new Set([...attributes, ...(functionHelpAttributes[scope] ?? [])])].sort(),
    );
});
test.each(functionTypes)(
  '%s new definitions share typed attribute edits and validation with imported definitions',
  (type) => {
    const { document, table } = fixture();
    let fn = newFunction('F', table, type);
    fn = editFunctionAttribute(fn, 'Name', 'Renamed');
    fn = editFunctionAttribute(fn, 'SubsystemID', 'GROUP');
    for (const attribute of functionAttributeMatrix[type]!) {
      const value = functionAttributeValue(fn, attribute);
      expect(typeof value).toBe('string');
      expect(
        functionAttributeValue(editFunctionAttribute(fn, attribute, value), attribute),
        attribute,
      ).toBe(value);
    }
    expect(fn.name).toBe('Renamed');
    expect(fn.group).toBe('GROUP');
    document.functions = [fn];
    expect(functionDefinitionProblems(document, fn)).toEqual([]);
    expect(
      validateApplication({ formatVersion: 2, documents: [document], mappings: [] }).filter(
        (issue) => issue.severity === 'error',
      ),
    ).toEqual([]);
  },
);
test('canonical keys, primary/header/detail tables, where and executable scripts supersede native snapshots', () => {
  const { document, table } = fixture();
  let fn = newFunction('F', table, 'XF310');
  fn.details = [newDetail('rows', table, table)];
  fn.attributes = { HeaderFixedWhere: 'old', DetailTable: 'stale', DetailKeyFields: 'stale' };
  fn = editFunctionAttribute(fn, 'HeaderFixedWhere', '');
  fn = editFunctionAttribute(fn, 'DetailTable', 'NEW');
  fn = editFunctionAttribute(fn, 'DetailKeyFields', 'A;B');
  fn = editFunctionAttribute(fn, 'DetailFixedWhere', "A = 'x'");
  expect(functionAttributeValue(fn, 'HeaderFixedWhere')).toBe('');
  expect(functionAttributeValue(fn, 'DetailTable')).toBe('NEW');
  expect(fn.details[0]).toMatchObject({
    table: 'NEW',
    keyFields: ['A', 'B'],
    attributes: { FixedWhere: "A = 'x'" },
  });
  fn = newFunction('JOB', table, 'XF000');
  fn = editFunctionAttribute(fn, 'Script', 'var edited = 1;\nvar next = 2;');
  expect(fn.scripts[0]!.text).toBe('var edited = 1;\nvar next = 2;');
  expect(fn.attributes.Script).toContain('#EOL#');
  expect(functionAttributeValue(fn, 'Script')).toBe(fn.scripts[0]!.text);
  expect(functionAttributeKind('AlignmentMargin')).toBe('decimal');
  document.functions = [fn];
});
test('pre-existing XF310 synthetic-detail Web controls stay editable even though native XML has no such slots', () => {
  const { document, table } = fixture();
  const fn = newFunction('F', table, 'XF310');
  fn.details = [newDetail('rows', table, table)];
  fn.details[0]!.filters = [{ source: 'H.ID', caption: '', options: 'EQ', visible: true }];
  fn.details[0]!.buttons = [{ caption: 'Close', action: 'EXIT' }];
  expect(functionDefinitionProblems(document, fn)).toEqual([]);
});

test('hash-matched report help: signed spacing, FOOTER only for XF390, font ranges and ten table blocks', () => {
  const { document, table } = fixture();
  const fn = newFunction('F', table, 'XF390');
  fn.phrases = [
    {
      id: 'phrase',
      attributes: {
        Block: 'FOOTER',
        SpacingAfter: '-18',
        MarginLeft: '4.5',
        MarginRight: '-2',
        FontSize: '8',
      },
    },
  ];
  expect(functionDefinitionProblems(document, fn)).toEqual([]);
  fn.type = 'XF290';
  expect(functionDefinitionProblems(document, fn)).toContainEqual(
    expect.objectContaining({ path: 'phrases[1].Block' }),
  );
  fn.type = 'XF390';
  fn.phrases[0]!.attributes.FontSize = '41';
  fn.details = Array.from({ length: 11 }, (_, i) => newDetail(String(i), table, table));
  expect(functionDefinitionProblems(document, fn)).toContainEqual(
    expect.objectContaining({ path: 'phrases[1].FontSize' }),
  );
  expect(functionDefinitionProblems(document, fn)).toContainEqual(
    expect.objectContaining({ path: 'details' }),
  );
});

test('illegal children, numeric formats and duplicate provenance have navigable diagnostics without deleting source', () => {
  const { document, table } = fixture();
  const fn = newFunction('F', table, 'XF100');
  fn.phrases = [{ id: 'phrase', attributes: { FontSize: '-2' } }];
  fn.columns.push(
    { ...fn.columns[0]!, sourceNodeId: 'same' },
    { ...fn.columns[0]!, sourceNodeId: 'same' },
  );
  fn.attributes.InitialReadCount = '-1';
  document.functions = [fn];
  const findings = definitionInspection(document).diagnostics;
  for (const path of ['phrases', 'InitialReadCount', 'phrases[1].FontSize', 'columns[3]'])
    expect(findings).toContainEqual(
      expect.objectContaining({ kind: 'malformed', location: { kind: 'function', id: 'F' }, path }),
    );
  expect(fn.phrases).toHaveLength(1);
});
