import { expect, test } from 'vitest';
import type { ExecutionState } from '@xtea/model';
import { inputDraft, inputDraftKey } from './ScriptLauncher';

const pending = {
  stepId: 'step-1',
  dialog: {
    kind: 'input',
    fields: [
      { key: 'amount', editable: true, type: 'NUMERIC' },
      { key: 'locked', editable: false, type: 'ALPHA' },
      { key: 'secret', editable: true, type: 'PASSWORD' },
      { key: 'hidden', editable: true, area: -1, type: 'ALPHA' },
      {
        key: 'hiddenChoice',
        editable: true,
        area: -1,
        type: 'LISTBOX',
        items: [{ value: 'trusted', label: 'Trusted' }],
      },
      {
        key: 'choice',
        editable: true,
        type: 'LISTBOX',
        items: [{ value: { code: 7 }, label: 'Seven' }],
      },
    ],
  },
} as NonNullable<ExecutionState['pending']>;

test('rejected text stays exact; password/locked/unknown fields and forged candidate objects are not restored', () => {
  const raw = {
    values: {
      amount: '1.234',
      locked: 'forged',
      secret: 'password',
      hidden: 'forged hidden',
      hiddenChoice: 'forged choice',
      other: 'bad',
      choice: { code: 8 },
    },
    items: { choice: 0, hiddenChoice: 0 },
    error: 'Amount rejected',
  };
  expect(inputDraft(pending, raw)).toEqual({
    values: { amount: '1.234', choice: { code: 7 } },
    items: { choice: 0 },
    error: 'Amount rejected',
  });
  expect(
    inputDraft(pending, { values: { amount: { nested: true } }, items: { choice: 9 } }),
  ).toEqual({ values: {}, items: {}, error: '' });
  for (const raw of [null, 'bad', [], { values: [] }])
    expect(inputDraft(pending, raw)).toBeUndefined();
});

test('draft keys isolate project/run/step identity', () => {
  const key = inputDraftKey('p', 'r', pending);
  expect(inputDraftKey('other', 'r', pending)).not.toBe(key);
  expect(inputDraftKey('p', 'other', pending)).not.toBe(key);
  expect(inputDraftKey('p', 'r', { ...pending, stepId: 'step-2' })).not.toBe(key);
});
