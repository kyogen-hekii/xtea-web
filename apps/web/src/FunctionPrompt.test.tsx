// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { retainedPromptFixture } from '../../../tests/fixtures/prompt-exchange';
import { PromptButton } from './FunctionPrompt';

afterEach(cleanup);
for (const type of ['XF000', 'XF110', 'XF290', 'XF310', 'XF390'])
  test(`owning-frame prompt button accepts ${type} without list-only client validation/exchange`, () => {
    const f = retainedPromptFixture('Button');
    const target = f.doc.functions.find(
      (fn) => fn.type === (['XF290', 'XF390'].includes(type) ? 'XF000' : type),
    )!;
    target.type = type;
    const onInvoke = vi.fn();
    const read = vi.fn(() => {
      throw Error('client exchange is forbidden');
    });
    const onApply = vi.fn();
    const view = render(
      <PromptButton
        id="project"
        document={f.doc}
        caption="Field"
        options={`PROMPT_CALL(${target.id}),PROMPT_CALL_TO_PUT(Button_PROJECT.TITLE),PROMPT_CALL_TO_PUT_TO(INPUT)`}
        read={read}
        onApply={onApply}
        onInvoke={onInvoke}
      />,
    );
    const button = view.getByRole('button', { name: 'Fieldを検索して選択' }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(onInvoke).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
  });

test('retained unsupported output prompt remains visible and disabled', () => {
  const f = retainedPromptFixture('Unavailable');
  f.picker.type = 'XF_FUTURE';
  const view = render(
    <PromptButton
      id="project"
      document={f.doc}
      caption="Field"
      options={`PROMPT_CALL(${f.picker.id})`}
      read={() => ''}
      onApply={() => {}}
      onInvoke={() => {}}
    />,
  );
  expect((view.getByRole('button') as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByText(/XF_FUTURE/)).toBeDefined();
});
