// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { downloadRuntimeFile } from './runtime-download';
import { bindRuntimeFetch, setRuntimeLifetime } from './runtime-fetch';

afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  setRuntimeLifetime(undefined);
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  document.body.replaceChildren();
});
function mockDelivery(response: Response) {
  const fetch = vi.fn().mockResolvedValue(response),
    createObjectURL = vi.fn(() => 'blob:generated'),
    revokeObjectURL = vi.fn();
  vi.stubGlobal('fetch', fetch);
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  return { fetch, createObjectURL, revokeObjectURL };
}
test('authenticated POST downloads server bytes/name, reports warnings, removes anchors and revokes blob URLs', async () => {
  vi.useFakeTimers();
  const mocks = mockDelivery(
    new Response('PK workbook bytes', {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': "attachment; filename*=UTF-8''%E6%97%A5%E6%9C%AC%E8%AA%9E.xlsx",
        'X-Xtea-Output-Warning': encodeURIComponent('正確な文字列'),
      },
    }),
  );
  let clicked = '';
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked = this.download;
    expect(this.href).toBe('blob:generated');
  });
  const controller = new AbortController();
  expect(
    await downloadRuntimeFile('/owned/output/excel', { stepId: 'step' }, controller.signal),
  ).toBe('正確な文字列');
  expect(mocks.fetch).toHaveBeenCalledWith(
    '/owned/output/excel',
    expect.objectContaining({
      method: 'POST',
      signal: controller.signal,
      body: '{"stepId":"step"}',
    }),
  );
  expect(clicked).toBe('日本語.xlsx');
  expect(document.querySelector('a')).toBeNull();
  await vi.runAllTimersAsync();
  expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:generated');
});
test('a runtime download body cannot be delivered after logout, even if its body ignores abort', async () => {
  vi.stubGlobal('navigator', {
    locks: { request: vi.fn(async (_name, _options, callback) => callback({})) },
  });
  const NativeURL = URL;
  const create = vi.fn(() => 'blob:late');
  vi.stubGlobal(
    'URL',
    class extends NativeURL {
      static createObjectURL = create;
      static revokeObjectURL = vi.fn();
    },
  );
  let release!: (blob: Blob) => void;
  let entered!: () => void;
  const seen = new Promise<void>((resolve) => (entered = resolve));
  const response = new Response('PDF', { headers: { 'content-type': 'application/pdf' } });
  vi.spyOn(response, 'blob').mockImplementation(() => {
    entered();
    return new Promise<Blob>((resolve) => (release = resolve));
  });
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(async () => response),
  );
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click');
  setRuntimeLifetime('A'.repeat(22));
  const pending = downloadRuntimeFile(
    '/api/projects/project/execute/runs/run/presentation/outputs/output',
    undefined,
    undefined,
    bindRuntimeFetch('A'.repeat(22)),
  );
  const refused = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await seen;
  setRuntimeLifetime(undefined);
  setRuntimeLifetime('B'.repeat(22));
  await refused;
  release(new Blob(['late']));
  await Promise.resolve();
  expect(create).not.toHaveBeenCalled();
  expect(click).not.toHaveBeenCalled();
});

test('server failure or cancellation produces no artifact; failed click still cleans its URL', async () => {
  const mocks = mockDelivery(new Response(JSON.stringify({ error: '出力失敗' }), { status: 422 }));
  await expect(downloadRuntimeFile('/output', {})).rejects.toThrow('出力失敗');
  expect(mocks.createObjectURL).not.toHaveBeenCalled();
  mocks.fetch.mockResolvedValue(new Response('PK'));
  const controller = new AbortController();
  controller.abort();
  await expect(downloadRuntimeFile('/output', {}, controller.signal)).rejects.toThrow('中止');
  expect(mocks.createObjectURL).not.toHaveBeenCalled();
  mocks.fetch.mockResolvedValue(new Response('PK'));
  vi.useFakeTimers();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
    throw new Error('blocked');
  });
  await expect(downloadRuntimeFile('/output', {})).rejects.toThrow('blocked');
  expect(document.querySelector('a')).toBeNull();
  await vi.runAllTimersAsync();
  expect(mocks.revokeObjectURL).toHaveBeenCalledWith('blob:generated');
});
