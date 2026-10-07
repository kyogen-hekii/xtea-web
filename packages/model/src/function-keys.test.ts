import { expect, test } from 'vitest';
import { definitionButtonKeys, recordButtonKeys, recordButtons } from './index';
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
