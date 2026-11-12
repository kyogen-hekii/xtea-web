import { useEffect, useMemo, useState } from 'react';
import {
  MODELER_SQLITE_DIALECT,
  type generateModelerSqliteDdl,
  type ModelDocument,
  type ModelerDdlSettings,
} from '@xtea/model';
import { api, readResponse, errorMessage } from './api';

type Comparison = { matches: boolean; differences: string[]; tables: number };
export function ModelerSqliteDdl({
  projectId,
  document,
  settings,
  selected,
  busy,
  inputError,
}: {
  projectId: string;
  document: ModelDocument;
  settings: ModelerDdlSettings;
  selected: number[];
  busy: boolean;
  inputError?: string;
}) {
  const request = useMemo(() => ({ document, settings, selected }), [document, settings, selected]);
  const [preview, setPreview] = useState<{
    request: typeof request;
    output?: ReturnType<typeof generateModelerSqliteDdl>;
    error?: string;
  }>();
  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const output = await readResponse(
          await api.api.projects[':id'].modeler['sqlite-preview'].$post({
            param: { id: projectId },
            json: request,
          }),
        );
        if (current) setPreview({ request, output });
      } catch (error) {
        if (current) setPreview({ request, error: errorMessage(error) });
      }
    })();
    return () => {
      current = false;
    };
  }, [request, projectId]);
  const activePreview = preview?.request === request ? preview : undefined;
  const output = {
    dialect: MODELER_SQLITE_DIALECT,
    sql: '',
    diagnostics: [],
    ...activePreview?.output,
  };
  if (inputError) output.sql = '';
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<{ sql: string; comparison?: Comparison; error?: string }>();
  const [copyNotice, setCopyNotice] = useState('');
  const current = result?.sql === output.sql ? result : undefined;
  function download() {
    const url = URL.createObjectURL(
      new Blob([output.sql], { type: 'application/sql;charset=utf-8' }),
    );
    const link = window.document.createElement('a');
    link.href = url;
    link.download = 'CreateTables.sqlite.sql';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <section aria-label="SQLite DDL">
      <h3>{output.dialect}</h3>
      <p>
        SQLite型はランタイムと共通です。SQLExpression・DB固有の注釈/区切りは使いません。XKは原版どおり非一意インデックスです。他DB方言のDDLは未提供（残件:
        D2 / M1後）。
      </p>
      <p>
        適用先は毎回新しいメモリ内一時DBだけです。照合後は成功・失敗とも破棄し、プロジェクトのデータ・定義版には触れません。
      </p>
      {!activePreview && <p>SQLiteプレビューを生成中…</p>}
      {activePreview?.error && <p role="alert">{activePreview.error}</p>}
      <ul>
        {output.diagnostics.map((diagnostic, index) => (
          <li key={index} role={diagnostic.severity === 'error' ? 'alert' : undefined}>
            {diagnostic.target}: {diagnostic.message}
          </li>
        ))}
      </ul>
      {inputError && <p role="alert">未反映の編集エラーを修正してください: {inputError}</p>}
      <label>
        SQLite SQLプレビュー
        <textarea
          className="ddl-preview"
          readOnly
          rows={16}
          value={output.sql}
          spellCheck={false}
        />
      </label>
      <fieldset disabled={busy || pending || !output.sql}>
        <legend>SQLite出力と照合</legend>
        <button
          className="button secondary"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(output.sql);
              setCopyNotice('SQLite DDLをコピーしました');
            } catch {
              setCopyNotice('コピーできません。プレビューを選択してコピーしてください');
            }
          }}
        >
          SQLite DDLをコピー
        </button>
        <button className="button secondary" onClick={download}>
          SQLite SQLをダウンロード
        </button>
        <button
          className="button"
          onClick={async () => {
            const sql = output.sql;
            setPending(true);
            try {
              const comparison = await readResponse(
                await api.api.projects[':id'].modeler['sqlite-compare'].$post({
                  param: { id: projectId },
                  json: { document, settings, selected, sql },
                }),
              );
              setResult({ sql, comparison });
            } catch (error) {
              setResult({ sql, error: errorMessage(error) });
            } finally {
              setPending(false);
            }
          }}
        >
          一時SQLite DBへ適用して照合
        </button>
      </fieldset>
      {copyNotice && <p role="status">{copyNotice}</p>}
      {(pending || current?.comparison) && (
        <div role="status" aria-label="SQLite照合結果">
          {pending
            ? '一時DBで照合中…'
            : current?.comparison && (
                <>
                  <p>
                    {current.comparison.matches ? '構造一致' : '構造に差異があります'}（
                    {current.comparison.tables}テーブル）
                  </p>
                  <ul>
                    {current.comparison.differences.map((difference, index) => (
                      <li key={index}>{difference}</li>
                    ))}
                  </ul>
                </>
              )}
        </div>
      )}
      {current?.error && <p role="alert">{current.error}</p>}
    </section>
  );
}
