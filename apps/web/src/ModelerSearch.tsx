import { useMemo, useState } from 'react';
import './modeler-search.css';
import {
  modelerSearch,
  modelerSearchLimits,
  modelerSearchScope,
  type ModelDocument,
  type ModelerSearchMatch,
} from '@xtea/model';

export function ModelerSearch({
  document,
  onNavigate,
}: {
  document: ModelDocument;
  onNavigate: (query: string, match: ModelerSearchMatch) => void;
}) {
  const [query, setQuery] = useState('');
  const matches = useMemo(() => modelerSearch(document, query), [document, query]);
  return (
    <section className="modeler-text-search" aria-label="設計本文を検索">
      <label htmlFor="modeler-text-query">設計本文を検索（読取のみ）</label>
      <textarea
        rows={2}
        id="modeler-text-query"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="日本語・改行も検索できます"
      />
      <p className="muted">{modelerSearchScope}</p>
      <p className="muted">
        この簡易検索の範囲: {modelerSearchLimits}{' '}
        下の「設計全体のスキャン・置換」では、投影済みの本文・ノードに対して選択置換と一時しおりを使用できます。
      </p>
      {query && (
        <p role="status">
          {matches.length
            ? `${matches.length} 件の一致`
            : '一致なし（検索対象外の内容は含みません）'}
        </p>
      )}
      {matches.length > 0 && (
        <ol className="modeler-text-results" aria-label="設計本文の検索結果">
          {matches.map((match, index) => (
            <li key={`${JSON.stringify(match.owner)}:${match.attribute}:${match.start}:${index}`}>
              <button type="button" onClick={() => onNavigate(query, match)}>
                <strong>{match.label}</strong> · <code>{match.attribute}</code> · {match.start + 1}
                文字目
                <span className="modeler-search-snippet">{match.snippet}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
