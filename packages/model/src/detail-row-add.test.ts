import { expect, test } from 'vitest';
import { applicationSchema, validateApplication } from './application';
import {
  additionListControls,
  callToAdd,
  externalAdditionRows,
  rowAdditionProblems,
} from './detail-row-add';
import { rowAdditionFixture } from '../../../tests/fixtures/detail-row-add';

test('RV07: candidate controls share final Position slots, alias keys and exact Number parsing after persistence', () => {
  const f = rowAdditionFixture();
  f.edit.addRowList!.buttons = [
    { caption: 'Shadowed', action: 'ADD_SELECTED', number: '6', position: 4 },
    { caption: 'Cancel', action: 'EXIT', number: '2', position: 1 },
    { caption: 'Select', action: 'ADD_SELECTED', number: '8', position: 4 },
    { caption: 'Other cancel', action: 'EXIT', number: '2', position: 2 },
    { caption: 'Exact numbers only', action: 'ADD_SELECTED', number: '08', position: 5 },
  ];
  const before = JSON.stringify(f.definition);
  const saved = applicationSchema.parse(JSON.parse(before));
  const controls = additionListControls(saved.documents[0]!.functions[0]!.addRowList!.buttons);
  expect(
    controls.buttons.map(({ id, position, caption, enabled }) => ({
      id,
      position,
      caption,
      enabled,
    })),
  ).toEqual([
    { id: '1', position: 1, caption: 'Cancel', enabled: true },
    { id: '3', position: 2, caption: 'Other cancel', enabled: true },
    { id: '2', position: 4, caption: 'Select', enabled: true },
    { id: '4', position: 5, caption: 'Exact numbers only', enabled: true },
  ]);
  expect(controls.keys).toEqual({ F6: '2', F8: '2', F2: '3' });
  expect(JSON.stringify(f.definition)).toBe(before);
});

test('RV07: implicit candidate actions stay unnumbered, shadowed actions stay absent and unsupported actions stay unavailable', () => {
  expect(additionListControls([])).toEqual({
    buttons: [
      { id: 'cancel', caption: '追加を取り消す', action: 'EXIT', enabled: true },
      { id: 'select', caption: '選択した行を追加', action: 'ADD_SELECTED', enabled: true },
    ],
    keys: {},
  });
  const shadowed = additionListControls([
    { caption: 'Old select', action: 'ADD_SELECTED', number: '8', position: 4 },
    { caption: 'Final cancel', action: 'EXIT', number: '2', position: 4 },
  ]);
  expect(shadowed.buttons.map((button) => button.action)).toEqual(['EXIT']);
  expect(shadowed.keys).toEqual({ F8: '1', F2: '1' });
  const unsupported = additionListControls([
    { caption: 'Retained', action: 'OUTPUT', number: '9', position: 4 },
  ]);
  expect(unsupported.buttons.find((button) => button.id === '0')).toMatchObject({
    enabled: false,
    reason: '未対応の候補操作です: OUTPUT',
  });
});

test('Web candidates need a physical source key before a selectable offer can be built', () => {
  const f = rowAdditionFixture('KeylessCandidate');
  expect(rowAdditionProblems(f.document, f.edit, 'list')).toEqual([]);
  const original = f.source.keys;
  f.source.keys = [];
  expect(rowAdditionProblems(f.document, f.edit, 'list')).toEqual([
    expect.stringContaining('物理主キー'),
  ]);
  f.source.keys = original;
  expect(rowAdditionProblems(f.document, f.edit, 'list')).toEqual([]);
});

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
  expect(externalAdditionRows(action, { RETURN_CODE: '01', K: 'ignored' }, 'Parent')).toEqual([]);
  expect(externalAdditionRows(action, { RETURN_CODE: 0, K: 'ignored' }, 'Parent')).toEqual([]);
  expect(
    externalAdditionRows(
      action,
      { RETURN_CODE: '00', RETURN_TO: '', K: 'kept', V: { $xteaLong: '9223372036854775807' } },
      'Parent',
    ),
  ).toEqual([{ 'D.K': 'kept', 'D.V': '9223372036854775807' }]);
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
  for (const RETURN_CODE of [0, 10, { $xteaLong: '10' }])
    expect(externalAdditionRows(action, { RETURN_CODE }, 'Parent')).toEqual([]);
  for (const returned of [{ RETURN_CODE: null }, {}])
    expect(() => externalAdditionRows(action, returned, 'Parent')).toThrow('RETURN_CODE');
  expect(() =>
    externalAdditionRows(action, { RETURN_CODE: '00', K: 0, V: '', E: null }, 'Parent'),
  ).toThrow('返信項目');
});

test('qualified and unqualified spellings cannot write the same destination twice', () => {
  const { definition, detail, edit, code, source } = rowAdditionFixture();
  edit.addRowList!.mapping.push({ from: source.id + '.NAME', to: code });
  expect(validateApplication(definition)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        severity: 'error',
        message: '行追加の対応先が空または重複しています。',
      }),
    ]),
  );
  edit.addRowList!.mapping.pop();
  edit.buttons[0]!.action = edit.buttons[0]!.action.replace(`${detail.id}.LABEL`, code);
  expect(validateApplication(definition)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        severity: 'error',
        message: '行追加の対応先が空または重複しています。',
      }),
    ]),
  );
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
