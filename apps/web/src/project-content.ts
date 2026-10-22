import { resolveContent, type ContentReference } from '@xtea/model';
import { trackedFetch } from './activity';
import { api, readResponse } from './api';

export async function importProjectContent(projectId: string, path: string, file: File) {
  const ref = resolveContent(path);
  if (ref.status !== 'asset' || ref.path !== path)
    throw new Error('安全な相対パスを指定してください');
  if (file.size > 1024 * 1024) throw new Error('ファイルは1MB以内です');
  const mime =
    file.type.split(';')[0] ||
    (
      {
        html: 'text/html',
        htm: 'text/html',
        css: 'text/css',
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
      } as Record<string, string>
    )[path.split('.').at(-1)?.toLowerCase() ?? ''] ||
    '';
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return readResponse(
    await api.api.projects[':id'].content.$put({
      param: { id: projectId },
      json: { path, mime, base64: btoa(binary) },
    }),
  );
}
async function asset(projectId: string, path: string) {
  return (await readResponse(
    await trackedFetch(
      `/api/projects/${encodeURIComponent(projectId)}/content?path=${encodeURIComponent(path)}`,
    ),
  )) as { path: string; mime: string; base64: string };
}
const bytesToText = (base64: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
const csp =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'none'; form-action 'none'; base-uri 'none'; navigate-to 'none'";
export type ContentPreview = { reference: ContentReference; html?: string; errors: string[] };
/** The only content loader. Every subresource is looked up by explicit project association.
 * The sandboxed frame has an opaque origin; no asset URL or credential is passed into it. */
export async function previewProjectHtml(projectId: string, name: string): Promise<ContentPreview> {
  const reference = resolveContent(name);
  if (reference.status !== 'asset')
    return {
      reference,
      errors:
        reference.status === 'external'
          ? [
              '外部URLはサンドボックス内で表示します。接続できない場合は提供元の制限を確認してください。',
            ]
          : [reference.reason],
    };
  const errors: string[] = [];
  let root;
  try {
    root = await asset(projectId, reference.path);
  } catch {
    return { reference, errors: ['関連付けられたHTMLが見つかりません: ' + reference.path] };
  }
  if (root.mime !== 'text/html')
    return { reference, errors: ['HTML形式ではありません: ' + reference.path] };
  // Install the restrictive policy before parsing any untrusted tag (even inert DOM
  // parsers may request images). A second policy is retained in the sandbox frame.
  const dom = new DOMParser().parseFromString(
    `<meta http-equiv="Content-Security-Policy" content="${csp}">` + bytesToText(root.base64),
    'text/html',
  );
  for (const link of dom.querySelectorAll('link[rel="stylesheet"]')) {
    const value = link.getAttribute('href') ?? '';
    const ref = resolveContent(value, reference.path);
    if (ref.status !== 'asset') {
      errors.push('CSSを表示できません: ' + value);
      continue;
    }
    try {
      const found = await asset(projectId, ref.path);
      const css = bytesToText(found.base64);
      if (found.mime !== 'text/css' || /url\s*\(|@import|expression\s*\(/i.test(css))
        throw new Error('unsafe');
      const style = dom.createElement('style');
      style.textContent = css;
      link.replaceWith(style);
    } catch {
      errors.push('CSSが見つからないか安全でない形式です: ' + ref.path);
    }
  }
  // Keep forms and their visible descendants for layout fidelity, but make every
  // control inert. The opaque-origin iframe also disallows forms and scripts.
  dom
    .querySelectorAll('script,iframe,frame,object,embed,meta,base,link,video,audio,source,svg,math')
    .forEach((e) => e.remove());
  for (const control of dom.querySelectorAll('input,button,textarea,select,option'))
    control.setAttribute('disabled', '');
  for (const image of dom.querySelectorAll('img')) {
    const value = image.getAttribute('src') ?? '';
    const ref = resolveContent(value, reference.path);
    image.removeAttribute('src');
    if (ref.status !== 'asset') {
      errors.push('画像を表示できません: ' + value);
      continue;
    }
    try {
      const found = await asset(projectId, ref.path);
      if (!['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(found.mime))
        throw new Error('unsupported');
      image.setAttribute('src', `data:${found.mime};base64,${found.base64}`);
    } catch {
      errors.push('画像が見つからないか形式が不正です: ' + ref.path);
    }
  }
  for (const node of dom.querySelectorAll('*')) {
    for (const attr of Array.from(node.attributes))
      if (
        /^on/i.test(attr.name) ||
        ['srcset', 'formaction', 'href', 'action', 'xlink:href'].includes(
          attr.name.toLowerCase(),
        ) ||
        (attr.name.toLowerCase() === 'src' && node.tagName !== 'IMG')
      )
        node.removeAttribute(attr.name);
    if (
      node.hasAttribute('style') &&
      /url\s*\(|@import|expression\s*\(/i.test(node.getAttribute('style')!)
    )
      node.removeAttribute('style');
  }
  // All styles stay inside the opaque frame; no network URLs or CSS imports are allowed.
  for (const style of dom.querySelectorAll('style'))
    if (/url\s*\(|@import|expression\s*\(/i.test(style.textContent ?? '')) {
      style.remove();
      errors.push('外部参照を含むCSSをブロックしました');
    }
  const policy = dom.createElement('meta');
  policy.setAttribute('http-equiv', 'Content-Security-Policy');
  policy.setAttribute('content', csp);
  dom.head.prepend(policy);
  return { reference, html: '<!doctype html>' + dom.documentElement.outerHTML, errors };
}
