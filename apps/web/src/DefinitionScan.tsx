import { useEffect, useMemo, useRef, useState } from 'react';
import { requestScriptSyntax } from './script-syntax';
import { checkScanScriptSyntax } from './definition-scan-syntax';
import {
  applyDefinitionScan,
  editDefinitionScanEntry,
  definitionScanEntries,
  previewDefinitionScan,
  resolveScanHit,
  scanDefinitions,
  scanFieldDefinitions,
  type ModelDocument,
  type ScanHit,
  type ScanScope,
  type ScanPreview,
} from '@xtea/model';

/** Draft-only native-attribute scanner. Result controls edit the canonical definition, not sourceTree. */
export function DefinitionScan({
  document,
  externalRevision,
  busy,
  onChange,
  navigateOwner,
  navigateRequest,
}: {
  document: ModelDocument;
  externalRevision: number;
  busy: boolean;
  onChange: (value: ModelDocument) => void;
  navigateOwner?: string;
  navigateRequest?: number;
}) {
  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [scope, setScope] = useState<ScanScope>('all');
  const [sensitive, setSensitive] = useState(false);
  const [preview, setPreview] = useState<{ value: ScanPreview; revision: number }>();
  const [selected, setSelected] = useState<ScanHit>();
  const [selectionRequest, setSelectionRequest] = useState(0);
  const selectionFocus = useRef(true);
  const selectHit = (hit: ScanHit, focus = true) => {
    selectionFocus.current = focus;
    setSelected(hit);
    setSelectionRequest((value) => value + 1);
  };
  const [fieldId, setFieldId] = useState('');
  const [fieldName, setFieldName] = useState('');
  const [checking, setChecking] = useState(false);
  const [validation, setValidation] = useState('');
  const requestGeneration = useRef(0);
  const context = useRef({
    document,
    externalRevision,
    query,
    replacement,
    scope,
    sensitive,
    busy,
    preview,
  });
  context.current = {
    document,
    externalRevision,
    query,
    replacement,
    scope,
    sensitive,
    busy,
    preview,
  };
  useEffect(
    () => () => {
      requestGeneration.current++;
    },
    [],
  );
  async function confirmPreview() {
    if (!pending || busy || checking || !preview) return;
    const currentPreview = preview;
    const generation = ++requestGeneration.current;
    setChecking(true);
    setValidation('');
    const result = await checkScanScriptSyntax(currentPreview.value, requestScriptSyntax);
    if (generation !== requestGeneration.current) return;
    setChecking(false);
    const latest = context.current;
    if (
      latest.document !== document ||
      latest.externalRevision !== externalRevision ||
      latest.query !== query ||
      latest.replacement !== replacement ||
      latest.scope !== scope ||
      latest.sensitive !== sensitive ||
      latest.busy ||
      latest.preview !== currentPreview
    ) {
      setValidation('下書きまたは条件が変わりました。再プレビューしてください。');
      return;
    }
    if (result.status !== 'valid') {
      setValidation(result.message ?? '構文検査を完了できませんでした。');
      return;
    }
    const next = applyDefinitionScan(latest.document, currentPreview.value);
    if (next) {
      setPreview(undefined);
      onChange(next);
    } else setValidation('置換できません。定義の制約または参照を確認してください。');
  }
  useEffect(() => {
    if (!navigateOwner) return;
    const entry = definitionScanEntries(document).find((row) => row.owner === navigateOwner);
    if (entry)
      selectHit(
        {
          ...entry,
          documentId: document.id,
          snapshot: entry.text,
          start: 0,
          end: entry.text.length,
        },
        false,
      );
  }, [navigateOwner, navigateRequest]);
  const hits = useMemo(
    () => scanDefinitions(document, query, scope, sensitive),
    [document, query, scope, sensitive],
  );
  const fields = useMemo(
    () => scanFieldDefinitions(document, fieldId, fieldName),
    [document, fieldId, fieldName],
  );
  const live = selected && resolveScanHit(document, selected);
  const current =
    live &&
    definitionScanEntries(document).find(
      (row) => JSON.stringify(row.path) === JSON.stringify(selected.path),
    );
  const pending =
    preview &&
    preview.revision === externalRevision &&
    preview.value.snapshot === JSON.stringify(document) &&
    preview.value.query === query &&
    preview.value.replacement === replacement &&
    preview.value.scope === scope &&
    preview.value.sensitive === sensitive;
  function togglePreviewRow(path: string, checked: boolean) {
    setPreview((previous) => {
      if (!previous) return previous;
      const all = previewDefinitionScan(document, query, replacement, scope, sensitive).changes;
      const selected = previous.value.selectedPaths ?? all.map((row) => JSON.stringify(row.path));
      const paths = checked
        ? [...new Set([...selected, path])]
        : selected.filter((item) => item !== path);
      return {
        ...previous,
        value: {
          ...previous.value,
          selectedPaths: paths,
          changes: all.filter((row) => paths.includes(JSON.stringify(row.path))),
        },
      };
    });
  }
  function changeText(text: string) {
    if (!current || busy) return;
    const next = editDefinitionScanEntry(document, current, text);
    if (next) {
      const updated = definitionScanEntries(next).find(
        (row) => JSON.stringify(row.path) === JSON.stringify(current.path),
      );
      setSelected(
        updated
          ? { ...updated, documentId: next.id, snapshot: updated.text, start: 0, end: 0 }
          : undefined,
      );
      onChange(next);
    }
  }
  return (
    <section className="modeler-text-search" aria-label="編集定義を走査・置換">
      <h3>定義を走査・置換（下書き）</h3>
      <p className="muted">
        システム・サブシステム・メニュー・テーブル・項目・ルール・機能・画面項目・一括項目・タブ・句・明細・行追加候補・ボタン。ID
        と結合別名は変更しません。元XMLは保持し、スクリプトを実行しません。置換されたスクリプト本文はECMAScript（QuickJS）のコンパイルのみ検査します。旧方言とSQL式の構文互換は未検証です。
      </p>
      <label>
        検索文字列
        <input
          aria-label="定義走査の検索文字列"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setPreview(undefined);
            setSelected(undefined);
          }}
        />
      </label>
      <label>
        範囲
        <select
          aria-label="定義走査の範囲"
          value={scope}
          onChange={(e) => {
            setScope(e.target.value as ScanScope);
            setPreview(undefined);
          }}
        >
          <option value="all">すべて</option>
          <option value="system">システム</option>
          <option value="menu">メニュー</option>
          <option value="table">テーブル</option>
          <option value="function">機能</option>
        </select>
      </label>
      <label className="check-label">
        <input
          type="checkbox"
          checked={sensitive}
          onChange={(e) => {
            setSensitive(e.target.checked);
            setPreview(undefined);
          }}
        />
        大文字小文字を区別
      </label>
      <p role="status">{query ? `${hits.length} 箇所の一致` : '検索文字列を入力してください'}</p>
      <ol aria-label="定義走査の結果" className="modeler-text-results">
        {hits.map((hit, index) => (
          <li key={index}>
            <button type="button" disabled={busy} onClick={() => selectHit(hit)}>
              {hit.owner} · {hit.attribute} · {hit.start + 1}文字目 ·{' '}
              {hit.snapshot.slice(Math.max(0, hit.start - 16), hit.end + 16)}
            </button>
          </li>
        ))}
      </ol>
      {selected && !live && (
        <p role="status">結果は変更・削除・並べ替えられました。再検索してください。</p>
      )}
      {current && selected && (
        <label>
          選択した属性を編集（{current.owner} / {current.attribute}）
          <textarea
            aria-label="走査結果の本文"
            value={current.text}
            onChange={(e) => changeText(e.target.value)}
            ref={(node) => {
              if (node && node.dataset.scanSelection !== String(selectionRequest)) {
                node.dataset.scanSelection = String(selectionRequest);
                if (selectionFocus.current) node.focus();
                node.setSelectionRange(selected.start, selected.end);
              }
            }}
          />
        </label>
      )}
      <label>
        置換文字列
        <input
          aria-label="定義走査の置換文字列"
          value={replacement}
          onChange={(e) => {
            setReplacement(e.target.value);
            setPreview(undefined);
          }}
        />
      </label>
      <button
        type="button"
        disabled={busy || !query}
        onClick={() =>
          setPreview({
            value: previewDefinitionScan(document, query, replacement, scope, sensitive),
            revision: externalRevision,
          })
        }
      >
        置換をプレビュー
      </button>
      {preview && (
        <button type="button" onClick={() => setPreview(undefined)}>
          プレビューをキャンセル
        </button>
      )}
      {preview && !pending && (
        <p role="status">下書きまたは条件が変更されました。再プレビューしてください。</p>
      )}
      {pending && (
        <>
          <p role="status">
            {preview.value.changes.length
              ? `${preview.value.changes.length} 属性・${preview.value.changes.reduce((n, c) => n + c.occurrences, 0)} 箇所（未変更）`
              : '一致なし（未変更）'}
          </p>
          <ol aria-label="定義置換のプレビュー">
            {previewDefinitionScan(document, query, replacement, scope, sensitive).changes.map(
              (row, i) => (
                <li key={i}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`${row.owner} ${row.attribute} を置換`}
                      checked={preview.value.changes.some(
                        (change) => JSON.stringify(change.path) === JSON.stringify(row.path),
                      )}
                      onChange={(e) => togglePreviewRow(JSON.stringify(row.path), e.target.checked)}
                    />
                    {row.owner} · {row.attribute}: <code>{row.text}</code> →{' '}
                    <code>{row.after}</code>
                  </label>
                </li>
              ),
            )}
          </ol>
          {checking && <p role="status">スクリプトを実行せず構文検査しています…</p>}
          {validation && <p role="alert">{validation}</p>}
          <button
            type="button"
            disabled={busy || checking || !preview.value.changes.length}
            onClick={() => {
              void confirmPreview();
            }}
          >
            プレビューした置換を下書きに反映
          </button>
        </>
      )}
      <details>
        <summary>項目定義を ID・名前で走査</summary>
        <label>
          項目 ID（; 区切り、* は前後の部分一致）
          <input
            aria-label="項目定義のID検索"
            value={fieldId}
            onChange={(e) => setFieldId(e.target.value)}
          />
        </label>
        <label>
          項目名
          <input
            aria-label="項目定義の名前検索"
            value={fieldName}
            onChange={(e) => setFieldName(e.target.value)}
          />
        </label>
        <p role="status">{fields.length} 項目</p>
        <ol aria-label="項目定義の結果" className="modeler-text-results">
          {fields.map((field, index) => (
            <li key={index}>
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const entry = definitionScanEntries(document).find(
                    (row) =>
                      row.owner === `table:${field.tableId}/field:${field.fieldId}` &&
                      row.attribute === 'Name',
                  );
                  if (entry)
                    selectHit({
                      ...entry,
                      documentId: document.id,
                      snapshot: entry.text,
                      start: 0,
                      end: entry.text.length,
                    });
                }}
              >
                <strong>
                  {field.group} / {field.tableId} {field.tableName} /{' '}
                  {field.virtual ? `(${field.fieldId})` : field.fieldId} {field.name}
                </strong>{' '}
                · {field.type}({field.size},{field.scale}) · {field.options} · {field.remarks}
              </button>
            </li>
          ))}
        </ol>
      </details>
    </section>
  );
}
