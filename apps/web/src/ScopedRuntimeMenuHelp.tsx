import { useEffect, useRef, useState } from 'react';
import { safeMenuHelpUrl } from '@xtea/model';
import { errorMessage, readResponse } from './api';
import { downloadRuntimeFile } from './runtime-download';
import { assertRuntimeFetchActive } from './runtime-fetch';
import { useRuntimeFetch } from './RuntimeRenderScope';
import type { RuntimeHelpMenu } from './RuntimeMenuHelp';

type Result =
  | { kind: 'project' }
  | { kind: 'external'; url: string }
  | { kind: 'blocked'; message: string };

/** Menu ID is only a selector; the service revalidates its grant and returns no
 * owner asset path. Local help is always an inert same-tab download. */
export function ScopedRuntimeMenuHelp({
  menu,
  runtime = false,
}: {
  menu?: RuntimeHelpMenu;
  runtime?: boolean;
}) {
  const fetcher = useRuntimeFetch();
  const id = menu?.menuId,
    project = menu?.projectId,
    help = menu?.help;
  const helpKind = help?.kind;
  const helpUrl = help?.kind === 'external' ? help.url : undefined;
  const key = JSON.stringify([project, id, helpKind, helpUrl]);
  const [resolved, setResolved] = useState<{ key: string; result: Result }>();
  const [downloadError, setDownloadError] = useState('');
  const downloads = useRef<AbortController | undefined>(undefined);
  useEffect(() => {
    const controller = new AbortController();
    setDownloadError('');
    if (!project || !id || !helpKind || helpKind === 'blocked') {
      setResolved(undefined);
      return () => {
        controller.abort();
        downloads.current?.abort();
      };
    }
    const url = `/api/projects/${encodeURIComponent(project)}/execute/presentation/help?menu=${encodeURIComponent(id)}`;
    void fetcher(url, { signal: controller.signal })
      .then(readResponse)
      .then((data: unknown) => {
        assertRuntimeFetchActive(fetcher);
        if (controller.signal.aborted) return;
        if (!data || typeof data !== 'object' || !('status' in data))
          throw Error('ヘルプを確認できません。');
        if (helpKind === 'project' && data.status === 'available')
          setResolved({ key, result: { kind: 'project' } });
        else if (
          helpKind === 'external' &&
          data.status === 'external' &&
          'url' in data &&
          typeof data.url === 'string' &&
          data.url === helpUrl &&
          safeMenuHelpUrl(data.url) === data.url
        )
          setResolved({ key, result: { kind: 'external', url: data.url } });
        else
          setResolved({
            key,
            result: { kind: 'blocked', message: 'このメニューのヘルプを利用できません。' },
          });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setResolved({ key, result: { kind: 'blocked', message: errorMessage(error) } });
      });
    return () => {
      controller.abort();
      downloads.current?.abort();
    };
  }, [key, project, id, helpKind, helpUrl, fetcher]);
  const result = resolved?.key === key ? resolved.result : undefined;
  const label = `${runtime ? 'F1 ' : ''}${menu?.name ?? ''} のヘルプ`;
  if (result?.kind === 'external')
    return (
      <a
        data-runtime-help={runtime ? '' : undefined}
        className={runtime ? undefined : 'menu-help-link'}
        href={result.url}
        target="_blank"
        rel="noopener noreferrer"
      >
        {label}
      </a>
    );
  if (result?.kind === 'project' && project && id) {
    const url = `/api/projects/${encodeURIComponent(project)}/execute/presentation/help/download?menu=${encodeURIComponent(id)}`;
    return (
      <>
        <a
          data-runtime-help={runtime ? '' : undefined}
          className={runtime ? undefined : 'menu-help-link'}
          href={url}
          download
          onClick={(event) => {
            event.preventDefault();
            downloads.current?.abort();
            const controller = new AbortController();
            downloads.current = controller;
            setDownloadError('');
            void downloadRuntimeFile(url, undefined, controller.signal, fetcher).catch((error) => {
              if (!controller.signal.aborted) setDownloadError(errorMessage(error));
            });
          }}
        >
          {label}（資料をダウンロード）
        </a>
        {downloadError && <p role="alert">{downloadError}</p>}
      </>
    );
  }
  return (
    <p
      className="muted"
      data-runtime-help={runtime ? '' : undefined}
      role={result?.kind === 'blocked' ? 'alert' : undefined}
      tabIndex={-1}
    >
      {runtime ? 'F1 ' : ''}ヘルプ:{' '}
      {!help
        ? '選択中のメニューにヘルプURLがありません。'
        : !project || !id
          ? 'プロジェクト資料の参照元がありません。'
          : help.kind === 'blocked'
            ? 'このメニューのヘルプを利用できません。'
            : result?.kind === 'blocked'
              ? result.message
              : 'プロジェクト資料を確認しています…'}
    </p>
  );
}
