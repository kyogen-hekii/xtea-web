import { useContext, useEffect, useState } from 'react';
import {
  resolveAsset,
  type HeaderTreeAction,
  type HeaderTreeNode,
  type HeaderTreeView,
} from '@xtea/model';
import { trackedFetch } from './activity';
import { readResponse } from './api';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';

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
  const scope = useContext(RuntimeRenderScopeContext);
  const names = new Set<string>();
  const collect = (node: HeaderTreeNode | undefined) => {
    if (node?.icon) names.add(node.icon);
    node?.children?.forEach(collect);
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
  const renderIcon = (name: string | undefined) => {
    if (!name) return null;
    if (scope.role === 'runtime') return <small>アイコン表示未対応 </small>;
    const url = currentIcons?.[name];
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
            {(!loaded || Boolean(node.children?.length)) && (
              <button
                type="button"
                className="text-button"
                aria-label={(loaded && open ? '折りたたむ: ' : '展開: ') + node.label}
                aria-expanded={loaded && open}
                disabled={busy}
                onClick={() => {
                  if (!loaded) navigate('headerTreeExpand', node.id);
                  else
                    setCollapsed((previous) => {
                      const next = new Set(previous);
                      if (open) next.add(node.id);
                      else next.delete(node.id);
                      return next;
                    });
                }}
              >
                {loaded && open ? '−' : '+'}
              </button>
            )}
            <button
              type="button"
              className="text-button"
              aria-current={node.id === tree.selected || undefined}
              aria-label={node.label}
              disabled={busy}
              onClick={() => navigate('headerTreeSelect', node.id)}
            >
              {renderIcon(node.icon)}
              {node.label}
            </button>
          </>
        ) : (
          <span>
            {renderIcon(node.icon)}
            {node.label} — {node.status === 'cycle' ? '循環' : '見出しなし'}
          </span>
        )}
        {open && node.status === 'available' && !!node.children?.length && (
          <ul>{node.children.map(renderNode)}</ul>
        )}
      </li>
    );
  };
  if (!tree.root) return <p>構成ツリーの見出しが見つかりません。</p>;
  return (
    <nav aria-label="構成ツリー" style={{ overflowWrap: 'anywhere' }}>
      <button
        type="button"
        className="text-button"
        disabled={busy || tree.direction === 'forward'}
        onClick={() => navigate('headerTreeDirection', 'forward')}
      >
        正展開
      </button>{' '}
      <button
        type="button"
        className="text-button"
        disabled={busy || tree.direction === 'reverse'}
        onClick={() => navigate('headerTreeDirection', 'reverse')}
      >
        逆展開
      </button>
      <ul style={{ paddingInlineStart: '1rem' }}>{renderNode(tree.root)}</ul>
    </nav>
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
