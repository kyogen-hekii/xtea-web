import { test, expect } from 'vitest';
import { newField } from './application';
import { promptListDefinition, promptListSuggestions } from './prompt-list';

test('XF100/XF300 prompt precedence is BOOLEAN, assist, KUBUN, VALUES, reference records', () => {
  const field = {
    ...newField('RENAMED', '候補'),
    attributes: { TypeOptions: 'VALUES(A;B),KUBUN(X),BOOLEAN(Y;N)' },
  };
  for (const options of ['PROMPT_LIST0', 'PROMPT_LIST1', 'PROMPT_LIST2'])
    expect(promptListDefinition(field, options)).toEqual({
      mode: 'boolean',
      source: 'boolean',
      values: ['Y', 'N'],
    });
  field.attributes.TypeOptions = 'VALUES(A;B),KUBUN(X)';
  expect(promptListDefinition(field, 'PROMPT_LIST0')).toEqual({
    mode: 'assist',
    source: 'records',
  });
  expect(promptListDefinition(field, 'PROMPT_LIST1')).toEqual({
    mode: 'optional',
    source: 'kubun',
    id: 'X',
  });
  field.attributes.TypeOptions = 'VALUES(B;;A;B;)';
  expect(promptListDefinition(field, 'PROMPT_LIST2')).toEqual({
    mode: 'required',
    source: 'values',
    values: ['B', 'A', 'B'],
  });
  field.attributes.TypeOptions = '';
  expect(promptListDefinition(field, 'PROMPT_LIST2')).toEqual({
    mode: 'required',
    source: 'records',
  });
  expect(promptListDefinition(field, 'PROMPT_LIST')).toBeUndefined();
});

test('assist prefix matching is case sensitive, preserves ordered duplicates and never matches a substring', () => {
  const items = ['Alpha', 'Alpha', 'Alpine', 'beta', 'xAlpha'].map((value) => ({
    value,
    label: value,
  }));
  expect(promptListSuggestions(items, 'Al').map((item) => item.value)).toEqual([
    'Alpha',
    'Alpha',
    'Alpine',
  ]);
  expect(promptListSuggestions(items, 'al')).toEqual([]);
  expect(promptListSuggestions(items, '')).toEqual([]);
});
