import { expect, test } from 'vitest';
import {
  newDocument,
  newFunction,
  newTable,
  newDetail,
  screenFieldWithOptions,
} from './application';
import { editDefinitionNodes } from './definition-nodes';

// Both the bulk-property and JSON UI commit through this shared node-edit boundary.
test('node FieldOptions edits synchronize ScreenField projections for every inventory owner', () => {
  const doc = newDocument('runtime', 'options', 'Options');
  const table = newTable('T', 'Rows');
  doc.tables = [table];
  const fn = newFunction('FORM', table, 'XF300');
  const field = screenFieldWithOptions(
    { source: 'T.ID', caption: 'Original', options: '', visible: true },
    'CAPTION(Old),HIDDEN',
  );
  fn.fields = [{ ...field }];
  fn.columns = [{ ...field }];
  fn.filters = [{ ...field }];
  fn.details = [
    { ...newDetail('detail', table, table), columns: [{ ...field }], filters: [{ ...field }] },
  ];
  fn.batchFields = [{ ...field }];
  fn.addRowList = {
    table: 'T',
    columns: [{ ...field }],
    filters: [{ ...field }],
    buttons: [],
    mapping: [],
    headerMapping: [],
    fixedWhere: '',
    orderBy: '',
    attributes: {},
  };
  doc.functions = [fn];
  for (const path of [
    ['fields', 0],
    ['columns', 0],
    ['filters', 0],
    ['batchFields', 0],
    ['addRowList', 'columns', 0],
    ['addRowList', 'filters', 0],
    ['details', 0, 'columns', 0],
    ['details', 0, 'filters', 0],
  ]) {
    const key = JSON.stringify(['functions', 0, ...path]);
    const next = editDefinitionNodes(doc, [key], [{ ...field, options: 'CAPTION(New)' }]);
    const actual = path.reduce<unknown>(
      (value, key) => (value as Record<string | number, unknown>)[key!],
      next.functions[0],
    );
    expect(actual).toMatchObject({ options: 'CAPTION(New)', caption: 'New', visible: true });
    const cleared = editDefinitionNodes(doc, [key], [{ ...field, options: '' }]);
    expect(
      path.reduce<unknown>(
        (value, key) => (value as Record<string | number, unknown>)[key!],
        cleared.functions[0],
      ),
    ).toMatchObject({ options: '', caption: '', visible: true });
    const authored = editDefinitionNodes(
      doc,
      [key],
      [{ ...field, caption: 'Manual', options: '' }],
    );
    expect(
      path.reduce<unknown>(
        (value, key) => (value as Record<string | number, unknown>)[key!],
        authored.functions[0],
      ),
    ).toMatchObject({ options: '', caption: 'Manual', visible: true });
    expect(fn.fields[0]).toEqual(field);
  }
  // Selecting the parent for JSON editing cannot bypass canonical synchronization.
  const replacement = structuredClone(fn);
  replacement.fields[0]!.options = 'CAPTION(Whole function)';
  replacement.details[0]!.columns[0]!.options = 'CAPTION(Nested detail)';
  const next = editDefinitionNodes(doc, [JSON.stringify(['functions', 0])], [replacement]);
  expect(next.functions[0]!.fields[0]).toMatchObject({ caption: 'Whole function', visible: true });
  expect(next.functions[0]!.details[0]!.columns[0]).toMatchObject({
    caption: 'Nested detail',
    visible: true,
  });
  expect(fn.fields[0]).toEqual(field);
});
