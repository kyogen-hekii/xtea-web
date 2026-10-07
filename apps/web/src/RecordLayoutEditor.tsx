import type { ModelFunction } from '@xtea/model';

export function RecordLayoutEditor({
  fn,
  onChange,
}: {
  fn: ModelFunction;
  onChange: (fn: ModelFunction) => void;
}) {
  const tabs = fn.tabs ?? [];
  function move(index: number, delta: number) {
    const next = [...tabs];
    const tab = next.splice(index, 1)[0]!;
    next.splice(index + delta, 0, tab);
    onChange({ ...fn, tabs: next });
  }
  return (
    <section aria-label="単票のタブ" className="screen-fields">
      <h3>単票のタブ</h3>
      <p className="muted">
        基本項目は常に表示します。各入力項目の配置先と順番を下で設定してください。
      </p>
      {tabs.map((tab, index) => (
        <div className="definition-tools" key={tab.id}>
          <label>
            タブ名
            <input
              aria-label={'タブ ' + (index + 1) + ' の名前'}
              value={tab.caption}
              onChange={(event) =>
                onChange({
                  ...fn,
                  tabs: tabs.map((item, i) =>
                    i === index ? { ...item, caption: event.target.value } : item,
                  ),
                })
              }
            />
          </label>
          <button
            type="button"
            className="button secondary small"
            aria-label={'タブ ' + (index + 1) + ' を上へ'}
            disabled={!index}
            onClick={() => move(index, -1)}
          >
            上へ
          </button>
          <button
            type="button"
            className="button secondary small"
            aria-label={'タブ ' + (index + 1) + ' を下へ'}
            disabled={index === tabs.length - 1}
            onClick={() => move(index, 1)}
          >
            下へ
          </button>
          <button
            type="button"
            className="text-button danger"
            aria-label={'タブ ' + (index + 1) + ' を削除'}
            onClick={() =>
              onChange({
                ...fn,
                tabs: tabs.filter((_, i) => i !== index),
                fields: fn.fields.map((field) => {
                  if (field.tab !== tab.id) return field;
                  const { tab: _tab, ...main } = field;
                  return main;
                }),
              })
            }
          >
            削除（項目は基本へ）
          </button>
        </div>
      ))}
      <button
        type="button"
        className="button secondary small"
        disabled={tabs.length >= 100}
        onClick={() =>
          onChange({
            ...fn,
            tabs: [...tabs, { id: crypto.randomUUID(), caption: '新しいタブ', attributes: {} }],
          })
        }
      >
        タブを追加
      </button>
    </section>
  );
}
