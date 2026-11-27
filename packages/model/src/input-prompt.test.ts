import { expect, test } from 'vitest';
import {
  applyInputPrompt,
  inputPromptCall,
  inputPromptParameters,
  inputPromptValue,
  inputNumericText,
} from './input-prompt';
import { dialogFieldSchema } from './execution';
import { PromptValidationError, promptParameters, promptReturnValues } from './prompt';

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
  ['1E3D', 2, '1000.00'],
  ['0x1Ep2', 2, '120.00'],
  ['-0XEP-1D', 2, '-7.00'],
  ['1E3\u00a0', 2, '0.00'],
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

test.each([
  ['9007199254740993', '9007199254740995', '9007199254740996'],
  ['-9223372036854775808', '9223372036854775807', '9223372036854775806'],
] as const)(
  'RV-S23-03: validated Long GET matches exact Long/text candidates (%s → %s)',
  (a, b, decoyText) => {
    const first = { $xteaLong: a };
    const second = { $xteaLong: b };
    // The preceding decoy and B collapse to the same Number, but are distinct Longs.
    const decoy = { $xteaLong: decoyText };
    const trigger = field('trigger');
    trigger.prompt = {
      functionId: 'ExactChild',
      sendFrom: 'choice',
      sendTo: 'VALUE',
      receiveFrom: 'VALUE',
      receiveTo: 'choice',
    };
    for (const values of [
      [first, decoy, second],
      [a, decoyText, b],
    ]) {
      const list = {
        ...field('choice', 'LISTBOX'),
        value: values[0]!,
        itemIndex: 0,
        items: values.map((value, index) => ({ label: String(index), value })),
      };
      const call = inputPromptCall(trigger, [trigger, list]);
      expect(inputPromptParameters(call, [trigger, list]).VALUE).toBe(values[0]);
      for (const value of [structuredClone(second), b]) {
        const mapped = applyInputPrompt(call, [trigger, list], {
          RETURN_CODE: '00',
          VALUE: value,
        })[1]!;
        expect(mapped.itemIndex).toBe(2);
        expect(mapped.value).toBe(values[2]);
        expect(inputPromptParameters(call, [trigger, mapped]).VALUE).toBe(values[2]);
        expect(
          applyInputPrompt(call, [trigger, mapped], { RETURN_CODE: '99', VALUE: first })[1],
        ).toBe(mapped);
        expect(
          applyInputPrompt(call, [trigger, mapped], { RETURN_CODE: '00', VALUE: null })[1],
        ).toBe(mapped);
        expect(
          applyInputPrompt(call, [trigger, mapped], {
            RETURN_CODE: '00',
            VALUE: { $xteaLong: '123' },
          })[1]!.value,
        ).toBe(values[2]);
      }
      expect(list.value).toBe(values[0]);
      expect(list.itemIndex).toBe(0);
    }
    // Long remains a validated scalar transfer; arbitrary objects are not scalar values.
    const call = inputPromptCall(trigger, [trigger, field('choice')]);
    expect(
      applyInputPrompt(call, [{ ...field('choice'), size: 20 }], {
        RETURN_CODE: '00',
        VALUE: second,
      })[0]!.value,
    ).toBe(b);
    expect(() =>
      applyInputPrompt(call, [field('choice')], {
        RETURN_CODE: '00',
        VALUE: { $xteaLong: '9223372036854775808' },
      }),
    ).toThrow('受け取る項目');
  },
);

test('RV-S23-02: only typed LISTBOX candidates opt into validated JSON PUT/GET; scalar screen fields stay restricted', () => {
  const first = { code: 7, parts: [false, 0, ''] };
  const second = { code: 8, parts: [false, 0, ''] };
  const list = {
    ...field('choice', 'LISTBOX'),
    value: first,
    itemIndex: 0,
    items: [
      { label: 'First', value: first },
      { label: 'Second', value: second },
    ],
  };
  const call = {
    functionId: 'Child',
    put: [{ from: 'choice', to: 'VALUE' }],
    get: [{ from: 'VALUE', to: 'choice' }],
  };
  expect(inputPromptParameters(call, [list])).toEqual({ VALUE: first, RETURN_TO: 'Child' });
  const returned = { RETURN_CODE: '00', VALUE: { parts: [false, 0, ''], code: 8 } };
  const mapped = applyInputPrompt(call, [list], returned)[0]!;
  expect(mapped.value).toBe(second);
  expect(mapped.itemIndex).toBe(1);
  expect(applyInputPrompt(call, [mapped], { RETURN_CODE: '00', VALUE: null })[0]).toBe(mapped);
  expect(applyInputPrompt(call, [mapped], { RETURN_CODE: '99', VALUE: first })[0]).toBe(mapped);
  expect(
    applyInputPrompt(call, [mapped], { RETURN_CODE: '00', VALUE: { code: 999 } })[0]!.value,
  ).toBe(second);
  // General record/filter transfer remains scalar, even when keys resemble dialog parm IDs.
  expect(() => promptParameters(call, () => first)).toThrow('送信する項目');
  expect(() => promptReturnValues(call, returned)).toThrow('受け取る項目');
  expect(() => promptReturnValues(call, returned)).toThrow(PromptValidationError);
  expect(() => applyInputPrompt(call, [field('choice')], returned)).toThrow('受け取る項目');
  for (const value of [
    Infinity,
    NaN,
    { method: () => 1 },
    { number: Infinity },
    { value: undefined },
  ]) {
    expect(() => inputPromptParameters(call, [{ ...list, value }])).toThrow('送信する項目');
    expect(() => applyInputPrompt(call, [list], { RETURN_CODE: '00', VALUE: value })).toThrow(
      '受け取る項目',
    );
  }
  expect(list.value).toBe(first);
  expect(list.itemIndex).toBe(0);
});

test('RV-S23-02: JSON arrays and duplicate object candidates retain the selected index and original object', () => {
  const first = [false, 0, { nested: '' }];
  const duplicate = [false, 0, { nested: '' }];
  const list = {
    ...field('choice', 'LISTBOX'),
    value: duplicate,
    itemIndex: 1,
    items: [
      { label: 'First', value: first },
      { label: 'Duplicate', value: duplicate },
    ],
  };
  const call = {
    functionId: 'Child',
    put: [{ from: 'choice', to: 'VALUE' }],
    get: [{ from: 'VALUE', to: 'choice' }],
  };
  expect(inputPromptParameters(call, [list]).VALUE).toBe(duplicate);
  const mapped = applyInputPrompt(call, [list], {
    RETURN_CODE: '10',
    VALUE: structuredClone(first),
  })[0]!;
  expect(mapped.itemIndex).toBe(1);
  expect(mapped.value).toBe(duplicate);
});
