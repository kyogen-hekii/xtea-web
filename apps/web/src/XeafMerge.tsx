import { useLayoutEffect, useRef, useState } from 'react';
import {
  LEGACY_FILE_LIMIT,
  previewXeafMerge,
  type ModelDocument,
  type SqlCompatibilityContext,
} from '@xtea/model';
import { api, errorMessage, readResponse } from './api';
import { encodeFile } from './ImportProject';
import { LiveStatus, Modal, Notice } from './components';

export function XeafMerge({
  project,
  document,
  context,
  disabled,
  onChange,
}: {
  project: string;
  document: ModelDocument;
  context: SqlCompatibilityContext | null;
  disabled: boolean;
  onChange: (next: ModelDocument) => void;
}) {
  const [baseline, setBaseline] = useState<ModelDocument>();
  const [file, setFile] = useState<File>();
  const [source, setSource] = useState<ModelDocument>();
  const [tables, setTables] = useState<string[]>([]);
  const [functions, setFunctions] = useState<string[]>([]);
  const [group, setGroup] = useState('');
  const [result, setResult] = useState<ReturnType<typeof previewXeafMerge>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const resultPanel = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (result) resultPanel.current?.focus();
  }, [result]);
  function close() {
    setBaseline(undefined);
    setFile(undefined);
    setSource(undefined);
    setTables([]);
    setFunctions([]);
    setGroup('');
    setResult(undefined);
    setError('');
  }
  async function load() {
    if (!file || busy || disabled) return;
    setBusy(true);
    setError('');
    try {
      if (file.size > LEGACY_FILE_LIMIT) throw new Error('ファイルは5MB以内で選んでください。');
      const data = await readResponse(
        await api.api.projects[':id'].application['xeaf-source'].$post({
          param: { id: project },
          json: { name: file.name, base64: await encodeFile(file) },
        }),
      );
      setSource(data.document);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  const stale = !!baseline && baseline !== document;
  return (
    <>
      <button
        type="button"
        className="text-button"
        disabled={disabled}
        onClick={() => setBaseline(document)}
      >
        xeafを選択マージ
      </button>
      {baseline && (
        <Modal title="xeafの選択マージ・置換" busy={busy} onClose={close}>
          <p>
            テーブルは同IDの定義にマージし、機能は子要素ごと置換します。サブシステムやDBは取り込みません。確定後も別途保存・適用が必要です。
          </p>
          {stale && <Notice>下書きが変更されました。閉じてやり直してください。</Notice>}
          {error && <Notice>{error}</Notice>}
          {!source ? (
            <>
              <label>
                マージ元xeaf
                <input
                  type="file"
                  accept=".xeaf"
                  disabled={busy || stale}
                  onChange={(event) => setFile(event.target.files?.[0])}
                />
              </label>
              <button
                type="button"
                className="button"
                disabled={!file || busy || stale || disabled}
                onClick={() => void load()}
              >
                マージ元を読み込む
              </button>
            </>
          ) : (
            <fieldset disabled={stale || disabled}>
              <legend>取り込む定義の選択</legend>
              <LiveStatus
                message={`マージ元を読み込みました。テーブル ${source.tables.length} 件、機能 ${source.functions.length} 件。`}
              />
              <label>
                マージ先サブシステム
                <select
                  value={group}
                  onChange={(event) => {
                    setGroup(event.target.value);
                    setResult(undefined);
                  }}
                >
                  <option value="">（所属なし）</option>
                  {baseline.groups.map((item, index) => (
                    <option key={index} value={item.id}>
                      {item.name} ({item.id})
                    </option>
                  ))}
                </select>
              </label>
              {(
                [
                  ['マージするテーブル', source.tables, tables, setTables],
                  ['置換する機能', source.functions, functions, setFunctions],
                ] as const
              ).map(([label, owners, ids, setIds]) => (
                <label key={label}>
                  {label}
                  <select
                    multiple
                    value={ids}
                    onChange={(event) => {
                      setIds(Array.from(event.target.selectedOptions, (item) => item.value));
                      setResult(undefined);
                    }}
                  >
                    {owners.map((owner, index) => (
                      <option key={index} value={owner.id}>
                        {owner.id} / {owner.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
              <button
                type="button"
                className="button"
                disabled={!tables.length && !functions.length}
                onClick={() =>
                  setResult(
                    previewXeafMerge(baseline, source, { tables, functions, group }, context),
                  )
                }
              >
                マージ差分を確認
              </button>
            </fieldset>
          )}
          {result && (
            <section ref={resultPanel} tabIndex={-1} aria-label="マージ差分">
              <p>
                {result.changes.length} 件の差分・{result.diagnostics.length} 件の診断
              </p>
              {result.diagnostics.map((item, index) => (
                <p className="field-error" key={index}>
                  {item}
                </p>
              ))}
              {result.changes.map((change) => (
                <details key={change.path}>
                  <summary>{change.path}</summary>
                  <p>変更前</p>
                  <pre>{change.before}</pre>
                  <p>変更後</p>
                  <pre>{change.after}</pre>
                </details>
              ))}
            </section>
          )}
          <div className="modal-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={close}>
              マージを取消
            </button>
            <button
              type="button"
              className="button primary"
              disabled={!result?.document || !result.changes.length || stale || disabled}
              onClick={() => {
                if (!stale && !disabled && result?.document) {
                  onChange(result.document);
                  close();
                }
              }}
            >
              マージを下書きに反映
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}
