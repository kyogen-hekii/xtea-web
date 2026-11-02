// @vitest-environment jsdom
import { StrictMode, useState } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { HostChooser, type HostChooserRequest, type HostChooserResult } from './HostChooser';
import { ExecutionInputDialog } from './ExecutionInputDialog';
import type { ScriptDialog } from '@xtea/model';
afterEach(cleanup);
const entries = [
  { name: 'allowed.txt', path: '/allowed/allowed.txt', directory: false, token: 'proof' },
];
test('approval uses server canonical path; errors and overlong paths leave the field unchanged', async () => {
  const selected = vi.fn();
  let fail = true;
  const request = vi.fn<HostChooserRequest>(async (input) => {
    if (!input.select) return { directory: '/allowed', entries };
    if (fail) throw Error('File changed; reopen.');
    return { selected: '/allowed/allowed.txt' };
  });
  const view = render(
    <HostChooser
      title="Choose"
      kind="file"
      size={100}
      request={request}
      onSelect={selected}
      onCancel={() => {}}
    />,
  );
  fireEvent.click(await view.findByRole('button', { name: 'allowed.txt' }));
  await view.findByRole('alert');
  expect(selected).not.toHaveBeenCalled();
  fail = false;
  fireEvent.click(view.getByRole('button', { name: 'allowed.txt' }));
  await waitFor(() => expect(selected).toHaveBeenCalledWith('/allowed/allowed.txt'));
  view.rerender(
    <HostChooser
      title="Choose"
      kind="file"
      size={10}
      request={request}
      onSelect={selected}
      onCancel={() => {}}
    />,
  );
  selected.mockClear();
  fireEvent.click(view.getByRole('button', { name: 'allowed.txt' }));
  await view.findByRole('alert');
  expect(selected).not.toHaveBeenCalled();
});
test('RV03 switches individual extension filters and all-files before selecting an allowlisted PDF', async () => {
  let filter = 1;
  const selected = vi.fn();
  const request = vi.fn<HostChooserRequest>(async (input) => {
    if (input.select) return { selected: '/allowed/report.pdf' };
    filter = input.filter ?? filter;
    const name = filter === 0 ? 'allowed.txt' : filter === 1 ? 'table.csv' : 'report.pdf';
    return {
      directory: '/allowed',
      filters: ['txt', 'csv'],
      filter,
      entries: [{ name, path: '/allowed/' + name, directory: false, token: name }],
    };
  });
  const view = render(
    <HostChooser
      title="Filter chooser"
      kind="file"
      size={100}
      request={request}
      onSelect={selected}
      onCancel={() => {}}
    />,
  );
  await view.findByRole('button', { name: 'table.csv' });
  fireEvent.change(view.getByLabelText('ファイルの種類'), { target: { value: '0' } });
  await view.findByRole('button', { name: 'allowed.txt' });
  expect(request.mock.calls.at(-1)?.[0]).toEqual({ path: '/allowed', filter: 0 });
  fireEvent.change(view.getByLabelText('ファイルの種類'), { target: { value: '-1' } });
  fireEvent.click(await view.findByRole('button', { name: 'report.pdf' }));
  await waitFor(() => expect(selected).toHaveBeenCalledWith('/allowed/report.pdf'));
});

test('cancel/unmount fences an already admitted late selection even if transport ignores abort', async () => {
  let release!: (value: HostChooserResult) => void;
  const selected = vi.fn();
  const cancel = vi.fn();
  const request = vi.fn<HostChooserRequest>(async (input) =>
    input.select
      ? new Promise<HostChooserResult>((resolve) => {
          release = resolve;
        })
      : { directory: '/allowed', entries },
  );
  const view = render(
    <HostChooser
      title="Choose"
      kind="file"
      size={100}
      request={request}
      onSelect={selected}
      onCancel={cancel}
    />,
  );
  fireEvent.click(await view.findByRole('button', { name: 'allowed.txt' }));
  fireEvent.click(view.getByRole('button', { name: '選択をキャンセル' }));
  expect(cancel).toHaveBeenCalledTimes(1);
  await act(async () => release({ selected: '/allowed/allowed.txt' }));
  expect(selected).not.toHaveBeenCalled();
  view.unmount();
});
test('StrictMode roots, directory navigation and selecting current directory', async () => {
  const selected = vi.fn();
  const request = vi.fn<HostChooserRequest>(async (input) =>
    input.select
      ? { selected: '/allowed' }
      : input.path === '/allowed'
        ? { directory: '/allowed', entries: [], token: 'dir' }
        : {
            directory: '',
            entries: [{ name: 'Allowed', path: '/allowed', directory: true, token: 'dir' }],
          },
  );
  const view = render(
    <StrictMode>
      <HostChooser
        title="Folder"
        kind="directory"
        size={100}
        request={request}
        onSelect={selected}
        onCancel={() => {}}
      />
    </StrictMode>,
  );
  fireEvent.click(await view.findByRole('button', { name: '📁 Allowed' }));
  fireEvent.click(await view.findByRole('button', { name: 'このフォルダを選択' }));
  await waitFor(() => expect(selected).toHaveBeenCalledWith('/allowed'));
});
test('input consumer cancel/Escape preserves draft, returns focus, locks parent submit and honors disabled/hidden fields', async () => {
  const reply = vi.fn();
  const change = vi.fn();
  const chooser = { kind: 'file' as const, title: 'Choose', extensions: 'txt', currentFolder: '' };
  const field = {
    key: '0',
    caption: 'File',
    type: 'ALPHA' as const,
    area: 0,
    editable: true,
    size: 100,
    decimal: 0,
    value: 'draft',
    comment: '',
    items: [],
    chooser,
  };
  const dialog = {
    kind: 'input',
    title: 'Input',
    message: '',
    options: [],
    fields: [
      field,
      { ...field, key: '1', caption: 'Locked', editable: false },
      { ...field, key: '2', caption: 'Hidden', area: -1 },
    ],
  } as ScriptDialog & { kind: 'input' };
  function Harness() {
    const [value, setValue] = useState('draft');
    return (
      <ExecutionInputDialog
        dialog={dialog}
        values={{ '0': value }}
        inputItems={{}}
        busy={false}
        error=""
        onReply={reply}
        onPrompt={() => {}}
        onChange={(key, path) => {
          change(key, path);
          setValue(String(path));
        }}
        onChooseHost={() => async () => ({ directory: '/allowed', entries })}
      />
    );
  }
  const view = render(<Harness />);
  expect(
    (view.getByRole('button', { name: 'Lockedのホストパスを選択' }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect(view.queryByRole('button', { name: 'Hiddenのホストパスを選択' })).toBeNull();
  const open = view.getByRole('button', { name: 'Fileのホストパスを選択' });
  fireEvent.click(open);
  const region = await view.findByRole('region', { name: 'Choose' });
  expect((view.getByRole('button', { name: '確定' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.keyDown(region, { key: 'Escape' });
  await waitFor(() => expect(view.queryByRole('region', { name: 'Choose' })).toBeNull());
  expect(document.activeElement).toBe(open);
  expect(change).not.toHaveBeenCalled();
  expect(reply).not.toHaveBeenCalled();
  expect((view.getByLabelText('File') as HTMLInputElement).value).toBe('draft');
});
