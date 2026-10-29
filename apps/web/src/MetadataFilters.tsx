import {
  filterInitialValue,
  filterOperand,
  optionTokens,
  promptCall,
  recordPromptFunction,
  sourceField,
  screenItemRows,
  screenItemLayout,
  type ModelDocument,
  type ModelTable,
  type RecordValues,
  type ScreenField,
  type FieldChoiceMap,
  type PromptListMap,
} from '@xtea/model';
import { useContext } from 'react';
import { PromptButton } from './FunctionPrompt';
import { RuntimeRenderScopeContext } from './RuntimeRenderScope';
import { ChoiceSelect } from './FieldChoices';
import { PromptListFilter } from './PromptListFilter';
import './record-controls.css';

export function MetadataFilters({
  id,
  document,
  table,
  fields,
  values,
  defaults,
  choices,
  promptLists,
  promptsDisabled = false,
  callerFunctionId,
  promptReturnMode,
  onPrompt,
  onChange,
}: {
  id: string;
  document: ModelDocument;
  table: ModelTable;
  fields: ScreenField[];
  values: RecordValues;
  defaults?: RecordValues;
  choices?: FieldChoiceMap;
  promptLists?: PromptListMap;
  promptsDisabled?: boolean;
  callerFunctionId?: string;
  promptReturnMode?: '00' | 'non99';
  onPrompt?: (source: string, values: RecordValues) => void;
  onChange: (values: RecordValues) => void;
}) {
  const runtime = useContext(RuntimeRenderScopeContext).role === 'runtime';
  if (!fields.length) return null;
  const current = (index: number) => {
    if (Object.hasOwn(values, String(index))) return values[String(index)];
    const initial = defaults?.[String(index)] ?? filterInitialValue(fields[index]!.options);
    return /^(SESSION_ATTRIBUTE|USER_ATTRIBUTE):/.test(initial) ? '' : initial;
  };
  const update = (next: RecordValues) =>
    onChange({
      ...Object.fromEntries(fields.map((_, index) => [String(index), current(index) ?? ''])),
      ...next,
    });
  return (
    <div className="metadata-filters" role="group" aria-label="定義された検索条件">
      {screenItemRows(fields, 'filters').map((row, rowIndex) => (
        <div className="record-row" style={{ width: '100%' }} key={rowIndex}>
          {row.map((item) => {
            const index = fields.indexOf(item);
            const options = optionTokens(item.options);
            const layout = screenItemLayout(document, table.id, item, 'filters');
            const caption = layout.caption;
            let promptDiagnostic = '';
            try {
              const call = promptCall(item.options);
              if (call && !runtime) recordPromptFunction(document, call);
            } catch (error) {
              promptDiagnostic = error instanceof Error ? error.message : String(error);
            }
            const definition = sourceField(document, table, item.source)?.field;
            const expectsChoices =
              definition?.type === 'BOOLEAN' ||
              optionTokens(definition?.attributes.TypeOptions ?? '').some((option) =>
                /^(VALUES|KUBUN|BOOLEAN)\(.+\)$/.test(option),
              );
            const operand = filterOperand(item.options);
            const labels: Record<string, string> = {
              EQ: '一致',
              NE: '不一致',
              REFLECT: '列に反映（絞り込みなし）',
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
              <label
                key={index}
                className={`record-field ${layout.horizontal ? 'horizontal' : ''}`}
                style={{
                  width: layout.width,
                  maxWidth: layout.width ? `min(100%, ${layout.width}px)` : undefined,
                  marginInlineStart: layout.horizontal ? layout.margin : undefined,
                  marginTop: !layout.horizontal ? layout.margin : undefined,
                }}
              >
                <span className={layout.noCaption ? 'sr-only' : undefined}>
                  {caption} <small>{labels[operand]}</small>
                </span>
                {promptLists?.[String(index)] ? (
                  <PromptListFilter
                    list={promptLists[String(index)]!}
                    caption={caption}
                    value={
                      !Object.hasOwn(values, String(index)) &&
                      value === '' &&
                      promptLists[String(index)]!.mode !== 'boolean'
                        ? undefined
                        : value
                    }
                    disabled={options.some((option) =>
                      ['NON_EDITABLE', 'NO_EDIT'].includes(option),
                    )}
                    onChange={(value) => onChange({ ...values, [index]: value })}
                  />
                ) : options.some((option) => /^PROMPT_LIST[012]$/.test(option)) ? (
                  <select aria-label={'検索条件 ' + caption} disabled>
                    <option>候補を読み込んでいます</option>
                  </select>
                ) : choices?.[item.source] && operand === 'EQ' ? (
                  <ChoiceSelect
                    choices={choices[item.source]!}
                    aria-label={'検索条件 ' + caption}
                    value={
                      !Object.hasOwn(values, String(index)) &&
                      value === '' &&
                      choices[item.source]!.kind !== 'boolean'
                        ? null
                        : value
                    }
                    disabled={options.some((option) =>
                      ['NON_EDITABLE', 'NO_EDIT'].includes(option),
                    )}
                    emptyLabel="指定なし"
                    onChange={(value) => update({ ...values, [index]: value })}
                  />
                ) : expectsChoices && operand === 'EQ' ? (
                  <select aria-label={'検索条件 ' + caption} disabled>
                    <option>候補を読み込んでいます</option>
                  </select>
                ) : (
                  <input
                    aria-label={'検索条件 ' + caption}
                    value={value ?? ''}
                    disabled={options.some((option) =>
                      ['NON_EDITABLE', 'NO_EDIT'].includes(option),
                    )}
                    placeholder={unresolved ? '初期値を取得できていません' : '指定なし'}
                    onChange={(event) => update({ ...values, [index]: event.target.value })}
                  />
                )}
                {onPrompt && options.some((option) => option.startsWith('PROMPT_CALL')) ? (
                  <button
                    type="button"
                    className="button secondary small"
                    data-prompt-button
                    aria-label={caption + 'を検索して選択'}
                    disabled={
                      promptsDisabled ||
                      !!promptDiagnostic ||
                      options.some((option) => ['NON_EDITABLE', 'NO_EDIT'].includes(option))
                    }
                    title={promptDiagnostic || undefined}
                    onClick={() =>
                      onPrompt(
                        item.source,
                        Object.fromEntries(
                          fields.map((_, index) => [String(index), current(index) ?? '']),
                        ),
                      )
                    }
                  >
                    検索して選択
                  </button>
                ) : (
                  <PromptButton
                    id={id}
                    document={document}
                    options={item.options}
                    caption={caption}
                    callerFunctionId={callerFunctionId}
                    exchangeMode={promptReturnMode}
                    disabled={
                      promptsDisabled ||
                      options.some((option) => ['NON_EDITABLE', 'NO_EDIT'].includes(option))
                    }
                    read={(source) => {
                      const index = fields.findIndex((field) => field.source === source);
                      return index < 0 ? undefined : current(index);
                    }}
                    onApply={(mapped) => {
                      const next = { ...values };
                      fields.forEach((field, index) => {
                        if (
                          Object.hasOwn(mapped, field.source) &&
                          !optionTokens(field.options).some((option) =>
                            ['HIDDEN', 'NON_EDITABLE', 'NO_EDIT'].includes(option),
                          )
                        )
                          next[String(index)] = mapped[field.source]!;
                      });
                      update(next);
                    }}
                  />
                )}
                {promptDiagnostic && <small className="field-error">{promptDiagnostic}</small>}
                {promptsDisabled && options.some((option) => option.startsWith('PROMPT_CALL')) && (
                  <small className="muted">
                    この呼出経路の候補画面は未対応です。値を直接入力してください。
                  </small>
                )}
              </label>
            );
          })}
        </div>
      ))}
      <button className="button subtle small" type="button" onClick={() => onChange({})}>
        初期条件に戻す
      </button>
    </div>
  );
}
