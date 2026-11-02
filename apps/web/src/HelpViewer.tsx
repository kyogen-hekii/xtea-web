import { useEffect, useRef, useState } from 'react';
import { safeMenuHelpUrl } from '@xtea/model';
import { errorMessage, readResponse } from './api';
import { Modal } from './components';
import { assertRuntimeFetchActive } from './runtime-fetch';
import type { RuntimeHelpMenu } from './RuntimeMenuHelp';

type Document = {
  kind: 'document';
  token: string;
  name: string;
  mime: string;
  base64: string;
  fragment?: string;
};
type Result = Document | { kind: 'external'; url: string };
export type HelpLink = { label: string; href: string };
/** Rebuild a passive subset instead of trusting uploaded markup, CSS, URLs,
 * SVG, forms, base/meta tags or event attributes. Links are explicit controls
 * in the viewer chrome: an opaque script-free frame cannot intercept clicks. */
export function passiveHelpHtml(html: string) {
  const source = new DOMParser().parseFromString(html, 'text/html');
  const output = document.implementation.createHTMLDocument('');
  const links: HelpLink[] = [];
  const images: { id: string; href: string }[] = [];
  let imageCount = 0;
  const allowed = new Set(
    'H1 H2 H3 H4 H5 H6 P DIV SPAN BR HR UL OL LI DL DT DD TABLE THEAD TBODY TFOOT TR TD TH CAPTION BLOCKQUOTE PRE CODE B STRONG I EM U S SUB SUP SMALL SECTION ARTICLE MAIN HEADER FOOTER'.split(
      ' ',
    ),
  );
  const omitted = new Set(
    'SCRIPT STYLE IFRAME OBJECT EMBED FORM INPUT BUTTON SELECT TEXTAREA SVG MATH META LINK BASE TEMPLATE NOSCRIPT'.split(
      ' ',
    ),
  );
  const copy = (node: Node, parent: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      parent.appendChild(output.createTextNode(node.textContent ?? ''));
      return;
    }
    if (!(node instanceof Element) || omitted.has(node.tagName)) return;
    if (node.tagName === 'A' && node.hasAttribute('href')) {
      links.push({
        label: node.textContent?.trim() || node.getAttribute('href')!,
        href: node.getAttribute('href')!,
      });
      const text = output.createElement('span');
      if (node.id) text.id = 'help-anchor-' + node.id;
      text.textContent = `${node.textContent || links.at(-1)!.href} [${links.length}]`;
      parent.appendChild(text);
      return;
    }
    if (node.tagName === 'IMG') {
      const image = output.createElement('img');
      image.alt = node.getAttribute('alt') || '[画像]';
      image.id = 'help-image-' + imageCount++;
      parent.appendChild(image);
      if (node.hasAttribute('src')) images.push({ id: image.id, href: node.getAttribute('src')! });
      return;
    }
    const target = allowed.has(node.tagName)
      ? output.createElement(node.tagName)
      : node.tagName === 'A'
        ? output.createElement('span')
        : parent;
    if (target !== parent) {
      const anchor =
        node.getAttribute('id') || (node.tagName === 'A' ? node.getAttribute('name') : null);
      if (anchor) (target as HTMLElement).id = 'help-anchor-' + anchor;
      parent.appendChild(target);
    }
    for (const child of node.childNodes) copy(child, target);
  };
  for (const node of source.body.childNodes) copy(node, output.body);
  return {
    html:
      "<!doctype html><meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'\"><style>body{font:16px/1.5 system-ui;padding:16px;color:#17212b;background:white}table{border-collapse:collapse}td,th{border:1px solid #aaa;padding:4px}pre{white-space:pre-wrap}img{max-width:100%}</style>" +
      output.body.innerHTML,
    links,
    images,
  };
}
function decodeHtml(base64: string) {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  const head = new TextDecoder().decode(bytes.slice(0, 2048));
  const charset = /charset\s*=\s*["']?\s*([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
  return new TextDecoder(charset).decode(bytes);
}

/** Native anchor positioning in an opaque script-free blob needs no access
 * to contentWindow/document. Its URL is retired on navigation and close. */
function HelpFrame({ html, fragment }: { html: string; fragment?: string }) {
  const [blob, setBlob] = useState<{ html: string; fragment: string; url: string }>();
  useEffect(() => {
    if (!fragment) return;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    setBlob({ html, fragment, url });
    return () => URL.revokeObjectURL(url);
  }, [html, fragment]);
  if (fragment && (blob?.html !== html || blob.fragment !== fragment))
    return <p role="status">ヘルプの位置を開いています…</p>;
  return (
    <iframe
      title="隔離されたヘルプ文書"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={fragment ? undefined : html}
      src={fragment ? blob!.url : undefined}
      onLoad={
        fragment
          ? (event) => {
              // Navigate only after the opaque document and its images have loaded.
              // Initial blob fragments can be applied before layout and lose their
              // position. Writing this controlled URL needs no guest DOM access.
              const target = blob!.url + '#' + encodeURIComponent('help-anchor-' + fragment);
              if (event.currentTarget.src !== target) event.currentTarget.src = target;
            }
          : undefined
      }
      style={{ width: '100%', height: '55vh', border: '1px solid #aaa' }}
    />
  );
}

export function HelpControl({
  menu,
  runtime = false,
  scoped = false,
  fetcher,
}: {
  menu?: RuntimeHelpMenu;
  runtime?: boolean;
  scoped?: boolean;
  fetcher: typeof fetch;
}) {
  const reference = menu?.url ?? '';
  const project = menu?.projectId;
  const id = menu?.menuId ?? '';
  const key = JSON.stringify([project, id, reference, menu?.help]);
  const [resolved, setResolved] = useState<{
    key: string;
    fetcher: typeof fetch;
    result?: Result;
    error?: string;
  }>();
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState<Result>();
  const [content, setContent] = useState<{ html: string; links: HelpLink[] }>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [externalSource, setExternalSource] = useState<{ token: string; link: string }>();
  const [launchMessage, setLaunchMessage] = useState('');
  const pendingPopup = useRef<Window | undefined>(undefined);
  const request = useRef<AbortController | undefined>(undefined);
  const reserved = useRef(false);
  const base = `/api/projects/${encodeURIComponent(project ?? '')}/execute/presentation/help/document?menu=${encodeURIComponent(id)}${scoped ? '' : '&reference=' + encodeURIComponent(reference)}`;
  const read = async (controller: AbortController, token = '', link = ''): Promise<Result> => {
    const result = await fetcher(
      base + (token ? `&token=${encodeURIComponent(token)}&link=${encodeURIComponent(link)}` : ''),
      { signal: controller.signal },
    ).then(readResponse);
    assertRuntimeFetchActive(fetcher);
    if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (result?.kind === 'external' && safeMenuHelpUrl(result.url) === result.url) {
      if (!token && scoped && (menu?.help?.kind !== 'external' || result.url !== menu.help.url))
        throw Error('このメニューのヘルプを利用できません。');
      return result;
    }
    if (
      result?.kind === 'document' &&
      typeof result.token === 'string' &&
      typeof result.base64 === 'string' &&
      typeof result.name === 'string' &&
      typeof result.mime === 'string' &&
      (result.fragment === undefined || typeof result.fragment === 'string')
    )
      return result;
    throw Error('このメニューのヘルプを利用できません。');
  };
  useEffect(() => {
    const controller = new AbortController();
    setOpen(false);
    reserved.current = false;
    setBusy(false);
    setCurrent(undefined);
    setContent(undefined);
    setExternalSource(undefined);
    setLaunchMessage('');
    setError('');
    if (project && (scoped ? id && menu?.help : reference)) {
      void read(controller)
        .then((result) => {
          if (!controller.signal.aborted) setResolved({ key, fetcher, result });
        })
        .catch((e) => {
          if (!controller.signal.aborted) setResolved({ key, fetcher, error: errorMessage(e) });
        });
    }
    return () => {
      controller.abort();
      request.current?.abort();
      pendingPopup.current?.close();
      pendingPopup.current = undefined;
    };
    // The key captures the complete selected-menu authority; fetcher captures identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, fetcher]);
  const navigate = (token = '', link = '') => {
    if (reserved.current) return;
    reserved.current = true;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpen(true);
    setBusy(true);
    setError('');
    setLaunchMessage('');
    void read(controller, token, link)
      .then(async (result) => {
        setCurrent(result);
        setExternalSource(result.kind === 'external' ? { token, link } : undefined);
        setContent(undefined);
        let rendered: typeof content;
        if (
          result.kind === 'document' &&
          /^(text\/html|application\/xhtml\+xml)$/.test(result.mime)
        ) {
          const passive = passiveHelpHtml(decodeHtml(result.base64));
          const dom = new DOMParser().parseFromString(passive.html, 'text/html');
          if (passive.images.length > 100)
            throw Error('ヘルプ画像は100件まで表示できます。資料をダウンロードしてください。');
          const problems: string[] = [];
          for (const image of passive.images) {
            try {
              const resource = await read(controller, result.token, image.href);
              if (
                resource.kind !== 'document' ||
                !/^image\/(png|jpeg|gif|webp)$/.test(resource.mime)
              )
                throw Error('許可されたラスター画像ではありません。');
              dom
                .getElementById(image.id)
                ?.setAttribute('src', `data:${resource.mime};base64,${resource.base64}`);
            } catch (e) {
              if (controller.signal.aborted) throw e;
              problems.push(errorMessage(e));
            }
          }
          rendered = {
            html: '<!doctype html>' + dom.documentElement.outerHTML,
            links: passive.links,
          };
          if (problems.length) setError('ヘルプ画像を表示できません: ' + problems.join(' / '));
        }
        if (result.kind === 'document' && result.mime === 'application/pdf') {
          const { renderHelpPdf } = await import('./help-pdf');
          rendered = await renderHelpPdf(result.base64, controller.signal);
        }
        assertRuntimeFetchActive(fetcher);
        if (controller.signal.aborted) return;
        if (
          rendered &&
          result.kind === 'document' &&
          result.fragment &&
          !new DOMParser()
            .parseFromString(rendered.html, 'text/html')
            .getElementById('help-anchor-' + result.fragment)
        )
          throw Error('ヘルプ文書に指定された位置がありません。');
        setContent(rendered);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (request.current !== controller) return;
        reserved.current = false;
        if (!controller.signal.aborted) setBusy(false);
      });
  };
  /** Reserve a blank window during the user gesture, but give it no opener or
   * destination authority. Only a fresh bound read may navigate it. Cancellation,
   * denial and identity replacement close this exact pending window. */
  const launchExternal = (token = '', link = '') => {
    if (reserved.current) return;
    reserved.current = true;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setOpen(true);
    setBusy(true);
    setError('');
    setLaunchMessage('');
    let popup: Window | null = null;
    try {
      popup = window.open('about:blank', '_blank');
      if (popup) popup.opener = null;
      pendingPopup.current = popup ?? undefined;
    } catch {
      popup?.close();
    }
    let launched = false;
    void read(controller, token, link)
      .then((fresh) => {
        assertRuntimeFetchActive(fetcher);
        if (controller.signal.aborted) throw new DOMException('Aborted', 'AbortError');
        if (fresh.kind !== 'external')
          throw Error('ヘルプの参照先が変わりました。再度開いてください。');
        setCurrent(fresh);
        setContent(undefined);
        setExternalSource({ token, link });
        if (!popup || popup.closed)
          throw Error('外部ヘルプを開けません。ポップアップの許可を確認して再試行してください。');
        // read() checks both body completion and the originating authentication
        // lifetime; no await or native href separates this check from launch.
        popup.location.replace(fresh.url);
        launched = true;
        setLaunchMessage('外部ヘルプを開きました。');
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(errorMessage(e));
      })
      .finally(() => {
        if (!launched) popup?.close();
        if (pendingPopup.current === popup) pendingPopup.current = undefined;
        if (request.current !== controller) return;
        reserved.current = false;
        if (!controller.signal.aborted) setBusy(false);
      });
  };
  const close = () => {
    reserved.current = false;
    request.current?.abort();
    pendingPopup.current?.close();
    pendingPopup.current = undefined;
    setBusy(false);
    setOpen(false);
  };
  const result = resolved?.key === key && resolved.fetcher === fetcher ? resolved : undefined;
  const label = `${runtime ? 'F1 ' : ''}${menu?.name ?? ''} のヘルプ`;
  return (
    <>
      {result?.result ? (
        <a
          href="#help"
          data-runtime-help=""
          className={runtime ? undefined : 'menu-help-link'}
          onClick={(event) => {
            event.preventDefault();
            if (result.result!.kind === 'external') launchExternal();
            else navigate();
          }}
        >
          {label}
        </a>
      ) : (
        <p
          className="muted"
          data-runtime-help=""
          tabIndex={-1}
          role={result?.error ? 'alert' : undefined}
        >
          {runtime ? 'F1 ' : ''}ヘルプ:{' '}
          {result?.error ||
            (!(scoped ? menu?.help : reference)
              ? '選択中のメニューにヘルプURLがありません。'
              : !project
                ? 'プロジェクト資料の参照元がありません。'
                : 'プロジェクト資料を確認しています…')}
        </p>
      )}
      {open && result?.result && (
        <Modal
          title={`${menu?.name ?? ''} のヘルプビューアー`}
          onClose={close}
          width={1000}
          focusResetKey={JSON.stringify([
            current?.kind === 'document' ? current.token : current?.url,
            error,
          ])}
        >
          <p>
            隔離表示（スクリプト・アプリのオリジンへのアクセスは禁止）。文書内リンクは下の一覧から開きます。文書をクリックした後はTabで操作部に戻れます。
          </p>
          <button type="button" data-modal-initial-focus onClick={close}>
            ヘルプを閉じる
          </button>
          {busy && <p role="status">ヘルプを読み込んでいます…</p>}
          {error && <p role="alert">{error}</p>}
          {launchMessage && <p role="status">{launchMessage}</p>}
          {!busy && current?.kind === 'external' && (
            <button
              type="button"
              onClick={() => launchExternal(externalSource?.token, externalSource?.link)}
            >
              外部ヘルプを開く
            </button>
          )}
          {!busy && current?.kind === 'document' && (
            <>
              <h3>{current.name}</h3>
              {content ? (
                <>
                  <HelpFrame html={content.html} fragment={current.fragment} />
                  {!!content.links.length && (
                    <nav aria-label="文書内リンク">
                      <ol>
                        {content.links.map((item, index) => (
                          <li key={index}>
                            <button
                              type="button"
                              onClick={() => navigate(current.token, item.href)}
                            >
                              {item.label}
                            </button>
                          </li>
                        ))}
                      </ol>
                    </nav>
                  )}
                  <button type="button" onClick={() => navigate()}>
                    最初のヘルプに戻る
                  </button>
                </>
              ) : (
                <p>この形式は隔離表示できません。資料をダウンロードしてください。</p>
              )}
              <a
                download={current.name}
                href={`data:application/octet-stream;base64,${current.base64}`}
              >
                資料をダウンロード
              </a>
            </>
          )}
        </Modal>
      )}
    </>
  );
}
