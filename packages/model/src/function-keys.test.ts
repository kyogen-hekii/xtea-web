import { expect, test } from 'vitest';
import { definitionButtonKeys, recordButtonKeys, recordButtons, aggregateButtons } from './index';
import { headerDetailFixture } from '../../../tests/fixtures/header-detail';
import { buttonsFixture } from '../../../tests/fixtures/buttons';

test('keys use exact Number strings, overwritten Position aliases and last repeated Number', () => {
  expect(
    definitionButtonKeys([
      { caption: 'old', action: 'EXIT', number: '2', position: 4 },
      { caption: 'final', action: 'EDIT', number: '8', position: 4 },
      { caption: 'other', action: 'COPY', number: '8', position: 1 },
      { caption: 'no key', action: 'OUTPUT', number: '02', position: 6 },
    ]),
  ).toEqual({ F2: '1', F8: '2' });
});

test('record keys keep disabled actions bound but exclude mode-hidden definitions and unnumbered fallbacks', () => {
  const f = buttonsFixture();
  const dialog = {
    mode: 'COPY',
    actions: ['save', 'check'],
    buttons: recordButtons(f.form, 'COPY', { DISABLED_BUTTON_LIST: '2' }),
  } as Parameters<typeof recordButtonKeys>[2];
  expect(recordButtonKeys(f.document, f.form, dialog)).toEqual({
    F10: 'definition-0',
    F2: 'definition-1',
  });
  expect(dialog.buttons.find((button) => button.id === 'definition-1')?.enabled).toBe(false);
});

test('slot aliases survive overwritten writable controls but INQ skips their setup', () => {
  const f = buttonsFixture();
  f.form.buttons = [
    { caption: 'copy', action: 'COPY', number: '3', position: 4 },
    { caption: 'exit', action: 'EXIT', number: '10', position: 4 },
  ];
  const dialog = {
    mode: 'DISPLAY',
    actions: [],
    buttonsWritable: true,
    buttons: recordButtons(f.form, 'DISPLAY', {}),
  } as Parameters<typeof recordButtonKeys>[2];
  expect(recordButtonKeys(f.document, f.form, dialog)).toEqual({
    F3: 'definition-1',
    F10: 'definition-1',
  });
  dialog.buttonsWritable = false;
  expect(recordButtonKeys(f.document, f.form, dialog)).toEqual({ F10: 'definition-1' });
});

test('aggregate final slots share exact disabled Numbers; unknown/dependent operations stay visible', () => {
  const document = headerDetailFixture('KeyboardModel').documents[0]!;
  const fn = document.functions.find((fn) => fn.type === 'XF310')!;
  fn.buttons = [
    { caption: 'old', action: 'UPDATE', number: '2', position: 4 },
    { caption: 'final', action: 'EXIT', number: '10', position: 4 },
    { caption: 'add', action: 'ADD_ROW', number: '3', position: 1 },
    { caption: 'delete', action: 'DELETE', number: '5', position: 2 },
    { caption: 'output', action: 'OUTPUT', number: '8', position: 3 },
    { caption: 'missing candidates', action: 'ADD_SELECTED', number: '9', position: 6 },
  ];
  const buttons = aggregateButtons(document, fn, { DISABLED_BUTTON_LIST: '10, 3' });
  expect(buttons.map((button) => button.id)).toEqual(['2', '3', '4', '1', '5']);
  expect(buttons.find((button) => button.id === '1')?.enabled).toBe(false);
  expect(buttons.find((button) => button.id === '2')?.enabled).toBe(true); // Whitespace is not stripped.
  expect(buttons.find((button) => button.id === '3')).toMatchObject({
    action: 'DELETE',
    enabled: true,
  });
  expect(buttons.find((button) => button.id === '4')).toMatchObject({
    action: 'OUTPUT',
    enabled: true,
  });
  expect(buttons.find((button) => button.id === '5')?.reason).toContain('R21');
  expect(buttons.find((button) => button.id === '5')?.enabled).toBe(false);
  expect(definitionButtonKeys(fn.buttons)).toMatchObject({ F2: '1', F10: '1' });
});
