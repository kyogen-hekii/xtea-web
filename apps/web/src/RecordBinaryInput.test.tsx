// @vitest-environment jsdom
import { useState } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { RecordBinaryInput, useBinaryReadTracker } from './RecordBinaryInput';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

for (const [type, storedBytes] of [
  ['BYTEA', false],
  ['BYTEA', true],
  ['BINARY', false],
  ['BLOB', false],
  ['VARCHAR FOR BIT DATA', false],
] as const) {
  test(`${type} (stored bytes: ${storedBytes}) uploads, downloads and clears without conflating NULL and empty bytes`, async () => {
    const onChange = vi.fn();
    const create = vi.fn((_blob: Blob) => 'blob:binary');
    const revoke = vi.fn();
    vi.stubGlobal(
      'URL',
      class extends URL {
        static createObjectURL = create;
        static revokeObjectURL = revoke;
      },
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const control = (value: string | null, disabled = false) => (
      <RecordBinaryInput
        type={type}
        storedBytes={storedBytes}
        value={value}
        typeValue="dat"
        props={{ 'aria-label': 'Payload', disabled }}
        onChange={onChange}
      />
    );
    const view = render(control(null));
    const chooser = view.getByLabelText('Payloadを選択');
    expect((view.getByLabelText('Payloadをダウンロード') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(chooser, { target: { files: [] } });
    expect(onChange).not.toHaveBeenCalled();
    for (const bytes of [new Uint8Array([0, 255, 128]), new Uint8Array()]) {
      const file = new File([bytes], 'payload.dat');
      Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.buffer });
      fireEvent.change(chooser, { target: { files: [file] } });
      const encoded = btoa(String.fromCharCode(...bytes));
      const wire = type === 'BYTEA' && !storedBytes ? btoa(encoded) : encoded;
      await waitFor(() => expect(onChange).toHaveBeenLastCalledWith(wire, 'dat'));
      view.rerender(control(wire));
      fireEvent.click(view.getByLabelText('Payloadをダウンロード'));
      expect(click).toHaveBeenCalled();
      const blob = create.mock.calls.at(-1)![0];
      expect(blob.type).toBe('application/octet-stream');
      const actual = await new Promise<ArrayBuffer>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.readAsArrayBuffer(blob);
      });
      expect(new Uint8Array(actual)).toEqual(bytes);
      expect(revoke).toHaveBeenLastCalledWith('blob:binary');
      view.rerender(control(wire, true));
      expect((chooser as HTMLInputElement).disabled).toBe(true);
      expect((view.getByLabelText('Payloadを消去') as HTMLButtonElement).disabled).toBe(true);
      expect((view.getByLabelText('Payloadをダウンロード') as HTMLButtonElement).disabled).toBe(
        false,
      );
      const calls = onChange.mock.calls.length;
      fireEvent.click(view.getByLabelText('Payloadを消去'));
      fireEvent.change(chooser, { target: { files: [file] } });
      expect(onChange).toHaveBeenCalledTimes(calls);
      fireEvent.click(view.getByLabelText('Payloadをダウンロード'));
      expect(create).toHaveBeenCalledTimes(bytes.length ? 2 : 4);
      view.rerender(control(wire));
      fireEvent.click(view.getByLabelText('Payloadを消去'));
      expect(onChange).toHaveBeenLastCalledWith(null, '');
      view.rerender(control(null));
      expect(view.getByLabelText('Payloadの状態').textContent).toBe('未設定');
    }
  });
}

test('cancel invalidates a held read immediately, re-enables selection, and cannot overwrite a newer file', async () => {
  function Draft() {
    const tracker = useBinaryReadTracker();
    const [value, setValue] = useState<string | null>(null);
    return (
      <>
        <RecordBinaryInput
          type="BLOB"
          value={value}
          props={{ 'aria-label': 'Blob' }}
          binaryReads={tracker}
          onChange={setValue}
        />
        <output aria-label="draft">{value ?? 'null'}</output>
        <output aria-label="pending">{String(tracker.pending)}</output>
        <button onClick={tracker.cancel}>Cancel read</button>
      </>
    );
  }
  const view = render(<Draft />);
  const chooser = view.getByLabelText('Blobを選択') as HTMLInputElement;
  let release!: (value: ArrayBuffer) => void;
  const held = new File(['held'], 'held.bin');
  Object.defineProperty(held, 'arrayBuffer', {
    value: () =>
      new Promise<ArrayBuffer>((resolve) => {
        release = resolve;
      }),
  });
  const latest = new File(['latest'], 'latest.bin');
  Object.defineProperty(latest, 'arrayBuffer', { value: async () => new Uint8Array([9]).buffer });
  fireEvent.change(chooser, { target: { files: [held] } });
  expect(chooser.disabled).toBe(true);
  expect(view.getByLabelText('pending').textContent).toBe('true');
  fireEvent.click(view.getByText('Cancel read'));
  expect(chooser.disabled).toBe(false);
  expect(view.getByLabelText('pending').textContent).toBe('false');
  fireEvent.change(chooser, { target: { files: [latest] } });
  await waitFor(() => expect(view.getByLabelText('draft').textContent).toBe('CQ=='));
  await act(async () => {
    release(new Uint8Array([1, 2]).buffer);
  });
  expect(view.getByLabelText('draft').textContent).toBe('CQ==');
  expect(view.getByLabelText('pending').textContent).toBe('false');
});
