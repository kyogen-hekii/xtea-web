import { useLayoutEffect, useRef, useState } from 'react';
import type { ModelDocument } from '@xtea/model';
import { trackedFetch } from './activity';
import { errorMessage } from './api';
import { LiveStatus, Modal, Notice } from './components';
import { encodeFile } from './ImportProject';

export function MaintenanceExchange({
  project,
  definition,
  disabled,
}: {
  project: string;
  definition: ModelDocument;
  disabled: boolean;
}) {
  const [selection, setSelection] = useState('');
  const [format, setFormat] = useState<'tsv' | 'xlsx'>('tsv');
  const [charset, setCharset] = useState('');
  const [dialect, setDialect] = useState<'quoted' | 'raw'>('quoted');
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const picker = useRef<HTMLInputElement>(null);
  const returnToPicker = useRef(false);
  useLayoutEffect(() => {
    if (file || busy || !returnToPicker.current) return;
    returnToPicker.current = false;
    picker.current?.focus();
  }, [busy, file]);
  function closeImport() {
    returnToPicker.current = true;
    setFile(undefined);
  }
  const table = definition.tables.find((t) => t.id === selection)?.id ?? '';
  const options = {
    document: definition.id,
    table,
    format,
    charset: format === 'tsv' ? charset : '',
    dialect: format === 'tsv' ? dialect : 'quoted',
  };
  const endpoint = `/api/projects/${encodeURIComponent(project)}/maintenance/exchange`;
  async function exchange(input?: File) {
    setBusy(true);
    setError('');
    setResult('');
    try {
      if (input && input.size > 8 * 1024 * 1024) throw new Error('交換ファイルは8MiB以内です。');
      const response = input
        ? await trackedFetch(endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...options, confirmed: true, base64: await encodeFile(input) }),
          })
        : await trackedFetch(endpoint + '?' + new URLSearchParams(options).toString());
      if (!response.ok) {
        const value = await response.json();
        throw new Error(
          typeof value.error === 'string' ? value.error : 'データ交換に失敗しました。',
        );
      }
      if (input) {
        const { rows, changed } = (await response.json()) as { rows: number; changed: number };
        setResult(`${rows}行を確認し、${changed}件を確定しました。`);
        closeImport();
      } else {
        const url = URL.createObjectURL(await response.blob());
        const link = document.createElement('a');
        link.href = url;
        link.download = `maintenance.${format}`;
        link.click();
        setResult('交換ファイルのダウンロードを開始しました。');
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <details>
      <summary>データ保守・ファイル交換</summary>
      <fieldset disabled={disabled || busy}>
        <legend>テーブルのTSV・Excel交換</legend>
        <p>
          DBに適用済みの主DBテーブルが対象です。全行を出力します。取り込みは主キーで追加・更新し、失敗時は全件取り消します。更新時にファイルにない項目は維持します。
        </p>
        <p>
          仮想項目・バイナリ項目・排他制御項目は交換しません。ドライバーの業務ルールは実行しません。
        </p>
        <label>
          交換テーブル
          <select
            value={table}
            onChange={(e) => {
              setSelection(e.target.value);
              setError('');
              setResult('');
            }}
          >
            <option value="">テーブルを選択</option>
            {definition.tables.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id} / {t.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          交換形式
          <select
            value={format}
            onChange={(e) => setFormat(e.target.value === 'xlsx' ? 'xlsx' : 'tsv')}
          >
            <option value="tsv">TSV</option>
            <option value="xlsx">Excel (.xlsx)</option>
          </select>
        </label>
        {format === 'tsv' && (
          <>
            <label>
              TSVの形式
              <select
                value={dialect}
                onChange={(e) => setDialect(e.target.value === 'raw' ? 'raw' : 'quoted')}
              >
                <option value="quoted">引用TSV（型を保持）</option>
                <option value="raw">旧Editor互換（引用なし）</option>
              </select>
            </label>
            <p>
              {dialect === 'raw'
                ? '引用符とバックスラッシュは文字のまま読み込みます。新規行の未指定項目は旧Editorの型別初期値（数値0・文字は空・日時NULL）を使い、同じキーはファイル順に反映します。NULL、タブ、改行を含む値は旧形式で出力できません。'
                : '見出しは項目IDまたは名称です。NULLは引用しない \\N、タブ・改行を含む値は引用符で囲みます。'}
            </p>
          </>
        )}
        {format === 'tsv' && (
          <label>
            文字コード
            <select value={charset} onChange={(e) => setCharset(e.target.value)}>
              <option value="">自動判定（出力はUTF-8）</option>
              {['UTF-8', 'UTF-16', 'EUC-JP', 'Shift_JIS', 'ISO-2022-JP'].map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
        )}
        <button
          type="button"
          className="button secondary"
          disabled={!table}
          onClick={() => void exchange()}
        >
          交換ファイルを出力
        </button>
        <label>
          交換ファイルを選択
          <input
            ref={picker}
            type="file"
            disabled={!table}
            accept={format === 'tsv' ? '.tsv,.txt' : '.xlsx'}
            onChange={(e) => {
              setFile(e.target.files?.[0]);
              setError('');
              setResult('');
              e.currentTarget.value = '';
            }}
          />
        </label>
        {!file && <LiveStatus message={busy ? '交換ファイルを出力しています…' : ''} />}
        {result && <p role="status">{result}</p>}
        {!file && error && <Notice>{error}</Notice>}
      </fieldset>
      {file && (
        <Modal title="データ取り込みの確認" busy={busy} onClose={closeImport}>
          <p>
            {file.name} → {table}。この操作はデータベースへ直接確定します。
          </p>
          {error && <Notice>{error}</Notice>}
          <button
            type="button"
            className="button secondary"
            data-modal-initial-focus
            disabled={busy}
            onClick={closeImport}
          >
            取り消す
          </button>
          <button
            type="button"
            className="button primary"
            disabled={busy || disabled}
            onClick={() => void exchange(file)}
          >
            取り込みを確定
          </button>
        </Modal>
      )}
    </details>
  );
}
