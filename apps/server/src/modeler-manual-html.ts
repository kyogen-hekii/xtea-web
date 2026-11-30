import { contentPath, type ProjectAsset } from '@xtea/model';
import { StorageError } from '@xtea/storage';
import { parse, type DefaultTreeAdapterTypes as HTML } from 'parse5';

export const escapeManualHtml = (text = '') =>
  text.replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!,
  );
const raster = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const allowed = new Set(
  'address article aside b blockquote br button caption code dd details div dl dt em fieldset figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img input label legend li main mark nav ol option p pre s section select small span strong sub summary sup table tbody td textarea tfoot th thead tr u ul'.split(
    ' ',
  ),
);
const voidTags = new Set(['br', 'hr', 'img', 'input']);
const safeAttrs = new Set(
  'id class title alt lang dir role aria-label aria-labelledby aria-describedby colspan rowspan scope width height for value type placeholder checked selected open multiple'.split(
    ' ',
  ),
);
const policy =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

/** Capture the static rendering of an attached page. No network or browser process runs on the server. */
export function bundleManualHtml(root: ProjectAsset, assets: ReadonlyMap<string, ProjectAsset>) {
  const refuse = (message: string): never => {
    throw new StorageError(`HTML ${root.path}: ${message}。公開していません。`, 422);
  };
  let budget = 5_000_000;
  let visited = 0;
  const spend = (size: number) => {
    budget -= size;
    if (budget < 0) refuse('バンドル容量が上限を超えています');
  };
  const read = (asset: ProjectAsset) => {
    const bytes = Buffer.from(asset.base64, 'base64');
    spend(bytes.length);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      return refuse('HTML/CSSはUTF-8で保存してください');
    }
  };
  const find = (value: string, base: string) => {
    const path = contentPath(value.trim(), base);
    return (path && assets.get(path)) || refuse(`添付されていないリソース: ${value.slice(0, 160)}`);
  };
  const image = (value: string, base: string) => {
    const asset = find(value, base);
    if (!raster.has(asset.mime)) refuse('未対応の画像形式: ' + asset.path);
    spend(asset.base64.length);
    return `data:${asset.mime};base64,${asset.base64}`;
  };
  const css = (value: string, base: string) => {
    if (/[<\\]|\/\*|@import\b|image-set\s*\(|expression\s*\(/i.test(value))
      refuse('未対応のCSS構文があります');
    let last = 0;
    let result = '';
    for (const match of value.matchAll(
      /\burl\s*\(\s*(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^()'"\s]+))\s*\)/gi,
    )) {
      const prefix = value.slice(last, match.index);
      if (/\burl\s*\(/i.test(prefix)) refuse('未対応のCSS URLがあります');
      result += prefix + `url("${image((match[1] ?? match[2] ?? match[3])!, base)}")`;
      last = match.index + match[0].length;
    }
    const tail = value.slice(last);
    if (/\burl\s*\(/i.test(tail)) refuse('未対応のCSS URLがあります');
    return result + tail;
  };
  function render(node: HTML.Node, depth: number): string {
    if (++visited > 16_000 || depth > 100) refuse('HTML構造が上限を超えています');
    if ('value' in node) return escapeManualHtml(node.value);
    if (!('tagName' in node))
      return 'childNodes' in node
        ? node.childNodes.map((child) => render(child, depth + 1)).join('')
        : '';
    if (node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return '';
    const tag = node.tagName;
    const get = (name: string) =>
      node.attrs.find((attr) => attr.name === name && !attr.namespace)?.value ?? '';
    const children = () => node.childNodes.map((child) => render(child, depth + 1)).join('');
    if (tag === 'link' && get('rel').toLowerCase().split(/\s+/).includes('stylesheet')) {
      const asset = find(get('href'), root.path);
      if (asset.mime !== 'text/css' || get('media'))
        refuse('未対応のスタイルシート: ' + asset.path);
      return `<style>${css(read(asset), asset.path)}</style>`;
    }
    if (tag === 'style')
      return `<style>${css(node.childNodes.map((child) => ('value' in child ? child.value : '')).join(''), root.path)}</style>`;
    if (/^(?:script|iframe|embed|object|template|meta|link|base|title)$/.test(tag)) return '';
    if (!allowed.has(tag)) return children();
    const attrs = node.attrs
      .filter((attr) => !attr.namespace && safeAttrs.has(attr.name))
      .map(({ name, value }) => `${name}="${escapeManualHtml(value)}"`);
    if (get('style')) attrs.push(`style="${escapeManualHtml(css(get('style'), root.path))}"`);
    if (['button', 'input', 'select', 'textarea', 'option'].includes(tag)) attrs.push('disabled');
    if (tag === 'img') {
      if (get('srcset')) refuse('srcsetは単一のsrcに置き換えてください');
      attrs.push(`src="${image(get('src'), root.path)}"`);
    }
    return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${voidTags.has(tag) ? '' : children() + `</${tag}>`}`;
  }
  const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}">${render(parse(read(root)), 0)}`;
  if (Buffer.byteLength(html) > 5_000_000) refuse('バンドル容量が上限を超えています');
  return html;
}
