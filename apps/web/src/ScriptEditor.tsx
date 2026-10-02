import { useRef } from 'react';
import { definitionSearchKey, type DefinitionSearchOwner, type ModelScript } from '@xtea/model';
import { Icon } from './components';
import { ScriptSyntaxCheck } from './ScriptSyntaxCheck';
import { clampSelection } from './script-syntax';

export function ScriptEditor({
  scripts,
  onChange,
  shared = false,
  launcher = false,
  syntax,
  searchOwner,
}: {
  scripts: ModelScript[];
  onChange: (scripts: ModelScript[]) => void;
  shared?: boolean;
  launcher?: boolean;
  /** Search address of the parent. Omitted for editors without search navigation. */
  searchOwner?: { parent: 'function' | 'detail' | 'table'; parentId: string; functionId?: string };
  /** 構文検査の表示条件。省略時は検査UIを置かない（既存の呼出元は変わりません）。 */
  syntax?: {
    /** 保存・適用など、Studio全体の処理中は検査できない。 */
    disabled?: boolean;
    /** 外部差し替え境界＋論理的な親（文書・機能・明細）。結果の有効範囲の唯一の根拠。 */
    contextKey: string;
  };
}) {
  const textareas = useRef(new Map<string, HTMLTextAreaElement>());
  const searchKey = (scriptId: string, attribute: string) =>
    searchOwner
      ? definitionSearchKey(
          { kind: 'script', ...searchOwner, id: scriptId } as DefinitionSearchOwner,
          attribute,
        )
      : undefined;
  function change(index: number, patch: Partial<ModelScript>) {
    onChange(scripts.map((script, i) => (i === index ? { ...script, ...patch } : script)));
  }
  function navigate(scriptId: string, start: number, end: number) {
    const element = textareas.current.get(scriptId);
    if (!element) return;
    const [selectionStart, selectionEnd] = clampSelection(element.value, start, end);
    element.focus();
    element.setSelectionRange(selectionStart, selectionEnd);
  }
  return (
    <div className="script-editor">
      <p className="muted">
        ルールは定義として保存します。未対応のAPIを呼ぶと、実行を取り消して理由を表示します。
      </p>
      {scripts.map((script, index) => (
        <details className="script-definition" key={script.id}>
          <summary>
            {script.name || '名称未設定'}{' '}
            <code>
              {script.event} {script.phase}
            </code>
          </summary>
          <label>
            ルール名
            <input
              data-definition-search-key={searchKey(script.id, 'name')}
              value={script.name}
              onChange={(event) => change(index, { name: event.target.value })}
            />
          </label>
          <div className="two-inputs">
            <label>
              イベント
              <input
                data-definition-search-key={searchKey(script.id, 'event')}
                aria-label="ルールのイベント"
                placeholder={shared ? 'ScriptFunctions' : 'BC;BU'}
                value={script.event}
                onChange={(event) => change(index, { event: event.target.value })}
              />
            </label>
            <label>
              実行段階
              <input
                data-definition-search-key={searchKey(script.id, 'phase')}
                aria-label="ルールの実行段階"
                placeholder="BR() / AR()"
                value={script.phase}
                onChange={(event) => change(index, { phase: event.target.value })}
              />
            </label>
          </div>
          <label>
            スクリプト
            <textarea
              data-definition-search-key={searchKey(script.id, 'text')}
              aria-label="スクリプト"
              className="code-editor"
              spellCheck={false}
              ref={(element) => {
                if (element) textareas.current.set(script.id, element);
                else textareas.current.delete(script.id);
              }}
              value={script.text}
              onChange={(event) => change(index, { text: event.target.value })}
            />
          </label>
          {syntax && (
            <ScriptSyntaxCheck
              text={script.text}
              name={script.name}
              scriptId={script.id}
              identity={syntax.contextKey + ':' + script.id}
              disabled={syntax.disabled}
              onNavigate={(start, end) => navigate(script.id, start, end)}
            />
          )}
          <button
            className="text-button danger"
            onClick={() => onChange(scripts.filter((_, i) => i !== index))}
          >
            ルールを削除
          </button>
        </details>
      ))}
      <button
        className="button secondary small"
        onClick={() =>
          onChange([
            ...scripts,
            {
              id: crypto.randomUUID(),
              name: '新しいルール',
              event: shared ? 'ScriptFunctions' : launcher ? 'execute' : 'BC;BU',
              phase: shared || launcher ? '' : 'BR()',
              text: '',
              attributes: {},
            },
          ])
        }
      >
        <Icon name="plus" />
        ルールを追加
      </button>
    </div>
  );
}
