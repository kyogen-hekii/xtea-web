import { useEffect, useRef, useState } from 'react';
import type { ModelDocument } from '@xtea/model';
import { activityFrame } from './activity';
import {
  clearBookmark,
  reconcileBookmarks,
  resolveBookmark,
  toggleBookmark,
  type BookmarkSlots,
} from './definition-bookmarks';
import { editorBookmarkNodes, resolveEditorBookmarkNode } from './editor-bookmark-targets';

export function bookmarkShortcutSlot(
  event: Pick<KeyboardEvent, 'code' | 'key'>,
): number | undefined {
  const key =
    /^(?:Digit|Numpad)([1-9])$/.exec(event.code)?.[1] ??
    ((!event.code || event.code === 'Unidentified') && /^[1-9]$/.test(event.key)
      ? event.key
      : undefined);
  return key === undefined ? undefined : Number(key);
}

/** Session-local, identity-based addresses. Unaddressable duplicate/empty native children are not assignable. */
export function EditorBookmarks({
  document,
  externalRevision,
  busy,
  onNavigate,
}: {
  document: ModelDocument;
  externalRevision: number;
  busy: boolean;
  onNavigate: (owner: string) => void;
}) {
  const [slots, setSlots] = useState<BookmarkSlots>({});
  const [selected, setSelected] = useState('system');
  const [feedback, setFeedback] = useState('');
  const inspector = useRef<HTMLElement>(null);
  const nodes = editorBookmarkNodes(document);
  const owners = nodes.map((node) => node.owner);
  const key = JSON.stringify(owners);
  const live = reconcileBookmarks(slots, document.id, owners);
  useEffect(() => {
    if (live !== slots) {
      setFeedback('しおりの対象が削除または曖昧になったため解除しました。');
      setSlots(live);
    }
  }, [live, slots]);
  useEffect(() => {
    setSlots({});
    setSelected('system');
    setFeedback('');
  }, [document.id, externalRevision]);
  const current = resolveEditorBookmarkNode(document, selected);
  function jump(owner: string) {
    if (busy || !resolveEditorBookmarkNode(document, owner)) return;
    setSelected(owner);
    setFeedback('');
    onNavigate(owner);
    activityFrame(() => {
      inspector.current?.focus();
      inspector.current?.scrollIntoView({ block: 'nearest' });
    });
  }
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (
        busy ||
        event.repeat ||
        event.altKey ||
        event.metaKey ||
        !event.ctrlKey ||
        bookmarkShortcutSlot(event) === undefined ||
        event.target instanceof HTMLInputElement ||
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLSelectElement ||
        (event.target instanceof HTMLElement && event.target.isContentEditable)
      )
        return;
      event.preventDefault();
      const slot = bookmarkShortcutSlot(event)!;
      if (event.shiftKey)
        setSlots((previous) => toggleBookmark(previous, slot, document.id, selected, owners));
      else {
        const target = resolveBookmark(live, slot, document.id, owners);
        if (target) jump(target);
        else setFeedback(`しおり${slot}には現在の対象がありません。`);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [busy, key, selected, live, document.id, onNavigate]);
  return (
    <section className="definition-bookmarks" aria-label="エディタの全ノードの一時しおり">
      <strong>ツリーの一時しおり（1〜9）</strong>
      <p className="muted">
        Ctrl+Shift+数字で設定・解除、Ctrl+数字で移動。入力中は無効。文書を切り替えると消去します。元ノードの識別子がなく、番号・動作・保持属性でも区別できないボタンは誤移動防止のため対象外です。
      </p>
      <label style={{ display: 'block', minWidth: 0, maxWidth: '100%' }}>
        現在のノード
        <select
          style={{
            display: 'block',
            boxSizing: 'border-box',
            width: '100%',
            minWidth: 0,
            maxWidth: '100%',
          }}
          aria-label="しおり対象ノード"
          value={current ? selected : 'system'}
          onChange={(e) => {
            setSelected(e.target.value);
            setFeedback('');
          }}
        >
          {nodes.map((node) => (
            <option key={node.owner} value={node.owner}>
              {node.owner}
            </option>
          ))}
        </select>
      </label>
      {feedback && <p role="status">{feedback}</p>}
      {current && (
        <section
          ref={inspector}
          tabIndex={-1}
          aria-label="しおりの現在の定義ノード"
          style={{ maxHeight: '12rem', overflow: 'auto', overflowWrap: 'anywhere' }}
        >
          <strong>
            {current.label}: {current.owner}
          </strong>
          <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {JSON.stringify(current.value, null, 2)}
          </pre>
        </section>
      )}
      <div className="bookmark-slots">
        {Array.from({ length: 9 }, (_, i) => i + 1).map((slot) => {
          const target = resolveBookmark(live, slot, document.id, owners);
          return (
            <div className="bookmark-slot" key={slot}>
              <span>
                {slot}: {target ?? '空'}
              </span>
              <button
                type="button"
                disabled={busy || !current}
                onClick={() =>
                  setSlots((previous) =>
                    toggleBookmark(previous, slot, document.id, selected, owners),
                  )
                }
              >
                {target === selected ? '解除' : '設定'}
              </button>
              <button
                type="button"
                disabled={busy || !target}
                onClick={() => {
                  if (target) jump(target);
                }}
              >
                ジャンプ
              </button>
              <button
                type="button"
                disabled={busy || !target}
                onClick={() => setSlots((previous) => clearBookmark(previous, slot))}
              >
                消去
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
