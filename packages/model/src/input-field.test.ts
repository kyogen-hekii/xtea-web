import { expect, test } from 'vitest';
import { dialogFieldSchema, type ScriptDialogField } from './execution';
import { inputFieldGetValue, inputFieldSetValue, validateInputFieldValue } from './input-field';

const field = (type: ScriptDialogField['type']) =>
  dialogFieldSchema.parse({
    key: '0',
    caption: 'Field',
    type,
    area: 0,
    editable: true,
    size: 10,
    decimal: 0,
    value: '',
    comment: '',
    items: [],
  });

test('empty/zero/date/candidate values and all text types use one shared conversion', () => {
  for (const type of ['ALPHA', 'KANJI', 'TEXTAREA', 'PASSWORD', 'ZEROFILL'] as const) {
    const f = { ...field(type), size: 3 };
    expect(inputFieldSetValue(f, null)).toBe('');
    expect(inputFieldSetValue(f, 'abcdef')).toBe('abc');
    expect(inputFieldSetValue(f, 1234)).toBe('123');
  }
  expect(inputFieldGetValue({ ...field('ZEROFILL'), size: 4, value: '12' })).toBe('0012');
  expect(inputFieldGetValue(field('DATE'))).toBeNull();
  expect(inputFieldSetValue(field('DATE'), '20240229')).toBe('2024-02-29');
  expect(() => inputFieldSetValue(field('DATE'), '2023-02-29')).toThrow('日付');
  expect(inputFieldSetValue(field('CHECKBOX'), 'true')).toBe(true);
  expect(inputFieldSetValue(field('CHECKBOX'), 'TRUE')).toBe(false);
  const list = {
    ...field('LISTBOX'),
    value: 0,
    items: [
      { label: 'Zero', value: 0 },
      { label: 'Null', value: null },
      { label: 'False', value: false },
    ],
  };
  expect(inputFieldSetValue(list, 'false')).toBe(false);
  expect(inputFieldSetValue(list, null)).toBeNull();
  expect(inputFieldSetValue(list, 'missing')).toBe(0);
  expect(validateInputFieldValue(list, null)).toBeNull();
  expect(() => validateInputFieldValue(list, '0')).toThrow('型');
});

test('empty/unselected LISTBOX getter refuses while a selected null candidate remains null', () => {
  const empty = { ...field('LISTBOX'), value: null, itemIndex: -1 };
  expect(() => inputFieldGetValue(empty)).toThrow('候補');
  expect(validateInputFieldValue(empty, null)).toBeNull(); // Opening/cancelling an empty UI is still valid.
  const selected = { ...empty, itemIndex: 0, items: [{ label: 'A null value', value: null }] };
  expect(inputFieldGetValue(selected)).toBeNull();
  expect(() => inputFieldGetValue({ ...selected, itemIndex: -1 })).toThrow('候補');
  expect(() => inputFieldGetValue({ ...selected, itemIndex: 1 })).toThrow('候補');
});

test('integer and source Float semantics are explicit, with no lossy integer getValue substitution', () => {
  expect(inputFieldSetValue(field('NUMERIC'), '9007199254740993.9')).toBe('9007199254740993');
  expect(() => inputFieldGetValue({ ...field('NUMERIC'), value: '9007199254740993' })).toThrow(
    '整数範囲',
  );
  expect(inputFieldGetValue({ ...field('NUMERIC'), value: '2147483647' })).toBe(2147483647);
  expect(inputFieldGetValue({ ...field('NUMERIC'), value: '-2147483648' })).toBe(-2147483648);
  expect(inputFieldGetValue(field('NUMERIC'))).toBe(0);
  expect(inputFieldSetValue({ ...field('NUMERIC'), decimal: 9 }, '')).toBe('0.000000000');
  expect(inputFieldGetValue({ ...field('NUMERIC'), decimal: 2, value: '1.23' })).toBe(
    Math.fround(1.23),
  );
  expect(inputFieldGetValue({ ...field('NUMERIC'), decimal: 2, value: '1.234' })).toBe(
    Math.fround(1.234),
  );
  expect(() => inputFieldGetValue({ ...field('NUMERIC'), value: '12.0' })).toThrow('形式');
  expect(() =>
    inputFieldGetValue({ ...field('NUMERIC'), decimal: 2, value: '9'.repeat(50) }),
  ).toThrow('Float');
});

test('server validation rejects forged coercions and constraints without truncation', () => {
  const amount = { ...field('NUMERIC'), size: 5, decimal: 2 };
  for (const value of ['1234.56', '1.234', 'Infinity', {}, null])
    expect(() => validateInputFieldValue(amount, value)).toThrow();
  expect(validateInputFieldValue(amount, '')).toBe('0.00');
  expect(validateInputFieldValue(amount, '-12.34')).toBe('-12.34');
  expect(validateInputFieldValue(amount, 'bad', true)).toBe('bad');
  expect(() => validateInputFieldValue(field('NUMERIC'), '2147483648')).toThrow();
  expect(() => validateInputFieldValue({ ...field('ALPHA'), size: 0 }, 'x')).toThrow();
  expect(validateInputFieldValue({ ...field('ALPHA'), size: 0 }, '')).toBe('');
  expect(validateInputFieldValue(field('DATE'), '2024-02-29')).toBe('2024-02-29');
  expect(() => validateInputFieldValue(field('DATE'), '2024-02-30')).toThrow();
  expect(() => validateInputFieldValue(field('DATE'), '2024-02-30', true)).toThrow();
  expect(validateInputFieldValue(field('DATE'), '', true)).toBe('');
  expect(() => validateInputFieldValue(field('CHECKBOX'), 'false')).toThrow();
});
