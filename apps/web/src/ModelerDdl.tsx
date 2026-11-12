import { useState } from 'react';
import {
  generateModelerDdl,
  modelerDdlSettings,
  saveModelerDdlSettings,
  type ModelDocument,
  type ModelerDdlSettings,
} from '@xtea/model';
import { Modal } from './components';
import './modeler-ddl.css';
import { ModelerSqliteDdl } from './ModelerSqliteDdl';

export function ModelerDdl({
  projectId,
  document,
  busy,
  inputError,
  onChange,
  onClose,
}: {
  projectId: string;
  document: ModelDocument;
  busy: boolean;
  /** A rejected table edit may still be visible in a control; never download stale valid DDL. */
  inputError?: string;
  onChange: (document: ModelDocument) => void;
  onClose: () => void;
}) {
  const [settings, setSettings] = useState(() => modelerDdlSettings(document));
  const [selected, setSelected] = useState(() => document.tables.map((_, i) => i));
  // Native ignoreKeyDefinitionWarnings is session-only. It never permits unsafe SQL here.
  const [hideWarnings, setHideWarnings] = useState(false);
  const [notice, setNotice] = useState('');
  const output = generateModelerDdl(document, settings, selected);
  if (inputError) {
    output.sql = '';
    output.diagnostics.unshift({
      severity: 'error',
      target: document.id,
      message: `未反映のテーブル編集エラーがあります。入力を修正してから出力してください: ${inputError}`,
    });
  }
  const diagnostics = output.diagnostics.filter((d) => !hideWarnings || d.severity === 'error');
  const update = <K extends keyof ModelerDdlSettings>(key: K, value: ModelerDdlSettings[K]) => {
    setSettings((current) => ({ ...current, [key]: value }));
    setNotice('');
  };
  function download() {
    if (!output.sql || busy) return;
    const url = URL.createObjectURL(
      new Blob([output.sql], { type: 'application/sql;charset=utf-8' }),
    );
    const link = window.document.createElement('a');
    link.href = url;
    link.download = 'CreateTables.sql';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
  return (
    <Modal title="DDLの設定と出力" onClose={onClose} busy={busy} width={1000}>
      <div className="modeler-ddl">
        <h3>{output.dialect}</h3>
        <p>
          この汎用テンプレートはプレビューとダウンロードのみです。業務DBへのDDL実行・定義の適用は行いません。SQL表現・既定値・追加パラメータは対象DBで確認してください。
        </p>
        <fieldset disabled={busy}>
          <legend>生成設定</legend>
          <div className="ddl-settings">
            <label>
              テーブルのSQL名
              <select
                value={settings.useTableName ? 'name' : 'alias'}
                onChange={(e) => update('useTableName', e.target.value === 'name')}
              >
                <option value="name">テーブル名称</option>
                <option value="alias">Alias → ID（一覧順）→ 名称</option>
              </select>
            </label>
            <label>
              <input
                type="checkbox"
                checked={settings.convertCamel}
                onChange={(e) => update('convertCamel', e.target.checked)}
              />
              Camel表記を大文字スネーク表記に変換
            </label>
            <label>
              <input
                type="checkbox"
                checked={settings.ignoreForeignKeys}
                onChange={(e) => update('ignoreForeignKeys', e.target.checked)}
              />
              外部キー制約を出力しない
            </label>
            <label>
              <input
                type="checkbox"
                checked={hideWarnings}
                onChange={(e) => setHideWarnings(e.target.checked)}
              />
              一般警告・情報を非表示（エラーは常に表示）
            </label>
            <label>
              コメント開始記号
              <input
                value={settings.commentMark}
                onChange={(e) => update('commentMark', e.target.value)}
              />
            </label>
            <label>
              ステートメント区切り
              <input
                value={settings.sectionMark}
                onChange={(e) => update('sectionMark', e.target.value)}
              />
            </label>
            <label>
              フィールド注釈
              <select
                value={settings.fieldComments}
                onChange={(e) => update('fieldComments', e.target.value)}
              >
                {settings.fieldComments && !['0', '1', '2'].includes(settings.fieldComments) && (
                  <option value={settings.fieldComments}>未対応: {settings.fieldComments}</option>
                )}
                <option value="">注釈なし（旧空欄）</option>
                <option value="0">注釈なし</option>
                <option value="1">別名項目に COMMENT（MySQL系）</option>
                <option value="2">COMMENT ON TABLE / COLUMN（PostgreSQL・Oracle系）</option>
              </select>
            </label>
            <label>
              テーブル内追加パラメータ
              <textarea
                rows={3}
                value={settings.additionalParameters}
                onChange={(e) => update('additionalParameters', e.target.value)}
              />
            </label>
          </div>
          <button
            className="button secondary"
            onClick={() => {
              onChange(saveModelerDdlSettings(document, settings));
              setNotice('DDL設定を下書きに反映しました。設計を保存すると永続化されます。');
            }}
          >
            DDL設定を下書きに反映
          </button>
        </fieldset>
        {notice && <p role="status">{notice}</p>}
        <fieldset disabled={busy}>
          <legend>出力テーブル</legend>
          <div className="toolbar">
            <button
              className="button secondary small"
              onClick={() => setSelected(document.tables.map((_, i) => i))}
            >
              すべて選択
            </button>
            <button className="button secondary small" onClick={() => setSelected([])}>
              すべて解除
            </button>
          </div>
          <div className="ddl-table-selection">
            {document.tables.map((table, index) => (
              <label key={index}>
                <input
                  type="checkbox"
                  checked={selected.includes(index)}
                  onChange={(e) =>
                    setSelected((current) =>
                      e.target.checked ? [...current, index] : current.filter((i) => i !== index),
                    )
                  }
                />
                {table.name || '名称なし'} ({table.id})
              </label>
            ))}
          </div>
        </fieldset>
        <section aria-label="DDL診断" aria-live="polite">
          <h3>診断</h3>
          {diagnostics.length ? (
            <ul>
              {diagnostics.map((d, i) => (
                <li key={i} role={d.severity === 'error' ? 'alert' : undefined}>
                  {d.severity === 'error' ? 'エラー' : d.severity === 'warning' ? '警告' : '情報'}:{' '}
                  {d.target} — {d.message}
                </li>
              ))}
            </ul>
          ) : (
            <p>表示対象の診断はありません。</p>
          )}
          {!output.sql && (
            <p>エラーを解消してから出力してください。不完全なSQLはダウンロードできません。</p>
          )}
        </section>
        <label>
          DDLプレビュー
          <textarea
            className="ddl-preview"
            readOnly
            value={output.sql}
            rows={18}
            spellCheck={false}
          />
        </label>
        <button className="button" disabled={busy || !output.sql} onClick={download}>
          SQLファイルをダウンロード
        </button>
        <ModelerSqliteDdl
          projectId={projectId}
          document={document}
          settings={settings}
          selected={selected}
          busy={busy}
          inputError={inputError}
        />
      </div>
    </Modal>
  );
}
