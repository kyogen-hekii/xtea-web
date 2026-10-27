// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { newFunction, newTable } from '@xtea/model';
import { FunctionAttributeControl, FunctionAttributeEditor } from './FunctionAttributeEditor';

afterEach(cleanup);
test('malformed imported numbers remain visible and correctable instead of being sanitized by number inputs', () => {
  const change = vi.fn();
  const view = render(
    <FunctionAttributeControl
      name="FontSize"
      value="original-bad-value"
      label="Size"
      onChange={change}
    />,
  );
  const input = view.getByLabelText('Size') as HTMLInputElement;
  expect(input.type).toBe('text');
  expect(input.value).toBe('original-bad-value');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(input, { target: { value: '12' } });
  expect(change).toHaveBeenLastCalledWith('12');
  view.rerender(
    <FunctionAttributeControl name="FontSize" value="12" label="Size" onChange={change} />,
  );
  expect((view.getByLabelText('Size') as HTMLInputElement).type).toBe('number');
});
test('categorical controls retain absent and unknown imported values; footer is a report-type choice', () => {
  const change = vi.fn();
  const view = render(
    <FunctionAttributeControl
      name="Block"
      scope="XF390"
      value="FUTURE_BLOCK"
      label="Block"
      onChange={change}
    />,
  );
  const select = view.getByLabelText('Block') as HTMLSelectElement;
  expect(select.value).toBe('FUTURE_BLOCK');
  expect([...select.options].map((option) => option.value)).toEqual([
    '',
    'FUTURE_BLOCK',
    'HEADER',
    'PARAGRAPH',
    'FOOTER',
  ]);
  fireEvent.change(select, { target: { value: 'FOOTER' } });
  expect(change).toHaveBeenLastCalledWith('FOOTER');
  view.rerender(
    <FunctionAttributeControl
      name="Block"
      scope="XF290"
      value=""
      label="Block"
      onChange={change}
    />,
  );
  expect([...select.options].map((option) => option.value)).toEqual(['', 'HEADER', 'PARAGRAPH']);
});
test('R02: timer diagnostics mark the raw imported value invalid and clear when corrected', () => {
  const fn = newFunction('Job', newTable('', 'Process'), 'XF000');
  fn.attributes.TimerOption = 'LIST(08:00';
  const change = vi.fn();
  const view = render(<FunctionAttributeEditor fn={fn} onChange={change} />);
  expect(view.getByText(/CONSOLEとNOW/).textContent).toContain('時刻予約とServiceの実行は未対応');
  const input = view.getByLabelText('機能属性 TimerOption') as HTMLInputElement;
  expect(input.value).toBe('LIST(08:00');
  expect(input.getAttribute('aria-invalid')).toBe('true');
  fireEvent.change(input, { target: { value: 'NOW' } });
  expect(change.mock.lastCall?.[0].attributes.TimerOption).toBe('NOW');
  view.rerender(
    <FunctionAttributeEditor
      fn={{ ...fn, attributes: { TimerOption: 'NOW' } }}
      onChange={change}
    />,
  );
  expect(input.value).toBe('NOW');
  expect(input.hasAttribute('aria-invalid')).toBe(false);
});

test('signed fractional paragraph spacing is a typed number, while a leading-plus native literal remains visible', () => {
  const change = vi.fn();
  const view = render(
    <FunctionAttributeControl
      name="SpacingAfter"
      value="-18.5"
      label="Spacing"
      onChange={change}
    />,
  );
  const input = view.getByLabelText('Spacing') as HTMLInputElement;
  expect(input.type).toBe('number');
  expect(input.value).toBe('-18.5');
  view.rerender(
    <FunctionAttributeControl
      name="SpacingAfter"
      value="+18.5"
      label="Spacing"
      onChange={change}
    />,
  );
  expect(input.type).toBe('text');
  expect(input.value).toBe('+18.5');
  expect(input.hasAttribute('aria-invalid')).toBe(false);
});
