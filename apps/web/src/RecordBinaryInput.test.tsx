// @vitest-environment jsdom
import { useState } from 'react';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { expect, test } from 'vitest';
import { RecordBinaryInput, useBinaryReadTracker } from './RecordBinaryInput';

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
