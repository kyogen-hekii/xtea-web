// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { newField, type FieldChoices } from '@xtea/model';
import { RecordInput } from './RecordInput';

afterEach(cleanup);
const choices: FieldChoices = {
  kind: 'kubun',
  items: [
    { value: 'A', label: '受付' },
    { value: 'B', label: '完了' },
  ],
};
const field = {
  ...newField('CODE', '区分'),
  type: 'CHAR',
  attributes: { TypeOptions: 'KUBUN(STATUS)' },
};
const item = { source: 'Rows.CODE', caption: '区分', visible: true, options: 'PROMPT_CALL(Child)' };

test('RV-06 KUBUN prompt is a readonly description, never a client-editable code select', () => {
  const onChange = vi.fn();
  const props = { 'aria-label': '区分', disabled: false };
  const view = render(
    <RecordInput
      field={field}
      item={item}
      value="A"
      choices={choices}
      props={props}
      onChange={onChange}
    />,
  );
  expect(view.queryByRole('combobox')).toBeNull();
  const input = view.getByRole('textbox') as HTMLInputElement;
  expect(input.readOnly).toBe(true);
  expect(input.value).toBe('受付');
  fireEvent.blur(input);
  expect(onChange).not.toHaveBeenCalled();
  view.rerender(
    <RecordInput
      field={field}
      item={item}
      value="B"
      choices={choices}
      props={props}
      onChange={onChange}
    />,
  );
  expect(input.value).toBe('完了');
  view.rerender(
    <RecordInput
      field={field}
      item={item}
      value={null}
      choices={choices}
      props={props}
      onChange={onChange}
    />,
  );
  expect(input.value).toBe('');
});

test('ordinary KUBUN keeps its choice select, while VALUES does not override PROMPT_CALL text dispatch', () => {
  const onChange = vi.fn();
  const props = { 'aria-label': '区分' };
  const view = render(
    <RecordInput
      field={field}
      item={{ ...item, options: '' }}
      value="A"
      choices={choices}
      props={props}
      onChange={onChange}
    />,
  );
  fireEvent.change(view.getByRole('combobox'), { target: { value: 'v:1' } });
  expect(onChange).toHaveBeenCalledWith('B');
  view.rerender(
    <RecordInput
      field={{ ...field, attributes: { TypeOptions: 'VALUES(A;B)' } }}
      item={item}
      value="A"
      choices={{ ...choices, kind: 'values' }}
      props={props}
      onChange={onChange}
    />,
  );
  expect(view.queryByRole('combobox')).toBeNull();
  const input = view.getByRole('textbox') as HTMLInputElement;
  expect(input.readOnly).toBe(false);
  expect(input.value).toBe('A');
});
