// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useState } from 'react';
import { newField, type FieldChoices } from '@xtea/model';
import { RecordInput } from './RecordInput';
import { FieldDisplay } from './FieldPresentation';

afterEach(cleanup);
const percentField = {
  ...newField('AMOUNT', '比率'),
  type: 'DECIMAL',
  size: 24,
  scale: 2,
  attributes: { TypeOptions: 'PERCENT,ACCEPT_MINUS' },
};
test('RV-03 oversized PERCENT blur retains exact draft and exposes associated local diagnostic', () => {
  function Draft() {
    const [value, setValue] = useState<string | null>('2.675');
    return (
      <RecordInput
        field={percentField}
        item={{ ...item, options: '' }}
        value={value}
        props={{ 'aria-label': '比率', 'aria-invalid': false }}
        onChange={setValue}
      />
    );
  }
  const view = render(<Draft />);
  const input = view.getByRole('textbox') as HTMLInputElement;
  expect(input.getAttribute('aria-invalid')).toBe('false');
  fireEvent.focus(input);
  const oversized = '9'.repeat(10001);
  fireEvent.change(input, { target: { value: oversized } });
  fireEvent.blur(input);
  expect(input.value).toBe(oversized);
  expect(input.getAttribute('aria-invalid')).toBe('true');
  expect(view.getByRole('alert').textContent).toContain('10000');
  expect(input.getAttribute('aria-describedby')).toBe(view.getByRole('alert').id);
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value: '9007199254740993.00' } });
  fireEvent.blur(input);
  expect(input.value).toBe('9,007,199,254,740,993.00%');
  expect(input.getAttribute('aria-invalid')).toBe('false');
  expect(view.queryByRole('alert')).toBeNull();
});
test('RV-03 read-only PERCENT cell also displays raw over-limit value and a local diagnostic', () => {
  const oversized = '9'.repeat(10001);
  const view = render(<FieldDisplay field={percentField} value={oversized} />);
  expect(view.container.textContent).toContain(oversized);
  expect(view.getByRole('alert').textContent).toContain('10000');
});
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

test.each([
  ['VARCHAR', 'IMAGE', 'TEXTAREA'],
  ['CHAR', 'URL,IMAGE', 'INPUT'],
] as const)('IMAGE metadata on %s/%s renders %s, not an IMAGE control', (type, options, tag) => {
  const imageField = { ...newField('PHOTO', 'Photo'), type, attributes: { TypeOptions: options } };
  const view = render(
    <RecordInput
      field={imageField}
      item={{ ...item, options: '' }}
      value="one.png"
      props={{ 'aria-label': 'Photo' }}
      onChange={() => {}}
    />,
  );
  expect(view.getByRole('textbox').tagName).toBe(tag);
  expect(view.queryByRole('button', { name: /画像を選択/ })).toBeNull();
  expect(view.container.querySelector('.record-image')).toBeNull();
});

test('an IMAGE field with runtime choices is rendered as a choice; list display remains text', () => {
  const imageField = {
    ...newField('PHOTO', 'Photo'),
    type: 'CHAR',
    attributes: { TypeOptions: 'IMAGE' },
  };
  const view = render(
    <RecordInput
      field={imageField}
      item={{ ...item, options: '' }}
      value="one.png"
      choices={{ kind: 'values', items: [{ value: 'one.png', label: 'One' }] }}
      props={{ 'aria-label': 'Photo' }}
      onChange={() => {}}
    />,
  );
  expect(view.getByRole('combobox')).toBeTruthy();
  expect(view.container.querySelector('.record-image')).toBeNull();
  view.rerender(<FieldDisplay field={imageField} value="one.png" />);
  expect(view.container.textContent).toBe('one.png');
  expect(view.container.querySelector('img')).toBeNull();
});

test('record choices send their indices even when two items have the same wire value', () => {
  const onChange = vi.fn();
  const onChoice = vi.fn();
  const choice = {
    field,
    item: { ...item, options: '' },
    choices: {
      kind: 'values',
      items: [
        { value: 'A', label: 'A' },
        { value: 'A', label: 'A ' },
      ],
    } as FieldChoices,
    value: 'A',
    props: { 'aria-label': '区分' },
    onChange,
    onChoice,
  };
  const view = render(<RecordInput {...choice} choiceIndex={0} />);
  const select = view.getByRole('combobox') as HTMLSelectElement;
  expect(select.value).toBe('v:0');
  expect(onChoice).not.toHaveBeenCalled();
  fireEvent.change(select, { target: { value: 'v:1' } });
  expect(onChange).toHaveBeenCalledWith('A');
  expect(onChoice).toHaveBeenCalledWith(1);
  view.rerender(<RecordInput {...choice} choiceIndex={1} />);
  expect(select.value).toBe('v:1');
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
