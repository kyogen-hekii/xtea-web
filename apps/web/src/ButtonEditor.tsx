import type { ModelButton } from '@xtea/model';

export function ButtonEditor({
  title,
  buttons,
  functionType,
  onChange,
}: {
  title: string;
  buttons: ModelButton[];
  functionType?: string;
  onChange: (buttons: ModelButton[]) => void;
}) {
  const change = (index: number, update: Partial<ModelButton>) =>
    onChange(buttons.map((button, i) => (i === index ? { ...button, ...update } : button)));
  return (
    <section aria-label={title} className="screen-fields">
      <h3>{title}</h3>
      <p className="muted">
        {functionType === 'XF100'
          ? '番号はF2〜F12のショートカットです。配置位置は0〜6（同じ位置は後の定義が優先）。XF100ではDISABLED_BUTTON_LISTは適用しません。'
          : '番号は呼出時のボタン無効指定に使います。原版の番号と配置位置を別々に設定できます。'}
      </p>
      {functionType === 'XF100' && (
        <p className="muted">
          EXIT / ADD（明細機能へ空引数）/ CALL(機能ID,名前:値;名前:値) / NULL / RETURN_ROWS。
          CALLは指定した引数だけを渡します。OUTPUTはR32の共通Excel出力待ちです。
          列のオプションにはLINKED_CALL(機能ID),LINKED_CALL_TO_PUT(送信列;送信列),LINKED_CALL_TO_PUT_TO(引数;引数)を設定できます。
        </p>
      )}
      {buttons.map((button, index) => (
        <fieldset className="button-definition" key={index}>
          <legend>ボタン {index + 1}</legend>
          <div className="two-inputs">
            <label>
              ボタン名
              <input
                value={button.caption}
                onChange={(event) => change(index, { caption: event.target.value })}
              />
            </label>
            <label>
              動作
              <input
                value={button.action}
                onChange={(event) => change(index, { action: event.target.value })}
              />
            </label>
            <label>
              ボタン番号
              <input
                placeholder="2〜12"
                value={button.number ?? ''}
                onChange={(event) => change(index, { number: event.target.value || undefined })}
              />
            </label>
            <label>
              配置位置
              <select
                value={button.position ?? ''}
                onChange={(event) =>
                  change(index, {
                    position: event.target.value === '' ? undefined : Number(event.target.value),
                  })
                }
              >
                <option value="">定義順</option>
                {[0, 1, 2, 3, 4, 5, 6].map((position) => (
                  <option key={position} value={position}>
                    {position}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <button
            type="button"
            className="button secondary small"
            aria-label={`ボタン ${index + 1} を上へ`}
            disabled={!index}
            onClick={() => {
              const next = [...buttons];
              [next[index - 1], next[index]] = [next[index]!, next[index - 1]!];
              onChange(next);
            }}
          >
            上へ
          </button>
          <button
            type="button"
            className="button secondary small"
            aria-label={`ボタン ${index + 1} を下へ`}
            disabled={index === buttons.length - 1}
            onClick={() => {
              const next = [...buttons];
              [next[index], next[index + 1]] = [next[index + 1]!, next[index]!];
              onChange(next);
            }}
          >
            下へ
          </button>
          <button
            type="button"
            className="text-button danger"
            onClick={() => onChange(buttons.filter((_, i) => i !== index))}
          >
            このボタンを削除
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        className="button secondary small"
        onClick={() =>
          onChange([...buttons, { caption: '開く', action: 'CALL()', attributes: {} }])
        }
      >
        ボタンを追加
      </button>
    </section>
  );
}
