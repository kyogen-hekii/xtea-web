import { useState } from 'react';
import {
  applyDefinitionNameReplacement,
  previewDefinitionNameReplacement,
  type NameReplacementPreview,
  type ModelDocument,
} from '@xtea/model';

/** One confirmation updates the unsaved draft; saving and applying remain separate Studio actions. */
export function DefinitionNameReplace({
  document,
  externalRevision,
  busy,
  onChange,
}: {
  document: ModelDocument;
  externalRevision: number;
  busy: boolean;
  onChange: (document: ModelDocument) => void;
}) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [pending, setPending] = useState<{
    preview: NameReplacementPreview;
    revision: number;
    source: ModelDocument;
  }>();
  const valid =
    pending &&
    pending.revision === externalRevision &&
    pending.source === document &&
    pending.preview.documentId === document.id &&
    pending.preview.snapshot === JSON.stringify(document) &&
    pending.preview.query === query &&
    pending.preview.replacement === replacement;
  return (
    <section className="modeler-text-search" aria-label="実行定義の名前を置換">
      <h3>名前の置換（下書きのみ）</h3>
      <p className="muted">
        現在の実行定義のシステム名・サブシステム名・機能名・メニュー名だけを、大文字小文字を区別せず文字列として置換します。ID・スクリプト・SQL・URL・他の属性・元のXML・他の定義は変更しません。保存と実行への適用は別操作です。
      </p>
      <label>
        検索文字列
        <input
          aria-label="名前置換の検索文字列"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setPending(undefined);
          }}
        />
      </label>
      <label>
        置換文字列
        <input
          aria-label="名前置換の置換文字列"
          value={replacement}
          onChange={(event) => {
            setReplacement(event.target.value);
            setPending(undefined);
          }}
        />
      </label>
      <div className="definition-tools">
        <button
          type="button"
          className="button secondary small"
          disabled={busy || !query}
          onClick={() => {
            const preview = previewDefinitionNameReplacement(document, query, replacement);
            setPending(
              preview ? { preview, revision: externalRevision, source: document } : undefined,
            );
          }}
        >
          名前の置換をプレビュー
        </button>
        {pending && (
          <button
            type="button"
            className="button secondary small"
            onClick={() => setPending(undefined)}
          >
            置換をキャンセル
          </button>
        )}
      </div>
      {pending && !valid && (
        <p role="status">下書きまたは検索条件が変わりました。プレビューをやり直してください。</p>
      )}
      {valid && (
        <>
          <p role="status">
            {pending.preview.changes.length
              ? `${pending.preview.changes.length} 件の名前・${pending.preview.changes.reduce((sum, row) => sum + row.occurrences, 0)} 箇所をプレビュー中（未変更）`
              : '一致なし（下書きは変更していません）'}
          </p>
          {!!pending.preview.changes.length && (
            <>
              <ol aria-label="名前置換のプレビュー">
                {pending.preview.changes.map((row) => (
                  <li key={`${row.owner.kind}:${row.owner.id}`}>
                    <strong>
                      {
                        (
                          {
                            system: 'システム',
                            subsystem: 'サブシステム',
                            function: '機能',
                            menu: 'メニュー',
                          } as const
                        )[row.owner.kind]
                      }{' '}
                      {row.owner.id}
                    </strong>{' '}
                    ({row.occurrences} 箇所)
                    <div>
                      前: <code>{row.before}</code>
                    </div>
                    <div>
                      後: <code>{row.after}</code>
                    </div>
                  </li>
                ))}
              </ol>
              <button
                type="button"
                className="button secondary small"
                disabled={busy}
                onClick={() => {
                  if (busy) return;
                  const next = applyDefinitionNameReplacement(
                    document,
                    pending.preview,
                    query,
                    replacement,
                  );
                  setPending(undefined);
                  if (next) onChange(next);
                }}
              >
                プレビューした名前を下書きに反映
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
