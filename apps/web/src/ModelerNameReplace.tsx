import { useState } from 'react';
import {
  applyModelerNameReplacement,
  previewModelerNameReplacement,
  type ModelerNamePreview,
  type ModelDocument,
} from '@xtea/model';

export function ModelerNameReplace({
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
    preview: ModelerNamePreview;
    revision: number;
    source: ModelDocument;
    projectRoute: string;
  }>();
  const [error, setError] = useState(false);
  const valid =
    pending &&
    pending.revision === externalRevision &&
    pending.source === document &&
    pending.projectRoute === window.location.hash.split('/').slice(0, 3).join('/') &&
    pending.preview.documentId === document.id &&
    pending.preview.snapshot === JSON.stringify(document) &&
    pending.preview.query === query &&
    pending.preview.replacement === replacement;
  return (
    <section className="modeler-text-search" aria-label="モデルのテーブル・項目名を置換">
      <h3>テーブル・項目名の置換（下書きのみ）</h3>
      <p className="muted">
        現在のモデルのテーブル名・項目名だけを、大文字小文字を区別せず文字列として置換します。ID・参照・説明・共有データタイプ・元のXML・他の定義は変更しません。保存は別操作です。DBへの適用は行いません。
      </p>
      <label>
        検索文字列
        <input
          aria-label="モデル名置換の検索文字列"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPending(undefined);
            setError(false);
          }}
        />
      </label>
      <label>
        置換文字列
        <input
          aria-label="モデル名置換の置換文字列"
          value={replacement}
          onChange={(e) => {
            setReplacement(e.target.value);
            setPending(undefined);
            setError(false);
          }}
        />
      </label>
      <div className="definition-tools">
        <button
          type="button"
          className="button secondary small"
          disabled={busy || !query}
          onClick={() => {
            const preview = previewModelerNameReplacement(document, query, replacement);
            setPending(
              preview
                ? {
                    preview,
                    source: document,
                    revision: externalRevision,
                    projectRoute: window.location.hash.split('/').slice(0, 3).join('/'),
                  }
                : undefined,
            );
            setError(!preview);
          }}
        >
          モデル名の置換をプレビュー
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
      {error && (
        <p role="alert">
          名前が空白のみ・240文字超になるか、対象IDが重複しています。条件を変更してください。
        </p>
      )}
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
              <ol aria-label="モデル名置換のプレビュー">
                {pending.preview.changes.map((row) => (
                  <li key={JSON.stringify(row.owner)}>
                    <strong>
                      {row.owner.kind === 'table' ? 'テーブル' : '項目'}{' '}
                      {row.owner.kind === 'field' ? row.owner.tableId + ' / ' : ''}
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
                  if (
                    busy ||
                    !valid ||
                    pending.projectRoute !== window.location.hash.split('/').slice(0, 3).join('/')
                  )
                    return;
                  const next = applyModelerNameReplacement(
                    document,
                    pending.preview,
                    query,
                    replacement,
                  );
                  setPending(undefined);
                  if (next) onChange(next);
                }}
              >
                プレビューしたモデル名を下書きに反映
              </button>
            </>
          )}
        </>
      )}
    </section>
  );
}
