import type { ModelScript } from '@xtea/model';
import { Icon } from './components';

export function ScriptEditor({
  scripts,
  onChange,
  shared = false,
  launcher = false,
}: {
  scripts: ModelScript[];
  onChange: (scripts: ModelScript[]) => void;
  shared?: boolean;
  launcher?: boolean;
}) {
  function change(index: number, patch: Partial<ModelScript>) {
    onChange(scripts.map((script, i) => (i === index ? { ...script, ...patch } : script)));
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
              value={script.name}
              onChange={(event) => change(index, { name: event.target.value })}
            />
          </label>
          <div className="two-inputs">
            <label>
              イベント
              <input
                aria-label="ルールのイベント"
                placeholder={shared ? 'ScriptFunctions' : 'BC;BU'}
                value={script.event}
                onChange={(event) => change(index, { event: event.target.value })}
              />
            </label>
            <label>
              実行段階
              <input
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
              aria-label="スクリプト"
              className="code-editor"
              spellCheck={false}
              value={script.text}
              onChange={(event) => change(index, { text: event.target.value })}
            />
          </label>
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
