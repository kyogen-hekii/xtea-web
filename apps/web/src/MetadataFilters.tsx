import {
  filterInitialValue,
  optionTokens,
  sourceField,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
  type ScreenField,
} from '@xtea/model';

export function MetadataFilters({
  document,
  table,
  fields,
  values,
  defaults,
  onChange,
}: {
  document: ModelDocument;
  table: ModelTable;
  fields: ScreenField[];
  values: RecordValues;
  defaults?: RecordValues;
  onChange: (values: RecordValues) => void;
}) {
  if (!fields.length) return null;
  return (
    <div className="metadata-filters" role="group" aria-label="定義された検索条件">
      {fields.map((item, index) => {
        const options = optionTokens(item.options);
        if (options.includes('HIDDEN')) return null;
        const caption =
          item.caption || sourceField(document, table, item.source)?.field.name || item.source;
        const operand =
          options.find((option) =>
            ['EQ', 'SCAN', 'GENERIC', 'GE', 'GT', 'LE', 'LT'].includes(option),
          ) ?? 'EQ';
        const labels: Record<string, string> = {
          EQ: '一致',
          SCAN: '含む',
          GENERIC: '前方一致',
          GE: '以上',
          GT: 'より大きい',
          LE: '以下',
          LT: 'より小さい',
        };
        const initial = defaults?.[String(index)] ?? filterInitialValue(item.options);
        const unresolved = /^(SESSION_ATTRIBUTE|USER_ATTRIBUTE):/.test(initial);
        const value = Object.hasOwn(values, String(index))
          ? values[String(index)]
          : unresolved
            ? ''
            : initial;
        return (
          <label key={index}>
            {caption} <small>{labels[operand]}</small>
            <input
              aria-label={'検索条件 ' + caption}
              value={value ?? ''}
              disabled={options.some((option) => ['NON_EDITABLE', 'NO_EDIT'].includes(option))}
              placeholder={unresolved ? '初期値を取得できていません' : '指定なし'}
              onChange={(event) => onChange({ ...values, [index]: event.target.value })}
            />
            {options.some((option) => option.startsWith('PROMPT_LIST')) && (
              <small className="muted">値を直接指定できます。候補一覧は準備中です。</small>
            )}
          </label>
        );
      })}
      <button className="button subtle small" type="button" onClick={() => onChange({})}>
        初期条件に戻す
      </button>
    </div>
  );
}
