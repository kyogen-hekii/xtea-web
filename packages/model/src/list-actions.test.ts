import { expect, test } from 'vitest';
import { newDocument, newFunction, newTable } from './application';
import { listButtonKeys, listButtons } from './list-actions';

test('XF100 key bindings resolve Number → Position → final action, including overwritten slots and repeated numbers', () => {
  const document = newDocument('runtime', 'Keys', 'Keys');
  const table = newTable('Rows', 'Rows');
  const fn = newFunction('List', table, 'XF100');
  const child = newFunction('Child', table, 'XF000');
  document.tables = [table];
  document.functions = [fn, child];
  fn.attributes.DetailFunction = child.id;
  fn.buttons = [
    { caption: 'old ADD', action: 'ADD', position: 0, number: '6' },
    { caption: 'final CALL', action: 'CALL(Child)', position: 0, number: '8' },
    { caption: 'exit', action: 'EXIT', position: 6, number: '2' },
  ];
  expect(listButtons(document, fn).map((button) => button.id)).toEqual(['1', '2']);
  expect(listButtonKeys(document, fn)).toEqual({ '6': '1', '8': '1', '2': '2' });
  fn.buttons.push({ caption: 'last F8', action: 'NULL', position: 2, number: '8' });
  expect(listButtonKeys(document, fn)).toEqual({ '6': '1', '8': '3', '2': '2' });
  // Last Number binding wins by definition order, not display-position order.
  fn.buttons.push({ caption: 'last F2', action: 'CALL(Child)', position: 1, number: '2' });
  expect(listButtons(document, fn).map((button) => button.id)).toEqual(['1', '4', '3', '2']);
  expect(listButtonKeys(document, fn)['2']).toBe('4');
});

test.each(['XF000', 'XF100', 'XF110', 'XF200', 'XF290', 'XF300', 'XF310'])(
  'ADD and CALL offer the common runtime target %s without a second stale type restriction',
  (type) => {
    const document = newDocument('runtime', 'Targets', 'Targets');
    const table = newTable('Rows', 'Rows');
    const fn = newFunction('List', table, 'XF100');
    const child = newFunction('Child', table, type);
    document.tables = [table];
    document.functions = [fn, child];
    fn.attributes.DetailFunction = child.id;
    fn.buttons = [
      { caption: 'Add', action: 'ADD', position: 0 },
      { caption: 'Call', action: 'CALL(Child)', position: 1 },
    ];
    expect(listButtons(document, fn).map((button) => button.enabled)).toEqual([true, true]);
  },
);

test('imported button metadata recovery preserves old Number bindings on overwritten Positions', () => {
  const document = newDocument('runtime', 'Imported', 'Imported');
  const fn = newFunction('Lookup', newTable('Records', 'Records'), 'XF100');
  fn.buttons = [
    { caption: 'Add', action: 'ADD' },
    { caption: 'Call', action: 'CALL(Child)' },
  ];
  document.sourceTree = JSON.stringify({
    children: [
      {
        name: 'Function',
        attributes: { ID: fn.id },
        children: [
          {
            name: 'Button',
            attributes: { Caption: 'Add', Action: 'ADD', Position: '0', Number: '6', Order: '1' },
          },
          {
            name: 'Button',
            attributes: {
              Caption: 'Call',
              Action: 'CALL(Child)',
              Position: '0',
              Number: '8',
              Order: '2',
            },
          },
        ],
      },
    ],
  });
  expect(listButtonKeys(document, fn)).toEqual({ '6': '1', '8': '1' });
});
