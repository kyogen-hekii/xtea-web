import { useState } from 'react';
import type { HeaderTreeAction, HeaderTreeNode, HeaderTreeView } from '@xtea/model';

type Navigation = (action: HeaderTreeAction, source: string) => void;

export function ExecutionHeaderTree({
  tree,
  navigate,
  busy,
}: {
  tree: HeaderTreeView;
  navigate: Navigation;
  busy: boolean;
}) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set());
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
              disabled={busy}
              onClick={() => navigate('headerTreeSelect', node.id)}
            >
              {node.label}
            </button>
          </>
        ) : (
          <span>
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
