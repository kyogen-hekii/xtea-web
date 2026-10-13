import { expect, test } from 'vitest';
import { newDocument, newFunction, newTable } from './application';
import { aggregateOperations, aggregateButtons } from './aggregate-operations';

function fixture() {
  const document = newDocument('runtime', 'Offers', 'Offers');
  const fn = newFunction('Edit', newTable('Header', 'Header'), 'XF310');
  fn.buttons = [
    { action: 'UPDATE', caption: 'Save', number: '7', position: 0 },
    { action: 'ADD_ROW', caption: 'Add', number: '8', position: 1 },
    { action: 'REMOVE_ROW', caption: 'Remove', number: '9', position: 2 },
    { action: 'CHECK', caption: 'Check', number: '10', position: 3 },
  ];
  return { document, fn };
}

test('aggregate offers share exact comma-token numbered permissions for UI and server', () => {
  const { document, fn } = fixture();
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: ',7,,9,10,' })).toEqual({
    save: false,
    add: true,
    remove: false,
    check: false,
    delete: false,
  });
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: ' 7,8' })).toEqual({
    save: true,
    add: false,
    remove: true,
    check: true,
    delete: false,
  });
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: { $xteaLong: '7' } }).save).toBe(
    false,
  );
  expect(() => aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: ['7'] })).toThrow(
    'DISABLED_BUTTON_LIST',
  );
});

test('DELETE requires an explicit, enabled final slot with exact Number restrictions', () => {
  const { document, fn } = fixture();
  expect(aggregateOperations(document, fn).delete).toBe(false);
  fn.buttons.push({ action: 'DELETE', caption: 'Delete header', position: 4, number: '30' });
  expect(aggregateOperations(document, fn).delete).toBe(true);
  expect(aggregateButtons(document, fn).at(-1)).toMatchObject({ action: 'DELETE', enabled: true });
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: '3,30' }).delete).toBe(false);
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: '3' }).delete).toBe(true);
  fn.buttons.push({ action: 'EXIT', caption: 'Close', position: 4 });
  expect(aggregateOperations(document, fn).delete).toBe(false);
});

test('aggregate numbered permissions use Position-resolved buttons, not shadowed definitions', () => {
  const { document, fn } = fixture();
  fn.buttons.push({ action: 'EXIT', caption: 'Close', position: 0 });
  expect(aggregateOperations(document, fn).save).toBe(false);
  fn.buttons.push({ action: 'UPDATE', caption: 'Other save', position: 4, number: '11' });
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: '7' }).save).toBe(true);
  expect(aggregateOperations(document, fn, { DISABLED_BUTTON_LIST: '11' }).save).toBe(false);
});
