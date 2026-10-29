import {
  assertRuntimeFetchActive,
  awaitRuntimeOperation,
  runtimeFetch,
  runtimeFetchSignal,
} from './runtime-fetch';
import { errorMessage } from './api';

/** Shared authenticated POST delivery seam for runtime outputs (Excel/PDF). No path navigation. */
export async function downloadRuntimeFile(
  url: string,
  input: unknown,
  signal?: AbortSignal,
  fetcher: typeof fetch = runtimeFetch,
): Promise<string> {
  const lifetime = runtimeFetchSignal(fetcher);
  const combined = lifetime && signal ? AbortSignal.any([lifetime, signal]) : (lifetime ?? signal);
  const response = await fetcher(url, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json' },
    ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    signal: combined,
  });
  assertRuntimeFetchActive(fetcher);
  if (!response.ok) {
    const body = response.json().catch(() => ({}));
    const data = lifetime ? await awaitRuntimeOperation(body, combined) : await body;
    assertRuntimeFetchActive(fetcher);
    throw new Error(data.error ?? 'ファイルを出力できませんでした。');
  }
  const body = response.blob();
  const blob = lifetime ? await awaitRuntimeOperation(body, combined) : await body;
  assertRuntimeFetchActive(fetcher);
  if (combined?.aborted) throw new Error('出力を中止しました。');
  const disposition = response.headers.get('Content-Disposition') ?? '';
  let filename = /filename="([^"]+)"/i.exec(disposition)?.[1] ?? 'Output.xlsx';
  try {
    filename = decodeURIComponent(/filename\*=UTF-8''([^;]+)/i.exec(disposition)?.[1] ?? filename);
  } catch (cause) {
    throw new Error('出力ファイル名が不正です: ' + errorMessage(cause));
  }
  // eslint-disable-next-line no-control-regex -- reject controls and separators in response filenames.
  const invalidFilename = /[\u0000-\u001f\u007f\\/:*?"<>|]/g;
  filename =
    Array.from(filename.replace(invalidFilename, '_').replace(/^\.+|[. ]+$/g, ''))
      .slice(0, 160)
      .join('') || 'output.xlsx';
  if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(filename)) filename = '_' + filename;
  const objectUrl = URL.createObjectURL(blob),
    link = document.createElement('a');
  try {
    link.href = objectUrl;
    link.download = filename;
    document.body.append(link);
    assertRuntimeFetchActive(fetcher);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  }
  return decodeURIComponent(response.headers.get('X-Xtea-Output-Warning') ?? '');
}
