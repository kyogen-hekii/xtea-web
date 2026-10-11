import { expect, test } from 'vitest';
import { applicationSchema, validateApplication } from './application';
import { callToAdd, externalAdditionRows } from './detail-row-add';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';

test('CALL_TO_ADD parses native ordered mappings, rejects truncated/unequal/duplicate definitions', () => {
  const action = 'CALL_TO_ADD(Target),PUT_FROM(H.A;H.B),PUT_TO(A;B),GET_FROM(K;N),GET_TO(D.K;D.N)';
  expect(callToAdd(action)).toEqual({
    functionId: 'Target',
    put: [
      { from: 'H.A', to: 'A' },
      { from: 'H.B', to: 'B' },
    ],
    get: [
      { from: 'K', to: 'D.K' },
      { from: 'N', to: 'D.N' },
    ],
  });
  for (const invalid of [
    'CALL_TO_ADD(Target) GET_FROM(K;N) GET_TO(D.K)',
    'CALL_TO_ADD(Target) GET_FROM(K;N) GET_TO(D.K;D.K)',
    action + 'evil',
    action + ' GET_TO(D.N)',
  ])
    expect(() => callToAdd(invalid)).toThrow();
});

test('00/10, exact ListSeparator or semicolon vectors and scalar broadcasting; malformed vectors never return a prefix', () => {
  const action = 'CALL_TO_ADD(Child) GET_FROM(K;V) GET_TO(D.K;D.V)';
  for (const RETURN_CODE of ['00', '10'])
    expect(
      externalAdditionRows(
        action,
        { RETURN_CODE, RETURN_TO: 'Parent', K: 'lima<ListSeparator>tango', V: 'constant' },
        'Parent',
      ),
    ).toEqual([
      { 'D.K': 'lima', 'D.V': 'constant' },
      { 'D.K': 'tango', 'D.V': 'constant' },
    ]);
  expect(externalAdditionRows(action, { RETURN_CODE: '01' }, 'Parent')).toEqual([]);
  for (const result of [
    { K: null, V: 'a' },
    { K: 'x;y', V: '1;2;3' },
    { K: 'x;;z', V: '1' },
    { K: ['forged'], V: 'a' },
    { RETURN_TO: 'Other', K: 'x', V: 'a' },
  ])
    expect(() =>
      externalAdditionRows(action, { RETURN_CODE: '00', ...result }, 'Parent'),
    ).toThrow();
});

test('CALL_TO_ADD keeps exact Long and zero, omits empty defaults, diagnoses null and does not coerce codes', () => {
  const action = 'CALL_TO_ADD(Child) GET_FROM(K;V;E) GET_TO(D.K;D.V;D.E)';
  expect(
    externalAdditionRows(
      action,
      { RETURN_CODE: '00', K: { $xteaLong: '9223372036854775807' }, V: 0, E: '' },
      'Parent',
    ),
  ).toEqual([{ 'D.K': '9223372036854775807', 'D.V': '0' }]);
  expect(
    externalAdditionRows(
      'CALL_TO_ADD(Child) GET_FROM(E) GET_TO(D.E)',
      { RETURN_CODE: '10', E: '' },
      'Parent',
    ),
  ).toEqual([]);
  for (const RETURN_CODE of [0, 10, { $xteaLong: '10' }, null])
    expect(externalAdditionRows(action, { RETURN_CODE }, 'Parent')).toEqual([]);
  expect(() =>
    externalAdditionRows(action, { RETURN_CODE: '00', K: 0, V: '', E: null }, 'Parent'),
  ).toThrow('返信項目');
});

test('shared persisted model retains candidate metadata and validates mappings/child targets for both independent shapes', () => {
  for (const alternate of [false, true]) {
    const { definition, edit } = rowAdditionFixture('Test' + alternate, alternate);
    const parsed = applicationSchema.parse(JSON.parse(JSON.stringify(definition)));
    expect(parsed.documents[0]!.functions[0]!.addRowList).toEqual(edit.addRowList);
    expect(validateApplication(parsed)).toEqual([]);
    parsed.documents[0]!.functions[0]!.addRowList!.mapping[0]!.to = 'absent.FIELD';
    expect(validateApplication(parsed).some((issue) => issue.message.includes('対応先'))).toBe(
      true,
    );
  }
});
