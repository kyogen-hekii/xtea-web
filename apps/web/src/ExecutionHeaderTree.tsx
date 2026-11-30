import { useContext, useEffect, useState } from 'react';
import {
  resolveAsset,
  type HeaderTreeAction,
  type HeaderTreeNode,
  type HeaderTreeView,
} from '@xtea/model';
import { trackedFetch } from './activity';
import { readResponse } from './api';
import { RuntimeRenderScopeContext, useRuntimeFetch } from './RuntimeRenderScope';
import { assertRuntimeFetchActive } from './runtime-fetch';
import { LiveStatus } from './components';

type Navigation = (action: HeaderTreeAction, source: string) => void;

export function ExecutionHeaderTree({
  tree,
  navigate,
  busy,
  projectId,
  folder,
}: {
  tree: HeaderTreeView;
  navigate: Navigation;
  busy: boolean;
  projectId: string;
  folder: string;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
  const [expansion, setExpansion] = useState<{ id: string; label: string }>();
  let selectedLabel = '';
  let expansionCount: number | undefined;
  const scope = useContext(RuntimeRenderScopeContext);
  const names = new Set<string>();
  const collect = (node: HeaderTreeNode | undefined) => {
    if (!node) return;
    if (node.icon) names.add(node.icon);
    if (node.id === tree.selected) selectedLabel = node.label;
    if (node.id === expansion?.id) expansionCount = node.children?.length;
    node.children?.forEach(collect);
  };
  collect(tree.root);
  const key = JSON.stringify([...names].sort());
  const [icons, setIcons] = useState<{
    project: string;
    folder: string;
    key: string;
    urls: Record<string, string>;
  }>();
  useEffect(() => {
    const references = JSON.parse(key) as string[];
    if (scope.role === 'runtime' || !references.length) return;
    const urls = Object.create(null) as Record<string, string>;
    let current = true;
    const base = '/api/projects/' + encodeURIComponent(projectId) + '/assets';
    void (async () => {
      const inventory = (await readResponse(await trackedFetch(base))) as {
        assets: { path: string; kind: string; mime: string }[];
      };
      for (const name of references) {
        if (!current) return;
        try {
          const resolved = resolveAsset(name, inventory.assets, folder);
          if (resolved.status !== 'resolved') continue;
          const asset = inventory.assets.find(({ path }) => path === resolved.path);
          if (
            asset?.kind !== 'image' ||
            !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(asset.mime)
          )
            continue;
          const response = await trackedFetch(
            base + '/download?path=' + encodeURIComponent(asset.path),
          );
          if (!response.ok) continue;
          const blob = new Blob([await response.arrayBuffer()], { type: asset.mime });
          if (current) urls[name] = URL.createObjectURL(blob);
        } catch {
          /* The node reports a visible unavailable icon without hiding its text. */
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        if (current) setIcons({ project: projectId, folder, key, urls });
      });
    return () => {
      current = false;
      Object.values(urls).forEach((url) => URL.revokeObjectURL(url));
    };
  }, [projectId, folder, key, scope.role]);
  const currentIcons =
    icons?.project === projectId && icons.folder === folder && icons.key === key
      ? icons.urls
      : undefined;
  const renderIcon = (node: HeaderTreeNode) => {
    if (!node.icon) {
      // Use a local decorative fallback, not an asset reference or a runtime request.
      const glyph =
        node.status === 'cycle'
          ? '↻'
          : node.status === 'missing'
            ? '◇'
            : node.children?.length === 0
              ? '▱'
              : '▸';
      return (
        <span aria-hidden="true" className="muted" data-tree-default-icon>
          {glyph}{' '}
        </span>
      );
    }
    if (scope.role === 'runtime')
      return <ScopedTreeIcon project={projectId} run={scope.runId} node={node.id} />;
    const url = currentIcons?.[node.icon];
    return url ? (
      <TreeIcon key={url} url={url} />
    ) : currentIcons ? (
      <small>アイコン利用不可 </small>
    ) : null;
  };
  const renderNode = (node: HeaderTreeNode) => {
    const open = !collapsed.has(node.id);
    const loaded = node.children !== undefined;
    return (
      <li key={node.id}>
        {node.status === 'available' ? (
          <>
            {(!loaded || Boolean(node.children?.length) || expansion?.id === node.id) && (
              <button
                type="button"
                className="text-button"
                aria-label={
                  (loaded && !node.children?.length
                    ? '子項目なし: '
                    : loaded && open
                      ? '折りたたむ: '
                      : '展開: ') + node.label
                }
                aria-expanded={loaded && !!node.children?.length && open}
                aria-disabled={busy || (loaded && !node.children?.length) || undefined}
                data-modal-keep-focus
                onClick={() => {
                  if (busy) return;
                  if (!loaded) {
                    setExpansion({ id: node.id, label: node.label });
                    navigate('headerTreeExpand', node.id);
                  } else if (node.children?.length)
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (open) next.add(node.id);
                      else next.delete(node.id);
                      return next;
                    });
                }}
              >
                {loaded && !node.children?.length ? '—' : loaded && open ? '−' : '+'}
              </button>
            )}
            <button
              type="button"
              className="text-button"
              aria-current={node.id === tree.selected || undefined}
              aria-label={node.label}
              aria-disabled={busy || undefined}
              data-modal-keep-focus
              onClick={() => {
                if (!busy) {
                  setExpansion(undefined);
                  navigate('headerTreeSelect', node.id);
                }
              }}
            >
              {renderIcon(node)}
              {node.label}
            </button>
          </>
        ) : (
          <span>
            {renderIcon(node)}
            {node.label} — {node.status === 'cycle' ? '循環' : '見出しなし'}
          </span>
        )}
        {open && node.status === 'available' && !!node.children?.length && (
          <ul>{node.children.map(renderNode)}</ul>
        )}
      </li>
    );
  };
  if (!tree.root) return <p role="status">構成ツリーの見出しが見つかりません。</p>;
  const direction = tree.direction === 'forward' ? '正展開' : '逆展開';
  function changeDirection(next: HeaderTreeView['direction']) {
    if (busy || tree.direction === next) return;
    setExpansion(undefined);
    navigate('headerTreeDirection', next);
  }
  return (
    <nav aria-label="構成ツリー" style={{ overflowWrap: 'anywhere' }}>
      <LiveStatus
        message={
          busy
            ? '構成ツリーを更新しています…'
            : expansion && expansionCount !== undefined
              ? `${expansion.label}: 子項目 ${expansionCount} 件`
              : `${direction}${selectedLabel ? `・選択中: ${selectedLabel}` : ''}`
        }
      />
      <button
        type="button"
        className="text-button"
        aria-disabled={busy || tree.direction === 'forward'}
        aria-pressed={tree.direction === 'forward'}
        data-modal-keep-focus
        onClick={() => changeDirection('forward')}
      >
        正展開
      </button>{' '}
      <button
        type="button"
        className="text-button"
        aria-disabled={busy || tree.direction === 'reverse'}
        aria-pressed={tree.direction === 'reverse'}
        data-modal-keep-focus
        onClick={() => changeDirection('reverse')}
      >
        逆展開
      </button>
      <ul style={{ paddingInlineStart: '1rem' }}>{renderNode(tree.root)}</ul>
    </nav>
  );
}

function ScopedTreeIcon({ project, run, node }: { project: string; run?: string; node: string }) {
  const fetcher = useRuntimeFetch();
  const key = JSON.stringify([project, run, node]);
  const [result, setResult] = useState<{ key: string; url?: string }>();
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void (async () => {
      if (!run) throw Error('実行画面がありません。');
      const query = new URLSearchParams({ run, treeNode: node });
      const response = await fetcher(
        `/api/projects/${encodeURIComponent(project)}/execute/presentation/images/download?${query}`,
        { signal: controller.signal },
      );
      const mime = response.headers.get('Content-Type') ?? '';
      if (!response.ok || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime))
        throw Error('アイコンを表示できません。');
      const bytes = await response.arrayBuffer();
      assertRuntimeFetchActive(fetcher);
      if (!controller.signal.aborted) {
        url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        setResult({ key, url });
      }
    })().catch(() => {
      if (!controller.signal.aborted) setResult({ key });
    });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [project, run, node, fetcher, key]);
  if (result?.key !== key) return null;
  return result.url ? (
    <TreeIcon key={result.url} url={result.url} />
  ) : (
    <small>アイコン利用不可 </small>
  );
}

function TreeIcon({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <small>アイコン利用不可 </small>
  ) : (
    <img
      src={url}
      alt=""
      width={18}
      height={18}
      style={{ objectFit: 'contain', marginInlineEnd: 4 }}
      onError={() => setFailed(true)}
    />
  );
}
