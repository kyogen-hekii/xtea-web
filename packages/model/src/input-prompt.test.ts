import { expect, test } from 'vitest';
import {
  applyInputPrompt,
  inputPromptCall,
  inputPromptParameters,
  inputPromptValue,
  inputNumericText,
} from './input-prompt';
import { dialogFieldSchema } from './execution';

const field = (
  key: string,
  type: 'ALPHA' | 'NUMERIC' | 'ZEROFILL' | 'CHECKBOX' | 'LISTBOX' = 'ALPHA',
  value: string | boolean = '',
) =>
  dialogFieldSchema.parse({
    key,
    parmID: key,
    caption: key,
    type,
    area: 0,
    editable: true,
    size: 10,
    decimal: 0,
    value,
    comment: '',
    items: [],
  });

test('InputDialog typed values and validated ordered lists use parm IDs, not captions', () => {
  const caller = field('caller');
  caller.prompt = {
    functionId: 'Child',
    sendFrom: 'zero;;empty;flag;padded',
    sendTo: 'N;E;F;Z',
    receiveFrom: 'X',
    receiveTo: 'caller',
  };
  const fields = [
    caller,
    field('zero', 'NUMERIC', '0'),
    field('empty'),
    field('flag', 'CHECKBOX', false),
    field('padded', 'ZEROFILL', '12'),
  ];
  const call = inputPromptCall(caller, fields);
  expect(inputPromptParameters(call, fields)).toEqual({
    N: 0,
    E: '',
    F: false,
    Z: '0000000012',
    RETURN_TO: 'Child',
  });
  const fraction = { ...field('fraction', 'NUMERIC', '1.23'), decimal: 2 };
  expect(inputPromptValue(fraction)).toBe(Math.fround(1.23));
  expect(() =>
    inputPromptCall({ ...caller, prompt: { ...caller.prompt!, receiveTo: 'missing' } }, fields),
  ).toThrow('入力項目ID');
  expect(() =>
    inputPromptCall({ ...caller, prompt: { ...caller.prompt!, sendTo: 'N' } }, fields),
  ).toThrow('交換項目数');
  expect(() => inputPromptCall(caller, [...fields, field('zero')])).toThrow('重複');
});

test.each([
  [1.234, 2, '1.23'],
  [1.125, 2, '1.12'],
  [1.375, 2, '1.38'],
  [-1.375, 2, '-1.38'],
  [2.675, 2, '2.67'],
  [9.999, 2, '10.00'],
  [0, 2, '0.00'],
  ['1,234.567', 2, '1234.57'],
  [1e-7, 9, '0.000000100'],
  ['1.5E2', 2, '150.00'],
  ['1.5E2f', 2, '150.00'],
  ['0xE10', 2, '0.00'],
  ['not a number', 2, '0.00'],
  [12.999, 0, '12'],
  [-12.999, 0, '-12'],
  ['9007199254740993.9', 0, '9007199254740993'],
] as const)('shared numeric setValue(%s, %s) returns %s', (value, decimal, expected) => {
  expect(inputNumericText(value, decimal)).toBe(expected);
});

test.each([true, false])(
  'NUMERIC GET rounds before re-PUT/getValue, including noneditable destinations (editable=%s)',
  (editable) => {
    const numeric = { ...field('amount', 'NUMERIC', '8.88'), decimal: 2, editable };
    const call = {
      functionId: 'Child',
      put: [{ from: 'amount', to: 'N' }],
      get: [{ from: 'VALUE', to: 'amount' }],
    };
    const [exchanged] = applyInputPrompt(call, [numeric], { RETURN_CODE: '00', VALUE: 1.234 });
    expect(exchanged!.value).toBe('1.23');
    expect(inputPromptParameters(call, [exchanged!]).N).toBe(Math.fround(1.23));
    expect(inputPromptValue(exchanged!)).toBe(Math.fround(1.23));
  },
);

test('trusted InputDialog GET skips null, converts field types, permits hidden destinations and applies no invalid partial result', () => {
  const fields = [
    field('text', 'ALPHA', 'original'),
    { ...field('flag', 'CHECKBOX'), area: -1, editable: false },
    { ...field('list', 'LISTBOX'), value: 3, items: [{ label: 'Three', value: 3 }] },
  ];
  const call = {
    functionId: 'Child',
    put: [],
    get: [
      { from: 'T', to: 'text' },
      { from: 'F', to: 'flag' },
      { from: 'L', to: 'list' },
    ],
  };
  expect(
    applyInputPrompt(call, fields, { RETURN_CODE: '10', T: null, F: true, L: '3' }).map(
      (field) => field.value,
    ),
  ).toEqual(['original', true, 3]);
  expect(applyInputPrompt(call, fields, { RETURN_CODE: '99', T: 'ignore', F: true })).toEqual(
    fields,
  );
  expect(
    applyInputPrompt(call, fields, { RETURN_CODE: '00', T: '', F: false }).map(
      (field) => field.value,
    ),
  ).toEqual(['', false, 3]);
  expect(() =>
    applyInputPrompt(call, fields, { RETURN_CODE: '00', T: 'new', F: { invalid: true } }),
  ).toThrow('受け取る項目');
  expect(fields[0]!.value).toBe('original');
});
