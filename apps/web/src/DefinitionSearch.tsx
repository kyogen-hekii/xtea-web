import { useMemo, useState } from 'react';
import {
  definitionSearch,
  definitionSearchLimits,
  definitionSearchScope,
  type DefinitionSearchMatch,
  type ModelDocument,
} from '@xtea/model';
import './modeler-search.css';

export function DefinitionSearch({
  document,
  area = 'editor',
  onNavigate,
  onQueryChange,
}: {
  document: ModelDocument;
  area?: 'editor' | 'tables';
  onNavigate: (query: string, match: DefinitionSearchMatch) => void;
  onQueryChange?: () => void;
}) {
  const [query, setQuery] = useState('');
  const matches = useMemo(() => definitionSearch(document, query, area), [document, query, area]);
  return (
    <section className="modeler-text-search" aria-label="実行定義本文を検索">
      <label htmlFor={`definition-search-${area}`}>実行定義本文を検索（読取のみ）</label>
      <textarea
        id={`definition-search-${area}`}
        rows={2}
        value={query}
        onChange={(event) => {
          onQueryChange?.();
          setQuery(event.target.value);
        }}
        placeholder="日本語・改行も検索できます"
      />
      <p className="muted">
        {area === 'tables'
          ? '現在の実行定義のテーブルのルール名・イベント・実行段階・スクリプトのみ。'
          : definitionSearchScope}
      </p>
      <p className="muted">{definitionSearchLimits}</p>
      {query && (
        <p role="status">
          {matches.length
            ? `${matches.length} 件の一致`
            : '一致なし（検索対象外の内容は含みません）'}
        </p>
      )}
      {!!matches.length && (
        <ol className="modeler-text-results" aria-label="実行定義本文の検索結果">
          {matches.map((match, index) => (
            <li key={`${JSON.stringify(match.owner)}:${match.attribute}:${match.start}:${index}`}>
              <button type="button" onClick={() => onNavigate(query, match)}>
                <strong>{match.label}</strong> · <code>{match.attribute}</code> · {match.start + 1}
                文字目<span className="modeler-search-snippet">{match.snippet}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
