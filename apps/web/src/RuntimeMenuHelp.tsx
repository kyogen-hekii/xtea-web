import { useContext, useEffect, useState } from 'react';
import { safeMenuHelpUrl, type AssetResolution } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage, readResponse } from './api';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { ScopedRuntimeMenuHelp } from './ScopedRuntimeMenuHelp';

export type RuntimeHelpMenu = {
  name: string;
  url?: string;
  projectId?: string;
  menuId?: string;
  help?: { kind: 'external'; url: string } | { kind: 'project' } | { kind: 'blocked' };
};

/** Session.browseHelp uses the selected menu, never an inferred function URL.
 * I07 authorizes project-relative references. Its delivery policy is an inert
 * download, NOT same-origin HTML rendering or arbitrary host-file navigation. */
export function RuntimeMenuHelp(props: { menu?: RuntimeHelpMenu; runtime?: boolean }) {
  const scope = useContext(RuntimeRenderScopeContext);
  return scope.role === 'runtime' ? (
    <ScopedRuntimeMenuHelp {...props} />
  ) : (
    <OwnerRuntimeMenuHelp {...props} />
  );
}

function OwnerRuntimeMenuHelp({
  menu,
  runtime = false,
}: {
  menu?: RuntimeHelpMenu;
  runtime?: boolean;
}) {
  const remote = menu?.url && safeMenuHelpUrl(menu.url);
  const projectId = menu?.projectId;
  const reference = menu?.url ?? '';
  const key = JSON.stringify([projectId, reference]);
  const [resolved, setResolved] = useState<{ key: string; result: AssetResolution }>();
  useEffect(() => {
    if (!reference || remote || !projectId) return;
    const controller = new AbortController();
    void trackedFetch(
      `/api/projects/${encodeURIComponent(projectId)}/assets/resolve?reference=${encodeURIComponent(reference)}`,
      { signal: controller.signal },
    )
      .then(readResponse)
      .then((result: AssetResolution) => {
        if (!controller.signal.aborted) setResolved({ key, result });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setResolved({ key, result: { status: 'blocked', reason: errorMessage(error) } });
      });
    return () => controller.abort();
  }, [key, projectId, reference, remote]);
  const local = resolved?.key === key ? resolved.result : undefined;
  const download = !remote && local?.status === 'resolved';
  const href =
    remote ||
    (download
      ? `/api/projects/${encodeURIComponent(projectId!)}/assets/download?path=${encodeURIComponent(local.path)}`
      : undefined);
  const label = `${runtime ? 'F1 ' : ''}${menu?.name ?? ''} のヘルプ`;
  return href ? (
    <a
      data-runtime-help={runtime ? '' : undefined}
      className={runtime ? undefined : 'menu-help-link'}
      href={href}
      download={download || undefined}
      target={download ? undefined : '_blank'}
      rel="noopener noreferrer"
      title={
        download ? 'プロジェクト資料をダウンロード（アプリ内のHTML表示は行いません）' : undefined
      }
    >
      {label}
      {download ? '（資料をダウンロード）' : ''}
    </a>
  ) : (
    <p
      className="muted"
      data-runtime-help={runtime ? '' : undefined}
      role={reference && local && local.status !== 'resolved' ? 'alert' : undefined}
      tabIndex={-1}
    >
      {runtime ? 'F1 ' : ''}ヘルプ:{' '}
      {!reference
        ? '選択中のメニューにヘルプURLがありません。'
        : !projectId
          ? 'プロジェクト資料の参照元がありません。'
          : local && local.status !== 'resolved'
            ? local.reason
            : 'プロジェクト資料を確認しています…'}
    </p>
  );
}
