import { useEffect, useMemo, useRef, useState } from 'react';
import { activityTimeout } from './activity';
import {
  applyScanReplacement,
  editScanText,
  modelerScanScopes,
  previewScanReplacement,
  resolveModelerScanHit,
  scanBookmarkOwners,
  scanEntries,
  scanHits,
  type ModelDocument,
  type ScanAddress,
  type ModelerScanHit as ScanHit,
  type ModelerScanPreview as ScanPreview,
  type ScanSelection,
} from '@xtea/model';
import {
  decodeScanBookmarks,
  markMissingScanBookmarks,
  scanBookmarkKey,
  type ScanBookmarks,
} from './modeler-scan-bookmarks';
import './modeler-search.css';

type Target = { address: ScanAddress; start?: number; end?: number; matched?: string };
const addressKey = (address: ScanAddress) => JSON.stringify(address);
const ownerKey = (address: ScanAddress) => JSON.stringify([address.collection, address.ids]);
function isInput(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (!!target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]') ||
      target.isContentEditable)
  );
}
export function ModelerWholeScan({
  document,
  projectId,
  busy,
  externalRevision,
  onChange,
  selectedTableId,
  onNavigateOwner,
  editorTarget,
}: {
  document: ModelDocument;
  projectId: string;
  editorTarget: (address: ScanAddress) => (() => void) | undefined;
  busy: boolean;
  externalRevision: number;
  onChange: (next: ModelDocument) => void;
  selectedTableId?: string;
  onNavigateOwner: (address: ScanAddress) => void;
}) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [sensitive, setSensitive] = useState(false);
  const [scope, setScope] = useState<string[]>(() => [...modelerScanScopes]);
  const [selected, setSelected] = useState<string[]>([]);
  const [preview, setPreview] = useState<{
    value: ScanPreview;
    revision: number;
    source: ModelDocument;
    route: string;
  }>();
  const [target, setTarget] = useState<Target>();
  const storageKey = scanBookmarkKey(projectId, document.id);
  const [bookmarks, setBookmarks] = useState<ScanBookmarks>(() => {
    try {
      return decodeScanBookmarks(window.localStorage.getItem(storageKey));
    } catch {
      return {};
    }
  });
  const slots = Object.fromEntries(
    Object.entries(bookmarks).map(([slot, bookmark]) => [slot, bookmark?.address]),
  );
  const [storageFailed, setStorageFailed] = useState(false);
  const [active, setActive] = useState<ScanAddress>();
  const [notice, setNotice] = useState('');
  // A failed/conflicted save must not leave a confirmation usable against a
  // possibly superseded server revision, even if the local draft is unchanged.
  useEffect(() => {
    if (busy) setPreview(undefined);
  }, [busy]);
  const pendingTable = useRef<string | undefined>(undefined);
  useEffect(() => {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(bookmarks));
      setStorageFailed(false);
    } catch {
      setStorageFailed(true);
    }
  }, [bookmarks, storageKey]);
  const entries = useMemo(() => scanEntries(document), [document]);
  const hits = useMemo(
    () => scanHits(document, query, sensitive, scope),
    [document, query, sensitive, scope],
  );
  const hitKey = (hit: Pick<ScanSelection, 'address' | 'start' | 'end'>) =>
    `${addressKey(hit.address)}:${hit.start}:${hit.end}`;
  const route = () => window.location.hash.split('/').slice(0, 3).join('/');
  const valid =
    preview &&
    preview.revision === externalRevision &&
    preview.source === document &&
    preview.route === route() &&
    preview.value.snapshot === JSON.stringify(document) &&
    preview.value.query === query &&
    preview.value.replacement === replacement &&
    preview.value.sensitive === sensitive &&
    JSON.stringify(preview.value.selected.map(hitKey).sort()) ===
      JSON.stringify([...selected].sort());
  const owners = useMemo(() => scanBookmarkOwners(document), [document]);
  const relationshipLabels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { id } of document.relationships) counts.set(id, (counts.get(id) ?? 0) + 1);
    return new Map(
      document.relationships.map(({ id, sourceNodeId, from, to }) => {
        const identity = sourceNodeId ? `source:${sourceNodeId}` : id;
        const label = counts.get(id) === 1 ? id : `${id} (${from} → ${to} · ${identity})`;
        return [identity, label];
      }),
    );
  }, [document.relationships]);
  // Keep source identities in the address, not in place of the relationship's visible ID.
  const ownerPath = ({ collection, ids }: ScanAddress) =>
    (collection === 'relationships' ? relationshipLabels.get(ids[0]!) : undefined) ?? ids.join('/');
  const live = (address: ScanAddress) =>
    owners.find((owner) => ownerKey(owner) === ownerKey(address));
  const usable = (address: ScanAddress) => !!live(address);
  const slotUsable = (slot: number) => {
    const bookmark = bookmarks[slot];
    return !!bookmark && !bookmark.missing && usable(bookmark.address);
  };
  function clearSlot(slot: number) {
    setBookmarks((old) => {
      const next = { ...old };
      delete next[slot];
      return next;
    });
  }
  function toggleSlot(slot: number, address: ScanAddress) {
    if (!usable(address)) return;
    setBookmarks((old) => {
      const next = { ...old };
      const prior = old[slot];
      if (prior && !prior.missing && ownerKey(prior.address) === ownerKey(address))
        delete next[slot];
      else next[slot] = { address };
      return next;
    });
  }
  const activeEntry = (address: ScanAddress) =>
    entries.find((entry) => ownerKey(entry.address) === ownerKey(address));
  // Keep the real canvas selection connected to the picker. An internal jump
  // suppresses this one synchronization so it retains the chosen child node.
  useEffect(() => {
    if (selectedTableId && pendingTable.current === selectedTableId) {
      pendingTable.current = undefined;
      return;
    }
    pendingTable.current = undefined;
    const table = owners.find(
      (owner) => owner.collection === 'tables' && owner.ids[0] === selectedTableId,
    );
    if (table) setActive(table);
  }, [selectedTableId]); // eslint-disable-line react-hooks/exhaustive-deps
  // Tombstone deleted targets before an ID can be reused in a later draft.
  useEffect(() => {
    // An old picker selection must not silently become the newly created owner
    // when the same ID is allocated again later.
    if (active && !live(active)) setActive(undefined);
    setBookmarks((old) => markMissingScanBookmarks(old, usable));
  }, [owners, active]); // eslint-disable-line react-hooks/exhaustive-deps
  const jump = target && usable(target.address) ? editorTarget(target.address) : undefined;
  function open(address: ScanAddress, hit?: ScanHit) {
    if (
      busy ||
      !usable(address) ||
      (hit && !resolveModelerScanHit(document, query, hit, sensitive))
    ) {
      setNotice('対象は変更または削除されました。再検索してください。');
      return;
    }
    const current = live(address)!;
    setActive(current);
    setTarget({
      address: hit?.address ?? activeEntry(current)?.address ?? current,
      start: hit?.start,
      end: hit?.end,
      matched: hit?.matched,
    });
    if (
      ['tables', 'fields', 'keys', 'keyComponents', 'tableScripts', 'references'].includes(
        current.collection,
      )
    )
      pendingTable.current = current.ids[0];
    onNavigateOwner(current);
  }
  useEffect(() => {
    if (!target) return;
    const current = entries.find(
      (entry) => addressKey(entry.address) === addressKey(target.address),
    );
    if (
      !usable(target.address) ||
      (target.matched !== undefined &&
        (!current || current.text.slice(target.start, target.end) !== target.matched))
    ) {
      setTarget(undefined);
      setNotice('対象は変更または削除されました。再検索してください。');
    }
  }, [document, target]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!target) return;
    const cancel = activityTimeout(() => {
      const input = window.document.querySelector<HTMLTextAreaElement>('[data-whole-scan-editor]');
      if (
        input &&
        !busy &&
        target.start !== undefined &&
        target.end !== undefined &&
        input.value.slice(target.start, target.end) === target.matched
      ) {
        input.focus();
        input.setSelectionRange(target.start, target.end);
        input.scrollIntoView({ block: 'nearest' });
      }
    }, 30);
    return cancel;
  }, [target, busy]);
  // Shortcut handler is screen-local. Never steal keystrokes from editing or other dialogs.
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (
        busy ||
        isInput(event.target) ||
        window.document.querySelector('[role="dialog"]') ||
        !event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.repeat
      )
        return;
      if (event.key.toLowerCase() === 'f' && !event.shiftKey) {
        event.preventDefault();
        window.document.getElementById('whole-scan-query')?.focus();
        return;
      }
      // Shift changes KeyboardEvent.key into punctuation on many layouts; code
      // still identifies the physical number-row key (Ctrl+Shift+1 => Digit1).
      const digit = /^[1-9]$/.test(event.key) ? event.key : /^Digit([1-9])$/.exec(event.code)?.[1];
      if (!digit) return;
      const slot = Number(digit);
      if (event.shiftKey) {
        if (!active || !usable(active)) return;
        event.preventDefault();
        toggleSlot(slot, active);
      } else {
        const address = bookmarks[slot]?.address;
        if (!address || !slotUsable(slot)) return;
        event.preventDefault();
        open(address);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });
  const reset = () => {
    setSelected([]);
    setPreview(undefined);
  };
  return (
    <section className="modeler-text-search" aria-label="設計全体のスキャンと置換">
      <h3>設計全体のスキャン・置換</h3>
      <p className="muted">
        Ctrl+F: 検索、Ctrl+Shift+1〜9: 選択ノードのしおり切替、Ctrl+1〜9:
        ジャンプ。入力・ダイアログ・保存中は無効。しおりはプロジェクトと定義ごとにこのブラウザーに保存され、画面を離れたり再読み込みしたりしても使えます。定義や元XMLには保存されません。
      </p>
      <p className="muted">
        拡張XMLは本文と一部の説明属性を検索・置換できます。ID・参照・その他の未対応属性は原本に保持され、置換されません。
      </p>
      <label htmlFor="whole-scan-query">全体スキャンの検索文字列</label>
      <input
        id="whole-scan-query"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          reset();
        }}
      />
      <label>
        置換文字列{' '}
        <input
          aria-label="全体スキャンの置換文字列"
          value={replacement}
          onChange={(e) => {
            setReplacement(e.target.value);
            setPreview(undefined);
          }}
        />
      </label>
      <label>
        <input
          type="checkbox"
          checked={sensitive}
          onChange={(e) => {
            setSensitive(e.target.checked);
            reset();
          }}
        />{' '}
        大文字小文字を区別
      </label>
      <details>
        <summary>検索範囲（{scope.length} 種類）</summary>
        <div className="bookmark-slots">
          {modelerScanScopes.map((kind) => (
            <label key={kind}>
              <input
                type="checkbox"
                checked={scope.includes(kind)}
                onChange={(e) => {
                  setScope((old) =>
                    e.target.checked ? [...old, kind] : old.filter((item) => item !== kind),
                  );
                  reset();
                }}
              />
              {kind}
            </label>
          ))}
        </div>
      </details>
      <p aria-live="polite">
        {query ? `${hits.length} 件の一致` : '検索文字列を入力してください'}
        {notice && ` · ${notice}`}
      </p>
      {!!hits.length && (
        <>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setSelected(hits.map(hitKey));
              setPreview(undefined);
            }}
          >
            すべて選択
          </button>
          <button type="button" disabled={busy} onClick={reset}>
            選択を解除
          </button>
          <ol aria-label="全体スキャン結果" className="modeler-text-results">
            {hits.map((hit) => (
              <li key={hitKey(hit)}>
                <input
                  type="checkbox"
                  aria-label={`置換対象 ${hit.label} ${hit.address.attribute} ${hit.start + 1}`}
                  checked={selected.includes(hitKey(hit))}
                  onChange={(e) => {
                    setSelected((old) =>
                      e.target.checked
                        ? [...old, hitKey(hit)]
                        : old.filter((item) => item !== hitKey(hit)),
                    );
                    setPreview(undefined);
                  }}
                />
                <button type="button" disabled={busy} onClick={() => open(hit.address, hit)}>
                  {hit.label} · {hit.address.attribute} · {hit.start + 1}文字目{' '}
                  <span className="modeler-search-snippet">
                    {hit.text.slice(Math.max(0, hit.start - 20), hit.end + 20)}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
      <button
        type="button"
        disabled={busy || !selected.length}
        onClick={() => {
          const value = previewScanReplacement(
            document,
            query,
            replacement,
            hits
              .filter((hit) => selected.includes(hitKey(hit)))
              .map((hit) => ({
                address: hit.address,
                start: hit.start,
                end: hit.end,
                matched: hit.matched,
              })),
            sensitive,
          );
          if (value) {
            setPreview({ value, revision: externalRevision, source: document, route: route() });
            setNotice('');
          } else {
            setPreview(undefined);
            setNotice('置換後の定義を検証できませんでした。値または選択を確認してください。');
          }
        }}
      >
        選択した一致をプレビュー
      </button>
      {preview && !valid && (
        <p role="status">下書きまたは条件が変わりました。プレビューをやり直してください。</p>
      )}
      {valid && (
        <div>
          <ol aria-label="全体スキャンの置換プレビュー">
            {preview.value.changes.map((change) => (
              <li key={addressKey(change.address)}>
                {change.address.native} / {change.address.ids.join('/')} /{' '}
                {change.address.attribute} ({change.occurrences} 箇所)
                <br />
                前: <code>{change.before}</code>
                <br />
                後: <code>{change.after}</code>
              </li>
            ))}
          </ol>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              if (!valid || busy) return;
              const next = applyScanReplacement(
                document,
                preview.value,
                query,
                replacement,
                sensitive,
              );
              setPreview(undefined);
              setSelected([]);
              if (next) onChange(next);
              else setNotice('プレビューが古くなりました。');
            }}
          >
            プレビューした置換を下書きに反映
          </button>
          <button type="button" onClick={() => setPreview(undefined)}>
            キャンセル
          </button>
        </div>
      )}
      <details>
        <summary>ノード一覧・一時しおり（1〜9・このブラウザーに保存）</summary>
        <label>
          現在のノード{' '}
          <select
            aria-label="しおり対象ノード"
            value={active ? ownerKey(active) : ''}
            onChange={(e) => {
              const found = owners.find((item) => ownerKey(item) === e.target.value);
              setActive(found);
            }}
          >
            <option value="">選択してください</option>
            {owners.map((address) => (
              <option value={ownerKey(address)} key={ownerKey(address)}>
                {address.collection} / {ownerPath(address) || 'System'}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          disabled={busy || !active || !usable(active)}
          onClick={() => {
            if (active) open(active);
          }}
        >
          選択ノードを開く
        </button>
        <div className="bookmark-slots">
          {Array.from({ length: 9 }, (_, i) => i + 1).map((slot) => (
            <div className="bookmark-slot" key={slot}>
              <span>
                {slot}:{' '}
                {slots[slot]
                  ? slotUsable(slot)
                    ? `${slots[slot]!.collection} ${ownerPath(slots[slot]!)}`
                    : '削除済み'
                  : '空'}
              </span>
              <button
                type="button"
                disabled={busy || !active || !usable(active)}
                aria-label={`全体しおり${slot}を設定・解除`}
                onClick={() => {
                  if (active) toggleSlot(slot, active);
                }}
              >
                設定・解除
              </button>
              <button
                type="button"
                disabled={busy || !slotUsable(slot)}
                aria-label={`全体しおり${slot}へジャンプ`}
                onClick={() => {
                  if (slotUsable(slot)) open(slots[slot]!);
                }}
              >
                ジャンプ
              </button>
              <button
                type="button"
                disabled={busy || !slots[slot]}
                aria-label={`全体しおり${slot}を消去`}
                onClick={() => clearSlot(slot)}
              >
                消去
              </button>
            </div>
          ))}
        </div>
      </details>
      {storageFailed && <small role="status">このブラウザーにしおりを保存できません。</small>}
      {target && usable(target.address) && (
        <div className="modeler-scan-editor" role="dialog" aria-label="スキャン対象の編集">
          <h4>
            {activeEntry(target.address)?.label ??
              `${target.address.collection} / ${ownerPath(target.address) || 'System'}`}
            {activeEntry(target.address) && ` / ${target.address.attribute}`}
          </h4>
          {entries.some((entry) => ownerKey(entry.address) === ownerKey(target.address)) && (
            <label>
              編集する属性{' '}
              <select
                value={addressKey(target.address)}
                disabled={busy}
                onChange={(event) => {
                  const field = entries.find(
                    ({ address }) =>
                      addressKey(address) === event.target.value &&
                      ownerKey(address) === ownerKey(target.address),
                  );
                  if (field) {
                    setTarget({ address: field.address });
                    setNotice('');
                  }
                }}
              >
                {entries
                  .filter(({ address }) => ownerKey(address) === ownerKey(target.address))
                  .map(({ address }) => (
                    <option key={addressKey(address)} value={addressKey(address)}>
                      {address.attribute}
                    </option>
                  ))}
              </select>
            </label>
          )}
          {entries.some((entry) => addressKey(entry.address) === addressKey(target.address)) ? (
            <textarea
              data-whole-scan-editor
              aria-label="スキャン対象の本文"
              rows={5}
              disabled={busy}
              value={
                entries.find((entry) => addressKey(entry.address) === addressKey(target.address))
                  ?.text ?? ''
              }
              onChange={(e) => {
                if (busy) return;
                const next = editScanText(document, target.address, e.target.value);
                if (next) {
                  setTarget({ address: target.address });
                  onChange(next);
                } else setNotice('定義の上限または形式に合いません。');
              }}
            />
          ) : (
            <p>このノードに検索可能な本文はありません。IDと現在の要素を確認しました。</p>
          )}
          {jump && (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setTarget(undefined);
                jump();
              }}
            >
              専用の設計編集を開く
            </button>
          )}
          <button type="button" onClick={() => setTarget(undefined)}>
            編集を閉じる
          </button>
        </div>
      )}
    </section>
  );
}
