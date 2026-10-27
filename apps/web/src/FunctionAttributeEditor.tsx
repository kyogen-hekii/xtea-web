import {
  functionAttributeMatrix,
  functionAttributeKind,
  functionAttributeChoices,
  functionAttributeValue,
  editFunctionAttribute,
  functionPhrases,
  timerOptionProblem,
  type ModelFunction,
  type ModelDocument,
} from '@xtea/model';

/** Attribute controls keep absence, imported extension values and typed projections distinct. */
export function FunctionAttributeControl({
  name,
  value,
  label,
  scope,
  invalid,
  onChange,
}: {
  name: string;
  scope?: string;
  invalid?: boolean;
  value: string;
  label: string;
  onChange: (value: string) => void;
}) {
  const kind = functionAttributeKind(name);
  const numeric = kind === 'integer' || kind === 'decimal';
  const malformedNumber =
    numeric &&
    value !== '' &&
    (!(kind === 'integer' ? /^[+-]?\d+$/ : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/).test(
      value,
    ) ||
      !Number.isFinite(Number(value)));
  const choices = kind === 'boolean' ? ['T', 'F'] : functionAttributeChoices(name, scope);
  return (
    <label>
      {label}
      {choices ? (
        <select aria-label={label} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">未指定</option>
          {value && !choices.includes(value) && <option value={value}>{value}（元の値）</option>}
          {choices.map((choice) => (
            <option key={choice} value={choice}>
              {choice}
            </option>
          ))}
        </select>
      ) : kind === 'multiline' ? (
        <textarea
          aria-label={label}
          rows={3}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <input
          aria-label={label}
          type={numeric && !malformedNumber && !value.startsWith('+') ? 'number' : 'text'}
          inputMode={numeric ? 'decimal' : undefined}
          aria-invalid={malformedNumber || invalid || undefined}
          step={kind === 'decimal' ? 'any' : '1'}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      )}
    </label>
  );
}
export function FunctionAttributeEditor({
  fn,
  onChange,
}: {
  fn: ModelFunction;
  onChange: (fn: ModelFunction) => void;
}) {
  return (
    <section aria-label="型別の機能属性" className="field-definition-body">
      <h3>{fn.type} の定義属性</h3>
      <p className="muted">
        空欄は未指定です。順序は各一覧の上下操作で編集します。定義の編集対応と実行対応は別です。
      </p>
      {fn.type === 'XF390' && (
        <p role="status">
          見出しキーと最大10個の明細表からPDFを生成します。表の一覧順・固定条件・幅・画像・バーコード・合計を設定できます。旧単一表形式の変換と原版互換性の検証は未完了です。
        </p>
      )}
      {fn.type === 'XF290' && (
        <p role="status">
          呼出元の処理キーでPDFを生成します。共有編集コード・図形・6種のバーコードに対応します（HEADERのバーコードは除外）。画像と埋込フォントはプロジェクトファイルを指定してください。欠落・不正なファイルは明示エラーとなり、ホスト・外部URLは参照しません。
        </p>
      )}
      {fn.type === 'XF000' && (
        <p className="muted">
          TimerOptionには空欄・CONSOLE・NOW・時刻・LIST・REPEATを指定できます。CONSOLEとNOWは開始を押して実行します。時刻予約とServiceの実行は未対応です。
        </p>
      )}
      {(functionAttributeMatrix[fn.type] ?? [])
        .filter((name) => !['Type', 'Name'].includes(name))
        .map((name) => (
          <FunctionAttributeControl
            key={name}
            name={name}
            label={`機能属性 ${name}`}
            value={functionAttributeValue(fn, name)}
            invalid={
              fn.type === 'XF000' && name === 'TimerOption'
                ? !!timerOptionProblem(fn.attributes.TimerOption ?? '')
                : undefined
            }
            onChange={(value) => onChange(editFunctionAttribute(fn, name, value))}
          />
        ))}
    </section>
  );
}
export function PhraseEditor({
  document,
  fn,
  onChange,
}: {
  document: ModelDocument;
  fn: ModelFunction;
  onChange: (fn: ModelFunction) => void;
}) {
  const phrases = functionPhrases(document, fn);
  const attributes =
    functionAttributeMatrix[fn.type === 'XF290' ? 'XF290/Phrase' : 'XF390/HeaderPhrase']!;
  function move(index: number, delta: number) {
    const next = [...phrases];
    const entry = next.splice(index, 1)[0]!;
    next.splice(index + delta, 0, entry);
    onChange({ ...fn, phrases: next });
  }
  return (
    <section aria-label="帳票の句" className="screen-fields">
      <h3>{fn.type === 'XF290' ? 'Phrase' : 'HeaderPhrase'} — 帳票の句</h3>
      {phrases.map((phrase, index) => (
        <fieldset key={phrase.id} data-function-path={`phrases[${index + 1}]`}>
          <legend>句 {index + 1}</legend>
          {attributes
            .filter((name) => name !== 'Order')
            .map((name) => (
              <FunctionAttributeControl
                key={name}
                name={name}
                scope={fn.type}
                label={`句 ${index + 1} ${name}`}
                value={phrase.attributes[name] ?? ''}
                onChange={(value) =>
                  onChange({
                    ...fn,
                    phrases: phrases.map((entry, i) =>
                      i === index
                        ? { ...entry, attributes: { ...entry.attributes, [name]: value } }
                        : entry,
                    ),
                  })
                }
              />
            ))}
          <button
            type="button"
            disabled={!index}
            onClick={() => move(index, -1)}
            aria-label={`句 ${index + 1} を上へ`}
          >
            上へ
          </button>
          <button
            type="button"
            disabled={index === phrases.length - 1}
            onClick={() => move(index, 1)}
            aria-label={`句 ${index + 1} を下へ`}
          >
            下へ
          </button>
          <button
            type="button"
            onClick={() => onChange({ ...fn, phrases: phrases.filter((_, i) => i !== index) })}
            aria-label={`句 ${index + 1} を削除`}
          >
            削除
          </button>
        </fieldset>
      ))}
      <button
        type="button"
        disabled={phrases.length >= 2000}
        onClick={() =>
          onChange({
            ...fn,
            phrases: [
              ...phrases,
              { id: crypto.randomUUID(), attributes: { Block: 'PARAGRAPH', FontSize: '12' } },
            ],
          })
        }
      >
        句を追加
      </button>
    </section>
  );
}
