// @vitest-environment jsdom
import { afterEach, expect, test, vi } from 'vitest';
import { downloadRuntimeFile } from './runtime-download';

afterEach(() => {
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
