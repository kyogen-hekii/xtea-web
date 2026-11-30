import { useId, useState, type InputHTMLAttributes } from 'react';
import {
  recordInput,
  recordDisplayPresentation,
  recordInternalValue,
  type ModelField,
  type ScreenField,
  type FieldChoices,
} from '@xtea/model';
import { ChoiceSelect } from './FieldChoices';
import { RecordImageInput } from './RecordImageInput';
import { RecordBinaryInput, type BinaryReadTracker } from './RecordBinaryInput';

type Props = Pick<
  InputHTMLAttributes<HTMLInputElement>,
  | 'aria-label'
  | 'aria-invalid'
  | 'aria-describedby'
  | 'disabled'
  | 'required'
  | 'style'
  | 'placeholder'
  | 'title'
>;
export function RecordInput({
  field,
  item,
  value,
  choices,
  choiceIndex,
  onChoice,
  projectId,
  imageFolder = '',
  binaryTypeValue,
  props,
  onChange,
  onBinaryChange,
  binaryReads,
}: {
  field: ModelField;
  item: ScreenField;
  value: string | null;
  choices?: FieldChoices;
  choiceIndex?: number;
  onChoice?: (index: number) => void;
  projectId?: string;
  imageFolder?: string;
  binaryTypeValue?: string | null;
  props: Props;
  onChange: (value: string | null) => void;
  onBinaryChange?: (value: string | null, extension: string) => void;
  binaryReads?: BinaryReadTracker;
}) {
  const [focused, setFocused] = useState(false);
  const displayErrorId = useId();
  const input = recordInput(field, item);
  const empty = (text: string) => (text === '' && field.nullable ? null : text);
  if (input.promptCodeText)
    return (
      <input
        {...props}
        type="text"
        readOnly
        value={choices?.items.find((item) => item.value === value)?.label ?? (value ? 'N/A' : '')}
      />
    );
  // PROMPT_CALL dispatch precedes static choices in the native component factory.
  if (choices && input.kind !== 'prompt')
    return (
      <ChoiceSelect
        {...props}
        choices={choices}
        value={value}
        itemIndex={choiceIndex}
        onItemChange={onChoice}
        onChange={onChange}
      />
    );
  if (input.kind === 'image')
    return (
      <RecordImageInput
        projectId={projectId}
        folder={imageFolder}
        rows={input.rows}
        value={value}
        props={props}
        onChange={(value) => onChange(empty(value))}
      />
    );
  if (input.kind === 'binary')
    return (
      <RecordBinaryInput
        type={field.type}
        value={value}
        typeValue={binaryTypeValue}
        props={props}
        binaryReads={binaryReads}
        onChange={onBinaryChange ?? ((next) => onChange(next))}
      />
    );
  if (input.kind === 'base64')
    return (
      <>
        <input
          {...props}
          type="text"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
          placeholder={props.placeholder ?? 'Base64'}
          value={value ?? ''}
          onChange={(event) => onChange(empty(event.target.value))}
        />
        <RecordBinaryInput
          type={field.type}
          value={value}
          props={{ ...props, 'aria-label': `${props['aria-label'] ?? field.name}（バイト）` }}
          binaryReads={binaryReads}
          onChange={(next) => onChange(next)}
        />
      </>
    );
  if (input.kind === 'ymonth')
    return (
      <input
        {...props}
        type="month"
        value={value?.length === 6 ? value.slice(0, 4) + '-' + value.slice(4) : (value ?? '')}
        onChange={(event) => onChange(empty(event.target.value.replace('-', '')))}
      />
    );
  if (input.kind === 'fyear') {
    const year = new Date().getFullYear();
    const items = Array.from({ length: 41 }, (_, index) => String(year - 30 + index));
    items.push('9999');
    return (
      <ChoiceSelect
        {...props}
        choices={{
          kind: 'values',
          items: items.map((value) => ({
            value,
            label: value === '9999' ? '9999（未定）' : value,
          })),
        }}
        value={value}
        onChange={onChange}
      />
    );
  }
  if (input.kind === 'textarea')
    return (
      <textarea
        {...props}
        rows={input.rows}
        lang={
          input.types.includes('KANJI') ||
          input.types.includes('KATAKANA') ||
          input.types.includes('ZIPADRS')
            ? 'ja'
            : undefined
        }
        value={value ?? ''}
        onChange={(event) => onChange(empty(event.target.value))}
      />
    );
  const safeUrl = value && /^https?:\/\//i.test(value) ? value : undefined;
  const display = recordDisplayPresentation(field, value);
  return (
    <>
      <input
        {...props}
        type={input.kind === 'date' ? 'date' : 'text'}
        value={focused ? (value ?? '') : display.text}
        aria-invalid={display.error ? true : props['aria-invalid']}
        aria-describedby={
          [props['aria-describedby'], display.error ? displayErrorId : undefined]
            .filter(Boolean)
            .join(' ') || undefined
        }
        lang={
          input.types.includes('KANJI') ||
          input.types.includes('KATAKANA') ||
          input.types.includes('ZIPADRS')
            ? 'ja'
            : undefined
        }
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          onChange(recordInternalValue(field, item, value));
        }}
        inputMode={
          input.types.includes('DIAL')
            ? 'tel'
            : input.types.includes('ZIPNO') || input.types.includes('HH_MM')
              ? 'numeric'
              : [
                    'INTEGER',
                    'SMALLINT',
                    'BIGINT',
                    'DECIMAL',
                    'NUMERIC',
                    'FLOAT',
                    'DOUBLE',
                    'REAL',
                  ].includes(field.type)
                ? 'decimal'
                : undefined
        }
        onChange={(event) => onChange(empty(event.target.value))}
      />
      {display.error && (
        <small id={displayErrorId} role="alert">
          {display.error}
        </small>
      )}
      {input.kind === 'url' && safeUrl && (
        <a
          className="button secondary small"
          href={safeUrl}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={String(props['aria-label']) + 'を開く'}
        >
          開く
        </a>
      )}
    </>
  );
}
