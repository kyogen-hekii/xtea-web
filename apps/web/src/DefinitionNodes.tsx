import { useEffect, useRef, useState } from 'react';
import {
  changeDefinitionNodes,
  canCopyDefinitionNode,
  copyDefinitionNode,
  definitionNodes,
  editDefinitionNodes,
  type ModelDocument,
} from '@xtea/model';
import { errorMessage } from './api';

/** One validation/commit per command. A failed or stale operation retains the editable buffer. */
export function DefinitionNodes({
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
  const [selected, setSelected] = useState<string[]>([]);
  const [newId, setNewId] = useState('');
  const [buffer, setBuffer] = useState('');
  const [bulkProperty, setBulkProperty] = useState('name');
  const [bulkValue, setBulkValue] = useState('');
  const [snapshot, setSnapshot] = useState<ModelDocument>();
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const own = useRef<ModelDocument | undefined>(undefined);
  const nodes = definitionNodesSafe();
  function definitionNodesSafe() {
    try {
      return definitionNodes(document);
    } catch {
      return [];
    }
  }
  useEffect(() => {
    if (own.current === document) {
      own.current = undefined;
      return;
    }
    setSelected([]);
    // Do not discard a failed/stale JSON buffer. The user can copy it or explicitly reload selection.
    setMessage('');
  }, [document, externalRevision]);
  function load(keys: string[]) {
    setSelected(keys);
    setSnapshot(document);
    setBuffer(
      JSON.stringify(
        nodes.filter((node) => keys.includes(node.key)).map((node) => node.value),
        null,
        2,
      ),
    );
    setError('');
    setMessage('');
  }
  function commit(next: ModelDocument, keys: string[] = []) {
    own.current = next;
    onChange(next);
    setSelected(keys);
    setSnapshot(undefined);
    setMessage('下書きに反映しました。元に戻す操作で一括取消できます。');
    setError('');
  }
  function perform(action: () => void) {
    if (busy) return;
    try {
      action();
    } catch (cause) {
      setError(errorMessage(cause));
    }
  }
  return (
    <details className="field-definition">
      <summary>ノードのコピー・一括編集</summary>
      <section className="field-definition-body" aria-label="ノード操作">
        <p className="muted">
          コピーは新しいIDで作成します。メニュー・機能の呼出先は維持し、テーブルの所有側キー参照とスクリプト識別子のみコピー先へ置換します。参照先テーブル（自己参照を含む）と既存の参照元は変更しません。
        </p>
        <p className="muted">
          複数選択のJSONを一括編集できます。ID・原本識別子・子の構造は変更不可。追加は各編集画面、削除・並べ替えは下の操作を使用してください。原本の印刷Phraseも選択できます。
        </p>
        <label>
          操作するノード
          <select
            multiple
            size={10}
            aria-label="操作するノード"
            disabled={busy}
            value={selected}
            onChange={(event) =>
              load(Array.from(event.target.selectedOptions, (option) => option.value))
            }
          >
            {nodes.map((node) => (
              <option key={node.key} value={node.key}>
                {node.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          コピー先の新ID
          <input
            aria-label="コピー先の新ID"
            disabled={busy}
            value={newId}
            onChange={(event) => setNewId(event.target.value)}
          />
        </label>
        <div className="heading-actions">
          <button
            className="button secondary"
            disabled={
              busy ||
              selected.length !== 1 ||
              !nodes.some((node) => node.key === selected[0] && canCopyDefinitionNode(node))
            }
            title="コピー対象: メニュー・テーブル・機能・テーブル項目・テーブルスクリプト・印刷Phrase"
            onClick={() =>
              perform(() => {
                const result = copyDefinitionNode(document, selected[0]!, newId);
                commit(result.document, [result.key]);
              })
            }
          >
            ノードをコピー
          </button>
          <button
            className="button secondary"
            disabled={busy || !selected.length}
            onClick={() =>
              perform(() => {
                if (
                  window.confirm(
                    '選択したノードを削除しますか？参照エラーが生じる場合は全件を取消します。',
                  )
                )
                  commit(changeDefinitionNodes(document, selected, 'delete'));
              })
            }
          >
            選択ノードを削除
          </button>
          {(['up', 'down'] as const).map((direction) => (
            <button
              key={direction}
              className="button secondary"
              disabled={busy || selected.length !== 1}
              onClick={() =>
                perform(() => commit(changeDefinitionNodes(document, selected, direction)))
              }
            >
              {direction === 'up' ? 'ノードを上へ' : 'ノードを下へ'}
            </button>
          ))}
        </div>
        <label>
          一括編集する項目
          <select
            aria-label="一括編集する項目"
            value={bulkProperty}
            disabled={busy}
            onChange={(event) => setBulkProperty(event.target.value)}
          >
            <option value="name">名前</option>
            <option value="caption">見出し</option>
            <option value="group">サブシステム</option>
            <option value="description">説明</option>
            <option value="options">項目オプション</option>
            <option value="action">ボタン動作</option>
            <option value="text">スクリプト本文</option>
            <option value="phraseValue">印刷Phraseの値</option>
          </select>
        </label>
        <label>
          一括設定する値
          <textarea
            aria-label="一括設定する値"
            rows={2}
            disabled={busy}
            value={bulkValue}
            onChange={(event) => setBulkValue(event.target.value)}
          />
        </label>
        <button
          className="button primary"
          disabled={busy || !selected.length}
          onClick={() =>
            perform(() => {
              const replacements = selected.map((key) => {
                const node = nodes.find((entry) => entry.key === key);
                if (!node) throw new Error('ノードを再選択してください。');
                const value = structuredClone(node.value);
                if (
                  bulkProperty === 'phraseValue' &&
                  ['Phrase', 'HeaderPhrase'].includes(node.kind)
                )
                  (value.attributes as Record<string, string>).Value = bulkValue;
                else {
                  if (node.nativeId || typeof value[bulkProperty] !== 'string')
                    throw new Error('選択した全ノードに共通する編集項目を選んでください。');
                  value[bulkProperty] = bulkValue;
                }
                return value;
              });
              commit(editDefinitionNodes(document, selected, replacements), selected);
            })
          }
        >
          選択ノードに一括設定
        </button>
        <label>
          選択ノードのJSON
          <textarea
            aria-label="選択ノードのJSON"
            rows={12}
            spellCheck={false}
            disabled={busy}
            value={buffer}
            onChange={(event) => setBuffer(event.target.value)}
          />
        </label>
        <button
          className="button secondary"
          disabled={busy || !selected.length}
          onClick={() => load(selected)}
        >
          選択内容を再読込
        </button>
        <button
          className="button primary"
          disabled={busy || !selected.length}
          onClick={() =>
            perform(() => {
              if (snapshot !== document)
                throw new Error(
                  '下書きが変わっています。選択内容を再読込してから編集してください。',
                );
              const replacements: unknown = JSON.parse(buffer);
              if (!Array.isArray(replacements)) throw new Error('JSON配列を入力してください。');
              commit(editDefinitionNodes(document, selected, replacements), selected);
            })
          }
        >
          JSON一括編集を反映
        </button>
        {error && (
          <p role="alert" className="field-error">
            {error}
          </p>
        )}
        {message && <p role="status">{message}</p>}
      </section>
    </details>
  );
}
